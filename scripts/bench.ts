import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { generateNKeysBetween } from "fractional-indexing";
import { LoroDoc } from "loro-crdt";
import { OutlineSearch } from "../src/search/search";
import { OutlineStore } from "../src/store/outlineStore";

const GATE = { loadMs: 1500, flattenMs: 300, rssMB: 500, collapseMs: 5, searchMs: 100 };
const FIXTURES = ["narrow", "wide"] as const;
type Fixture = (typeof FIXTURES)[number];
const NODE_COUNT = (() => {
  const arg = process.argv.find((a) => a.startsWith("--nodes="));
  const parsed = arg ? Number(arg.slice("--nodes=".length)) : 100_000;
  return Number.isInteger(parsed) && parsed >= 1000 ? parsed : 100_000;
})();
const NODE_ARG = `--nodes=${NODE_COUNT}`;

interface GenResult {
  fixture: Fixture;
  buildMs: number;
  snapshotBytes: number;
  buildRssMB: number;
  nodes: number;
}

interface MeasureResult extends GenResult {
  loadMs: number;
  flattenMs: number;
  rows: number;
  collapseAvgMs: number;
  searchWarmMs: number;
  searchMs: number;
  searchHits: number;
  editTextAvgMs: number;
  addNodeAvgMs: number;
  moveAvgMs: number;
  saveMs: number;
  savedBytes: number;
  rssMB: number;
}

function nodeText(i: number): string {
  return `node text number ${i} lorem ipsum dolor sit amet`;
}

/** 100k nodes: 10 roots, every parent gets 3-4 children (depth ~11). */
function buildNarrow(): LoroDoc {
  const doc = new LoroDoc();
  doc.setPeerId(1n);
  doc.getMap("meta").set("title", "narrow");
  const nodes = doc.getMap("nodes");
  const texts = doc.getMap("text");
  const total = NODE_COUNT;
  const roots = 10;
  for (let i = 0; i < total; i++) {
    const id = "n" + i.toString(36);
    let parentId: string | null = null;
    let rank: string;
    if (i < roots) {
      rank = "a" + i.toString(36);
    } else {
      const p = Math.floor((i - roots) / 3);
      parentId = "n" + p.toString(36);
      rank = "a" + (i % 3);
    }
    nodes.set(id, { parentId, rank, collapsed: false, deleted: false });
    texts.ensureMergeableText(id).insert(0, nodeText(i));
    if ((i + 1) % 5000 === 0) doc.commit();
  }
  doc.commit();
  return doc;
}

/** 100k nodes: 10k top-level roots, each with 9 children. */
function buildWide(): LoroDoc {
  const doc = new LoroDoc();
  doc.setPeerId(1n);
  doc.getMap("meta").set("title", "wide");
  const nodes = doc.getMap("nodes");
  const texts = doc.getMap("text");
  const roots = NODE_COUNT / 10;
  const rootRanks = generateNKeysBetween(null, null, roots);
  let i = 0;
  for (let r = 0; r < roots; r++) {
    const rootId = "w" + r.toString(36);
    nodes.set(rootId, { parentId: null, rank: rootRanks[r], collapsed: false, deleted: false });
    texts.ensureMergeableText(rootId).insert(0, nodeText(i++));
    for (let k = 0; k < 9; k++) {
      const id = rootId + "_" + k;
      nodes.set(id, { parentId: rootId, rank: "a" + k, collapsed: false, deleted: false });
      texts.ensureMergeableText(id).insert(0, nodeText(i++));
    }
    if ((r + 1) % 500 === 0) doc.commit();
  }
  doc.commit();
  return doc;
}

function rssMB(): number {
  return Math.round((process.memoryUsage().rss / 1048576) * 10) / 10;
}

function round(n: number): number {
  return Math.round(n * 10) / 10;
}

function runGen(fixture: Fixture, file: string): GenResult {
  const start = performance.now();
  const doc = fixture === "narrow" ? buildNarrow() : buildWide();
  const buildMs = performance.now() - start;
  const snapshot = doc.export({ mode: "snapshot" });
  fs.writeFileSync(file, snapshot);
  return {
    fixture,
    buildMs: round(buildMs),
    snapshotBytes: snapshot.length,
    buildRssMB: rssMB(),
    nodes: NODE_COUNT,
  };
}

