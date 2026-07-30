import { getVisits } from "./trail-db.mjs";
import { deriveReadState, errorMessage, safeHttpUrl } from "./manager-state.mjs";
import { trailView, visibleTrailCount } from "./popup-state.mjs";

const elements = {
  actionStatus: document.querySelector("#action-status"),
  list: document.querySelector("#trail-list"),
  managerShortcuts: document.querySelector("#manager-shortcuts"),
  readState: document.querySelector("#read-state"),
  trailCount: document.querySelector("#trail-count"),
};

let trails = [];

initialize();

elements.list.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-index]");
  if (button) openTrail(trails[Number(button.dataset.index)]);
});

elements.managerShortcuts.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-route]");
  if (button) openManager(button.dataset.route);
});

async function initialize() {
  renderState({ loading: true });

  try {
    const { trailInitialized = false } = await chrome.storage.local.get("trailInitialized");
    if (!trailInitialized) {
      renderState({ authorized: false });
      return;
    }

    trails = (await getVisits({ limit: 10 })).map(trailView);
    renderState({ total: trails.length });
    if (trails.length) requestAnimationFrame(fitRows);
  } catch (error) {
    console.error("读取浏览足迹失败", error);
    renderState({ error });
  }
}

function renderState({ loading = false, authorized = true, error = null, total = 0 }) {
  const state = deriveReadState({ loading, authorized, error, total });
  const messages = {
    loading: "正在读取浏览足迹…",
    unauthorized: "浏览足迹尚未启用",
    empty: "还没有浏览足迹",
    error: "暂时无法读取浏览足迹，请稍后重试",
  };

  elements.trailCount.textContent = state === "ready" ? `${total} 条` : "--";
  elements.list.hidden = state !== "ready";
  elements.readState.hidden = state === "ready";
  elements.readState.dataset.state = state;
  if (state !== "ready") elements.readState.textContent = messages[state] || "暂无可显示内容";
  if (state === "ready") renderRows(total);
}

function renderRows(count) {
  const fragment = document.createDocumentFragment();

  trails.slice(0, count).forEach((trail, index) => {
    const item = document.createElement("li");
    const button = document.createElement("button");
    const title = document.createElement("span");
    const meta = document.createElement("span");
    const site = document.createElement("span");
    const time = document.createElement("span");

    item.className = "trail-item";
    button.className = "trail-button";
    button.type = "button";
    button.dataset.index = String(index);
    button.setAttribute("aria-label", `${trail.title}，${trail.site}，${trail.visitedAt}`);
    title.className = "trail-title";
    title.textContent = trail.title;
    meta.className = "trail-meta";
    site.className = "trail-site";
    site.textContent = trail.site;
    time.className = "trail-time";
    time.textContent = trail.visitedAt;
    meta.append(site, time);
    button.append(title, meta);
    item.append(button);
    fragment.append(item);
  });

  elements.list.replaceChildren(fragment);
}

function fitRows() {
  const row = elements.list.firstElementChild;
  if (!row) return;

  const count = visibleTrailCount({
    availableHeight: window.innerHeight
      - document.querySelector(".popup-header").offsetHeight
      - document.querySelector(".popup-footer").offsetHeight,
    rowHeight: row.offsetHeight,
    total: trails.length,
  });
  renderRows(count);
  elements.trailCount.textContent = `${count} 条`;
}

async function openTrail(trail) {
  clearActionStatus();
  const url = safeHttpUrl(trail?.url);
  if (!url) {
    showActionError("无法打开：该足迹地址无效或不安全");
    return;
  }

  try {
    await chrome.tabs.create({ url });
    window.close();
  } catch (error) {
    showActionError(`无法打开网页：${errorMessage(error)}`);
  }
}

async function openManager(route) {
  clearActionStatus();
  const shortcuts = [...elements.managerShortcuts.querySelectorAll("button")];
  shortcuts.forEach((button) => { button.disabled = true; });

  try {
    const managerBaseUrl = chrome.runtime.getURL("manager.html");
    const managerUrl = `${managerBaseUrl}#/${route}`;
    const existing = (await chrome.tabs.query({})).find(
      (tab) => tab.url?.split("#")[0] === managerBaseUrl,
    );

    if (existing?.id !== undefined) {
      await chrome.tabs.update(existing.id, { url: managerUrl, active: true });
      await chrome.windows.update(existing.windowId, { focused: true });
    } else {
      await chrome.tabs.create({ url: managerUrl });
    }
    window.close();
  } catch (error) {
    showActionError(`无法打开功能页面：${errorMessage(error)}`);
    shortcuts.forEach((button) => { button.disabled = false; });
  }
}

function clearActionStatus() {
  elements.actionStatus.hidden = true;
  elements.actionStatus.textContent = "";
  requestAnimationFrame(fitRows);
}

function showActionError(message) {
  elements.actionStatus.hidden = false;
  elements.actionStatus.textContent = message;
  requestAnimationFrame(fitRows);
}
