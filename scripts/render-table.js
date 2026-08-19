"use strict";

const fs = require("fs");
const path = require("path");

function loadSummary() {
  const summary = path.join("results", "summary.json");
  if (fs.existsSync(summary)) {
    return JSON.parse(fs.readFileSync(summary, "utf8"));
  }
  const platforms = {};
  for (const name of ["cognodb", "neo4j", "memgraph", "falkordb", "arangodb"]) {
    const p = path.join("results", `${name}.json`);
    if (fs.existsSync(p)) platforms[name] = JSON.parse(fs.readFileSync(p, "utf8"));
  }
  return { platforms };
}

function ms(block, key = "p50_ms") {
  if (!block) return "—";
  return String(block[key] ?? "—");
}

function main() {
  const data = loadSummary();
  const plats = data.platforms || {};
  const names = Object.keys(plats);
  if (!names.length) {
    console.log("No results yet. Run: npm run bench -- --skip-missing");
    process.exit(1);
  }

  const row = (label, getter) =>
    `| ${label} | ${names.map((n) => getter(plats[n])).join(" | ")} |`;

  const lines = [
    "## Results matrix",
    "",
    `| Metric | ${names.join(" | ")} |`,
    `| --- | ${names.map(() => "---").join(" | ")} |`,
    row("Load wall (s)", (p) => p.load.wall_clock_s),
    row("Nodes/s", (p) => p.load.nodes_per_s),
    row("Rels/s", (p) => p.load.rels_per_s),
    row("1-hop p50 (ms)", (p) => ms(p.traversals["1_hop"])),
    row("1-hop p95 (ms)", (p) => ms(p.traversals["1_hop"], "p95_ms")),
    row("2-hop p50 (ms)", (p) => ms(p.traversals["2_hop"])),
    row("2-hop p95 (ms)", (p) => ms(p.traversals["2_hop"], "p95_ms")),
    row("3-hop p50 (ms)", (p) => ms(p.traversals["3_hop"])),
    row("3-hop p95 (ms)", (p) => ms(p.traversals["3_hop"], "p95_ms")),
    row("Point lookup p50", (p) => ms(p.lookups.point_lookup)),
    row("Point lookup p95", (p) => ms(p.lookups.point_lookup, "p95_ms")),
    row("Filtered lookup p50", (p) => ms(p.lookups.indexed_filtered_lookup)),
    row("Filtered lookup p95", (p) => ms(p.lookups.indexed_filtered_lookup, "p95_ms")),
    row("Agg p50", (p) => ms(p.aggregations.count_relationships)),
    row("Agg p95", (p) => ms(p.aggregations.count_relationships, "p95_ms")),
  ];

  const concs = [
    ...new Set(Object.values(plats).flatMap((p) => (p.mixed || []).map((m) => m.concurrency))),
  ].sort((a, b) => a - b);

  for (const c of concs) {
    lines.push(
      row(`Mixed QPS @ ${c} clients`, (p) => {
        const m = (p.mixed || []).find((x) => x.concurrency === c);
        return m ? m.qps : "—";
      })
    );
  }

  console.log(lines.join("\n"));
}

main();
