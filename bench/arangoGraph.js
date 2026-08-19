"use strict";

const { Database, aql } = require("arangojs");
const { measureLatency, runMixed } = require("./metrics");

const BATCH = 2000;

function pick(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

function sample(arr, n) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy.slice(0, Math.min(n, copy.length));
}

class ArangoGraph {
  constructor(url, username, password, dbName) {
    this.platform = "arangodb";
    this.url = url;
    this.username = username;
    this.password = password;
    this.dbName = dbName;
    this.sys = new Database({ url, auth: { username, password } });
    this.db = null;
    this.startNodes = [];
  }

  async close() {
    /* arangojs has no mandatory close */
  }

  async ensureDb() {
    const names = await this.sys.listDatabases();
    if (!names.includes(this.dbName)) {
      await this.sys.createDatabase(this.dbName);
    }
    this.db = this.sys.database(this.dbName);
  }

  async verify() {
    await this.ensureDb();
    await this.db.version();
  }

  async reset() {
    await this.ensureDb();
    const graphs = await this.db.listGraphs();
    const graphNames = graphs.map((g) => (typeof g === "string" ? g : g.name));
    if (graphNames.includes("votes")) {
      await this.db.graph("votes").drop(true);
    }
    const cols = await this.db.listCollections();
    const names = cols.map((c) => c.name);
    if (names.includes("VOTES_FOR")) {
      try {
        await this.db.collection("VOTES_FOR").drop();
      } catch {
        /* already removed with graph */
      }
    }
    if (names.includes("Person")) {
      try {
        await this.db.collection("Person").drop();
      } catch {
        /* already removed with graph */
      }
    }
  }

  async load(graph) {
    await this.reset();
    const t0 = process.hrtime.bigint();

    const persons = this.db.collection("Person");
    await persons.create();
    await persons.ensureIndex({ type: "persistent", fields: ["id"], unique: true });

    await this.db.createEdgeCollection("VOTES_FOR");
    const edges = this.db.collection("VOTES_FOR");

    await this.db.createGraph("votes", [
      {
        collection: "VOTES_FOR",
        from: ["Person"],
        to: ["Person"],
      },
    ]);
    for (let i = 0; i < graph.nodes.length; i += BATCH) {
      const chunk = graph.nodes.slice(i, i + BATCH).map((n) => ({
        _key: String(n),
        id: n,
      }));
      await persons.saveAll(chunk, { silent: true });
    }
    for (let i = 0; i < graph.edges.length; i += BATCH) {
      const chunk = graph.edges.slice(i, i + BATCH).map(([a, b]) => ({
        _from: `Person/${a}`,
        _to: `Person/${b}`,
        id: a,
      }));
      await edges.saveAll(chunk, { silent: true });
    }

    const wall = Number(process.hrtime.bigint() - t0) / 1e9;
    this.startNodes = sample(graph.nodes, 50);
    return {
      wall_clock_s: Number(wall.toFixed(3)),
      nodes_per_s: wall ? Number((graph.nodeCount / wall).toFixed(2)) : 0,
      rels_per_s: wall ? Number((graph.edgeCount / wall).toFixed(2)) : 0,
      method: "arangojs saveAll batches of 2000 + named graph",
    };
  }

  async hop(start, depth) {
    const cursor = await this.db.query(
      `
      FOR v IN ${depth}..${depth} OUTBOUND @start VOTES_FOR
      RETURN 1
      `,
      { start: `Person/${start}` }
    );
    await cursor.all();
  }

  async measureTraversals(iters, warmup) {
    const out = {};
    for (const depth of [1, 2, 3]) {
      out[`${depth}_hop`] = await measureLatency(
        () => this.hop(pick(this.startNodes), depth),
        iters,
        warmup
      );
    }
    return out;
  }

  async measureLookups(iters, warmup) {
    const point = async () => {
      const id = pick(this.startNodes);
      const cursor = await this.db.query(
        aql`FOR n IN Person FILTER n.id == ${id} RETURN n.id`
      );
      await cursor.all();
    };
    const filtered = async () => {
      const id = pick(this.startNodes);
      const cursor = await this.db.query(
        `
        FOR n IN Person FILTER n.id == @id
          FOR m IN OUTBOUND n VOTES_FOR
            FILTER m.id > @id
            COLLECT WITH COUNT INTO c
            RETURN c
        `,
        { id }
      );
      await cursor.all();
    };
    return {
      point_lookup: await measureLatency(point, iters, warmup),
      indexed_filtered_lookup: await measureLatency(filtered, iters, warmup),
      indexed_properties: ["Person.id (persistent unique)"],
    };
  }

  async measureAggregations(iters, warmup) {
    const agg = async () => {
      const cursor = await this.db.query("RETURN LENGTH(VOTES_FOR)");
      await cursor.all();
    };
    return { count_relationships: await measureLatency(agg, iters, warmup) };
  }

  async measureMixed(concurrencies, durationS) {
    let counter = 10_000_000;
    const read = async () => {
      const nid = pick(this.startNodes);
      const cursor = await this.db.query(
        `
        FOR v IN 1..1 OUTBOUND @start VOTES_FOR
        COLLECT WITH COUNT INTO c
        RETURN c
        `,
        { start: `Person/${nid}` }
      );
      await cursor.all();
    };
    const write = async () => {
      counter += 1;
      await this.db.collection("Person").save(
        { _key: String(counter), id: counter, scratch: true },
        { overwriteMode: "replace", silent: true }
      );
    };
    const results = [];
    for (const c of concurrencies) {
      results.push(await runMixed(read, write, c, durationS));
    }
    return results;
  }

  async footprint() {
    try {
      return {
        stored_nodes: await this.db.collection("Person").count().then((r) => r.count),
        stored_relationships: await this.db
          .collection("VOTES_FOR")
          .count()
          .then((r) => r.count),
        memory_usage: "not observable from client",
      };
    } catch (e) {
      return { error: String(e.message || e) };
    }
  }
}

module.exports = { ArangoGraph };