function findParentWithChildren(store: OutlineStore, minChildren: number): string | null {
  for (const row of store.rows()) {
    if (store.state.liveChildren(row.id).length >= minChildren) return row.id;
  }
  return null;
}

function runMeasure(fixture: Fixture, file: string): MeasureResult {
  const snapshot = fs.readFileSync(file);
  const size = fs.statSync(file).size;

  const tLoad = performance.now();
  const store = OutlineStore.load(new Uint8Array(snapshot));
  const loadMs = performance.now() - tLoad;

  const tFlatten = performance.now();
  const rows = store.rows();
  const flattenMs = performance.now() - tFlatten;

  // Collapse/expand the top-level node with the largest visible subtree.
  let targetIdx = 0;
  let bestSize = 0;
  for (let i = 0; i < rows.length; i++) {
    if (rows[i].depth !== 0) continue;
    let j = i + 1;
    while (j < rows.length && rows[j].depth > 0) j++;
    if (j - i > bestSize) {
      bestSize = j - i;
      targetIdx = i;
    }
  }
  const targetId = rows[targetIdx]!.id;
  const rowsCount = rows.length;
  // First commit after load carries Loro warm-up cost; keep it out of the steady-state number.
  store.toggleCollapse(targetId);
  store.toggleCollapse(targetId);
  // Search warms on outline open in the app, before the timed collapse/edit loops.
  const search = new OutlineSearch(store);
  const tWarm = performance.now();
  search.warmSync();
  const searchWarmMs = performance.now() - tWarm;
  const queries = [
    `node text number ${NODE_COUNT - 1}`,
    "node text number 12345",
    "lorem ipsum dolor",
    "no-such-string-anywhere",
  ];
  const tSearch = performance.now();
  let searchHits = 0;
  for (const q of queries) searchHits += search.search(q).length;
  const searchMs = (performance.now() - tSearch) / queries.length;
  search.dispose();

  const tCollapse = performance.now();
  for (let i = 0; i < 20; i++) {
    store.toggleCollapse(targetId);
    if (store.rows().length === 0) throw new Error("rows vanished");
  }
  const collapseAvgMs = (performance.now() - tCollapse) / 20;
  if (store.rows().length !== rowsCount) {
    throw new Error(`row cache mismatch after collapse: ${store.rows().length} vs ${rowsCount}`);
  }

  const midId = rows[Math.floor(rows.length / 2)]!.id;
  const tEdit = performance.now();
  for (let i = 0; i < 100; i++) store.editText(midId, 5, 0, "x");
  const editTextAvgMs = (performance.now() - tEdit) / 100;

  const tAdd = performance.now();
  for (let i = 0; i < 100; i++) store.insertNode({ parentId: null, text: "bench node" });
  const addNodeAvgMs = (performance.now() - tAdd) / 100;

  const parentId = findParentWithChildren(store, 2);
  let moveAvgMs = 0;
  if (parentId !== null) {
    const kid = store.state.liveChildren(parentId)[1]!;
    const tMove = performance.now();
    for (let i = 0; i < 100; i++) {
      if (i % 2 === 0) store.moveUp(kid);
      else store.moveDown(kid);
    }
    moveAvgMs = (performance.now() - tMove) / 100;
  }

  const tSave = performance.now();
  const saved = store.save();
  const saveMs = performance.now() - tSave;

  return {
    fixture,
    buildMs: 0,
    snapshotBytes: size,
    buildRssMB: 0,
    nodes: NODE_COUNT,
    loadMs: round(loadMs),
    flattenMs: round(flattenMs),
    rows: rowsCount,
    collapseAvgMs: round(collapseAvgMs),
    searchWarmMs: round(searchWarmMs),
    searchMs: round(searchMs),
    searchHits,
    editTextAvgMs: round(editTextAvgMs),
    addNodeAvgMs: round(addNodeAvgMs),
    moveAvgMs: round(moveAvgMs),
    saveMs: round(saveMs),
    savedBytes: saved.length,
    rssMB: rssMB(),
  };
}

