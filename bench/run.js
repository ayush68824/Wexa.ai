"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const config = require("./config");
const { load } = require("./dataset");
const { saveResult } = require("./metrics");
const { BoltGraph } = require("./boltGraph");
const { FalkorGraph } = require("./falkorGraph");
const { ArangoGraph } = require("./arangoGraph");

const SPECS = {
  cognodb: {
    provider: "CognoDB Cloud free (c0)",
    vCPU: "0.5 burstable",
    RAM: "256 MB",
    disk: "1 GB",
    deployment: "managed cloud",
  },
  neo4j: {
    provider: "Neo4j 5 Community (Docker)",
    vCPU: "0.50 (docker limit)",
    RAM: "768 MB (docker), heap 384m — 256 MB was too small for this load",
    disk: "local volume (~1 GB class)",
    deployment: "docker-compose",
  },
  memgraph: {
    provider: "Memgraph 2.21 (Docker)",
    vCPU: "0.50 (docker limit)",
    RAM: "256 MB (docker + --memory-limit=256)",
    disk: "local volume",
    deployment: "docker-compose",
  },
  falkordb: {
    provider: "FalkorDB (Docker)",
    vCPU: "0.50 (docker limit)",
    RAM: "256 MB (docker limit)",
    disk: "local volume",
    deployment: "docker-compose",
  },
  arangodb: {
    provider: "ArangoDB 3.12 (Docker)",
    vCPU: "0.50 (docker limit)",
    RAM: "256 MB (docker limit)",
    disk: "local volume",
    deployment: "docker-compose",
  },
};

async function buildClient(name) {
  if (name === "cognodb") {
    const c = config.cognodb();
    return new BoltGraph(c.uri, c.user, c.password, "cognodb");
  }
  if (name === "neo4j") {
    const c = config.neo4j();
    return new BoltGraph(c.uri, c.user, c.password, "neo4j");
  }
  if (name === "memgraph") {
    const c = config.memgraph();
    return new BoltGraph(c.uri, c.user, c.password, "memgraph");
  }
  if (name === "falkordb") {
    const { host, port } = config.falkordbHostPort();
    const client = new FalkorGraph(host, port);
    await client.connect();
    return client;
  }
  if (name === "arangodb") {
    const a = config.arango();
    return new ArangoGraph(a.url, a.username, a.password, a.dbName);
  }
  throw new Error(`Unknown platform: ${name}`);
}

async function runPlatform(name, graph) {
  const client = await buildClient(name);
  try {
    await client.verify();
  } catch (e) {
    await client.close();
    throw new Error(`${name} connectivity failed: ${e.message || e}`);
  }

  console.log(`[${name}] loading dataset ...`);
  const loadStats = await client.load(graph);

  if (typeof client.reconnect === "function") {
    console.log(`[${name}] reconnecting ...`);
    await client.reconnect();
  }

  console.log(`[${name}] traversals ...`);
  const traversals = await client.measureTraversals(config.READ_ITERS, config.WARMUP);

  console.log(`[${name}] lookups ...`);
  const lookups = await client.measureLookups(config.READ_ITERS, config.WARMUP);

  if (typeof client.reconnect === "function") {
    await client.reconnect();
  }

  console.log(`[${name}] aggregations ...`);
  const aggregations = await client.measureAggregations(config.READ_ITERS, config.WARMUP);

  if (typeof client.reconnect === "function") {
    await client.reconnect();
  }

  console.log(`[${name}] mixed workload ...`);
  const mixed = await client.measureMixed(config.MIXED_CONCURRENCY, config.MIXED_SECONDS);

  const footprint = await client.footprint();
  await client.close();

  const caveats = [];
  if (name !== "cognodb") {
    caveats.push("Docker limits set near CognoDB free tier (0.5 CPU / 256MB where possible).");
  }
  if (name === "neo4j") {
    caveats.push("Neo4j needed 768MB docker mem for this dataset; others stayed at 256MB.");
  }
  if (name === "cognodb") {
    caveats.push("CognoDB is remote free tier — numbers include network latency.");
  }
  caveats.push("Warm-up used; cold start not measured separately.");

  return {
    platform: name,
    instance_specs: SPECS[name],
    dataset: {
      source: "SNAP wiki-Vote (https://snap.stanford.edu/data/wiki-Vote.html)",
      nodes: graph.nodeCount,
      relationships: graph.edgeCount,
    },
    load: loadStats,
    traversals,
    lookups,
    aggregations,
    mixed,
    footprint,
    caveats,
  };
}

function parseArgs(argv) {
  const out = {
    platforms: "neo4j,memgraph,falkordb,arangodb,cognodb",
    skipMissing: false,
  };
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === "--platforms" && argv[i + 1]) {
      out.platforms = argv[++i];
    } else if (argv[i] === "--skip-missing") {
      out.skipMissing = true;
    }
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv);
  const graph = await load(config.DATASET_PATH);
  console.log(`Dataset: ${graph.nodeCount} nodes, ${graph.edgeCount} relationships`);

  fs.mkdirSync("results", { recursive: true });
  const allResults = {
    generated_at: new Date().toISOString(),
    host: os.hostname(),
    runtime: `node ${process.version}`,
    platforms: {},
    errors: {},
  };

  const names = args.platforms
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  for (const name of names) {
    try {
      const result = await runPlatform(name, graph);
      const outPath = path.join("results", `${name}.json`);
      saveResult(outPath, result);
      allResults.platforms[name] = result;
      console.log(`[${name}] wrote ${outPath}`);
    } catch (e) {
      allResults.errors[name] = e.stack || String(e);
      console.error(`[${name}] FAILED: ${e.message || e}`);
      if (!args.skipMissing) throw e;
    }
  }

  const summaryPath = path.join("results", "summary.json");
  saveResult(summaryPath, allResults);
  console.log(`Summary: ${summaryPath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
