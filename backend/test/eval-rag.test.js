const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { resolve } = require("node:path");
const { evaluate } = require("../scripts/eval-rag");
const golden = require("./fixtures/rag-golden.json");

const chunks = (...paths) => paths.map((path) => ({ path }));

test("recall gives partial credit per query and MRR uses the first matching chunk", async () => {
  const queries = [
    { question: "two files", expectedPaths: ["a", "b"] },
    { question: "one file", expectedPaths: ["c"] },
    { question: "miss", expectedPaths: ["d"] },
  ];
  const ranked = {
    "two files": chunks("other", "a", "a"),
    "one file": chunks("c", "c"),
    miss: [],
  };
  const report = await evaluate(queries, (question) => ranked[question]);
  assert.equal(report.recall, (0.5 + 1 + 0) / 3);
  assert.equal(report.mrr, (1 / 2 + 1 + 0) / 3);
  assert.deepEqual(report.results[0].missing, ["b"]);
  assert.deepEqual(report.results.map((result) => result.firstRank), [2, 1, 0]);
});

test("the eighth chunk counts and repeated paths cannot promote the ninth", async () => {
  const report = await evaluate(
    [{ question: "cutoff", expectedPaths: ["eighth", "ninth"] }],
    () => chunks(...Array(7).fill("other"), "eighth", "ninth")
  );
  assert.equal(report.recall, 0.5);
  assert.equal(report.mrr, 1 / 8);
  assert.deepEqual(report.results[0].missing, ["ninth"]);
});

test("an unrelated retrieval is a false positive and cannot inflate either ranking metric", async () => {
  const queries = [
    { question: "in scope", expectedPaths: ["a"] },
    { question: "no result", expectedPaths: [] },
    { question: "spurious result", expectedPaths: [] },
  ];
  const retrieve = (question) => (question === "no result" ? [] : chunks("irrelevant", "a"));
  const report = await evaluate(queries, retrieve);
  assert.equal(report.recall, 1);
  assert.equal(report.mrr, 0.5);
  assert.equal(report.positives, 1);
  assert.equal(report.negatives, 2);
  assert.equal(report.rejected, 1);

  const negatives = await evaluate(queries.slice(1), retrieve);
  assert.equal(negatives.recall, null);
  assert.equal(negatives.mrr, null);
  await assert.rejects(evaluate([{ question: "missing labels" }], retrieve), /expectedPaths/);
});

test("the golden benchmark runs offline and reports every query", () => {
  const script = resolve(__dirname, "../scripts/eval-rag.js");
  const output = execFileSync(process.execPath, [script], {
    encoding: "utf8",
    env: { ...process.env, NVIDIA_API_KEY: "", NVIDIA_RERANK_URL: "" },
  });
  for (const { question } of golden) {
    assert.ok(output.includes(question), question);
  }
  assert.match(output, /Recall@8: \d\.\d{4}/);
  assert.match(output, /MRR: \d\.\d{4}/);
  const negatives = golden.filter(({ expectedPaths }) => !expectedPaths.length);
  assert.ok(negatives.length > 0);
  assert.ok(output.includes(`/${negatives.length}\n`));
});
