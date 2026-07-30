import { errorMessage, safeHttpUrl } from "./manager-state.mjs";

const ROUTES = {
  home: { title: "首页", kicker: "管理中心", icon: "⌂", description: "查看各管理模块的可用状态。" },
  tabs: { title: "标签页与窗口", kicker: "浏览会话", icon: "▤", description: "查找、整理、分组和移动标签页。" },
  extensions: { title: "扩展程序", kicker: "浏览器能力", icon: "◇", description: "查看和管理已安装扩展。", permissions: ["management"] },
  history: { title: "历史记录", kicker: "Chrome 数据", icon: "◷", description: "查找和整理 Chrome 自带历史记录。", permissions: ["history"] },
  trail: { title: "浏览足迹", kicker: "本地轨迹", icon: "◎", description: "独立记录启用后访问的网页并支持本地语义搜索。", permissions: ["history"] },
  bookmarks: { title: "书签", kicker: "收藏内容", icon: "☆", description: "浏览、搜索、编辑和整理书签。", permissions: ["bookmarks"] },
  downloads: { title: "下载", kicker: "本机文件", icon: "⇩", description: "查找下载并清理下载列表记录。", permissions: ["downloads"] },
  privacy: { title: "隐私与网站数据", kicker: "清理数据", icon: "◉", description: "按时间和来源清理 Chrome 保存的数据。", permissions: ["browsingData"] },
  "site-settings": { title: "网站权限与存储", kicker: "站点控制", icon: "⚙", description: "查看有效权限并管理本扩展创建的规则。", permissions: ["contentSettings", "storage"] },
};

const root = document.querySelector("#module-root");
const pageTitle = document.querySelector("#page-title");
const pageKicker = document.querySelector("#page-kicker");
const refreshButton = document.querySelector("#refresh-button");
const liveStatus = document.querySelector("#live-status");
const batchResult = document.querySelector("#batch-result");
const dialog = document.querySelector("#confirm-dialog");
let activeModule;
let activeRoute;
let statusTimer;
let routeGeneration = 0;

const context = {
  chrome,
  root,
  el,
  setStatus,
  confirmAction,
  hasPermissions,
  requestPermissions,
  permissionView,
  renderState,
  openHttpUrl,
  reportBatch,
};

window.addEventListener("hashchange", () => route().catch((error) => setStatus(errorMessage(error), "error")));
window.addEventListener("focus", () => activeModule?.refresh?.().catch((error) => setStatus(errorMessage(error), "error")));
chrome.permissions.onAdded.addListener(() => route(true).catch((error) => setStatus(errorMessage(error), "error")));
chrome.permissions.onRemoved.addListener(() => route(true).catch((error) => setStatus(errorMessage(error), "error")));
refreshButton.addEventListener("click", async () => {
  refreshButton.disabled = true;
  try {
    await activeModule?.refresh?.();
    setStatus("当前模块已刷新");
  } catch (error) {
    setStatus(errorMessage(error), "error");
  } finally {
    refreshButton.disabled = false;
  }
});

route();

