"use strict";

require("dotenv").config();
const path = require("path");

function bolt(uri, user, password) {
  return { uri, user, password };
}

function cognodb() {
  const uri = process.env.COGNODB_URI;
  const password = process.env.COGNODB_PASSWORD;
  if (!uri || !password) {
    throw new Error("Set COGNODB_URI and COGNODB_PASSWORD in .env");
  }
  return bolt(uri, process.env.COGNODB_USER || "cognodb", password);
}

function neo4j() {
  return bolt(
    process.env.NEO4J_URI || "bolt://localhost:7687",
    process.env.NEO4J_USER || "neo4j",
    process.env.NEO4J_PASSWORD || "benchmarkpass"
  );
}

function memgraph() {
  return bolt(
    process.env.MEMGRAPH_URI || "bolt://localhost:7688",
    process.env.MEMGRAPH_USER || "",
    process.env.MEMGRAPH_PASSWORD || ""
  );
}

function falkordbHostPort() {
  return {
    host: process.env.FALKORDB_HOST || "localhost",
    port: Number(process.env.FALKORDB_PORT || 6379),
  };
}

function arango() {
  return {
    url: process.env.ARANGO_URL || "http://localhost:8529",
    username: process.env.ARANGO_USER || "root",
    password: process.env.ARANGO_PASSWORD || "benchmarkpass",
    dbName: process.env.ARANGO_DB || "benchmark",
  };
}

module.exports = {
  cognodb,
  neo4j,
  memgraph,
  falkordbHostPort,
  arango,
  WARMUP: 20,
  READ_ITERS: 100,
  MIXED_SECONDS: 30,
  MIXED_CONCURRENCY: [1, 10, 40],
  DATASET_PATH: path.join("data", "wiki-Vote.txt"),
};
