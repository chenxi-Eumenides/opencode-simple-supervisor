import { test } from "node:test";
import assert from "node:assert/strict";
import { createStore, POLICY_STORAGE_KEY, WATCH_STORAGE_KEY } from "../../src/store.js";

function createFakeStorage(initial = {}, { setDelayMs = 0, failSet = false } = {}) {
  const map = new Map(Object.entries(initial));
  let failing = failSet;
  return {
    map,
    setFail(value) {
      failing = value;
    },
    async get(key) {
      return map.has(key) ? structuredClone(map.get(key)) : undefined;
    },
    async set(key, value) {
      if (failing) throw new Error("storage set failed");
      if (setDelayMs > 0) await new Promise((r) => setTimeout(r, setDelayMs));
      map.set(key, structuredClone(value));
    },
    async remove(key) {
      map.delete(key);
    },
    async scan() {
      return { entries: [] };
    },
  };
}

function fakeCtx(storage) {
  return { storage, location: { directory: "/tmp/demo" } };
}

test("store 加载空 storage 并支持 policy 增删查持久化", async () => {
  const storage = createFakeStorage();
  const store = createStore(fakeCtx(storage));
  await store.load();
  assert.deepEqual(store.listPolicies("ses_a"), []);

  await store.setPolicy("ses_a", "Oracle", { providerID: "p", id: "m", variant: "high" }, "ses_sup");
  assert.deepEqual(store.getPolicy("ses_a", "oracle"), {
    providerID: "p",
    id: "m",
    variant: "high",
    set_by: "ses_sup",
    updated_at: store.getPolicy("ses_a", "oracle").updated_at,
  });
  assert.equal(store.listPolicies("ses_a").length, 1);
  assert.equal(store.listPolicies("ses_b").length, 0);

  // 重新加载验证持久化
  const store2 = createStore(fakeCtx(storage));
  await store2.load();
  assert.equal(store2.listPolicies("ses_a").length, 1);
  assert.equal(store2.getPolicy("ses_a", "oracle").providerID, "p");

  // 删除
  assert.equal(await store2.deletePolicy("ses_a", "ORACLE"), true);
  assert.equal(await store2.deletePolicy("ses_a", "oracle"), false);
  const store3 = createStore(fakeCtx(storage));
  await store3.load();
  assert.equal(store3.listPolicies("ses_a").length, 0);
  assert.equal(storage.map.has(POLICY_STORAGE_KEY), true);
});

test("store 并发写入串行化，不丢失更新", async () => {
  const storage = createFakeStorage({}, { setDelayMs: 5 });
  const store = createStore(fakeCtx(storage));
  await store.load();

  await Promise.all(
    Array.from({ length: 10 }, (_, i) =>
      store.setPolicy(`ses_${i}`, "oracle", { providerID: "p", id: `m${i}` }, "ses_sup"),
    ),
  );

  const reloaded = createStore(fakeCtx(storage));
  await reloaded.load();
  const snapshot = reloaded.getStateSnapshot();
  assert.equal(snapshot.policies.length, 10);
});

test("store 写入失败时抛错且不污染内存", async () => {
  const storage = createFakeStorage();
  const store = createStore(fakeCtx(storage));
  await store.load();
  await store.setPolicy("ses_a", "oracle", { providerID: "p", id: "m" }, "ses_sup");

  storage.setFail(true);
  await assert.rejects(
    store.setPolicy("ses_a", "explorer", { providerID: "p", id: "m2" }, "ses_sup"),
    /storage set failed/,
  );
  assert.equal(store.getPolicy("ses_a", "explorer"), null);
  assert.ok(store.getPolicy("ses_a", "oracle"));

  storage.setFail(false);
  await store.setPolicy("ses_a", "explorer", { providerID: "p", id: "m2" }, "ses_sup");
  assert.ok(store.getPolicy("ses_a", "explorer"));
});