async function route(preserveFocus = false) {
  const requested = location.hash.match(/^#\/([a-z-]+)$/)?.[1] || "home";
  const routeName = ROUTES[requested] ? requested : "home";
  if (activeRoute === routeName && preserveFocus && activeModule) {
    await activeModule?.refresh?.();
    return;
  }
  const generation = ++routeGeneration;

  clearBatchResult();
  activeModule?.destroy?.();
  activeModule = null;
  activeRoute = routeName;
  const meta = ROUTES[routeName];
  pageTitle.textContent = meta.title;
  pageKicker.textContent = meta.kicker;
  document.title = `${meta.title} · Chrome 管理中心`;
  for (const link of document.querySelectorAll("[data-route]")) {
    if (link.dataset.route === routeName) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  document.querySelector(`#primary-nav [data-route="${routeName}"]`)
    ?.scrollIntoView({ block: "nearest", inline: "center" });

  root.replaceChildren(renderState("loading", "正在加载模块…"));
  try {
    const nextModule = routeName === "home"
      ? createHomeModule(context)
      : await loadModule(routeName);
    if (generation !== routeGeneration) {
      nextModule.destroy?.();
      return;
    }
    activeModule = nextModule;
    await nextModule.mount(root);
    if (generation !== routeGeneration) {
      nextModule.destroy?.();
      await activeModule?.refresh?.();
      return;
    }
    if (!preserveFocus) root.focus({ preventScroll: true });
  } catch (error) {
    if (generation !== routeGeneration) return;
    console.error("模块加载失败", error);
    root.replaceChildren(renderState("error", "模块加载失败", "请刷新后重试；如果问题持续，请在扩展管理页重新加载本扩展。"));
  }
}

async function loadModule(routeName) {
  const files = {
    tabs: "tabs",
    extensions: "extensions",
    history: "history",
    trail: "trail",
    bookmarks: "bookmarks",
    downloads: "downloads",
    privacy: "site-data",
    "site-settings": "site-data",
  };
  const module = await import(`./modules/${files[routeName]}.mjs`);
  return module.createModule(context, routeName);
}

function createHomeModule(ctx) {
  let mountedRoot;
  return {
    async mount(target) {
      mountedRoot = target;
      await this.refresh();
    },
    async refresh() {
      if (!mountedRoot) return;
      const layout = el("section", { className: "module-layout" });
      const intro = el("div", { className: "module-intro" },
        el("p", {}, "需要执行受限操作时，管理中心会在对应模块内说明用途并请求权限。权限可以随时在 Chrome 扩展设置中撤销。"),
      );
      const grid = el("div", { className: "module-grid" });
      const tabCount = (await chrome.tabs.query({})).length;

      for (const [name, meta] of Object.entries(ROUTES)) {
        if (name === "home") continue;
        const authorized = await hasPermissions(meta.permissions || []);
        const state = name === "tabs"
          ? `${tabCount} 个标签`
          : authorized ? "可用" : "按需授权";
        grid.append(el("a", { className: "module-card", href: `#/${name}` },
          el("span", { className: "module-card-icon", ariaHidden: "true" }, meta.icon),
          el("span", {}, el("strong", {}, meta.title), el("small", {}, meta.description)),
          el("span", { className: "module-card-state" }, state),
        ));
      }
      layout.append(intro, grid);
      mountedRoot.replaceChildren(layout);
    },
  };
}

async function hasPermissions(permissions = []) {
  return !permissions.length || chrome.permissions.contains({ permissions });
}

async function requestPermissions(permissions, label) {
  if (await hasPermissions(permissions)) return true;
  const granted = await chrome.permissions.request({ permissions });
  setStatus(granted ? `已允许${label}` : `未允许${label}`, granted ? "success" : "error");
  return granted;
}

function permissionView({ title, description, permissions, onGrant }) {
  return el("section", { className: "permission-panel" },
    el("h2", {}, title),
    el("p", {}, description),
    el("button", { className: "primary", type: "button", onClick: onGrant }, `允许${permissions}`),
  );
}

function renderState(state, title, description = "") {
  const view = el("div", { className: "state-view", dataset: { state } },
    el("div", {}, el("strong", {}, title), description ? el("p", {}, description) : null),
  );
  return view;
}

function el(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attributes)) {
    if (value === undefined || value === null) continue;
    if (key === "className") node.className = value;
    else if (key === "dataset") Object.assign(node.dataset, value);
    else if (key === "ariaHidden") node.setAttribute("aria-hidden", value);
    else if (key === "style") node.style.cssText = value;
    else if (key.startsWith("on") && typeof value === "function") node.addEventListener(key.slice(2).toLowerCase(), value);
    else if (key in node) node[key] = value;
    else node.setAttribute(key, value);
  }
  for (const child of children.flat()) {
    if (child !== null && child !== undefined) node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

function setStatus(message, state = "success") {
  clearTimeout(statusTimer);
  liveStatus.textContent = message;
  liveStatus.dataset.state = state;
  liveStatus.dataset.visible = "true";
  statusTimer = setTimeout(() => { liveStatus.dataset.visible = "false"; }, 3200);
}

function confirmAction({ title = "确认操作", message, confirmLabel = "确认", phrase = "" }) {
  const returnFocus = document.activeElement;
  document.querySelector("#confirm-title").textContent = title;
  document.querySelector("#confirm-message").textContent = message;
  const wrap = document.querySelector("#confirm-input-wrap");
  const input = document.querySelector("#confirm-input");
  const submit = document.querySelector("#confirm-submit");
  submit.textContent = confirmLabel;
  input.value = "";
  wrap.hidden = !phrase;
  if (phrase) wrap.querySelector("span").textContent = `请输入“${phrase}”继续`;
  submit.disabled = Boolean(phrase);
  input.oninput = () => { submit.disabled = input.value !== phrase; };
  dialog.returnValue = "";
  dialog.showModal();
  if (phrase) input.focus();
  return new Promise((resolve) => dialog.addEventListener("close", () => {
    if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
    resolve(dialog.returnValue === "confirm");
  }, { once: true }));
}

function reportBatch({ title, result, labelOf = String, retry }) {
  const groups = [
    ["成功", result.succeeded, "success", ({ item }) => labelOf(item)],
    ["失败", result.failed, "error", ({ item, error }) => `${labelOf(item)}：${error}`],
    ["已失效", result.stale, "stale", ({ item, reason }) => `${labelOf(item)}：${reason}`],
  ];
  const close = el("button", { className: "icon-button", type: "button", title: "关闭结果", ariaLabel: "关闭批处理结果", onClick: clearBatchResult }, "×");
  const body = el("div", { className: "batch-result-body" });
  for (const [label, entries, state, describe] of groups) {
    const section = el("section", { className: `batch-result-group ${state}` },
      el("h3", {}, `${label} ${entries.length}`),
    );
    if (entries.length) section.append(el("ul", {}, ...entries.map((entry) => el("li", {}, describe(entry)))));
    body.append(section);
  }
  const actions = el("div", { className: "batch-result-actions" });
  if (result.failed.length && retry) {
    actions.append(el("button", { type: "button", onClick: async (event) => {
      event.currentTarget.disabled = true;
      const failedItems = result.failed.map(({ item }) => item);
      clearBatchResult();
      try { await retry(failedItems); }
      catch (error) { setStatus(errorMessage(error), "error"); }
    } }, `重试失败项 (${result.failed.length})`));
  }
  actions.append(el("button", { type: "button", onClick: clearBatchResult }, "关闭"));
  batchResult.replaceChildren(el("div", { className: "batch-result-heading" }, el("h2", {}, title), close), body, actions);
  batchResult.hidden = false;
}

function clearBatchResult() {
  batchResult.hidden = true;
  batchResult.replaceChildren();
}

async function openHttpUrl(value) {
  const url = safeHttpUrl(value);
  if (!url) throw new Error("该地址不是可打开的 HTTP(S) 链接");
  return chrome.tabs.create({ url });
}
