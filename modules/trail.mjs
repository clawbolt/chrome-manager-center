import { clearVisits, createTrailBackup, getAllVisits, getStats, getVisits, importTrailBackup, visitsToCsv } from "../trail-db.mjs";
import { debounce, errorMessage } from "../manager-state.mjs";

const PAGE_SIZE = 80;
const MAX_BACKUP_BYTES = 50 * 1024 * 1024;

export function createModule(context) {
  const { chrome, el, root, setStatus, hasPermissions, requestPermissions, permissionView, renderState, confirmAction, openHttpUrl } = context;
  let search, list, summary, loadMoreButton, recordingToggle, recordingLabel, semanticStatus, importInput;
  let offset = 0;
  let renderedDay = "";
  let queryEmbedding = null;
  let refreshId = 0;
  let destroyed = false;
  const refreshSoon = debounce(() => refresh().catch(showError), 160);

  return { mount, refresh, destroy };

  async function mount() {
    destroyed = false;
    const { trailInitialized = false } = await chrome.storage.local.get("trailInitialized");
    if (!trailInitialized) {
      root.replaceChildren(el("section", { className: "permission-panel" },
        el("h2", {}, "启用浏览足迹"),
        el("p", {}, "从启用后开始，把访问过的网页链接保存在本机。不会导入或修改 Chrome 自带历史记录。"),
        el("button", { className: "primary", type: "button", onClick: enableTrail }, "启用浏览足迹"),
      ));
      return;
    }
    if (!(await hasPermissions(["history"]))) {
      root.replaceChildren(permissionView({
        title: "恢复浏览足迹记录",
        description: "历史记录权限已被撤销，需要重新允许才能继续记录以后访问的网页。",
        permissions: "历史记录权限",
        onGrant: async () => { if (await requestPermissions(["history"], "历史记录权限")) await mount(); },
      }));
      return;
    }

    search = el("input", { type: "search", placeholder: "按意思搜索标题或网址", autocomplete: "off" });
    search.addEventListener("input", refreshSoon);
    list = el("div", { className: "data-panel" });
    summary = el("div", { className: "summary-strip" });
    loadMoreButton = el("button", { type: "button", hidden: true, onClick: () => loadMore().catch(showError) }, "加载更多");
    semanticStatus = el("p", { className: "trail-semantic-status", role: "status" }, "正在连接本地语义搜索...");
    importInput = el("input", { type: "file", accept: ".json,application/json", hidden: true });
    importInput.addEventListener("change", () => importBackup().catch(showError));

    const { recordingPaused = false } = await chrome.storage.local.get("recordingPaused");
    recordingToggle = el("input", { type: "checkbox", checked: !recordingPaused, ariaLabel: "记录浏览足迹" });
    recordingLabel = el("strong", {}, "");
    recordingToggle.addEventListener("change", toggleRecording);
    updateRecordingLabel();

    root.replaceChildren(el("section", { className: "module-layout" },
      el("div", { className: "module-intro" },
        el("p", {}, "独立保存启用后的网页访问，同一网址合并累计次数；不会替代或修改 Chrome 自带历史记录。"),
        el("label", { className: "trail-record-switch" }, recordingToggle, recordingLabel),
      ),
      el("div", { className: "toolbar" },
        field("搜索足迹", search, true),
        el("button", { type: "button", onClick: () => importInput.click() }, "导入备份"),
        el("button", { type: "button", onClick: exportBackup }, "导出备份"),
        el("button", { type: "button", onClick: exportCsv }, "导出 CSV"),
        el("button", { className: "quiet-danger", type: "button", onClick: clearAll }, "清空足迹"),
        importInput,
        semanticStatus,
      ),
      summary,
      list,
      el("div", { className: "trail-load-more" }, loadMoreButton),
    ));
    await refresh();
    void prepareSemanticSearch();
  }

  async function enableTrail() {
    if (!(await requestPermissions(["history"], "历史记录权限"))) return;
    await chrome.storage.local.set({ trailInitialized: true, recordingPaused: false });
    setStatus("浏览足迹已启用，只记录之后访问的网页");
    await mount();
  }

  async function refresh() {
    if (!search) return;
    const currentRefreshId = ++refreshId;
    offset = 0;
    renderedDay = "";
    queryEmbedding = await embedQuery(search.value);
    if (destroyed || currentRefreshId !== refreshId) return;
    list.replaceChildren(header(), el("div", { className: "data-body" }));
    await updateCount();
    await loadMore();
  }

  async function loadMore() {
    loadMoreButton.disabled = true;
    const visits = await getVisits({ query: search.value, queryEmbedding, limit: PAGE_SIZE, offset });
    const body = list.querySelector(".data-body");
    if (!visits.length && offset === 0) {
      body.append(renderState(search.value.trim() ? "no-results" : "empty", search.value.trim() ? "没有匹配的浏览足迹" : "还没有浏览足迹", search.value.trim() ? "换个标题、网址或描述试试。" : "打开网页后，记录会出现在这里。"));
    }
    for (const visit of visits) {
      const day = new Date(visit.visitedAt).toLocaleDateString("zh-CN");
      if (!search.value.trim() && day !== renderedDay) {
        body.append(el("div", { className: "trail-day-heading", dataset: { day } }, day));
        renderedDay = day;
      }
      body.append(row(visit));
    }
    offset += visits.length;
    loadMoreButton.hidden = visits.length < PAGE_SIZE;
    loadMoreButton.disabled = false;
  }

  function row(visit) {
    const date = new Date(visit.visitedAt);
    return el("div", { className: "data-row trail-columns" },
      el("span", { className: "trail-time" }, date.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false })),
      el("div", { className: "cell-main" }, el("strong", {}, visit.title || new URL(visit.url).hostname), el("span", {}, visit.url)),
      el("span", {}, visit.visitCount > 1 ? `${visit.visitCount} 次` : "1 次"),
      el("div", { className: "row-actions" }, el("button", { type: "button", onClick: () => openHttpUrl(visit.url).catch(showError) }, "打开")),
    );
  }

  function header() {
    return el("div", { className: "data-header trail-columns" }, el("span", {}, "时间"), el("span", {}, "页面"), el("span", {}, "访问次数"), el("span", {}, "操作"));
  }

  async function updateCount() {
    const { pageCount, visitCount } = await getStats();
    summary.replaceChildren(metric("页面", pageCount), metric("累计访问", visitCount), metric("记录状态", recordingToggle.checked ? "记录中" : "已暂停"));
  }

  async function toggleRecording() {
    await chrome.storage.local.set({ recordingPaused: !recordingToggle.checked });
    updateRecordingLabel();
    await updateCount();
    setStatus(recordingToggle.checked ? "已继续记录浏览足迹" : "已暂停记录浏览足迹");
  }

  function updateRecordingLabel() {
    recordingLabel.textContent = recordingToggle.checked ? "记录中" : "已暂停";
    recordingLabel.dataset.active = String(recordingToggle.checked);
  }

  async function prepareSemanticSearch() {
    try {
      const result = await chrome.runtime.sendMessage({ type: "trail-backfill-embeddings" });
      if (destroyed) return;
      if (result?.titles) await refresh();
      semanticStatus.textContent = result?.available ? "本地语义搜索已就绪" : "Ollama 未运行，当前使用关键词搜索";
      semanticStatus.dataset.ready = String(Boolean(result?.available));
    } catch {
      if (destroyed) return;
      semanticStatus.textContent = "Ollama 未运行，当前使用关键词搜索";
    }
  }

  async function embedQuery(value) {
    const text = value.trim();
    if (!text) return null;
    semanticStatus.textContent = "正在理解搜索内容...";
    try {
      const result = await chrome.runtime.sendMessage({ type: "trail-embed-query", text });
      const ready = Array.isArray(result?.embedding);
      semanticStatus.textContent = ready ? "语义与关键词混合排序" : "Ollama 未运行，当前使用关键词搜索";
      semanticStatus.dataset.ready = String(ready);
      return result?.embedding || null;
    } catch {
      semanticStatus.textContent = "Ollama 未运行，当前使用关键词搜索";
      return null;
    }
  }

  async function exportCsv() {
    const visits = await getAllVisits();
    if (!visits.length) return setStatus("没有可导出的浏览足迹", "error");
    download(visitsToCsv(visits), "text/csv;charset=utf-8", `浏览足迹-${today()}.csv`);
  }

  async function exportBackup() {
    const visits = await getAllVisits();
    if (!visits.length) return setStatus("没有可导出的浏览足迹", "error");
    download(JSON.stringify(createTrailBackup(visits)), "application/json", `浏览足迹备份-${today()}.json`);
  }

  async function importBackup() {
    const file = importInput.files?.[0];
    importInput.value = "";
    if (!file) return;
    if (file.size > MAX_BACKUP_BYTES) throw new Error("备份文件不能超过 50 MB");
    const result = await importTrailBackup(JSON.parse(await file.text()));
    setStatus(`已导入 ${result.imported} 条（新增 ${result.added}，合并 ${result.merged}，跳过 ${result.skipped}）`);
    await refresh();
  }

  async function clearAll() {
    if (!(await confirmAction({ title: "清空浏览足迹", message: "将清空管理中心独立保存的全部浏览足迹，不会删除 Chrome 自带历史记录。此操作无法撤销。", confirmLabel: "清空足迹", phrase: "清空" }))) return;
    await clearVisits();
    setStatus("浏览足迹已清空");
    await refresh();
  }

  function destroy() { destroyed = true; refreshId += 1; }
  function today() { return new Date().toISOString().slice(0, 10); }
  function download(content, type, name) {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([content], { type }));
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 0);
  }
  function showError(error) { setStatus(errorMessage(error), "error"); }
  function field(label, control, grow = false) { return el("label", { className: `field${grow ? " grow" : ""}` }, el("span", {}, label), control); }
  function metric(label, value) { return el("span", { className: "summary-item" }, label, el("strong", {}, String(value))); }
}
