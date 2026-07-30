import {
  emptyRuleRegistry,
  normalizeRuleRegistry,
  removeBrowsingCategories,
  replaceRuleScope,
  ruleScopeKey,
  timeRange,
} from "../browser-data.mjs";
import { createSnapshot, errorMessage, normalizeOrigin, validateSnapshot } from "../manager-state.mjs";

const REGISTRY_KEY = "siteRulesV1";
const CATEGORY_LABELS = Object.freeze({
  cache: "缓存文件",
  cookies: "Cookie",
  history: "浏览历史",
  downloads: "下载记录",
  formData: "表单数据",
  passwords: "已保存密码",
  localStorage: "本地存储",
  indexedDB: "IndexedDB",
  serviceWorkers: "Service Worker",
  cacheStorage: "Cache Storage",
});
const ORIGIN_SCOPED = new Set(["cookies", "localStorage", "indexedDB", "serviceWorkers", "cacheStorage"]);
const SETTING_TYPES = Object.freeze({
  notifications: { label: "通知", values: ["ask", "allow", "block"] },
  popups: { label: "弹出式窗口", values: ["allow", "block"] },
  javascript: { label: "JavaScript", values: ["allow", "block"] },
  cookies: { label: "Cookie", values: ["allow", "block", "session_only"] },
  images: { label: "图片", values: ["allow", "block"] },
  sound: { label: "声音", values: ["allow", "block"] },
  automaticDownloads: { label: "自动下载", values: ["ask", "allow", "block"] },
});
const VALUE_LABELS = { ask: "询问", allow: "允许", block: "阻止", session_only: "仅会话" };
const versionRule = (rule) => [rule.type, rule.origin, rule.setting, rule.scope].join("|");

export function createModule(context, routeName) {
  return routeName === "privacy" ? createPrivacyModule(context) : createSettingsModule(context);
}

function createPrivacyModule(context) {
  const { chrome, el, root, setStatus, requestPermissions, hasPermissions, permissionView, confirmAction, reportBatch } = context;
  let preset, originInput, categoryBox, customNotice;

  return { mount, refresh: mount, destroy() {} };

  async function mount() {
    if (!(await hasPermissions(["browsingData"]))) {
      root.replaceChildren(permissionView({
        title: "允许清理浏览数据",
        description: "用于在你选择类别、范围并确认后调用 Chrome 清理接口。页面不会估算或复制浏览数据。",
        permissions: "浏览数据权限",
        onGrant: async () => { if (await requestPermissions(["browsingData"], "浏览数据权限")) await mount(); },
      }));
      return;
    }
    preset = select(el, ["最近 1 小时", "最近 24 小时", "最近 7 天", "最近 30 天", "全部时间"], ["hour", "day", "week", "month", "all"]);
    preset.value = "day";
    originInput = el("input", { type: "text", placeholder: "可选：example.com" });
    categoryBox = el("div", { className: "category-grid" });
    for (const [key, label] of Object.entries(CATEGORY_LABELS)) {
      const checkbox = el("input", { type: "checkbox", value: key, checked: ["cache", "cookies", "history"].includes(key) });
      categoryBox.append(el("label", { className: "category-option" }, checkbox, el("span", {}, label)));
    }
    customNotice = el("div", { className: "notice", hidden: true });
    originInput.addEventListener("input", updateOriginNotice);
    root.replaceChildren(el("section", { className: "module-layout" },
      el("div", { className: "module-intro" }, el("p", {}, "Chrome 不提供可靠的待清理条目数，因此这里只显示你选择的类别和范围，清理结果按类别汇总。")),
      el("div", { className: "toolbar" }, field(el, "时间范围", preset), field(el, "仅清理来源", originInput, true)),
      customNotice,
      el("section", { className: "settings-band" }, el("h2", {}, "数据类别"), categoryBox),
      el("div", { className: "action-band" },
        el("span", {}, "清理由 Chrome 执行，完成前请保持本页打开。"),
        el("button", { type: "button", className: "danger", onClick: clearData }, "清理所选数据"),
      ),
    ));
    updateOriginNotice();
  }

  function updateOriginNotice() {
    const hasOrigin = Boolean(originInput.value.trim());
    customNotice.hidden = !hasOrigin;
    customNotice.textContent = "按来源清理仅支持 Cookie、本地存储、IndexedDB、Service Worker 和 Cache Storage。";
    for (const checkbox of categoryBox.querySelectorAll("input")) {
      checkbox.disabled = hasOrigin && !ORIGIN_SCOPED.has(checkbox.value);
      if (checkbox.disabled) checkbox.checked = false;
    }
  }

  async function clearData(retryCategories) {
    const categories = Array.isArray(retryCategories)
      ? retryCategories
      : [...categoryBox.querySelectorAll("input:checked")].map((input) => input.value);
    if (!categories.length) return setStatus("请至少选择一个数据类别", "error");
    const rawOrigin = originInput.value.trim();
    const origin = rawOrigin ? normalizeOrigin(rawOrigin) : null;
    if (rawOrigin && !origin) return setStatus("请输入有效的 HTTP(S) 来源", "error");
    const range = timeRange(preset.value);
    const rangeLabel = preset.options[preset.selectedIndex].textContent;
    const sensitive = categories.some((item) => ["passwords", "cookies", "history"].includes(item));
    const message = `范围：${rangeLabel}${origin ? `\n来源：${origin}` : "\n来源：全部网站"}\n类别：${categories.map((item) => CATEGORY_LABELS[item]).join("、")}`;
    if (!(await confirmAction({ title: "清理浏览数据", message, confirmLabel: "开始清理", phrase: sensitive ? "清理" : "" }))) return;
    const options = { since: range.startTime };
    if (origin) options.origins = [origin];
    try {
      const result = await removeBrowsingCategories(chrome, categories, options);
      const failed = result.failed.length;
      reportBatch({ title: "清理浏览数据结果", result, labelOf: (category) => CATEGORY_LABELS[category] || category, retry: clearData });
      setStatus(`已完成 ${result.succeeded.length} 类，失败 ${failed} 类`, failed ? "error" : "success");
    } catch (error) { setStatus(errorMessage(error), "error"); }
  }
}

