import { countTabsByDomain, matchesDomain, normalizeDomain } from "../tab-utils.mjs";
import {
  SelectionModel,
  applyBatchSelection,
  createSnapshot,
  debounce,
  errorMessage,
  runBatch,
  validateSnapshot,
} from "../manager-state.mjs";

const tabVersion = (tab) => [tab.windowId, tab.index, tab.url || tab.pendingUrl || "", tab.pinned, tab.groupId].join("|");

export function createModule(context) {
  const { chrome, el, root, setStatus, confirmAction, requestPermissions, hasPermissions, reportBatch } = context;
  const selection = new SelectionModel();
  const listeners = [];
  let tabs = [];
  let windows = [];
  let visible = [];
  let controls;
  let list;
  let summary;
  let selectionBar;
  let domainInitialized = false;

  const refreshSoon = debounce(() => refresh().catch(showError));

  return { mount, refresh, destroy };

  async function mount() {
    const search = el("input", { type: "search", placeholder: "标题、网址或域名", ariaLabel: "搜索标签页" });
    const windowFilter = el("select", { ariaLabel: "筛选窗口" });
    const groupFilter = select(["全部分组", "已分组", "未分组"], ["all", "grouped", "ungrouped"]);
    const statusFilter = select(["全部状态", "当前标签", "已固定", "有声音", "已休眠"], ["all", "active", "pinned", "audible", "discarded"]);
    const view = select(["标签列表", "按窗口查看"], ["list", "windows"]);
    const sortWindow = el("select", { ariaLabel: "整理目标窗口" });
    const sortMode = select(["按域名", "按标题", "按最近访问"], ["domain", "title", "recent"]);
    const sortButton = el("button", { type: "button", onClick: () => sortWindowTabs(Number(sortWindow.value), sortMode.value) }, "排序窗口");
    const mergeButton = el("button", { type: "button", className: "quiet-danger", onClick: () => mergeWindows(Number(sortWindow.value)) }, "合并到此窗口");
    const domainInput = el("input", { type: "text", inputMode: "url", autocomplete: "off", spellcheck: false, placeholder: "github.com", ariaLabel: "要整理的域名" });
    const includeSubdomains = el("input", { type: "checkbox", checked: true });
    const domainMatchCount = el("span", { className: "tool-meta", ariaLive: "polite" }, "0 个匹配");
    const domainTotal = el("span", { className: "tool-meta" });
    const domainStats = el("ol", { className: "domain-stats", ariaLabel: "域名统计" });
    const moveDomainButton = el("button", { type: "button", className: "primary", onClick: moveDomainToWindow }, "移到新窗口");
    for (const control of [search, windowFilter, groupFilter, statusFilter, view]) {
      control.addEventListener(control === search ? "input" : "change", renderRows);
    }
    sortWindow.addEventListener("change", renderQuickTools);
    domainInput.addEventListener("input", renderDomainMatchCount);
    includeSubdomains.addEventListener("change", renderDomainMatchCount);
    domainStats.addEventListener("click", (event) => {
      const button = event.target.closest("button[data-domain]");
      if (!button) return;
      domainInput.value = button.dataset.domain;
      renderDomainMatchCount();
      domainInput.focus();
    });

    controls = {
      search, windowFilter, groupFilter, statusFilter, view,
      sortWindow, sortMode, sortButton, mergeButton,
      domainInput, includeSubdomains, domainMatchCount, domainTotal, domainStats, moveDomainButton,
    };
    summary = el("div", { className: "summary-strip" });
    selectionBar = el("div", { className: "selection-bar" });
    list = el("div", { className: "data-panel" });

    const quickTools = el("section", { className: "management-tools", ariaLabel: "快捷整理" },
      el("div", { className: "management-tool" },
        el("h2", {}, "窗口整理"),
        el("div", { className: "management-tool-controls" },
          field("目标窗口", sortWindow), field("排序方式", sortMode), sortButton, mergeButton,
        ),
      ),
      el("div", { className: "management-tool" },
        el("div", { className: "management-tool-heading" }, el("h2", {}, "域名整理"), domainTotal),
        el("div", { className: "management-tool-controls" },
          field("域名", domainInput, true),
          el("label", { className: "check-label" }, includeSubdomains, el("span", {}, "包含子域名")),
          domainMatchCount,
          moveDomainButton,
        ),
        domainStats,
      ),
    );

    const layout = el("section", { className: "module-layout" },
      el("div", { className: "module-intro" },
        el("p", {}, "跨筛选保留选择；页面会自动清除已经关闭的标签。关闭和合并前会再次核对目标状态。"),
      ),
      el("div", { className: "toolbar" },
        field("搜索", search, true), field("窗口", windowFilter), field("分组", groupFilter), field("状态", statusFilter), field("视图", view),
      ),
      summary,
      quickTools,
      selectionBar,
      list,
    );
    root.replaceChildren(layout);
    bindChromeEvents();
    await refresh();
  }

  async function refresh() {
    [tabs, windows] = await Promise.all([
      chrome.tabs.query({}),
      chrome.windows.getAll({ windowTypes: ["normal"] }),
    ]);
    tabs = tabs.filter((tab) => tab.id !== undefined);
    const stale = selection.reconcile(tabs.map((tab) => tab.id));
    if (stale.length) setStatus(`${stale.length} 个已选标签已不存在，已从选择中移除`, "error");
    const previous = controls.windowFilter.value;
    const previousSortWindow = controls.sortWindow.value;
    const windowOptions = () => windows.map((win, index) => el("option", { value: String(win.id) }, `窗口 ${index + 1}${win.focused ? " · 当前" : ""}`));
    controls.windowFilter.replaceChildren(
      el("option", { value: "all" }, "全部窗口"),
      ...windowOptions(),
    );
    controls.windowFilter.value = [...controls.windowFilter.options].some((option) => option.value === previous) ? previous : "all";
    controls.sortWindow.replaceChildren(...windowOptions());
    const fallbackWindow = String(windows.find((win) => win.focused)?.id || windows[0]?.id || "");
    controls.sortWindow.value = [...controls.sortWindow.options].some((option) => option.value === previousSortWindow) ? previousSortWindow : fallbackWindow;
    if (!domainInitialized) {
      const activeTab = tabs.find((tab) => tab.windowId === Number(controls.sortWindow.value) && tab.active);
      controls.domainInput.value = normalizeDomain(activeTab?.url || activeTab?.pendingUrl || "");
      domainInitialized = true;
    }
    renderRows();
  }

  function renderRows() {
    const query = controls.search.value.trim().toLocaleLowerCase("zh-CN");
    visible = tabs.filter((tab) => {
      const url = tab.url || tab.pendingUrl || "";
      const host = normalizeDomain(url);
      const groupMatch = controls.groupFilter.value === "all"
        || (controls.groupFilter.value === "grouped" ? tab.groupId >= 0 : tab.groupId < 0);
      const states = { active: tab.active, pinned: tab.pinned, audible: tab.audible, discarded: tab.discarded };
      return (controls.windowFilter.value === "all" || String(tab.windowId) === controls.windowFilter.value)
        && groupMatch
        && (controls.statusFilter.value === "all" || states[controls.statusFilter.value])
        && (!query || `${tab.title || ""} ${url} ${host}`.toLocaleLowerCase("zh-CN").includes(query));
    });

    const windowCount = new Set(tabs.map((tab) => tab.windowId)).size;
    summary.replaceChildren(
      metric("标签", tabs.length), metric("窗口", windowCount), metric("当前结果", visible.length), metric("已选择", selection.size),
    );
    renderQuickTools();
    renderSelectionBar();
    renderList();
  }

  function renderSelectionBar() {
    const visibleIds = visible.map((tab) => tab.id);
    const selected = selectedTabs();
    const hidden = selection.hiddenCount(visibleIds);
    const targetWindow = select(windows.map((_, index) => `窗口 ${index + 1}`), windows.map((win) => String(win.id)));
    const target = controls.windowFilter.value !== "all" ? controls.windowFilter.value : String(windows.find((win) => win.focused)?.id || windows[0]?.id || "");
    targetWindow.value = target;

    selectionBar.replaceChildren(
      el("span", { className: "selection-meta" }, `${selected.length} 个已选择${hidden ? ` · ${hidden} 个不在当前结果` : ""}`),
      el("button", { type: "button", onClick: () => { selection.selectVisible(visibleIds); renderRows(); } }, "全选当前结果"),
      el("button", { type: "button", disabled: !selected.length, onClick: () => { selection.clearVisible(visibleIds); renderRows(); } }, "取消当前结果"),
      targetWindow,
      el("button", { type: "button", disabled: !selected.length, onClick: () => moveSelected(Number(targetWindow.value)) }, "移到窗口"),
      el("button", { type: "button", disabled: !selected.length, onClick: groupSelected }, "分组"),
      el("button", { type: "button", disabled: !selected.some((tab) => tab.groupId >= 0), onClick: ungroupSelected }, "取消分组"),
      el("button", { type: "button", className: "quiet-danger", disabled: !selected.length, onClick: closeSelected }, "关闭"),
    );
  }

  function renderQuickTools() {
    const contextTabs = tabsInTargetContext();
    const domains = countTabsByDomain(contextTabs);
    const contextWindowCount = new Set(contextTabs.map((tab) => tab.windowId)).size;
    controls.sortButton.disabled = !contextTabs.length;
    controls.mergeButton.disabled = contextWindowCount < 2;
    controls.domainTotal.textContent = `共 ${domains.length} 个域名`;
    controls.domainStats.replaceChildren(...domains.map(({ domain, count }) =>
      el("li", {}, el("button", {
        type: "button",
        dataset: { domain },
        ariaLabel: `${domain}，${count} 个标签`,
      }, el("span", {}, domain), el("strong", {}, String(count)))),
    ));
    renderDomainMatchCount();
  }

  function renderDomainMatchCount() {
    const domain = normalizeDomain(controls.domainInput.value);
    const count = domain ? tabsInTargetContext().filter((tab) => matchesDomain(
      tab.url || tab.pendingUrl,
      domain,
      controls.includeSubdomains.checked,
    )).length : 0;
    controls.domainMatchCount.textContent = `${count} 个匹配`;
    controls.moveDomainButton.disabled = !count;
  }

  function tabsInTargetContext() {
    const target = tabs.find((tab) => tab.windowId === Number(controls.sortWindow.value));
    return target ? tabs.filter((tab) => tab.incognito === Boolean(target.incognito)) : [];
  }

  function renderList() {
    const columns = el("div", { className: "data-header tabs-columns" },
      el("span", {}, "选择"), el("span", {}, "标签页"), el("span", {}, "窗口"), el("span", {}, "分组"), el("span", {}, "状态"), el("span", {}, "操作"),
    );
    const body = el("div", { className: "data-body" });
    if (!tabs.length) body.append(context.renderState("empty", "暂无标签页"));
    else if (!visible.length) body.append(context.renderState("no-results", "没有符合条件的标签页", "调整搜索词或筛选条件后重试。"));
    else {
      let lastWindow;
      for (const tab of visible) {
        if (controls.view.value === "windows" && tab.windowId !== lastWindow) {
          const index = windows.findIndex((win) => win.id === tab.windowId);
          body.append(el("div", { className: "window-band" }, `窗口 ${index + 1}${windows[index]?.focused ? " · 当前" : ""}`));
          lastWindow = tab.windowId;
        }
        const checkbox = el("input", { type: "checkbox", checked: selection.has(tab.id), ariaLabel: `选择 ${tab.title || "无标题标签"}` });
        checkbox.addEventListener("change", () => { selection.toggle(tab.id, checkbox.checked); renderRows(); });
        const host = normalizeDomain(tab.url || tab.pendingUrl || "") || "浏览器页面";
        const status = [tab.active && "当前", tab.pinned && "固定", tab.audible && "声音", tab.discarded && "休眠"].filter(Boolean).join(" · ") || "普通";
        body.append(el("div", { className: "data-row tabs-columns" },
          checkbox,
          el("div", { className: "cell-main" }, el("strong", {}, tab.title || "无标题标签"), el("span", {}, tab.url || tab.pendingUrl || "内部页面")),
          el("span", {}, `窗口 ${windows.findIndex((win) => win.id === tab.windowId) + 1}`),
          el("span", {}, tab.groupId >= 0 ? `组 ${tab.groupId}` : "未分组"),
          el("span", {}, status),
          el("div", { className: "row-actions" }, el("button", { type: "button", title: `切换到 ${host}`, onClick: () => activate(tab) }, "切换")),
        ));
      }
    }
    list.replaceChildren(columns, body);
  }

  async function activate(tab) {
    await chrome.tabs.update(tab.id, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
  }

  async function moveSelected(windowId) {
    const moving = selectedTabs().filter((tab) => tab.windowId !== windowId);
    if (!moving.length) return setStatus("所选标签已在目标窗口");
    await moveTabs(moving, windowId);
  }

  async function moveTabs(targets, windowId) {
    const scope = [...targets, ...tabs.filter((tab) => tab.windowId === windowId)];
    if (!(await confirmTabs("移动标签", `将移动 ${targets.length} 个标签到目标窗口。`, "移动", scope))) return;
    let pinnedIndex = tabs.filter((tab) => tab.windowId === windowId && tab.pinned).length;
    const result = await runBatch(targets, (tab) => chrome.tabs.move(tab.id, {
      windowId,
      index: tab.pinned ? pinnedIndex++ : -1,
    }));
    applyBatchSelection(selection, result);
    reportBatch({ title: "移动标签结果", result, labelOf: tabLabel, retry: (failed) => moveTabs(failed, windowId) });
    setStatus(`已移动 ${result.succeeded.length} 个标签，失败 ${result.failed.length} 个`, result.failed.length ? "error" : "success");
    await refresh();
  }

  async function groupSelected() {
    if (!(await requestPermissions(["tabGroups"], "标签分组权限"))) return;
    const selected = selectedTabs();
    const byWindow = new Map();
    for (const tab of selected) byWindow.set(tab.windowId, [...(byWindow.get(tab.windowId) || []), tab]);
    await groupTabs([...byWindow].map(([windowId, groupTabs]) => ({ windowId, tabs: groupTabs })));
  }

  async function groupTabs(groups) {
    const targets = groups.flatMap((group) => group.tabs);
    if (!(await confirmTabs("标签分组", `将按所在窗口为 ${targets.length} 个标签创建分组。`, "分组", targets))) return;
    const result = await runBatch(groups, (group) => chrome.tabs.group({ tabIds: group.tabs.map((tab) => tab.id) }));
    for (const { item } of [...result.succeeded, ...result.stale]) {
      for (const tab of item.tabs) selection.toggle(tab.id, false);
    }
    reportBatch({ title: "标签分组结果", result, labelOf: (group) => `窗口 ${group.windowId} · ${group.tabs.length} 个标签`, retry: groupTabs });
    setStatus(`已完成 ${result.succeeded.length} 个窗口分组，失败 ${result.failed.length} 个`, result.failed.length ? "error" : "success");
    await refresh();
  }

  async function ungroupSelected() {
    if (!(await hasPermissions(["tabGroups"])) && !(await requestPermissions(["tabGroups"], "标签分组权限"))) return;
    const targets = selectedTabs().filter((tab) => tab.groupId >= 0);
    await ungroupTabs(targets);
  }

  async function ungroupTabs(targets) {
    if (!(await confirmTabs("取消标签分组", `将取消 ${targets.length} 个标签的分组。`, "取消分组", targets))) return;
    const result = await runBatch(targets, (tab) => chrome.tabs.ungroup(tab.id));
    applyBatchSelection(selection, result);
    reportBatch({ title: "取消标签分组结果", result, labelOf: tabLabel, retry: ungroupTabs });
    setStatus(`已取消 ${result.succeeded.length} 个标签的分组，失败 ${result.failed.length} 个`, result.failed.length ? "error" : "success");
    await refresh();
  }

  async function closeSelected() {
    const targets = selectedTabs();
    const snapshot = createSnapshot("关闭标签", targets, { versionOf: tabVersion });
    if (!(await confirmAction({ title: "关闭所选标签", message: `将关闭 ${targets.length} 个标签。未保存的页面内容可能丢失。`, confirmLabel: "关闭标签" }))) return;
    const current = await chrome.tabs.query({});
    const check = validateSnapshot(snapshot, current, { versionOf: tabVersion });
    if (!check.valid) return setStatus("部分标签在确认期间已变化，已中止关闭，请重新选择", "error");
    const result = await runBatch(targets, (tab) => chrome.tabs.remove(tab.id));
    applyBatchSelection(selection, result);
    reportBatch({ title: "关闭标签结果", result, labelOf: (tab) => tab.title || tab.url || `标签 ${tab.id}`, retry: closeTabs });
    setStatus(`已关闭 ${result.succeeded.length} 个标签，失败 ${result.failed.length} 个`, result.failed.length ? "error" : "success");
    await refresh();
  }

  async function closeTabs(targets) {
    const current = await chrome.tabs.query({});
    const currentIds = new Set(current.map((tab) => tab.id));
    const retryTargets = targets.filter((tab) => currentIds.has(tab.id));
    if (!retryTargets.length) return setStatus("失败项已不存在", "error");
    const snapshot = createSnapshot("重试关闭标签", retryTargets, { versionOf: tabVersion });
    if (!(await confirmAction({ title: "重试关闭标签", message: `将再次尝试关闭 ${retryTargets.length} 个标签。`, confirmLabel: "重试关闭" }))) return;
    const latest = await chrome.tabs.query({});
    if (!validateSnapshot(snapshot, latest, { versionOf: tabVersion }).valid) return setStatus("标签在确认期间已变化，已中止重试", "error");
    const result = await runBatch(retryTargets, (tab) => chrome.tabs.remove(tab.id));
    applyBatchSelection(selection, result);
    reportBatch({ title: "重试关闭标签结果", result, labelOf: (tab) => tab.title || tab.url || `标签 ${tab.id}`, retry: closeTabs });
    await refresh();
  }

  async function confirmTabs(title, message, confirmLabel, targets) {
    const snapshot = createSnapshot(title, targets, { versionOf: tabVersion });
    if (!(await confirmAction({ title, message, confirmLabel }))) return false;
    const current = await chrome.tabs.query({});
    if (validateSnapshot(snapshot, current, { versionOf: tabVersion }).valid) return true;
    setStatus("标签范围在确认期间已变化，已中止操作，请重新选择", "error");
    return false;
  }

  async function sortWindowTabs(windowId, mode) {
    try {
      const response = await chrome.runtime.sendMessage({ type: "sort-current-window", windowId, mode });
      if (!response.ok) throw new Error(response.error);
      setStatus(`已排序 ${response.count} 个标签`);
      await refresh();
    } catch (error) { showError(error); }
  }

  async function moveDomainToWindow() {
    const domain = normalizeDomain(controls.domainInput.value);
    if (!domain) {
      setStatus("请输入有效域名", "error");
      controls.domainInput.focus();
      return;
    }
    const target = tabs.find((tab) => tab.windowId === Number(controls.sortWindow.value));
    if (!target) return setStatus("目标窗口已关闭", "error");

    controls.moveDomainButton.disabled = true;
    controls.moveDomainButton.textContent = "正在移动…";
    try {
      const response = await chrome.runtime.sendMessage({
        type: "move-domain-to-window",
        domain,
        includeSubdomains: controls.includeSubdomains.checked,
        incognito: target.incognito,
      });
      if (!response.ok) throw new Error(response.error);
      setStatus(`已移动 ${response.count} 个标签`);
      await refresh();
    } catch (error) {
      showError(error);
    } finally {
      controls.moveDomainButton.textContent = "移到新窗口";
      renderDomainMatchCount();
    }
  }

  async function mergeWindows(windowId) {
    const target = tabs.find((tab) => tab.windowId === windowId);
    if (!target) return setStatus("目标窗口已关闭", "error");
    const relevant = tabs.filter((tab) => tab.incognito === Boolean(target.incognito));
    const snapshot = createSnapshot("合并窗口", relevant, { versionOf: tabVersion });
    if (!(await confirmAction({ title: "合并所有窗口", message: `将把 ${relevant.length} 个标签集中到目标窗口，其他空窗口会由 Chrome 关闭。`, confirmLabel: "合并窗口" }))) return;
    const current = (await chrome.tabs.query({})).filter((tab) => tab.incognito === Boolean(target.incognito));
    if (!validateSnapshot(snapshot, current, { versionOf: tabVersion }).valid) return setStatus("窗口内容在确认期间已变化，已中止合并", "error");
    try {
      const response = await chrome.runtime.sendMessage({ type: "merge-all-tabs-to-window", windowId, incognito: target.incognito });
      if (!response.ok) throw new Error(response.error);
      setStatus(response.count ? `已合并 ${response.count} 个标签` : "所有标签已在目标窗口");
      await refresh();
    } catch (error) { showError(error); }
  }

  function selectedTabs() {
    return tabs.filter((tab) => selection.has(tab.id));
  }

  function tabLabel(tab) {
    return tab.title || tab.url || `标签 ${tab.id}`;
  }

  function bindChromeEvents() {
    for (const event of [chrome.tabs.onCreated, chrome.tabs.onRemoved, chrome.tabs.onUpdated, chrome.tabs.onMoved, chrome.tabs.onAttached, chrome.tabs.onDetached, chrome.windows.onCreated, chrome.windows.onRemoved, chrome.windows.onFocusChanged]) {
      event.addListener(refreshSoon);
      listeners.push([event, refreshSoon]);
    }
  }

  function destroy() {
    for (const [event, listener] of listeners) event.removeListener(listener);
    listeners.length = 0;
  }

  function field(label, control, grow = false) {
    return el("label", { className: `field${grow ? " grow" : ""}` }, el("span", {}, label), control);
  }

  function metric(label, value) {
    return el("span", { className: "summary-item" }, label, el("strong", {}, String(value)));
  }

  function select(labels, values) {
    return el("select", {}, ...labels.map((label, index) => el("option", { value: values[index] }, label)));
  }

  function showError(error) {
    setStatus(errorMessage(error), "error");
  }
}
