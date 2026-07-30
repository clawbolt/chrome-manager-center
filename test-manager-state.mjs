import assert from "node:assert/strict";
import {
  SelectionModel,
  applyBatchSelection,
  createSnapshot,
  deriveReadState,
  normalizeOrigin,
  runBatch,
  safeHttpUrl,
  safeOptionsUrl,
  validateSnapshot,
} from "./manager-state.mjs";

assert.equal(deriveReadState({ loading: true, error: new Error("x") }), "loading");
assert.equal(deriveReadState({ authorized: false }), "unauthorized");
assert.equal(deriveReadState({ error: new Error("x") }), "error");
assert.equal(deriveReadState({ total: 0 }), "empty");
assert.equal(deriveReadState({ total: 2, visible: 0 }), "no-results");
assert.equal(deriveReadState({ total: 2, visible: 1 }), "ready");

const selection = new SelectionModel();
selection.selectVisible([1, 2]);
selection.toggle(3, true);
assert.equal(selection.hiddenCount([2, 3]), 1);
assert.deepEqual(selection.reconcile([2, 3]), ["1"]);
assert.deepEqual(selection.values().sort(), ["2", "3"]);
selection.clearVisible([2]);
assert.deepEqual(selection.values(), ["3"]);

const initial = [{ id: 1, version: "a" }, { id: 2, version: "b" }];
const snapshot = createSnapshot("close", initial, { versionOf: (item) => item.version });
assert.equal(validateSnapshot(snapshot, initial, { versionOf: (item) => item.version }).valid, true);
assert.deepEqual(
  validateSnapshot(snapshot, [{ id: 1, version: "a" }], { versionOf: (item) => item.version }),
  { valid: false, changed: ["2"] },
);

assert.equal(safeHttpUrl("https://example.com/a"), "https://example.com/a");
assert.equal(safeHttpUrl("javascript:alert(1)"), null);
assert.equal(safeOptionsUrl("chrome-extension://abc/options.html", "abc"), "chrome-extension://abc/options.html");
assert.equal(safeOptionsUrl("chrome-extension://other/options.html", "abc"), null);
assert.equal(normalizeOrigin("example.com/path"), "https://example.com");
assert.equal(normalizeOrigin("file:///tmp/a"), null);

const batch = await runBatch([1, 2, 3], async (value) => {
  if (value === 2) throw new Error("失败");
  if (value === 3) return { stale: true, reason: "已变化" };
  return value * 2;
});
assert.equal(batch.succeeded.length, 1);
assert.equal(batch.failed[0].error, "失败");
assert.equal(batch.stale[0].reason, "已变化");
selection.selectVisible([1, 2, 3]);
applyBatchSelection(selection, batch, (item) => item);
assert.deepEqual(selection.values(), ["2"]);

console.log("manager-state: ok");
