import { SelectionModel, applyBatchSelection, createSnapshot, debounce, errorMessage, runBatch, safeHttpUrl, validateSnapshot } from "../manager-state.mjs";

const nodeVersion = (node) => [node.parentId || "", node.index ?? -1, node.title || "", node.url || ""].join("|");

export function createModule(context) {
  const { chrome, el, root, setStatus, requestPermissions, hasPermissions, permissionView, renderState, confirmAction, openHttpUrl, reportBatch } = context;
  const selection = new SelectionModel();
  const listeners = [];
  let nodes = [];
  let visible = [];
  let folders = [];
  let search, parentFilter, view, list, summary, selectionBar;
  const refreshSoon = debounce(() => refresh().catch(showError));

  return { mount, refresh, destroy };

  async function mount() {
    if (!(await hasPermissions(["bookmarks"]))) {
      root.replaceChildren(permissionView({
        title: "允许管理书签",
        description: "用于浏览书签树，并在你操作时编辑、移动或删除书签。永久根目录不会被修改。",
        permissions: "书签权限",
        onGrant: async () => { if (await requestPermissions(["bookmarks"], "书签权限")) await mount(); },
      }));
      return;
    }
    search = el("input", { type: "search", placeholder: "标题或网址" });
    parentFilter = el("select", {});
    view = select(["列表视图", "树形视图"], ["list", "tree"]);
    search.addEventListener("input", render);
    parentFilter.addEventListener("change", render);
    view.addEventListener("change", render);
    summary = el("div", { className: "summary-strip" });
    selectionBar = el("div", { className: "selection-bar" });
    list = el("div", { className: "data-panel" });
    root.replaceChildren(el("section", { className: "module-layout" },
      el("div", { className: "module-intro" }, el("p", {}, "文件夹删除会同时删除其全部后代；移动操作会阻止形成循环目录。")),
      el("div", { className: "toolbar" }, field("搜索", search, true), field("所在文件夹", parentFilter), field("视图", view)),
      summary, selectionBar, list,
    ));
    bindEvents();
    await refresh();
  }

  async function refresh() {
    if (!(await hasPermissions(["bookmarks"]))) return mount();
    const tree = await chrome.bookmarks.getTree();
    nodes = flatten(tree);
    folders = nodes.filter((node) => !node.url);
    const stale = selection.reconcile(nodes.map((node) => node.id));
    if (stale.length) setStatus(`${stale.length} 个已选书签已不存在，已从选择中移除`, "error");
    const oldParent = parentFilter.value;
    parentFilter.replaceChildren(el("option", { value: "all" }, "全部文件夹"), ...folders.map((folder) => el("option", { value: folder.id }, folder.path || folder.title || "根目录")));
    parentFilter.value = [...parentFilter.options].some((option) => option.value === oldParent) ? oldParent : "all";
    render();
  }

  function render() {
    const query = search.value.trim().toLocaleLowerCase("zh-CN");
    visible = nodes.filter((node) => {
      if (!node.parentId) return false;
      const inFolder = parentFilter.value === "all" || node.parentId === parentFilter.value || (view.value === "tree" && isBelow(node, parentFilter.value));
      return inFolder && (!query || `${node.title || ""} ${node.url || ""}`.toLocaleLowerCase("zh-CN").includes(query));
    });
    summary.replaceChildren(metric("书签", nodes.filter((node) => node.url).length), metric("文件夹", folders.filter((node) => node.parentId).length), metric("当前结果", visible.length));
    renderSelection();
    const body = el("div", { className: "data-body" });
    if (nodes.length <= 1) body.append(renderState("empty", "暂无书签"));
    else if (!visible.length) body.append(renderState("no-results", "没有符合条件的书签或文件夹"));
    else for (const node of visible) body.append(row(node));
    list.replaceChildren(el("div", { className: "data-header bookmark-columns" }, el("span", {}, "选择"), el("span", {}, "名称"), el("span", {}, "位置"), el("span", {}, "类型"), el("span", {}, "操作")), body);
  }

  function row(node) {
    const protectedNode = isProtected(node);
    const checkbox = el("input", { type: "checkbox", checked: selection.has(node.id), disabled: protectedNode, ariaLabel: `选择 ${node.title || "未命名文件夹"}` });
    checkbox.addEventListener("change", () => { selection.toggle(node.id, checkbox.checked); render(); });
    const name = el("div", { className: "cell-main", style: view.value === "tree" ? `padding-left:${Math.max(0, node.depth - 1) * 14}px` : "" },
      el("strong", {}, `${node.url ? "☆" : "▸"} ${node.title || "未命名"}`),
      node.url ? el("span", {}, node.url) : el("span", {}, `${descendantCount(node.id)} 个后代`),
    );
    return el("div", { className: "data-row bookmark-columns" }, checkbox, name,
      el("span", {}, nodes.find((item) => item.id === node.parentId)?.title || "根目录"),
      el("span", {}, node.url ? "书签" : protectedNode ? "系统文件夹" : "文件夹"),
      el("div", { className: "row-actions" },
        node.url ? el("button", { type: "button", onClick: () => openHttpUrl(node.url).catch(showError) }, "打开") : null,
        el("button", { type: "button", disabled: protectedNode, onClick: () => edit(node) }, "编辑"),
        el("button", { type: "button", className: "quiet-danger", disabled: protectedNode, onClick: () => removeNodes([node]) }, "删除"),
      ),
    );
  }

  function renderSelection() {
    const selected = nodes.filter((node) => selection.has(node.id) && !isProtected(node));
    const visibleIds = visible.filter((node) => !isProtected(node)).map((node) => node.id);
    const destinations = folders.filter((node) => node.parentId && node.id !== "0");
    const destination = select(destinations.map((node) => node.path || node.title || "根目录"), destinations.map((node) => node.id));
    selectionBar.replaceChildren(
      el("span", { className: "selection-meta" }, `${selected.length} 项已选择${selection.hiddenCount(visibleIds) ? ` · ${selection.hiddenCount(visibleIds)} 项不在当前结果` : ""}`),
      el("button", { type: "button", onClick: () => { selection.selectVisible(visibleIds); render(); } }, "全选当前结果"),
      el("button", { type: "button", disabled: !selected.length, onClick: () => { selection.clearVisible(visibleIds); render(); } }, "取消当前结果"),
      destination,
      el("button", { type: "button", disabled: !selected.length, onClick: () => moveNodes(selected, destination.value) }, "移动"),
      el("button", { type: "button", className: "quiet-danger", disabled: !selected.length, onClick: () => removeNodes(selected) }, "删除所选"),
    );
  }

  async function edit(node) {
    const title = window.prompt("书签名称", node.title || "");
    if (title === null) return;
    const changes = { title: title.trim() || node.title || "未命名" };
    if (node.url) {
      const url = window.prompt("书签网址（仅支持 HTTP/HTTPS）", node.url);
      if (url === null) return;
      const safe = safeHttpUrl(url);
      if (!safe) return setStatus("书签网址必须是有效的 HTTP(S) 地址", "error");
      changes.url = safe;
    }
    try { await chrome.bookmarks.update(node.id, changes); setStatus("书签已更新"); await refresh(); }
    catch (error) { showError(error); }
  }

  async function moveNodes(targets, parentId) {
    const invalid = targets.some((node) => node.id === parentId || (!node.url && isDescendantOf(parentId, node.id)));
    if (invalid) return setStatus("不能把文件夹移动到自身或其后代中", "error");
    const destination = nodes.find((node) => node.id === parentId);
    const snapshot = createSnapshot("移动书签", targets, { versionOf: nodeVersion });
    if (!(await confirmAction({ title: "移动书签", message: `将移动 ${targets.length} 项到“${destination?.title || "目标文件夹"}”。`, confirmLabel: "移动" }))) return;
    const current = flatten(await chrome.bookmarks.getTree());
    if (!current.some((node) => node.id === parentId) || !validateSnapshot(snapshot, current, { versionOf: nodeVersion }).valid) return setStatus("书签或目标文件夹在确认期间已变化，已中止移动", "error");
    const result = await runBatch(targets, async (node) => {
      const [current] = await chrome.bookmarks.get(node.id);
      if (!current) return { stale: true, reason: "书签已不存在" };
      return chrome.bookmarks.move(node.id, { parentId });
    });
    applyBatchSelection(selection, result);
    reportBatch({ title: "移动书签结果", result, labelOf: (node) => node.title || node.url || node.id, retry: (failed) => moveNodes(failed, parentId) });
    setStatus(`已移动 ${result.succeeded.length} 项，失败 ${result.failed.length + result.stale.length} 项`, result.failed.length || result.stale.length ? "error" : "success");
    await refresh();
  }

  async function removeNodes(targets) {
    const unique = targets.filter((node) => !targets.some((other) => other.id !== node.id && !other.url && isDescendantOf(node.id, other.id)));
    const descendants = unique.reduce((sum, node) => sum + (node.url ? 0 : descendantCount(node.id)), 0);
    const snapshot = createSnapshot("删除书签", unique, { versionOf: nodeVersion });
    if (!(await confirmAction({ title: "删除书签", message: `将删除 ${unique.length} 个选定项目${descendants ? `，以及文件夹内 ${descendants} 个后代` : ""}。`, confirmLabel: "删除" }))) return;
    const current = flatten(await chrome.bookmarks.getTree());
    if (!validateSnapshot(snapshot, current, { versionOf: nodeVersion }).valid) return setStatus("书签在确认期间已变化，已中止删除", "error");
    const result = await runBatch(unique, (node) => node.url ? chrome.bookmarks.remove(node.id) : chrome.bookmarks.removeTree(node.id));
    applyBatchSelection(selection, result);
    reportBatch({ title: "删除书签结果", result, labelOf: (node) => node.title || node.url || node.id, retry: removeNodes });
    setStatus(`已删除 ${result.succeeded.length} 项，失败 ${result.failed.length} 项`, result.failed.length ? "error" : "success");
    await refresh();
  }

  function flatten(tree) {
    const result = [];
    const walk = (node, depth, path) => {
      const nextPath = node.title ? [...path, node.title] : path;
      result.push({ ...node, depth, path: nextPath.join(" / ") || "根目录" });
      for (const child of node.children || []) walk(child, depth + 1, nextPath);
    };
    for (const rootNode of tree) walk(rootNode, 0, []);
    return result;
  }
  function isProtected(node) { return !node.parentId || node.parentId === "0"; }
  function isDescendantOf(id, ancestorId) { let current = nodes.find((node) => node.id === id); while (current?.parentId) { if (current.parentId === ancestorId) return true; current = nodes.find((node) => node.id === current.parentId); } return false; }
  function isBelow(node, folderId) { return node.id === folderId || isDescendantOf(node.id, folderId); }
  function descendantCount(id) { return nodes.filter((node) => isDescendantOf(node.id, id)).length; }
  function bindEvents() { for (const event of [chrome.bookmarks.onCreated, chrome.bookmarks.onRemoved, chrome.bookmarks.onChanged, chrome.bookmarks.onMoved, chrome.bookmarks.onChildrenReordered]) { event.addListener(refreshSoon); listeners.push([event, refreshSoon]); } }
  function destroy() { for (const [event, listener] of listeners) event.removeListener(listener); }
  function showError(error) { setStatus(errorMessage(error), "error"); }
  function field(label, control, grow = false) { return el("label", { className: `field${grow ? " grow" : ""}` }, el("span", {}, label), control); }
  function metric(label, value) { return el("span", { className: "summary-item" }, label, el("strong", {}, String(value))); }
  function select(labels, values) { return el("select", {}, ...labels.map((label, index) => el("option", { value: values[index] }, label))); }
}
