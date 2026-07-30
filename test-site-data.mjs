import assert from "node:assert/strict";
import {
  emptyRuleRegistry,
  normalizeRuleRegistry,
  replaceRuleScope,
  ruleScopeKey,
  timeRange,
} from "./browser-data.mjs";
import { normalizeOrigin } from "./manager-state.mjs";

assert.equal(normalizeOrigin("https://example.com/path"), "https://example.com");
assert.equal(normalizeOrigin("chrome://settings"), null);
assert.deepEqual(timeRange("hour", "", "", 10_000_000), { startTime: 6_400_000, endTime: 10_000_000 });
assert.throws(() => timeRange("custom", "2026-01-02", "2026-01-01"), /有效/);

const first = { id: "a", type: "cookies", origin: "https://a.test", setting: "block", scope: "regular" };
const second = { id: "b", type: "cookies", origin: "https://b.test", setting: "allow", scope: "regular" };
const other = { id: "c", type: "images", origin: "https://a.test", setting: "block", scope: "regular" };
assert.equal(ruleScopeKey(first), "cookies:regular");

const registry = { active: [first, second, other], repair: [] };
const rebuilt = replaceRuleScope(registry, "cookies:regular", [second], [{ rule: first, reason: "failed" }]);
assert.deepEqual(rebuilt.active.map((item) => item.id).sort(), ["b", "c"]);
assert.equal(rebuilt.repair[0].rule.id, "a");
assert.deepEqual(normalizeRuleRegistry({ active: [first, null], repair: [{ rule: second }, {}] }).active, [first]);
assert.deepEqual(emptyRuleRegistry(), { active: [], repair: [] });

console.log("site-data: ok");
