const { test } = require("node:test");
const assert = require("node:assert/strict");
const axios = require("axios");
const github = require("../src/services/github.service");
const pgvector = require("../src/services/pgvector.service");
const Repository = require("../src/models/Repository.model");
const RagChunk = require("../src/models/RagChunk.model");
const Event = require("../src/models/Events.models");
const Commit = require("../src/models/Commit.model");
const Branch = require("../src/models/Branch.model");
const BranchCommit = require("../src/models/BranchCommit.model");

const repository = { _id: "repo", owner: { username: "owner" }, name: "demo", defaultBranch: "main" };

function setup(t, { postgres = false, files = 1, activity = false } = {}) {
  const previousKey = process.env.NVIDIA_API_KEY;
  process.env.NVIDIA_API_KEY = "offline-test";
  t.after(() => {
    if (previousKey === undefined) delete process.env.NVIDIA_API_KEY;
    else process.env.NVIDIA_API_KEY = previousKey;
  });

  const tree = Array.from({ length: files }, (_, i) => ({
    type: "blob", path: "src/file" + i + ".js", sha: "new-" + i, size: 100,
  }));
  t.mock.method(github, "getGithubRepositoryTree", async () => ({ sha: "new", tree }));
  t.mock.method(github, "getGithubFileContent", async ({ path }) => "export const path = '" + path + "';");
  // The service captures the two GitHub functions when it is loaded.
  delete require.cache[require.resolve("../src/services/rag.service")];
  const rag = require("../src/services/rag.service");

  for (const model of [Event, Commit, Branch, BranchCommit]) {
    t.mock.method(model, "find", () => ({
      sort() { return this; },
      limit() { return this; },
      populate() { return this; },
      lean: async () => model === Event && activity ? [{ eventType: "push", title: "Change" }] : [],
    }));
  }

  const existing = [{ path: "src/file0.js", fileSha: "old" }];
  t.mock.method(RagChunk, "find", () => ({
    select: () => ({ lean: async () => existing }),
  }));
  t.mock.method(pgvector, "getFileShasByRepo", async () => new Map([["src/file0.js", "old"]]));
  t.mock.method(pgvector, "isPgVectorEnabled", () => postgres);
  t.mock.method(pgvector, "getEmbeddingDim", () => 2);
  t.mock.method(pgvector, "countRagChunks", async () => files);
  t.mock.method(RagChunk, "countDocuments", async () => files);

  const writes = [];
  for (const [model, method] of [
    [RagChunk, "deleteMany"], [RagChunk, "insertMany"],
    [pgvector, "deleteRagChunks"], [pgvector, "upsertRagChunks"], [Repository, "updateOne"],
  ]) {
    t.mock.method(model, method, async (...args) => writes.push({ method, args }));
  }
  return { rag, writes };
}

for (const postgres of [false, true]) {
  const store = postgres ? "pgvector" : "MongoDB";

  test(store + " keeps the full index when a later embedding batch fails", async (t) => {
    const { rag, writes } = setup(t, { postgres, files: 17 });
    const batches = [];
    t.mock.method(axios, "post", async (_url, { input }) => {
      batches.push(input.length);
      if (batches.length === 2) throw new Error("provider timeout");
      return { data: { data: input.map((_, index) => ({ index, embedding: [1, 2] })) } };
    });

    await assert.rejects(rag.indexRepositoryForRag({ repository, forceFull: true }), {
      statusCode: 503, message: /embedding/i,
    });
    assert.deepEqual(batches, [16, 1]);
    assert.deepEqual(writes, []);
  });

  test(store + " leaves changed files and activity intact on an invalid retry", async (t) => {
    const { rag, writes } = setup(t, { postgres, activity: true });
    const post = t.mock.method(axios, "post", async (_url, body) => {
      if (body.input_type) throw Object.assign(new Error("unsupported"), { response: { status: 422 } });
      return { data: { data: body.input.map((_, index) => ({ index, embedding: [] })) } };
    });

    await assert.rejects(rag.indexRepositoryForRag({ repository, changedPaths: ["src/file0.js"] }), {
      statusCode: 503,
    });
    assert.equal(post.mock.callCount(), 2);
    assert.deepEqual(writes, []);
  });

  test(store + " keeps the last activity snapshot available during an embedding outage", async (t) => {
    const { rag, writes } = setup(t, { postgres, activity: true });
    t.mock.method(axios, "post", async () => { throw new Error("offline"); });
    const result = await rag.refreshActivityChunks(repository._id, true);
    assert.equal(result.skipped, true);
    assert.deepEqual(writes, []);
  });
}

test("rejects vectors that pgvector would silently store as NULL", async (t) => {
  const { rag, writes } = setup(t, { postgres: true });
  t.mock.method(axios, "post", async () => ({ data: { data: [{ index: 0, embedding: [1] }] } }));
  await assert.rejects(rag.indexRepositoryForRag({ repository }), { statusCode: 503 });
  assert.deepEqual(writes, []);
});

test("partial, duplicate, or invalid vectors never replace indexed files", async (t) => {
  const { rag, writes } = setup(t, { files: 2 });
  const first = { index: 0, embedding: [1, 0] };
  const responses = [
    [first],
    [first, first],
    [first, { index: 2, embedding: [0, 1] }],
    [first, { index: 1, embedding: [0, null] }],
    [first, { index: 1, embedding: [0] }],
  ];
  let data;
  t.mock.method(axios, "post", async () => ({ data: { data } }));
  for (data of responses) {
    await assert.rejects(rag.indexRepositoryForRag({ repository }), { statusCode: 503 });
    assert.deepEqual(writes, []);
  }
});

test("query embeddings still allow lexical fallback and unindexed responses", async (t) => {
  const { rag } = setup(t);
  const post = t.mock.method(axios, "post", async () => {
    throw new Error("timeout");
  });
  assert.equal(await rag.generateEmbeddings(["search"], "query"), null);
  post.mock.mockImplementation(async () => ({
    data: { data: [{ embedding: [1, 0] }, { embedding: [0, 1] }] },
  }));
  assert.deepEqual(await rag.generateEmbeddings(["one", "two"]), [[1, 0], [0, 1]]);
});

test("successful compatibility retry attaches shuffled embeddings to the right files", async (t) => {
  const { rag, writes } = setup(t, { files: 2 });
  t.mock.method(axios, "post", async (_url, body) => {
    if (body.input_type) throw Object.assign(new Error("unsupported"), { response: { status: 400 } });
    return { data: { data: [{ index: 1, embedding: [0, 1] }, { index: 0, embedding: [1, 0] }] } };
  });
  const result = await rag.indexRepositoryForRag({ repository, forceFull: true });
  assert.equal(result.usedEmbeddings, true);
  const chunks = writes.find(({ method }) => method === "insertMany").args[0];
  assert.deepEqual(chunks.map((item) => item.embedding), [[1, 0], [0, 1]]);
});

test("lexical-only indexing and deletion-only refreshes need no embedding request", async (t) => {
  const { rag, writes } = setup(t);
  const post = t.mock.method(axios, "post", async () => null);
  delete process.env.NVIDIA_API_KEY;
  const result = await rag.indexRepositoryForRag({ repository });
  assert.equal(result.usedEmbeddings, false);
  assert.ok(writes.some(({ method }) => method === "insertMany"));
  process.env.NVIDIA_API_KEY = "offline-test";
  writes.length = 0;
  await rag.refreshActivityChunks(repository._id, true);
  assert.deepEqual(writes.map(({ method }) => method), ["deleteMany"]);
  assert.equal(post.mock.callCount(), 0);
});