test("store 坏数据容错：格式无效时记录错误并使用空状态", async () => {
  const storage = createFakeStorage({
    [POLICY_STORAGE_KEY]: { entries: "bad" },
    [WATCH_STORAGE_KEY]: "not-an-object",
  });
  const originalError = console.error;
  const calls = [];
  console.error = (...args) => calls.push(args);
  try {
    const store = createStore(fakeCtx(storage));
    await store.load();
    assert.deepEqual(store.listPolicies("ses_a"), []);
    assert.deepEqual(store.listWatches(), []);
  } finally {
    console.error = originalError;
  }
  assert.ok(calls.length >= 2);
});

test("watch 规则按 supervisor 隔离，更新合并字段，关闭只删自己的", async () => {
  const storage = createFakeStorage();
  const store = createStore(fakeCtx(storage));
  await store.load();

  const updated = await store.setWatchRules("sup1", ["t1", "t2"], {
    events: ["settled", "failed"],
    interval_minutes: 5,
  });
  assert.equal(updated.length, 2);
  assert.deepEqual(updated[0].events, ["settled", "failed"]);
  assert.equal(updated[0].interval_minutes, 5);

  // 只更新 interval：events 保留
  await store.setWatchRules("sup1", ["t1"], { interval_minutes: 10 });
  assert.deepEqual(store.getWatch("sup1", "t1").events, ["settled", "failed"]);
  assert.equal(store.getWatch("sup1", "t1").interval_minutes, 10);

  // 另一个 supervisor 对同一目标的规则独立存在
  await store.setWatchRules("sup2", ["t1"], { events: ["permission-waiting"] });
  assert.equal(store.listWatchesForTarget("t1").length, 2);
  assert.equal(store.listWatchesForSupervisor("sup1").length, 2);
  assert.equal(store.listWatchesForSupervisor("sup2").length, 1);

  // sup1 关闭 t1，只删 sup1 的规则
  const removed = await store.removeWatchRules("sup1", ["t1"]);
  assert.equal(removed.length, 1);
  assert.equal(store.getWatch("sup1", "t1"), null);
  assert.equal(store.getWatch("sup1", "t2").interval_minutes, 5);
  assert.ok(store.getWatch("sup2", "t1"));

  // 重载持久化
  const reloaded = createStore(fakeCtx(storage));
  await reloaded.load();
  assert.equal(reloaded.listWatches().length, 2);
});

test("watch 规则保留 supervisor_directory：保存、读取、更新与重载", async () => {
  const storage = createFakeStorage();
  const store = createStore(fakeCtx(storage));
  await store.load();

  const updated = await store.setWatchRules("sup1", ["t1"], {
    events: ["settled"],
    interval_minutes: 5,
    supervisor_directory: "/tmp/project-a/",
  });
  assert.equal(updated[0].supervisor_directory, "/tmp/project-a/");
  assert.equal(store.getWatch("sup1", "t1").supervisor_directory, "/tmp/project-a/");
  assert.equal(store.listWatchesForTarget("t1")[0].supervisor_directory, "/tmp/project-a/");

  // 更新规则但未提供 supervisor_directory：保留旧值
  await store.setWatchRules("sup1", ["t1"], { interval_minutes: 10 });
  assert.equal(store.getWatch("sup1", "t1").supervisor_directory, "/tmp/project-a/");
  assert.equal(store.getWatch("sup1", "t1").interval_minutes, 10);

  // 重载后仍保留
  const reloaded = createStore(fakeCtx(storage));
  await reloaded.load();
  assert.equal(reloaded.getWatch("sup1", "t1").supervisor_directory, "/tmp/project-a/");

  // 未提供时归一化为 null
  await store.setWatchRules("sup1", ["t2"], { events: ["failed"] });
  assert.equal(store.getWatch("sup1", "t2").supervisor_directory, null);
});

test("watch 规则不会为 supervisor 自身建立", async () => {
  const storage = createFakeStorage();
  const store = createStore(fakeCtx(storage));
  await store.load();
  const updated = await store.setWatchRules("sup1", ["sup1", "t1"], { events: ["settled"] });
  assert.equal(updated.length, 1);
  assert.equal(updated[0].target_session_id, "t1");
  assert.equal(store.getWatch("sup1", "sup1"), null);
});
