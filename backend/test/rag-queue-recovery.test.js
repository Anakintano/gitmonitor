const test = require("node:test");
const assert = require("node:assert/strict");
const Repository = require("../src/models/Repository.model");
const { recoverStaleRagJobsOnStartup } = require("../src/services/rag-queue.service");

test("startup recovery marks queued and indexing RAG jobs as failed", async (t) => {
  let capturedFilter;
  let capturedUpdate;
  t.mock.method(Repository, "updateMany", async (filter, update) => {
    capturedFilter = filter;
    capturedUpdate = update;
    return { acknowledged: true, matchedCount: 3, modifiedCount: 3 };
  });

  const result = await recoverStaleRagJobsOnStartup();

  assert.deepEqual(capturedFilter, {
    ragSyncStatus: { $in: ["queued", "indexing"] },
  });
  assert.equal(capturedUpdate.$set.ragSyncStatus, "failed");
  assert.match(capturedUpdate.$set.ragSyncError, /interrupted.*server restart/i);
  assert.equal(result.recovered, 3);
});

test("startup recovery reports zero when no stale RAG jobs were modified", async (t) => {
  t.mock.method(Repository, "updateMany", async () => ({
    acknowledged: true,
    matchedCount: 0,
    modifiedCount: 0,
  }));

  assert.deepEqual(await recoverStaleRagJobsOnStartup(), { recovered: 0 });
});
