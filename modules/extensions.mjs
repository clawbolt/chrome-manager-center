import { SelectionModel, applyBatchSelection, debounce, errorMessage, runBatch, safeOptionsUrl } from "../manager-state.mjs";

export function createModule(context) {
  const { chrome, el, root, setStatus, requestPermissions, hasPermissions, permissionView, renderState, reportBatch } = context;
  const selection = new SelectionModel();
  const listeners = [];
  let extensions = [];
  let visible = [];
  let search;
  let status;
  let type;
  let list;
  let summary;
  let selectionBar;
  const refreshSoon = debounce(() => refresh().catch(showError));

  return { mount, refresh, destroy };

  async function mount() {
    if (!(await hasPermissions(["management"]))) {
      root.replaceChildren(permissionView({
        title: "允许管理扩展程序",
        description: "用于读取已安装扩展，并在你点击操作后启用、停用或发起 Chrome 原生卸载确认。",
        permissions: "扩展管理权限",
        onGrant: async () => { if (await requestPermissions(["management"], "扩展管理权限")) await mount(); },
      }));
      return;
    }
    search = el("input", { type: "search", placeholder: "扩展名称或 ID" });
    status = select(["全部状态", "已启用", "已停用"], ["all", "enabled", "disabled"]);
    type = select(["全部类型", "扩展", "应用", "主题"], ["all", "extension", "app", "theme"]);
    for (const control of [search, status, type]) control.addEventListener(control === search ? "input" : "change", render);
    summary = el("div", { className: "summary-strip" });
    selectionBar = el("div", { className: "selection-bar" });
    list = el("div", { className: "data-panel" });
    root.replaceChildren(el("section", { className: "module-layout" },
      el("div", { className: "module-intro" }, el("p", {}, "启用和停用前会重新读取扩展状态。卸载始终交由 Chrome 显示原生确认框。")),
      el("div", { className: "toolbar" }, field("搜索", search, true), field("状态", status), field("类型", type)),
      summary, selectionBar, list,
    ));
    bindEvents();
    await refresh();
  }

  async function refresh() {
    if (!(await hasPermissions(["management"]))) return mount();
    extensions = await chrome.management.getAll();
    const stale = selection.reconcile(extensions.map((item) => item.id));
    if (stale.length) setStatus(`${stale.length} 个已选扩展已不存在，已从选择中移除`, "error");
    render();
  }

  function render() {
    const query = search.value.trim().toLocaleLowerCase("zh-CN");
    visible = extensions.filter((item) =>
      (status.value === "all" || (status.value === "enabled") === item.enabled)
      && (type.value === "all" || item.type === type.value || (type.value === "app" && item.type.endsWith("_app")))
      && (!query || `${item.name} ${item.description || ""} ${item.id}`.toLocaleLowerCase("zh-CN").includes(query)),
    );
    summary.replaceChildren(metric("已安装", extensions.length), metric("已启用", extensions.filter((item) => item.enabled).length), metric("当前结果", visible.length));
    renderSelection();
    const body = el("div", { className: "data-body" });
    if (!extensions.length) body.append(renderState("empty", "没有可管理的扩展"));
    else if (!visible.length) body.append(renderState("no-results", "没有符合条件的扩展"));
    else for (const item of visible) body.append(extensionRow(item));
    list.replaceChildren(
      el("div", { className: "data-header extension-columns" }, el("span", {}, "选择"), el("span", {}, "扩展"), el("span", {}, "类型"), el("span", {}, "状态"), el("span", {}, "操作")),
      body,
    );
  }

  function extensionRow(item) {
    const self = item.id === chrome.runtime.id;
    const checkbox = el("input", { type: "checkbox", checked: selection.has(item.id), disabled: self, ariaLabel: `选择 ${item.name}` });
    checkbox.addEventListener("change", () => { selection.toggle(item.id, checkbox.checked); render(); });
    const toggle = el("button", {
      type: "button",
      disabled: self || (item.enabled && !item.mayDisable),
      onClick: () => setEnabled(item.id, !item.enabled),
    }, item.enabled ? "停用" : "启用");
    return el("div", { className: "data-row extension-columns" },
      checkbox,
      el("div", { className: "cell-main" }, el("strong", {}, item.name), el("span", {}, item.description || item.id)),
      el("span", {}, typeLabel(item.type)),
      el("span", {}, el("span", { className: `status-dot ${item.enabled ? "ok" : ""}` }), item.enabled ? "已启用" : "已停用"),
      el("div", { className: "row-actions" },
        toggle,
        el("button", { type: "button", onClick: () => openOptions(item) }, "设置"),
        el("button", { type: "button", className: "quiet-danger", disabled: self || !item.mayDisable, onClick: () => uninstall(item) }, "卸载"),
      ),
    );
  }

  function renderSelection() {
    const selected = extensions.filter((item) => selection.has(item.id));
    const visibleIds = visible.filter((item) => item.id !== chrome.runtime.id).map((item) => item.id);
    const hidden = selection.hiddenCount(visibleIds);
    selectionBar.replaceChildren(
      el("span", { className: "selection-meta" }, `${selected.length} 个已选择${hidden ? ` · ${hidden} 个不在当前结果` : ""}`),
      el("button", { type: "button", onClick: () => { selection.selectVisible(visibleIds); render(); } }, "全选当前结果"),
      el("button", { type: "button", disabled: !selected.length, onClick: () => { selection.clearVisible(visibleIds); render(); } }, "取消当前结果"),
      el("button", { type: "button", disabled: !selected.length, onClick: () => batchEnabled(selected, true) }, "批量启用"),
      el("button", { type: "button", disabled: !selected.length, onClick: () => batchEnabled(selected, false) }, "批量停用"),
    );
  }

  async function setEnabled(id, enabled) {
    try {
      const current = await chrome.management.get(id);
      if (current.id === chrome.runtime.id) throw new Error("不能在当前页面停用管理中心本身");
      if (!enabled && !current.mayDisable) throw new Error("Chrome 不允许停用此扩展");
      if (current.enabled === enabled) return setStatus(enabled ? "扩展已经启用" : "扩展已经停用");
      await chrome.management.setEnabled(id, enabled);
      setStatus(enabled ? "扩展已启用" : "扩展已停用");
      await refresh();
    } catch (error) { showError(error); }
  }

  async function batchEnabled(items, enabled) {
    const result = await runBatch(items, async (item) => {
      const current = await chrome.management.get(item.id);
      if (current.id === chrome.runtime.id || (!enabled && !current.mayDisable)) throw new Error("Chrome 不允许此操作");
      if (current.enabled !== enabled) await chrome.management.setEnabled(item.id, enabled);
    });
    applyBatchSelection(selection, result);
    reportBatch({
      title: enabled ? "批量启用结果" : "批量停用结果",
      result,
      labelOf: (item) => item.name,
      retry: (failed) => batchEnabled(failed, enabled),
    });
    setStatus(`完成 ${result.succeeded.length} 项，失败 ${result.failed.length} 项`, result.failed.length ? "error" : "success");
    await refresh();
  }

  async function uninstall(item) {
    try {
      await chrome.management.uninstall(item.id, { showConfirmDialog: true });
      setStatus(`已卸载 ${item.name}`);
      await refresh();
    } catch (error) {
      try {
        await chrome.management.get(item.id);
        setStatus("已取消卸载");
      } catch {
        showError(error);
      }
    }
  }

  async function openOptions(item) {
    const url = safeOptionsUrl(item.optionsUrl, item.id);
    await chrome.tabs.create({ url: url || `chrome://extensions/?id=${item.id}` });
  }

  function bindEvents() {
    for (const event of [chrome.management.onInstalled, chrome.management.onUninstalled, chrome.management.onEnabled, chrome.management.onDisabled]) {
      event.addListener(refreshSoon); listeners.push([event, refreshSoon]);
    }
  }
  function destroy() { for (const [event, listener] of listeners) event.removeListener(listener); }
  function showError(error) { setStatus(errorMessage(error), "error"); }
  function field(label, control, grow = false) { return el("label", { className: `field${grow ? " grow" : ""}` }, el("span", {}, label), control); }
  function metric(label, value) { return el("span", { className: "summary-item" }, label, el("strong", {}, String(value))); }
  function select(labels, values) { return el("select", {}, ...labels.map((label, index) => el("option", { value: values[index] }, label))); }
  function typeLabel(value) { return ({ extension: "扩展", hosted_app: "托管应用", packaged_app: "应用", theme: "主题", app: "应用" })[value] || value; }
}
