import { runBatch } from "./manager-state.mjs";

export const TIME_PRESETS = Object.freeze({
  hour: 60 * 60 * 1000,
  day: 24 * 60 * 60 * 1000,
  week: 7 * 24 * 60 * 60 * 1000,
  month: 30 * 24 * 60 * 60 * 1000,
  all: null,
});

export function timeRange(preset, startValue = "", endValue = "", now = Date.now()) {
  if (preset === "custom") {
    const startTime = Date.parse(startValue);
    const endTime = Date.parse(endValue);
    if (!Number.isFinite(startTime) || !Number.isFinite(endTime) || startTime >= endTime) {
      throw new Error("请选择有效的开始和结束时间");
    }
    return { startTime, endTime };
  }
  const duration = TIME_PRESETS[preset];
  if (duration === undefined) throw new Error("无效的时间范围");
  return { startTime: duration === null ? 0 : now - duration, endTime: now };
}

export async function deleteHistoryUrls(chromeApi, items) {
  return runBatch(items, (item) => chromeApi.history.deleteUrl({ url: item.url }));
}

export async function removeBrowsingCategories(chromeApi, categories, options) {
  return runBatch(categories, (category) => chromeApi.browsingData.remove(options, { [category]: true }));
}

export function emptyRuleRegistry() {
  return { active: [], repair: [] };
}

export function normalizeRuleRegistry(value) {
  return {
    active: Array.isArray(value?.active) ? value.active.filter(validRule) : [],
    repair: Array.isArray(value?.repair) ? value.repair.filter((item) => validRule(item?.rule)) : [],
  };
}

export function ruleScopeKey(rule) {
  return `${rule.type}:${rule.scope || "regular"}`;
}

export function replaceRuleScope(registry, key, successfulRules, failedRules) {
  return {
    active: [...registry.active.filter((rule) => ruleScopeKey(rule) !== key), ...successfulRules],
    repair: [
      ...registry.repair.filter((item) => ruleScopeKey(item.rule) !== key),
      ...failedRules.map((item) => ({ rule: item.rule, reason: item.reason || "规则重放失败", failedAt: Date.now() })),
    ],
  };
}

function validRule(rule) {
  return Boolean(rule && typeof rule.id === "string" && typeof rule.type === "string" && typeof rule.origin === "string" && typeof rule.setting === "string");
}
