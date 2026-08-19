"use strict";

const fs = require("fs");

function percentile(sorted, p) {
  if (!sorted.length) return NaN;
  if (sorted.length === 1) return sorted[0];
  const k = (sorted.length - 1) * (p / 100);
  const f = Math.floor(k);
  const c = Math.ceil(k);
  if (f === c) return sorted[k];
  return sorted[f] * (c - k) + sorted[c] * (k - f);
}

function latencyStats(valuesMs) {
  const s = [...valuesMs].sort((a, b) => a - b);
  const mean = s.length ? s.reduce((a, b) => a + b, 0) / s.length : NaN;
  return {
    samples: s.length,
    p50_ms: Number(percentile(s, 50).toFixed(3)),
    p95_ms: Number(percentile(s, 95).toFixed(3)),
    mean_ms: Number(mean.toFixed(3)),
    min_ms: s.length ? Number(s[0].toFixed(3)) : NaN,
    max_ms: s.length ? Number(s[s.length - 1].toFixed(3)) : NaN,
  };
}

async function timeMs(fn) {
  const t0 = process.hrtime.bigint();
  await fn();
  const ns = Number(process.hrtime.bigint() - t0);
  return ns / 1e6;
}

async function measureLatency(fn, iterations, warmup = 20) {
  for (let i = 0; i < warmup; i++) await fn();
  const samples = [];
  for (let i = 0; i < iterations; i++) samples.push(await timeMs(fn));
  return latencyStats(samples);
}

async function runMixed(readFn, writeFn, concurrency, durationS, readRatio = 0.8) {
  const stopAt = Date.now() + durationS * 1000;
  const t0 = Date.now();

  async function worker(wid) {
    let reads = 0;
    let writes = 0;
    let errors = 0;
    let i = 0;
    while (Date.now() < stopAt) {
      try {
        if ((i + wid) % 10 < Math.floor(readRatio * 10)) {
          await readFn();
          reads += 1;
        } else {
          await writeFn();
          writes += 1;
        }
      } catch {
        errors += 1;
      }
      i += 1;
    }
    return { reads, writes, errors };
  }

  const parts = await Promise.all(
    Array.from({ length: concurrency }, (_, w) => worker(w))
  );
  const elapsed = (Date.now() - t0) / 1000;
  let reads = 0;
  let writes = 0;
  let errors = 0;
  for (const p of parts) {
    reads += p.reads;
    writes += p.writes;
    errors += p.errors;
  }
  const total = reads + writes;
  return {
    concurrency,
    duration_s: Number(elapsed.toFixed(3)),
    reads,
    writes,
    errors,
    qps: elapsed ? Number((total / elapsed).toFixed(2)) : 0,
  };
}

function saveResult(path, result) {
  fs.writeFileSync(path, JSON.stringify(result, null, 2));
}

module.exports = { measureLatency, runMixed, saveResult, latencyStats };
