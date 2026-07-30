import { deleteHistoryUrls, timeRange } from "../browser-data.mjs";
import { SelectionModel, applyBatchSelection, createSnapshot, debounce, errorMessage, normalizeOrigin, safeHttpUrl, validateSnapshot } from "../manager-state.mjs";

const itemVersion = (item) => [item.url, item.lastVisitTime || 0, item.visitCount || 0].join("|");

export function createModule(context) {
  const { chrome, el, root, setStatus, requestPermissions, hasPermissions, permissionView, renderState, confirmAction, openHttpUrl, reportBatch } = context;
  const selection = new SelectionModel();
  const listeners = [];
  let items = [];
  let visible = [];
  let search, site, preset, start, end, list, summary, selectionBar;
  const refreshSoon = debounce(() => refresh().catch(showError));

  return { mount, refresh, destroy };

  async function mount() {
    if (!(await hasPermissions(["history"]))) {
      root.replaceChildren(permissionView({
        title: "允许访问历史记录",
        description: "用于查找和整理 Chrome 自带历史记录，并只在你确认后删除选定网址或时间范围。",
        permissions: "历史记录权限",
        onGrant: async () => { if (await requestPermissions(["history"], "历史记录权限")) await mount(); },
      }));
      return;
    }
    search = el("input", { type: "search", placeholder: "标题或网址" });
    site = el("input", { type: "text", placeholder: "example.com" });
    preset = select(["最近 1 小时", "最近 24 小时", "最近 7 天", "最近 30 天", "全部时间", "自定义"], ["hour", "day", "week", "month", "all", "custom"]);
    preset.value = "week";
    start = el("input", { type: "datetime-local" });
    end = el("input", { type: "datetime-local" });
    for (const control of [search, site]) control.addEventListener("input", render);
    preset.addEventListener("change", () => { updateCustom(); refresh().catch(showError); });
    start.addEventListener("change", () => refresh().catch(showError));
    end.addEventListener("change", () => refresh().catch(showError));
    summary = el("div", { className: "summary-strip" });
    selectionBar = el("div", { className: "selection-bar" });
    list = el("div", { className: "data-panel" });
    const customFields = el("div", { id: "history-custom-time", className: "toolbar compact-toolbar", hidden: true }, field("开始", start), field("结束", end));
    root.replaceChildren(el("section", { className: "module-layout" },
      el("div", { className: "module-intro" }, el("p", {}, "删除某个网址会删除该网址的全部历史访问；删除时间范围会影响范围内的全部历史记录。")),
      el("div", { className: "toolbar" }, field("搜索", search, true), field("网站", site), field("时间", preset), el("button", { type: "button", onClick: () => refresh().catch(showError) }, "查询")),
      customFields, summary, selectionBar, list,
    ));
    updateCustom();
    bindEvents();
    await refresh();
  }

  async function refresh() {
    if (!(await hasPermissions(["history"]))) return mount();
    let range;
    try { range = timeRange(preset.value, start.value, end.value); }
    catch (error) { return showError(error); }
    items = await chrome.history.search({ text: search.value.trim(), startTime: range.startTime, endTime: range.endTime, maxResults: 1000 });
    const stale = selection.reconcile(items.map((item) => item.url));
    if (stale.length) setStatus(`${stale.length} 个已选网址已不存在，已从选择中移除`, "error");
    render();
  }

  function render() {
    const query = search.value.trim().toLocaleLowerCase("zh-CN");
    const origin = normalizeOrigin(site.value);
    visible = items.filter((item) => {
      const itemOrigin = normalizeOrigin(item.url || "");
      return (!query || `${item.title || ""} ${item.url}`.toLocaleLowerCase("zh-CN").includes(query)) && (!site.value.trim() || itemOrigin === origin);
    });
    summary.replaceChildren(metric("当前结果", visible.length), metric("查询返回", items.length), metric("最多显示", 1000));
    renderSelection();
    const body = el("div", { className: "data-body" });
    if (!items.length) body.append(renderState("empty", "该时间范围内没有历史记录"));
    else if (!visible.length) body.append(renderState("no-results", "没有符合当前筛选的历史记录"));
    else for (const item of visible) body.append(row(item));
    const header = el("div", { className: "data-header history-columns" }, el("span", {}, "选择"), el("span", {}, "页面"), el("span", {}, "最近访问"), el("span", {}, "访问次数"), el("span", {}, "操作"));
    list.replaceChildren(header, body);
  }

  function row(item) {
    const checkbox = el("input", { type: "checkbox", checked: selection.has(item.url), ariaLabel: `选择 ${item.title || item.url}` });
    checkbox.addEventListener("change", () => { selection.toggle(item.url, checkbox.checked); render(); });
    const openable = safeHttpUrl(item.url);
    return el("div", { className: "data-row history-columns" }, checkbox,
      el("div", { className: "cell-main" }, el("strong", {}, item.title || "无标题页面"), el("span", {}, item.url)),
      el("span", {}, item.lastVisitTime ? new Date(item.lastVisitTime).toLocaleString("zh-CN") : "未知"),
      el("span", {}, String(item.visitCount || 0)),
      el("div", { className: "row-actions" },
        el("button", { type: "button", disabled: !openable, title: openable ? "打开页面" : "此类内部地址不能从扩展打开", onClick: () => openHttpUrl(item.url).catch(showError) }, "打开"),
        el("button", { type: "button", className: "quiet-danger", onClick: () => deleteUrls([item]) }, "删网址"),
      ),
    );
  }

  function renderSelection() {
    const selected = items.filter((item) => selection.has(item.url));
    const visibleIds = visible.map((item) => item.url);
    selectionBar.replaceChildren(
      el("span", { className: "selection-meta" }, `${selected.length} 个网址已选择${selection.hiddenCount(visibleIds) ? ` · ${selection.hiddenCount(visibleIds)} 个不在当前结果` : ""}`),
      el("button", { type: "button", onClick: () => { selection.selectVisible(visibleIds); render(); } }, "全选当前结果"),
      el("button", { type: "button", disabled: !selected.length, onClick: () => { selection.clearVisible(visibleIds); render(); } }, "取消当前结果"),
      el("button", { type: "button", className: "quiet-danger", disabled: !selected.length, onClick: () => deleteUrls(selected) }, "删除所选网址的全部历史"),
      el("button", { type: "button", className: "danger", onClick: deleteRange }, "删除当前时间范围"),
    );
  }

  async function deleteUrls(targets) {
    const snapshot = createSnapshot("删除网址历史", targets, { idOf: (item) => item.url, versionOf: itemVersion });
    if (!(await confirmAction({ title: "删除网址的全部历史", message: `将删除 ${targets.length} 个网址的全部访问历史，不仅是列表中显示的最近一次。`, confirmLabel: "删除历史" }))) return;
    const current = (await Promise.all(targets.map(async (item) => {
      const matches = await chrome.history.search({ text: item.url, startTime: 0, maxResults: 20 });
      return matches.find((candidate) => candidate.url === item.url);
    }))).filter(Boolean);
    if (!validateSnapshot(snapshot, current, { idOf: (item) => item.url, versionOf: itemVersion }).valid) return setStatus("历史记录在确认期间已变化，已中止删除", "error");
    const result = await deleteHistoryUrls(chrome, targets);
    applyBatchSelection(selection, result, (item) => item.url);
    reportBatch({ title: "删除历史记录结果", result, labelOf: (item) => item.title || item.url, retry: deleteUrls });
    setStatus(`已删除 ${result.succeeded.length} 个网址，失败 ${result.failed.length} 个`, result.failed.length ? "error" : "success");
    await refresh();
  }

  async function deleteRange() {
    let range;
    try { range = timeRange(preset.value, start.value, end.value); } catch (error) { return showError(error); }
    const label = preset.options[preset.selectedIndex].textContent;
    if (!(await confirmAction({ title: "删除时间范围内的历史", message: `范围：${label}\n这会删除该范围内的全部历史记录。`, confirmLabel: "删除范围", phrase: "删除" }))) return;
    try {
      await chrome.history.deleteRange(range);
      setStatus(`已删除${label}内的历史记录`);
      await refresh();
    } catch (error) { showError(error); }
  }

  function updateCustom() { document.querySelector("#history-custom-time").hidden = preset.value !== "custom"; }
  function bindEvents() { for (const event of [chrome.history.onVisited, chrome.history.onVisitRemoved]) { event.addListener(refreshSoon); listeners.push([event, refreshSoon]); } }
  function destroy() { for (const [event, listener] of listeners) event.removeListener(listener); }
  function showError(error) { setStatus(errorMessage(error), "error"); }
  function field(label, control, grow = false) { return el("label", { className: `field${grow ? " grow" : ""}` }, el("span", {}, label), control); }
  function metric(label, value) { return el("span", { className: "summary-item" }, label, el("strong", {}, String(value))); }
  function select(labels, values) { return el("select", {}, ...labels.map((label, index) => el("option", { value: values[index] }, label))); }
}
