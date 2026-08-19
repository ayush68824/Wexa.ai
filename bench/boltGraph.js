"use strict";

const neo4j = require("neo4j-driver");
const { measureLatency, runMixed } = require("./metrics");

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

class BoltGraph {
  constructor(uri, user, password, platform) {
    this.platform = platform;
    this.uri = uri;
    this.user = user;
    this.password = password;
    this.driver = this.createDriver();
    this.startNodes = [];
  }

  createDriver() {
    const auth = this.user ? neo4j.auth.basic(this.user, this.password) : undefined;
    return neo4j.driver(this.uri, auth, {
      connectionTimeout: 60_000,
      maxConnectionLifetime: 0,
      connectionAcquisitionTimeout: 120_000,
    });
  }

  async reconnect() {
    try {
      await this.driver.close();
    } catch {
      /* ignore */
    }
    this.driver = this.createDriver();
    await this.driver.verifyConnectivity();
  }

  async withRetry(fn, attempts = 6) {
    let lastErr;
    for (let i = 0; i < attempts; i++) {
      try {
        return await fn();
      } catch (e) {
        lastErr = e;
        const msg = String(e.message || e);
        const transient =
          msg.includes("ECONNRESET") ||
          msg.includes("ServiceUnavailable") ||
          msg.includes("Failed to connect") ||
          msg.includes("Connection was closed") ||
          msg.includes("session expired") ||
          msg.includes("No connection available");
        if (!transient || i === attempts - 1) throw e;
        console.log(`[${this.platform}] reconnect retry ${i + 1}/${attempts - 1}: ${msg.slice(0, 80)}`);
        await new Promise((r) => setTimeout(r, 3000 * (i + 1)));
        await this.reconnect();
      }
    }
    throw lastErr;
  }

  async close() {
    await this.driver.close();
  }

  async verify() {
    await this.driver.verifyConnectivity();
  }

  batchSize() {
    // neo4j local OOMs on big batches; others are fine with 2000
    return this.platform === "neo4j" ? 50 : 2000;
  }

  async countRels() {
    return this.withRetry(async () => {
      const session = this.driver.session();
      try {
        const r = await session.run("MATCH ()-[r:VOTES_FOR]->() RETURN count(r) AS c");
        const c = r.records[0].get("c");
        return typeof c?.toNumber === "function" ? c.toNumber() : Number(c);
      } finally {
        await session.close();
      }
    });
  }

  async reset() {
    await this.withRetry(async () => {
      const session = this.driver.session();
      try {
        let round = 0;
        while (true) {
          const result = await session.run(
            "MATCH (n) WITH n LIMIT 5000 DETACH DELETE n RETURN count(*) AS c"
          );
          const c = result.records[0]?.get("c");
          const n = typeof c?.toNumber === "function" ? c.toNumber() : Number(c);
          round += 1;
          if (round % 5 === 0) console.log(`[${this.platform}] reset deleted batch, remaining work...`);
          if (!n) break;
        }
      } finally {
        await session.close();
      }
    });
  }

  async ensureIndex() {
    await this.withRetry(async () => {
      const session = this.driver.session();
      try {
        try {
          await session.run(
            "CREATE INDEX person_id IF NOT EXISTS FOR (n:Person) ON (n.id)"
          );
        } catch {
          try {
            await session.run("CREATE INDEX ON :Person(id)");
          } catch {
            /* ignore */
          }
        }
      } finally {
        await session.close();
      }
    });
  }