function child(args: string[]): string {
  const result = spawnSync(
    process.execPath,
    ["--expose-gc", "--import", "tsx", fileURLToPath(import.meta.url), ...args],
    { encoding: "utf8", cwd: path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..") },
  );
  if (result.status !== 0) {
    throw new Error(`bench child ${args.join(" ")} failed:\n${result.stderr || result.stdout}`);
  }
  const lines = (result.stdout || "").trim().split("\n");
  return lines[lines.length - 1]!;
}

function main(): void {
  const [mode, fixtureArg, fileArg] = process.argv.slice(2);
  if (mode === "gen") {
    console.log(JSON.stringify(runGen(fixtureArg as Fixture, fileArg)));
    return;
  }
  if (mode === "measure") {
    console.log(JSON.stringify(runMeasure(fixtureArg as Fixture, fileArg)));
    return;
  }

  const results: MeasureResult[] = [];
  const buildInfo: GenResult[] = [];
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "au-outline-bench-"));
  try {
    for (const fixture of FIXTURES) {
      const file = path.join(tmpDir, `${fixture}.snap`);
      const gen = JSON.parse(child(["gen", fixture, file, NODE_ARG])) as GenResult;
      const m = JSON.parse(child(["measure", fixture, file, NODE_ARG])) as MeasureResult;
      buildInfo.push(gen);
      results.push(m);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  console.log(`\nFixture gen (${NODE_COUNT} nodes, fresh process each):`);
  for (const g of buildInfo) {
    console.log(
      `  ${g.fixture.padEnd(6)} build ${g.buildMs} ms, snapshot ${(g.snapshotBytes / 1048576).toFixed(2)} MiB, build rss ${g.buildRssMB} MB`,
    );
  }

  console.log("\nMeasure (fresh process per fixture, after load+flatten+edits+save):");
  const header = [
    "fixture",
    "load",
    "flatten",
    "rows",
    "collapse",
    "search",
    "warm",
    "edit/op",
    "add/op",
    "move/op",
    "save",
    "rss",
  ];
  console.log("  " + header.map((h, i) => h.padEnd(i === 0 ? 8 : 10)).join(""));
  for (const r of results) {
    console.log(
      "  " +
        [
          r.fixture,
          `${r.loadMs}ms`,
          `${r.flattenMs}ms`,
          `${r.rows}`,
          `${r.collapseAvgMs}ms`,
          `${r.searchMs}ms`,
          `${r.searchWarmMs}ms`,
          `${r.editTextAvgMs}ms`,
          `${r.addNodeAvgMs}ms`,
          `${r.moveAvgMs}ms`,
          `${r.saveMs}ms`,
          `${r.rssMB}MB`,
        ]
          .map((v, i) => v.padEnd(i === 0 ? 8 : 10))
          .join(""),
    );
  }

  let failed = false;
  for (const r of results) {
    const fails: string[] = [];
    if (r.loadMs > GATE.loadMs) fails.push(`load ${r.loadMs}ms > ${GATE.loadMs}ms`);
    if (r.flattenMs > GATE.flattenMs) fails.push(`flatten ${r.flattenMs}ms > ${GATE.flattenMs}ms`);
    if (r.collapseAvgMs > GATE.collapseMs) fails.push(`collapse ${r.collapseAvgMs}ms > ${GATE.collapseMs}ms`);
    if (r.searchMs > GATE.searchMs) fails.push(`search ${r.searchMs}ms > ${GATE.searchMs}ms`);
    if (r.rssMB > GATE.rssMB) fails.push(`rss ${r.rssMB}MB > ${GATE.rssMB}MB`);
    if (fails.length > 0) {
      failed = true;
      console.log(`\nFAIL ${r.fixture}: ${fails.join("; ")}`);
    } else {
      console.log(
        `\nPASS ${r.fixture}: load ≤ ${GATE.loadMs}ms, flatten ≤ ${GATE.flattenMs}ms, collapse ≤ ${GATE.collapseMs}ms, search ≤ ${GATE.searchMs}ms, rss ≤ ${GATE.rssMB}MB`,
      );
    }
  }
  if (failed) process.exitCode = 1;
}

main();
