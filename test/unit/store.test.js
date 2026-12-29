import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createStore,
  POLICY_STORAGE_KEY,
  WATCH_STORAGE_KEY,
  getScopedStorageKey,
} from "../../src/store.js";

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
  assert.equal(storage.map.has(getScopedStorageKey(POLICY_STORAGE_KEY, "/tmp/demo")), true);
  assert.equal(storage.map.has(POLICY_STORAGE_KEY), false);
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

test("多 location 隔离：两个 location 的 store 交替写 watches/policies 互不覆盖", async () => {
  const storage = createFakeStorage();
  const ctxA = { storage, location: { directory: "/tmp/projA" } };
  const ctxB = { storage, location: { directory: "/tmp/projB" } };
  const keyA = getScopedStorageKey(WATCH_STORAGE_KEY, "/tmp/projA");
  const keyB = getScopedStorageKey(WATCH_STORAGE_KEY, "/tmp/projB");
  assert.notEqual(keyA, keyB);

  // 两个实例在写入前各自 load（模拟同时加载的插件实例）
  const storeA = createStore(ctxA);
  const storeB = createStore(ctxB);
  await storeA.load();
  await storeB.load();

  await storeA.setWatchRules("supA", ["tA"], {
    events: ["settled"],
    supervisor_directory: "/tmp/projA",
  });
  await storeB.setWatchRules("supB", ["tB"], {
    events: ["failed"],
    supervisor_directory: "/tmp/projB",
  });
  // A 再写一次，不覆盖 B
  await storeA.setWatchRules("supA", ["tA2"], {
    events: ["interrupted"],
    supervisor_directory: "/tmp/projA",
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
  assert.equal(storage.map.has(WATCH_STORAGE_KEY), false);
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
  assert.ok(storage.map.has(getScopedStorageKey(POLICY_STORAGE_KEY, "/tmp/projA")));
  assert.ok(storage.map.has(getScopedStorageKey(POLICY_STORAGE_KEY, "/tmp/projB")));
});

test("旧全局 watches 兼容：按 supervisor_directory 归属迁移，null 规则兼容读取", async () => {
  const legacyRuleA = {
    supervisor_session_id: "supA",
    target_session_id: "tA",
    events: ["settled"],
    interval_minutes: null,
    supervisor_directory: "/tmp/projA",
  };
  const legacyRuleB = {
    supervisor_session_id: "supB",
    target_session_id: "tB",
    events: ["failed"],
    interval_minutes: null,
    supervisor_directory: "/tmp/projB",
  };
  const legacyNullRule = {
    supervisor_session_id: "supLegacy",
    target_session_id: "tLegacy",
    events: ["interrupted"],
    interval_minutes: null,
  };
  const legacyPolicies = {
    version: 1,
    entries: {
      "ses_old|oracle": {
        providerID: "p",
        id: "mOld",
        set_by: "supOld",
        updated_at: "2026-01-01T00:00:00.000Z",
      },
      "ses_other|oracle": {
        providerID: "p",
        id: "mOther",
        set_by: "supOld",
        updated_at: "2026-01-01T00:00:00.000Z",
      },
    },
  };
  const storage = createFakeStorage({
    [WATCH_STORAGE_KEY]: {
      version: 1,
      entries: {
        "supA|tA": legacyRuleA,
        "supB|tB": legacyRuleB,
        "supLegacy|tLegacy": legacyNullRule,
      },
    },
    [POLICY_STORAGE_KEY]: legacyPolicies,
  });
  const ctxA = { storage, location: { directory: "/tmp/projA" } };
  const ctxB = { storage, location: { directory: "/tmp/projB" } };

  const storeA = createStore(ctxA);
  await storeA.load();
  // A 看到自己目录的规则 + null 旧规则，不看到 B 的
  assert.ok(storeA.getWatch("supA", "tA"));
  assert.ok(storeA.getWatch("supLegacy", "tLegacy"));
  assert.equal(storeA.getWatch("supB", "tB"), null);
  // 迁移到本 location 的 scoped key
  assert.ok(storage.map.has(getScopedStorageKey(WATCH_STORAGE_KEY, "/tmp/projA")));

  const storeB = createStore(ctxB);
  await storeB.load();
  assert.ok(storeB.getWatch("supB", "tB"));
  assert.ok(storeB.getWatch("supLegacy", "tLegacy"));
  assert.equal(storeB.getWatch("supA", "tA"), null);

  // 旧 policies 兼容读取；写入 scoped 不覆盖另一个 location
  assert.equal(storeA.getPolicy("ses_old", "oracle").id, "mOld");
  assert.equal(storeB.getPolicy("ses_old", "oracle").id, "mOld");
  await storeA.setPolicy("ses_old", "oracle", { providerID: "p", id: "mNew" }, "supA");
  assert.equal(storeA.getPolicy("ses_old", "oracle").id, "mNew");
  // 清理旧 key 中同 key 项，但保留其他旧项
  const legacyAfter = storage.map.get(POLICY_STORAGE_KEY);
  assert.ok(!("ses_old|oracle" in legacyAfter.entries));
  assert.ok("ses_other|oracle" in legacyAfter.entries);

  // 各 location 加载时只迁移自己的旧规则；其他 location 的旧规则与 null 旧规则保留在 legacy key
  const legacyAfterLoads = storage.map.get(WATCH_STORAGE_KEY);
  assert.ok(!("supA|tA" in legacyAfterLoads.entries));
  assert.ok(!("supB|tB" in legacyAfterLoads.entries));
  assert.ok("supLegacy|tLegacy" in legacyAfterLoads.entries);

  // A 更新 legacy null 规则：写入 scoped 并清理 legacy 中的同 key，避免 B 重复处理
  await storeA.setWatchRules("supLegacy", ["tLegacy"], {
    events: ["failed"],
    supervisor_directory: "/tmp/projA",
  });
  assert.equal(storage.map.has(WATCH_STORAGE_KEY), false);
  const reloadA = createStore(ctxA);
  await reloadA.load();
  assert.equal(reloadA.getWatch("supLegacy", "tLegacy").events[0], "failed");
  assert.equal(reloadA.getWatch("supLegacy", "tLegacy").supervisor_directory, "/tmp/projA");
  const reloadB = createStore(ctxB);
  await reloadB.load();
  assert.equal(reloadB.getWatch("supLegacy", "tLegacy"), null);
  assert.ok(reloadB.getWatch("supB", "tB"));
});