  async load(graph) {
    const batch = this.batchSize();
    // skip reload if data is already there
    try {
      const existing = await this.countRels();
      if (existing >= graph.edgeCount && existing <= Math.floor(graph.edgeCount * 1.02)) {
        console.log(`[${this.platform}] data already loaded (${existing} rels) — skipping reload`);
        this.startNodes = sample(graph.nodes, 50);
        return {
          wall_clock_s: 0,
          nodes_per_s: 0,
          rels_per_s: 0,
          method: `reused existing graph (${existing} rels); prior UNWIND load`,
          reused: true,
        };
      }
    } catch {
      /* continue with fresh load */
    }

    console.log(`[${this.platform}] clearing old data ...`);
    await this.reset();
    const t0 = process.hrtime.bigint();

    console.log(`[${this.platform}] loading ${graph.nodeCount} nodes (batch=${batch}) ...`);
    for (let i = 0; i < graph.nodes.length; i += batch) {
      const ids = graph.nodes.slice(i, i + batch);
      await this.withRetry(async () => {
        const session = this.driver.session();
        try {
          await session.run("UNWIND $ids AS id CREATE (:Person {id: id})", { ids });
        } finally {
          await session.close();
        }
      });
    }

    await this.ensureIndex();

    console.log(`[${this.platform}] loading ${graph.edgeCount} relationships (batch=${batch}) ...`);
    for (let i = 0; i < graph.edges.length; i += batch) {
      const rows = graph.edges.slice(i, i + batch).map(([s, t]) => ({ s, t }));
      await this.withRetry(async () => {
        const session = this.driver.session();
        try {
          await session.run(
            `
            UNWIND $rows AS row
            MATCH (a:Person {id: row.s})
            MATCH (b:Person {id: row.t})
            CREATE (a)-[:VOTES_FOR]->(b)
            `,
            { rows }
          );
        } finally {
          await session.close();
        }
      });
      if (i > 0 && i % (batch * 10) === 0) {
        console.log(`[${this.platform}] edges ${Math.min(i + batch, graph.edgeCount)}/${graph.edgeCount}`);
      }
    }

    const wall = Number(process.hrtime.bigint() - t0) / 1e9;
    this.startNodes = sample(graph.nodes, 50);
    return {
      wall_clock_s: Number(wall.toFixed(3)),
      nodes_per_s: wall ? Number((graph.nodeCount / wall).toFixed(2)) : 0,
      rels_per_s: wall ? Number((graph.edgeCount / wall).toFixed(2)) : 0,
      method: `neo4j-driver UNWIND CREATE batches of ${batch}; index before edges`,
    };
  }

  async hop(start, depth) {
    const q = {
      1: "MATCH (a:Person {id: $id})-[:VOTES_FOR]->(b) RETURN count(b)",
      2: "MATCH (a:Person {id: $id})-[:VOTES_FOR*2]->(b) RETURN count(b)",
      3: "MATCH (a:Person {id: $id})-[:VOTES_FOR*3]->(b) RETURN count(b)",
    }[depth];
    await this.withRetry(async () => {
      const session = this.driver.session();
      try {
        await session.run(q, { id: start });
      } finally {
        await session.close();
      }
    });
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
      await this.withRetry(async () => {
        const session = this.driver.session();
        try {
          await session.run("MATCH (n:Person {id: $id}) RETURN n.id", {
            id: pick(this.startNodes),
          });
        } finally {
          await session.close();
        }
      });
    };
    const filtered = async () => {
      const id = pick(this.startNodes);
      await this.withRetry(async () => {
        const session = this.driver.session();
        try {
          await session.run(
            `
            MATCH (n:Person {id: $id})-[:VOTES_FOR]->(m)
            WHERE m.id > $id
            RETURN count(m)
            `,
            { id }
          );
        } finally {
          await session.close();
        }
      });
    };
    return {
      point_lookup: await measureLatency(point, iters, warmup),
      indexed_filtered_lookup: await measureLatency(filtered, iters, warmup),
      indexed_properties: ["Person.id"],
    };
  }

  async measureAggregations(iters, warmup) {
    const agg = async () => {
      await this.withRetry(async () => {
        const session = this.driver.session();
        try {
          await session.run("MATCH ()-[r:VOTES_FOR]->() RETURN count(r) AS votes");
        } finally {
          await session.close();
        }
      });
    };
    return {
      count_relationships: await measureLatency(agg, iters, warmup),
    };
  }

  async measureMixed(concurrencies, durationS) {
    let counter = 10_000_000;
    const read = async () => {
      await this.withRetry(async () => {
        const session = this.driver.session();
        try {
          await session.run(
            "MATCH (a:Person {id: $id})-[:VOTES_FOR]->(b) RETURN count(b)",
            { id: pick(this.startNodes) }
          );
        } finally {
          await session.close();
        }
      });
    };
    const write = async () => {
      counter += 1;
      const id = counter;
      await this.withRetry(async () => {
        const session = this.driver.session();
        try {
          await session.run("MERGE (n:Person {id: $id}) SET n.scratch = true", {
            id,
          });
        } finally {
          await session.close();
        }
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
      const session = this.driver.session();
      try {
        const nodesR = await session.run("MATCH (n) RETURN count(n) AS c");
        const relsR = await session.run("MATCH ()-[r]->() RETURN count(r) AS c");
        const toNum = (v) =>
          typeof v?.toNumber === "function" ? v.toNumber() : Number(v);
        return {
          stored_nodes: toNum(nodesR.records[0].get("c")),
          stored_relationships: toNum(relsR.records[0].get("c")),
          memory_usage: "not observable from client",
        };
      } finally {
        await session.close();
      }
    } catch (e) {
      return { error: String(e.message || e) };
    }
  }
}

module.exports = { BoltGraph };
