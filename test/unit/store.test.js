import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createStore,
  normalizeLocationDirectory,
  getLocationKey,
  getScopedStorageKey,
} from "../../src/store.js";

const POLICY_BASE = "policies";
const WATCH_BASE = "watches";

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
  assert.equal(storage.map.has(getScopedStorageKey(POLICY_BASE, "/tmp/demo")), true);
  // 不再读写旧全局 key
  assert.equal(storage.map.has(POLICY_BASE), false);
  assert.deepEqual(store3.storageKeys(), {
    policies: getScopedStorageKey(POLICY_BASE, "/tmp/demo"),
    watches: getScopedStorageKey(WATCH_BASE, "/tmp/demo"),
  });
});

test("location key 规范化：normalizeLocationDirectory / getLocationKey / getScopedStorageKey", () => {
  assert.equal(normalizeLocationDirectory("/tmp/demo/"), "/tmp/demo");
  assert.equal(normalizeLocationDirectory("  "), null);
  assert.equal(normalizeLocationDirectory(null), null);
  assert.equal(getLocationKey("/tmp/demo/"), getLocationKey("/tmp/demo"));
  assert.notEqual(getLocationKey("/tmp/demo"), getLocationKey("/tmp/other"));
  assert.equal(getLocationKey(null), "default");
  assert.equal(getScopedStorageKey("watches", "/tmp/demo"), `watches:${getLocationKey("/tmp/demo")}`);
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

test("store 坏数据容错：只接受 {version?,entries} 结构，无效结构记录错误并使用空状态", async () => {
  const policyKey = getScopedStorageKey(POLICY_BASE, "/tmp/demo");
  const watchKey = getScopedStorageKey(WATCH_BASE, "/tmp/demo");
  const storage = createFakeStorage({
    [policyKey]: { entries: "bad" },
    [watchKey]: "not-an-object",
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

  // 不再兼容直接 {key: value} 结构：视为无效并忽略
  const directStorage = createFakeStorage({
    [policyKey]: {
      "ses_a|oracle": { providerID: "p", id: "m", set_by: "sup", updated_at: "t" },
    },
    [watchKey]: {
      "sup|t": { supervisor_session_id: "sup", target_session_id: "t", events: ["settled"] },
    },
  });
  const directCalls = [];
  console.error = (...args) => directCalls.push(args);
  let directStore;
  try {
    directStore = createStore(fakeCtx(directStorage));
    await directStore.load();
  } finally {
    console.error = originalError;
  }
  assert.deepEqual(directStore.listPolicies("ses_a"), []);
  assert.deepEqual(directStore.listWatches(), []);
  assert.ok(directCalls.length >= 2);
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

test("watch 规则不再保存 supervisor_directory（存储按 location 隔离）", async () => {
  const storage = createFakeStorage();
  const store = createStore(fakeCtx(storage));
  await store.load();

  const updated = await store.setWatchRules("sup1", ["t1"], {
    events: ["settled"],
    interval_minutes: 5,
    // 旧调用方仍可能传入该字段：应被忽略
    supervisor_directory: "/tmp/project-a/",
  });
  assert.equal("supervisor_directory" in updated[0], false);
  const rule = store.getWatch("sup1", "t1");
  assert.equal("supervisor_directory" in rule, false);
  assert.equal("supervisor_directory" in store.listWatchesForTarget("t1")[0], false);

  await store.setWatchRules("sup1", ["t1"], { interval_minutes: 10 });
  assert.equal(store.getWatch("sup1", "t1").interval_minutes, 10);
  assert.equal("supervisor_directory" in store.getWatch("sup1", "t1"), false);

  // 持久化内容也不含该字段
  const raw = storage.map.get(getScopedStorageKey(WATCH_BASE, "/tmp/demo"));
  assert.equal("supervisor_directory" in raw.entries["sup1|t1"], false);
  const reloaded = createStore(fakeCtx(storage));
  await reloaded.load();
  assert.equal(reloaded.getWatch("sup1", "t1").interval_minutes, 10);
  assert.equal("supervisor_directory" in reloaded.getWatch("sup1", "t1"), false);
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

test("多 location 隔离：两个 location 的 store 交替写 watches/policies 互不覆盖", async () => {
  const storage = createFakeStorage();
  const ctxA = { storage, location: { directory: "/tmp/projA" } };
  const ctxB = { storage, location: { directory: "/tmp/projB" } };
  const keyA = getScopedStorageKey(WATCH_BASE, "/tmp/projA");
  const keyB = getScopedStorageKey(WATCH_BASE, "/tmp/projB");
  assert.notEqual(keyA, keyB);

  // 两个实例在写入前各自 load（模拟同时加载的插件实例）
  const storeA = createStore(ctxA);
  const storeB = createStore(ctxB);
  await storeA.load();
  await storeB.load();

  await storeA.setWatchRules("supA", ["tA"], {
    events: ["settled"],
  });
  await storeB.setWatchRules("supB", ["tB"], {
    events: ["failed"],
  });
  // A 再写一次，不覆盖 B
  await storeA.setWatchRules("supA", ["tA2"], {
    events: ["interrupted"],
  });
  assert.equal(storeA.listWatches().length, 2);
  assert.equal(storeB.listWatches().length, 1);
  assert.equal(storeB.getWatch("supA", "tA"), null);

  // 重新加载各自只看到自己的规则
  const reloadA = createStore(ctxA);
  await reloadA.load();
  const reloadB = createStore(ctxB);
  await reloadB.load();
  assert.deepEqual(
    reloadA.listWatches().map((r) => r.target_session_id).sort(),
    ["tA", "tA2"],
  );
  assert.deepEqual(reloadB.listWatches().map((r) => r.target_session_id), ["tB"]);
  assert.equal(storage.map.has(WATCH_BASE), false);
  assert.ok(storage.map.has(keyA));
  assert.ok(storage.map.has(keyB));

  // policies 同样按 location 隔离，交替写入互不覆盖
  await storeA.setPolicy("ses_A1", "oracle", { providerID: "p", id: "mA" }, "supA");
  await storeB.setPolicy("ses_B1", "oracle", { providerID: "p", id: "mB" }, "supB");
  await storeA.setPolicy("ses_A2", "explorer", { providerID: "p", id: "mA2" }, "supA");
  const reloadA2 = createStore(ctxA);
  await reloadA2.load();
  const reloadB2 = createStore(ctxB);
  await reloadB2.load();
  assert.deepEqual(reloadA2.listPolicies("ses_A1").map((p) => p.subagent), ["oracle"]);
  assert.equal(reloadA2.getPolicy("ses_A1", "oracle").id, "mA");
  assert.equal(reloadA2.listPolicies("ses_A2").length, 1);
  assert.equal(reloadA2.listPolicies("ses_B1").length, 0);
  assert.equal(reloadB2.getPolicy("ses_B1", "oracle").id, "mB");
  assert.equal(reloadB2.listPolicies("ses_A1").length, 0);
  assert.ok(storage.map.has(getScopedStorageKey(POLICY_BASE, "/tmp/projA")));
  assert.ok(storage.map.has(getScopedStorageKey(POLICY_BASE, "/tmp/projB")));
});
