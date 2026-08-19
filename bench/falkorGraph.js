"use strict";

const { FalkorDB } = require("falkordb");
const { measureLatency, runMixed } = require("./metrics");

const BATCH = 2000;
const GRAPH_NAME = "votes";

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

class FalkorGraph {
  constructor(host, port) {
    this.platform = "falkordb";
    this.host = host;
    this.port = port;
    this.db = null;
    this.g = null;
    this.startNodes = [];
  }

  async connect() {
    this.db = await FalkorDB.connect({ socket: { host: this.host, port: this.port } });
    this.g = this.db.selectGraph(GRAPH_NAME);
  }

  async close() {
    if (this.db) await this.db.close();
  }

  async verify() {
    if (!this.db) await this.connect();
    await this.db.list();
  }

  async reset() {
    if (!this.db) await this.connect();
    try {
      await this.g.delete();
    } catch {
      /* graph may not exist */
    }
    this.g = this.db.selectGraph(GRAPH_NAME);
  }

  async load(graph) {
    await this.reset();
    const t0 = process.hrtime.bigint();

    for (let i = 0; i < graph.nodes.length; i += BATCH) {
      const ids = graph.nodes.slice(i, i + BATCH);
      await this.g.query("UNWIND $ids AS id CREATE (:Person {id: id})", { params: { ids } });
    }
    try {
      await this.g.query("CREATE INDEX FOR (n:Person) ON (n.id)");
    } catch {
      /* may already exist */
    }
    for (let i = 0; i < graph.edges.length; i += BATCH) {
      const rows = graph.edges.slice(i, i + BATCH).map(([s, t]) => ({ s, t }));
      await this.g.query(
        `
        UNWIND $rows AS row
        MATCH (a:Person {id: row.s})
        MATCH (b:Person {id: row.t})
        CREATE (a)-[:VOTES_FOR]->(b)
        `,
        { params: { rows } }
      );
    }

    const wall = Number(process.hrtime.bigint() - t0) / 1e9;
    this.startNodes = sample(graph.nodes, 50);
    return {
      wall_clock_s: Number(wall.toFixed(3)),
      nodes_per_s: wall ? Number((graph.nodeCount / wall).toFixed(2)) : 0,
      rels_per_s: wall ? Number((graph.edgeCount / wall).toFixed(2)) : 0,
      method: "falkordb JS Cypher UNWIND CREATE batches of 2000",
    };
  }

  async hop(start, depth) {
    const q = {
      1: "MATCH (a:Person {id: $id})-[:VOTES_FOR]->(b) RETURN count(b)",
      2: "MATCH (a:Person {id: $id})-[:VOTES_FOR*2]->(b) RETURN count(b)",
      3: "MATCH (a:Person {id: $id})-[:VOTES_FOR*3]->(b) RETURN count(b)",
    }[depth];
    await this.g.query(q, { params: { id: start } });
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
      await this.g.query("MATCH (n:Person {id: $id}) RETURN n.id", {
        params: { id: pick(this.startNodes) },
      });
    };
    const filtered = async () => {
      const id = pick(this.startNodes);
      await this.g.query(
        `
        MATCH (n:Person {id: $id})-[:VOTES_FOR]->(m)
        WHERE m.id > $id
        RETURN count(m)
        `,
        { params: { id } }
      );
    };
    return {
      point_lookup: await measureLatency(point, iters, warmup),
      indexed_filtered_lookup: await measureLatency(filtered, iters, warmup),
      indexed_properties: ["Person.id"],
    };
  }

  async measureAggregations(iters, warmup) {
    const agg = async () => {
      await this.g.query(
        "MATCH (a:Person)-[r:VOTES_FOR]->(b:Person) RETURN count(r) AS votes"
      );
    };
    return { count_relationships: await measureLatency(agg, iters, warmup) };
  }

  async measureMixed(concurrencies, durationS) {
    let counter = 10_000_000;
    const read = async () => {
      await this.g.query(
        "MATCH (a:Person {id: $id})-[:VOTES_FOR]->(b) RETURN count(b)",
        { params: { id: pick(this.startNodes) } }
      );
    };
    const write = async () => {
      counter += 1;
      await this.g.query("MERGE (n:Person {id: $id}) SET n.scratch = true", {
        params: { id: counter },
      });
    };
    const results = [];
    for (const c of concurrencies) {
      results.push(await runMixed(read, write, c, durationS));
    }
    return results;
  }

  async footprint() {
    try {
      const nodes = await this.g.query("MATCH (n) RETURN count(n)");
      const rels = await this.g.query("MATCH ()-[r]->() RETURN count(r)");
      return {
        stored_nodes: nodes.data?.[0]?.[0] ?? nodes.data?.[0],
        stored_relationships: rels.data?.[0]?.[0] ?? rels.data?.[0],
        memory_usage: "not observable from client",
      };
    } catch (e) {
      return { error: String(e.message || e) };
    }
  }
}

module.exports = { FalkorGraph };
