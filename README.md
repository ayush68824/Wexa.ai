# Graph DB benchmark (CognoDB + others)

Compares CognoDB Cloud free tier against four other graph DBs on the same dataset and queries.
Written in Node.js. Point is fair method + clear write-up, not crowning a winner.

## Platforms

| Platform | Setup | Resources |
| --- | --- | --- |
| CognoDB Cloud (`c0`) | managed `bolt+s://` | 0.5 vCPU burstable, 256 MB, 1 GB disk |
| Neo4j 5 Community | Docker | 0.5 CPU, **768 MB** (heap 384m) — see caveats |
| Memgraph 2.21 | Docker | 0.5 CPU, 256 MB |
| FalkorDB | Docker | 0.5 CPU, 256 MB |
| ArangoDB 3.12 | Docker | 0.5 CPU, 256 MB |

## Dataset

- SNAP [wiki-Vote](https://snap.stanford.edu/data/wiki-Vote.html)
- 7,115 nodes, **103,689** relationships
- Fits free tiers, still above the 100k-rel minimum

## What we measure

Warm-up 20 iters, then 100 timed reads. Report p50 and p95.

| Area | Metric |
| --- | --- |
| Load | nodes/s, rels/s, wall clock |
| Traversals | 1 / 2 / 3 hop latency |
| Lookups | point + filtered (on indexed `Person.id`) |
| Aggregations | count relationships |
| Mixed | read/write QPS at 1 / 10 / 40 clients (80/20, 30s) |
| Footprint | node/rel counts if the client can see them |

## Run

Needs Node 18+, Docker, and a CognoDB free instance.

```bash
npm install
copy .env.example .env
```

Put your CognoDB URI + password in `.env` (never commit that file).

```bash
npm run download
docker compose up -d
npm run bench -- --skip-missing
npm run table
```

Single platform:

```bash
node bench/run.js --platforms cognodb
node bench/run.js --platforms neo4j
```

## Results

From `results/*.json` (Node client, Windows host). CognoDB is remote free tier; the other four are Docker on localhost.

### Load

| Metric | cognodb | neo4j | memgraph | falkordb | arangodb |
| --- | --- | --- | --- | --- | --- |
| Wall clock (s) | 106.70 | 72.58 | 10.65 | 4.81 | 4.29 |
| Nodes/s | 66.7 | 98.0 | 667.9 | 1479.4 | 1659.1 |
| Rels/s | 971.8 | 1428.6 | 9734.0 | 21559.7 | 24179.1 |

### Traversals (ms)

| Metric | cognodb | neo4j | memgraph | falkordb | arangodb |
| --- | --- | --- | --- | --- | --- |
| 1-hop p50 | 1345.2 | 3.99 | 1.44 | 1.11 | 2.77 |
| 1-hop p95 | 1690.7 | 72.42 | 2.69 | 2.43 | 3.89 |
| 2-hop p50 | 1304.9 | 4.08 | 2.02 | 1.65 | 2.41 |
| 2-hop p95 | 1475.4 | 76.46 | 4.02 | 3.12 | 5.03 |
| 3-hop p50 | 1339.3 | 5.59 | 2.79 | 1.57 | 3.30 |
| 3-hop p95 | 1816.9 | 86.19 | 46.33 | 2.90 | 164.30 |

### Lookups & aggregations (ms)

| Metric | cognodb | neo4j | memgraph | falkordb | arangodb |
| --- | --- | --- | --- | --- | --- |
| Point p50 | 1308.8 | 4.13 | 1.90 | 0.88 | 1.92 |
| Point p95 | 1548.8 | 62.26 | 3.11 | 2.07 | 3.18 |
| Filtered p50 | 1324.8 | 4.58 | 2.20 | 0.92 | 1.94 |
| Filtered p95 | 1617.2 | 83.91 | 3.92 | 2.27 | 3.46 |
| Count rels p50 | 1330.1 | 81.52 | 66.81 | 120.21 | 2.07 |
| Count rels p95 | 1791.7 | 97.92 | 87.82 | 218.17 | 3.64 |

### Mixed QPS

| Clients | cognodb | neo4j | memgraph | falkordb | arangodb |
| --- | --- | --- | --- | --- | --- |
| 1 | 0.67 | 130.0 | 654.2 | 874.1 | 493.2 |
| 10 | 7.1 | 131.0 | 948.9 | 1127.7 | 783.4 |
| 40 | 28.8 | 214.6 | 1291.4 | 1215.3 | 760.7 |

## Method notes

- Same wiki-Vote graph everywhere
- Same logical queries (Cypher on Bolt/Falkor, AQL on Arango)
- Same laptop as client
- Index on `Person.id` before edges for Bolt engines
- Neo4j docker mem set to 768 MB because 256 MB OOMed on load; called out below

## Why these DBs

CognoDB is required. Neo4j is the usual Cypher baseline. Memgraph and FalkorDB are other Cypher-ish engines that run small. ArangoDB is a different query language on the same graph shape.

## What the numbers say

Local in-memory style stores (FalkorDB / Memgraph) win on hop/lookup latency and QPS. Arango is quick on full relationship count. Neo4j works but pays for JVM + tighter memory. CognoDB’s ~1.3s query times are mostly free-tier network + scheduling — don’t read that as “local Docker vs identical hardware.”

## Caveats

- Neo4j at 768 MB; everyone else at 256 MB
- CognoDB is over the internet; Docker is localhost
- Cypher vs AQL are equivalent in intent, not identical planners
- Mixed workload adds a few scratch nodes
- Passwords stay in `.env` only

## Layout

```
bench/          runners + adapters
scripts/        download + table helper
docker-compose.yml
package.json
.env.example
results/        measured JSON
data/           dataset (gitignored)
```

## Submit

1. Push to GitHub (public or share access)
2. Email `hr@wexa.ai` — subject: `CognoDB Assignment 1 – <Your Name>`
3. Don’t put secrets in the repo

CognoDB product issues: `cognodb@wexa.ai`
