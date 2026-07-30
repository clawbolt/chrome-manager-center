import { timeRange } from "../browser-data.mjs";
import { SelectionModel, applyBatchSelection, createSnapshot, debounce, errorMessage, formatBytes, formatDate, runBatch, safeHttpUrl, validateSnapshot } from "../manager-state.mjs";

const itemVersion = (item) => [item.state, item.filename, item.url, item.endTime || ""].join("|");

export function createModule(context) {
  const { chrome, el, root, setStatus, requestPermissions, hasPermissions, permissionView, renderState, confirmAction, openHttpUrl, reportBatch } = context;
  const selection = new SelectionModel();
  const listeners = [];
  let items = [];
  let visible = [];
  let search, state, exists, preset, list, summary, selectionBar;
  const refreshSoon = debounce(() => refresh().catch(showError));

  return { mount, refresh, destroy };

  async function mount() {
    if (!(await hasPermissions(["downloads"]))) {
      root.replaceChildren(permissionView({
        title: "允许访问下载记录",
        description: "用于查找下载、显示文件位置，并只在你确认后移除 Chrome 下载列表记录。不会删除磁盘文件。",
        permissions: "下载权限",
        onGrant: async () => { if (await requestPermissions(["downloads"], "下载权限")) await mount(); },
      }));
      return;
    }
    search = el("input", { type: "search", placeholder: "文件名或来源网址" });
    state = select(["全部状态", "进行中", "已完成", "已中断"], ["all", "in_progress", "complete", "interrupted"]);
    exists = select(["全部文件", "文件存在", "文件已移除"], ["all", "true", "false"]);
    preset = select(["最近 1 小时", "最近 24 小时", "最近 7 天", "最近 30 天", "全部时间"], ["hour", "day", "week", "month", "all"]);
    preset.value = "all";
    search.addEventListener("input", render);
    state.addEventListener("change", render);
    exists.addEventListener("change", render);
    preset.addEventListener("change", render);
    summary = el("div", { className: "summary-strip" });
    selectionBar = el("div", { className: "selection-bar" });
    list = el("div", { className: "data-panel" });
    root.replaceChildren(el("section", { className: "module-layout" },
      el("div", { className: "module-intro" }, el("p", {}, "“移除记录”只清理 Chrome 下载列表，不会删除本机文件。打开文件权限授权后仍需再次点击。")),
      el("div", { className: "toolbar" }, field("搜索", search, true), field("时间", preset), field("状态", state), field("文件", exists)),
      summary, selectionBar, list,
    ));
    bindEvents();
    await refresh();
  }

  async function refresh() {
    if (!(await hasPermissions(["downloads"]))) return mount();
    items = await chrome.downloads.search({ limit: 1000, orderBy: ["-startTime"] });
    const stale = selection.reconcile(items.map((item) => item.id));
    if (stale.length) setStatus(`${stale.length} 条已选下载记录已不存在，已从选择中移除`, "error");
    render();
  }

  function render() {
    const query = search.value.trim().toLocaleLowerCase("zh-CN");
    const range = timeRange(preset.value);
    visible = items.filter((item) =>
      (state.value === "all" || item.state === state.value)
      && (exists.value === "all" || String(item.exists) === exists.value)
      && Date.parse(item.startTime) >= range.startTime
      && Date.parse(item.startTime) <= range.endTime
      && (!query || `${item.filename} ${item.url} ${item.finalUrl || ""}`.toLocaleLowerCase("zh-CN").includes(query)),
    );
    summary.replaceChildren(metric("下载记录", items.length), metric("已完成", items.filter((item) => item.state === "complete").length), metric("当前结果", visible.length));
    renderSelection();
    const body = el("div", { className: "data-body" });
    if (!items.length) body.append(renderState("empty", "暂无下载记录"));
    else if (!visible.length) body.append(renderState("no-results", "没有符合条件的下载记录"));
    else for (const item of visible) body.append(row(item));
    list.replaceChildren(el("div", { className: "data-header download-columns" }, el("span", {}, "选择"), el("span", {}, "文件"), el("span", {}, "状态"), el("span", {}, "大小"), el("span", {}, "时间"), el("span", {}, "操作")), body);
  }

  function row(item) {
    const checkbox = el("input", { type: "checkbox", checked: selection.has(item.id), ariaLabel: `选择 ${fileName(item.filename)}` });
    checkbox.addEventListener("change", () => { selection.toggle(item.id, checkbox.checked); render(); });
    const status = ({ in_progress: "进行中", complete: "已完成", interrupted: "已中断" })[item.state] || item.state;
    const source = item.referrer || item.url;
    return el("div", { className: "data-row download-columns" }, checkbox,
      el("div", { className: "cell-main" }, el("strong", {}, fileName(item.filename)), el("span", {}, item.filename || item.url)),
      el("span", {}, `${status}${item.exists === false ? " · 文件已移除" : ""}`),
      el("span", {}, formatBytes(item.fileSize || item.totalBytes)),
      el("span", {}, formatDate(item.startTime)),
      el("div", { className: "row-actions" },
        el("button", { type: "button", disabled: item.state !== "complete" || item.exists === false, onClick: () => openFile(item) }, "打开"),
        el("button", { type: "button", disabled: item.exists === false, onClick: async () => {
          try { await chrome.downloads.show(item.id); } catch (error) { showError(error); }
        } }, "位置"),
        el("button", { type: "button", disabled: !safeHttpUrl(source), onClick: () => openHttpUrl(source).catch(showError) }, "来源"),
        el("button", { type: "button", className: "quiet-danger", onClick: () => erase([item]) }, "移除记录"),
      ),
    );
  }

  function renderSelection() {
    const selected = items.filter((item) => selection.has(item.id));
    const visibleIds = visible.map((item) => item.id);
    selectionBar.replaceChildren(
      el("span", { className: "selection-meta" }, `${selected.length} 条已选择${selection.hiddenCount(visibleIds) ? ` · ${selection.hiddenCount(visibleIds)} 条不在当前结果` : ""}`),
      el("button", { type: "button", onClick: () => { selection.selectVisible(visibleIds); render(); } }, "全选当前结果"),
      el("button", { type: "button", disabled: !selected.length, onClick: () => { selection.clearVisible(visibleIds); render(); } }, "取消当前结果"),
      el("button", { type: "button", className: "quiet-danger", disabled: !selected.length, onClick: () => erase(selected) }, "移除所选记录"),
    );
  }

  async function openFile(item) {
    if (!(await hasPermissions(["downloads.open"]))) {
      const granted = await requestPermissions(["downloads.open"], "打开下载文件权限");
      if (granted) setStatus("权限已允许，请再次点击“打开”以打开文件");
      return;
    }
    try { chrome.downloads.open(item.id); }
    catch (error) { showError(error); }
  }

  async function erase(targets) {
    const snapshot = createSnapshot("移除下载记录", targets, { versionOf: itemVersion });
    if (!(await confirmAction({ title: "移除下载列表记录", message: `将从 Chrome 下载列表移除 ${targets.length} 条记录。磁盘上的文件不会被删除。`, confirmLabel: "移除记录" }))) return;
    const current = await chrome.downloads.search({});
    if (!validateSnapshot(snapshot, current, { versionOf: itemVersion }).valid) return setStatus("下载记录在确认期间已变化，已中止操作", "error");
    const result = await runBatch(targets, (item) => chrome.downloads.erase({ id: item.id }));
    applyBatchSelection(selection, result);
    reportBatch({ title: "移除下载记录结果", result, labelOf: (item) => fileName(item.filename), retry: erase });
    setStatus(`已移除 ${result.succeeded.length} 条记录，失败 ${result.failed.length} 条`, result.failed.length ? "error" : "success");
    await refresh();
  }

  function fileName(path) { return path?.split(/[\\/]/).pop() || "未命名下载"; }
  function bindEvents() { for (const event of [chrome.downloads.onCreated, chrome.downloads.onChanged, chrome.downloads.onErased]) { event.addListener(refreshSoon); listeners.push([event, refreshSoon]); } }
  function destroy() { for (const [event, listener] of listeners) event.removeListener(listener); }
  function showError(error) { setStatus(errorMessage(error), "error"); }
  function field(label, control, grow = false) { return el("label", { className: `field${grow ? " grow" : ""}` }, el("span", {}, label), control); }
  function metric(label, value) { return el("span", { className: "summary-item" }, label, el("strong", {}, String(value))); }
  function select(labels, values) { return el("select", {}, ...labels.map((label, index) => el("option", { value: values[index] }, label))); }
}