function createSettingsModule(context) {
  const { chrome, el, root, setStatus, requestPermissions, hasPermissions, permissionView, renderState, confirmAction, reportBatch } = context;
  let registry = emptyRuleRegistry();
  let memoryRepair = [];
  let originInput, typeSelect, valueSelect, scopeSelect, effectiveList, rulesList, repairNotice;

  return { mount, refresh, destroy() {} };

  async function mount() {
    if (!(await hasPermissions(["contentSettings", "storage"]))) {
      root.replaceChildren(permissionView({
        title: "允许管理网站权限",
        description: "内容设置和本地注册表必须同时授权。注册表只保存本扩展创建的规则元数据，不保存浏览内容。",
        permissions: "网站权限与本地存储权限",
        onGrant: async () => { if (await requestPermissions(["contentSettings", "storage"], "网站权限与本地存储权限")) await mount(); },
      }));
      return;
    }
    originInput = el("input", { type: "text", placeholder: "example.com" });
    typeSelect = select(el, Object.values(SETTING_TYPES).map((item) => item.label), Object.keys(SETTING_TYPES));
    valueSelect = el("select", {});
    scopeSelect = select(el, ["普通窗口", "无痕会话"], ["regular", "incognito_session_only"]);
    effectiveList = el("div", { className: "data-panel" });
    rulesList = el("div", { className: "data-panel" });
    repairNotice = el("div", { className: "notice error", hidden: true });
    typeSelect.addEventListener("change", updateValues);
    updateValues();
    root.replaceChildren(el("section", { className: "module-layout" },
      el("div", { className: "module-intro" }, el("p", {}, "只查询你输入的站点，并只管理本扩展创建的规则。其他扩展和 Chrome 用户设置不会出现在规则注册表中。")),
      el("div", { className: "toolbar" },
        field(el, "网站", originInput, true),
        el("button", { type: "button", onClick: refresh }, "查询"),
        el("button", { type: "button", className: "quiet-danger", onClick: clearOriginStorage }, "清除该来源存储"),
      ),
      repairNotice,
      el("section", { className: "settings-band" }, el("h2", {}, "创建网站规则"), el("div", { className: "toolbar flat-toolbar" }, field(el, "权限", typeSelect), field(el, "设置", valueSelect), field(el, "作用域", scopeSelect), el("button", { type: "button", className: "primary", onClick: addRule }, "保存规则"))),
      el("section", { className: "module-layout compact-gap" }, el("h2", {}, "当前有效设置"), effectiveList),
      el("section", { className: "module-layout compact-gap" }, el("h2", {}, "本扩展创建的规则"), rulesList),
    ));
    await loadRegistry();
    await refresh();
  }

  async function refresh() {
    if (!originInput) return;
    await loadRegistry();
    renderRepair();
    const raw = originInput.value.trim();
    if (!raw) {
      effectiveList.replaceChildren(renderState("empty", "输入网站后查询有效设置"));
      renderRules(null);
      return;
    }
    const origin = normalizeOrigin(raw);
    if (!origin) {
      effectiveList.replaceChildren(renderState("error", "网站地址无效", "请输入 HTTP(S) 网站，例如 example.com。"));
      renderRules(null);
      return;
    }
    const incognito = scopeSelect.value === "incognito_session_only";
    const results = await Promise.all(Object.entries(SETTING_TYPES).map(async ([type, config]) => {
      try {
        const value = await chrome.contentSettings[type].get({ primaryUrl: `${origin}/`, incognito });
        return { type, label: config.label, setting: value.setting, source: value.source || "unknown" };
      } catch (error) { return { type, label: config.label, error: errorMessage(error) }; }
    }));
    const body = el("div", { className: "data-body" });
    for (const result of results) body.append(el("div", { className: "data-row setting-columns" },
      el("strong", {}, result.label),
      result.error ? el("span", { className: "badge error" }, "不可用") : el("span", { className: "badge ok" }, VALUE_LABELS[result.setting] || result.setting),
      el("span", {}, result.error || sourceLabel(result.source)),
    ));
    effectiveList.replaceChildren(el("div", { className: "data-header setting-columns" }, el("span", {}, "权限"), el("span", {}, "有效设置"), el("span", {}, "来源")), body);
    renderRules(origin);
  }

  async function addRule() {
    const origin = normalizeOrigin(originInput.value);
    if (!origin) return setStatus("请输入有效的 HTTP(S) 网站", "error");
    const rule = {
      id: crypto.randomUUID(),
      type: typeSelect.value,
      origin,
      primaryPattern: `${origin}/*`,
      setting: valueSelect.value,
      scope: scopeSelect.value,
      createdAt: Date.now(),
    };
    const key = ruleScopeKey(rule);
    if (lockedKeys().has(key)) return setStatus("该权限类型正在等待修复，暂不能新增规则", "error");
    try {
      await chrome.contentSettings[rule.type].set({ primaryPattern: rule.primaryPattern, setting: rule.setting, scope: rule.scope });
    } catch (error) {
      return setStatus(`规则写入失败：${errorMessage(error)}`, "error");
    }
    registry.active = [...registry.active.filter((item) => !(item.type === rule.type && item.origin === rule.origin && item.scope === rule.scope)), rule];
    try {
      await saveRegistry(registry);
      setStatus("网站规则已保存");
      await refresh();
    } catch (error) {
      const repair = { rule, reason: `保存未完成：${errorMessage(error)}`, failedAt: Date.now() };
      memoryRepair.push(repair);
      registry.repair.push(repair);
      try { await saveRegistry(registry); } catch { /* keep the in-page lock */ }
      renderRepair();
      setStatus("规则可能已写入，但注册表未完整保存；该类型已锁定，请修复", "error");
    }
  }

  async function revokeRule(rule) {
    const key = ruleScopeKey(rule);
    const scoped = registry.active.filter((item) => ruleScopeKey(item) === key);
    const snapshot = createSnapshot("撤销网站规则", scoped, { idOf: (item) => item.id, versionOf: versionRule });
    if (!(await confirmAction({ title: "撤销网站规则", message: `将清除此类型在${rule.scope === "regular" ? "普通窗口" : "无痕会话"}作用域的全部自有规则，再重放其余 ${Math.max(0, scoped.length - 1)} 条。`, confirmLabel: "撤销并重放" }))) return;
    await loadRegistry();
    const currentScoped = registry.active.filter((item) => ruleScopeKey(item) === key);
    if (!validateSnapshot(snapshot, currentScoped, { idOf: (item) => item.id, versionOf: versionRule }).valid) return setStatus("规则注册表在确认期间已变化，已中止撤销", "error");
    const remaining = currentScoped.filter((item) => item.id !== rule.id);
    await rebuildScope(key, remaining);
  }

  async function rebuildScope(key, desiredRules) {
    const [type, scope] = key.split(":");
    try {
      await chrome.contentSettings[type].clear({ scope });
    } catch (error) {
      setStatus(`清除失败，注册表未改变：${errorMessage(error)}`, "error");
      return;
    }
    const succeeded = [];
    const failed = [];
    for (const rule of desiredRules) {
      try {
        await chrome.contentSettings[type].set({ primaryPattern: rule.primaryPattern, setting: rule.setting, scope: rule.scope });
        succeeded.push(rule);
      } catch (error) { failed.push({ rule, reason: errorMessage(error) }); }
    }
    registry = replaceRuleScope(registry, key, succeeded, failed);
    memoryRepair = memoryRepair.filter((item) => ruleScopeKey(item.rule) !== key);
    try {
      await saveRegistry(registry);
      const result = {
        succeeded: succeeded.map((item) => ({ item })),
        failed: failed.map(({ rule: item, reason: error }) => ({ item, error })),
        stale: [],
      };
      reportBatch({ title: "网站规则重建结果", result, labelOf: ruleLabel, retry: () => repairScope(key) });
      setStatus(`规则已重建：成功 ${succeeded.length} 条，失败 ${failed.length} 条`, failed.length ? "error" : "success");
    } catch (error) {
      memoryRepair.push(...desiredRules.map((item) => ({ rule: item, reason: `注册表写入失败：${errorMessage(error)}` })));
      setStatus("规则已重放，但注册表保存失败；该类型保持锁定", "error");
    }
    await refresh();
  }

  async function repairAll() {
    const keys = [...lockedKeys()];
    for (const key of keys) await repairScope(key);
  }

  async function repairScope(key) {
    const desired = new Map();
    for (const rule of registry.active.filter((item) => ruleScopeKey(item) === key)) desired.set(rule.id, rule);
    for (const item of [...registry.repair, ...memoryRepair].filter((entry) => ruleScopeKey(entry.rule) === key)) desired.set(item.rule.id, item.rule);
    await rebuildScope(key, [...desired.values()]);
  }

  async function clearOriginStorage(retryCategories) {
    const origin = normalizeOrigin(originInput.value);
    if (!origin) return setStatus("请输入有效的 HTTP(S) 网站", "error");
    const categories = Array.isArray(retryCategories) ? retryCategories : [...ORIGIN_SCOPED];
    if (!(await hasPermissions(["browsingData"])) && !(await requestPermissions(["browsingData"], "浏览数据权限"))) return;
    if (!(await confirmAction({ title: "清除该来源的站点存储", message: `来源：${origin}\n类别：${categories.map((item) => CATEGORY_LABELS[item]).join("、")}`, confirmLabel: "清除来源存储", phrase: "清除" }))) return;
    const result = await removeBrowsingCategories(chrome, categories, { since: 0, origins: [origin] });
    reportBatch({ title: "清除来源存储结果", result, labelOf: (category) => CATEGORY_LABELS[category] || category, retry: clearOriginStorage });
    setStatus(`已完成 ${result.succeeded.length} 类，失败 ${result.failed.length} 类`, result.failed.length ? "error" : "success");
  }

  function renderRules(origin) {
    const rules = registry.active.filter((rule) => !origin || rule.origin === origin);
    const body = el("div", { className: "data-body" });
    if (!rules.length) body.append(renderState("empty", origin ? "本扩展未为该网站创建规则" : "尚未创建网站规则"));
    else for (const rule of rules) body.append(el("div", { className: "data-row rule-columns" },
      el("div", { className: "cell-main" }, el("strong", {}, rule.origin), el("span", {}, rule.primaryPattern)),
      el("span", {}, SETTING_TYPES[rule.type]?.label || rule.type),
      el("span", { className: "badge" }, VALUE_LABELS[rule.setting] || rule.setting),
      el("span", {}, rule.scope === "regular" ? "普通窗口" : "无痕会话"),
      el("div", { className: "row-actions" }, el("button", { type: "button", className: "quiet-danger", disabled: lockedKeys().has(ruleScopeKey(rule)), onClick: () => revokeRule(rule) }, "撤销")),
    ));
    rulesList.replaceChildren(el("div", { className: "data-header rule-columns" }, el("span", {}, "网站"), el("span", {}, "权限"), el("span", {}, "设置"), el("span", {}, "作用域"), el("span", {}, "操作")), body);
  }

  function renderRepair() {
    const count = lockedKeys().size;
    repairNotice.hidden = count === 0;
    if (!count) return;
    repairNotice.replaceChildren(
      el("strong", {}, `${count} 个权限类型需要修复。`),
      document.createTextNode(" 修复期间这些类型不能新增或撤销规则。 "),
      el("button", { type: "button", onClick: repairAll }, "立即修复"),
    );
  }

  async function loadRegistry() {
    const stored = await chrome.storage.local.get(REGISTRY_KEY);
    registry = normalizeRuleRegistry(stored[REGISTRY_KEY]);
  }
  async function saveRegistry(value) { await chrome.storage.local.set({ [REGISTRY_KEY]: value }); }
  function lockedKeys() { return new Set([...registry.repair, ...memoryRepair].map((item) => ruleScopeKey(item.rule))); }
  function updateValues() { const values = SETTING_TYPES[typeSelect.value].values; valueSelect.replaceChildren(...values.map((value) => el("option", { value }, VALUE_LABELS[value]))); }
  function ruleLabel(rule) { return `${SETTING_TYPES[rule.type]?.label || rule.type} · ${rule.origin}`; }
}

function field(el, label, control, grow = false) {
  return el("label", { className: `field${grow ? " grow" : ""}` }, el("span", {}, label), control);
}

function select(el, labels, values) {
  return el("select", {}, ...labels.map((label, index) => el("option", { value: values[index] }, label)));
}

function sourceLabel(value) {
  return ({ preference: "Chrome 用户设置", policy: "浏览器策略", extension: "扩展规则", default: "Chrome 默认值", embargo: "Chrome 自动限制" })[value] || value;
}
