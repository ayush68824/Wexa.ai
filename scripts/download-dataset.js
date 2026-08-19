"use strict";

const { download, load } = require("../bench/dataset");

(async () => {
  const path = await download();
  const g = await load(path);
  console.log(`OK ${path}`);
  console.log(`nodes=${g.nodeCount} relationships=${g.edgeCount}`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
