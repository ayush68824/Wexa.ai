"use strict";

const fs = require("fs");
const path = require("path");
const https = require("https");
const zlib = require("zlib");
const { pipeline } = require("stream/promises");

const DATASET_URL = "https://snap.stanford.edu/data/wiki-Vote.txt.gz";
const DATASET_GZ = path.join("data", "wiki-Vote.txt.gz");
const DATASET_TXT = path.join("data", "wiki-Vote.txt");

function downloadFile(url, dest) {
  return new Promise((resolve, reject) => {
    const file = fs.createWriteStream(dest);
    https
      .get(url, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          file.close();
          fs.unlinkSync(dest);
          downloadFile(res.headers.location, dest).then(resolve, reject);
          return;
        }
        if (res.statusCode !== 200) {
          reject(new Error(`Download failed: HTTP ${res.statusCode}`));
          return;
        }
        res.pipe(file);
        file.on("finish", () => file.close(() => resolve(dest)));
      })
      .on("error", reject);
  });
}

async function download() {
  fs.mkdirSync("data", { recursive: true });
  if (fs.existsSync(DATASET_TXT)) return DATASET_TXT;
  if (!fs.existsSync(DATASET_GZ)) {
    console.log(`Downloading ${DATASET_URL} ...`);
    await downloadFile(DATASET_URL, DATASET_GZ);
  }
  await pipeline(
    fs.createReadStream(DATASET_GZ),
    zlib.createGunzip(),
    fs.createWriteStream(DATASET_TXT)
  );
  return DATASET_TXT;
}

async function load(filePath = DATASET_TXT) {
  if (!fs.existsSync(filePath)) {
    await download();
  }
  const text = fs.readFileSync(filePath, "utf8");
  const nodeSet = new Set();
  const edges = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line || line.startsWith("#")) continue;
    const parts = line.trim().split(/\s+/);
    if (parts.length < 2) continue;
    const u = Number(parts[0]);
    const v = Number(parts[1]);
    nodeSet.add(u);
    nodeSet.add(v);
    edges.push([u, v]);
  }
  const nodes = [...nodeSet].sort((a, b) => a - b);
  return {
    nodes,
    edges,
    nodeCount: nodes.length,
    edgeCount: edges.length,
  };
}

module.exports = { download, load, DATASET_TXT };
