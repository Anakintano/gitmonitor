const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");

const TOP_K = 8;

// A fixed corpus, independent of the questions. Keep distractors in the pool and
// exclude the benchmark itself so labels cannot appear in the retrieved text.
const files = [
  "README.md",
  "docs/API_DOCUMENTATION.md",
  "backend/src/app.js",
  "backend/src/controllers/auth.controller.js",
  "backend/src/controllers/events.controller.js",
  "backend/src/controllers/repositories.controller.js",
  "backend/src/controllers/webhook.controller.js",
  "backend/src/handlers/push.Handler.js",
  "backend/src/middleware/auth.middleware.js",
  "backend/src/middleware/rateLimit.middleware.js",
  "backend/src/models/Branch.model.js",
  "backend/src/models/BranchCommit.model.js",
  "backend/src/models/Commit.model.js",
  "backend/src/models/Repository.model.js",
  "backend/src/models/User.model.js",
  "backend/src/routes/auth.routes.js",
  "backend/src/routes/repositories.routes.js",
  "backend/src/routes/webhook.routes.js",
  "backend/src/services/branchAnalytics.service.js",
  "backend/src/services/eventdispatcher.service.js",
  "backend/src/services/github.service.js",
  "backend/src/services/rag.service.js",
  "backend/src/services/webhookIdentity.service.js",
  "backend/src/services/webhookRecovery.service.js",
];

async function evaluate(queries, retrieve) {
  let recall = 0;
  let reciprocalRank = 0;
  let positives = 0;
  let rejected = 0;
  const results = [];

  for (const { category, question, expectedPaths } of queries) {
    if (!question?.trim() || !Array.isArray(expectedPaths)) {
      throw new Error("Each evaluation query needs a question and expectedPaths array");
    }
    const expected = new Set(expectedPaths);
    const paths = (await retrieve(question)).slice(0, TOP_K).map((chunk) => chunk.path);
    const firstRank = paths.findIndex((path) => expected.has(path)) + 1;
    const missing = [...expected].filter((path) => !paths.includes(path));
    if (expected.size) {
      positives += 1;
      recall += (expected.size - missing.length) / expected.size;
      if (firstRank) reciprocalRank += 1 / firstRank;
    } else if (!paths.length) {
      rejected += 1;
    }
    results.push({ category, question, paths, firstRank, missing });
  }

  return {
    positives,
    negatives: queries.length - positives,
    rejected,
    recall: positives ? recall / positives : null,
    mrr: positives ? reciprocalRank / positives : null,
    results,
  };
}

async function main() {
  // The production reranker checks these at call time. Disable its remote
  // branch in this CLI process even when running from a configured shell.
  delete process.env.NVIDIA_API_KEY;
  delete process.env.NVIDIA_RERANK_URL;
  const { chunkText, rankChunksForQuestion, rerankChunks } = require("../src/services/rag.service");
  const { getQueryTokens } = require("../src/services/repository-context.service");
  const queries = require("../test/fixtures/rag-golden.json");

  const corpus = files.flatMap((path) => {
    const content = readFileSync(resolve(__dirname, "../..", path), "utf8");
    return chunkText(content, { path, maxChunks: path.endsWith(".md") ? 200 : 16 });
  });
  const indexedPaths = new Set(corpus.map((chunk) => chunk.path));
  for (const { expectedPaths } of queries) {
    for (const path of expectedPaths) {
      if (!indexedPaths.has(path)) throw new Error(`Expected path is missing from the corpus: ${path}`);
    }
  }

  const report = await evaluate(queries, async (question) => {
    const candidates = rankChunksForQuestion({
      chunks: corpus,
      queryTokens: getQueryTokens(question),
      queryEmbedding: null,
      topK: 24,
    });
    const { chunks } = await rerankChunks({ question, candidates, topK: TOP_K });
    return chunks;
  });

  console.log(`Offline retrieval: ${indexedPaths.size} files, ${corpus.length} chunks`);
  for (const { category, question, paths, firstRank, missing } of report.results) {
    const rank = firstRank ? `rank ${firstRank}` : "miss";
    const outcome = firstRank || missing.length ? rank : paths.length ? "false positive" : "rejected";
    console.log(`[${category}] ${outcome} | ${question}`);
    if (missing.length) console.log(`  Missing: ${missing.join(", ")}`);
    if (!firstRank && paths.length) console.log(`  Top result: ${paths[0]}`);
  }
  console.log(`Recall@${TOP_K}: ${report.recall?.toFixed(4) ?? "n/a"} (${report.positives} positive queries)`);
  console.log(`MRR: ${report.mrr?.toFixed(4) ?? "n/a"}`);
  console.log(`Out-of-scope queries rejected: ${report.rejected}/${report.negatives}`);
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { evaluate };
