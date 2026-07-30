import { matchesDomain, normalizeDomain, sortTabs } from "./tab-utils.mjs";
import { addVisit, getAllVisits, getPagesMissingEmbeddings, saveEmbedding, updatePageTitle } from "./trail-db.mjs";
import { embedTexts, embeddingText } from "./semantic-search.mjs";

chrome.history?.onVisited.addListener((item) => {
  void recordTrailVisit(item).catch((error) => console.error("保存浏览足迹失败", error));
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  handleMessage(message)
    .then((result) => sendResponse({ ok: true, ...result }))
    .catch((error) =>
      sendResponse({ ok: false, error: error.message || "操作失败" }),
    );
  return true;
});

async function handleMessage(message) {
  if (message.type === "trail-embed-query") {
    try {
      const [embedding] = await embedTexts([message.text]);
      return { embedding };
    } catch {
      return { embedding: null };
    }
  }

  if (message.type === "trail-backfill-embeddings") {
    return prepareTrailSearch();
  }

  if (message.type === "sort-current-window") {
    return sortCurrentWindow(message.windowId, message.mode);
  }

  if (message.type === "move-domain-to-window") {
    return moveDomainToWindow(
      message.domain,
      message.includeSubdomains,
      message.incognito,
    );
  }

  if (message.type === "merge-all-tabs-to-window") {
    return mergeAllTabsToWindow(
      message.windowId,
      message.incognito,
    );
  }

  throw new Error("未知操作");
}

async function recordTrailVisit(item) {
  const { trailInitialized = false, recordingPaused = false } = await chrome.storage.local.get([
    "trailInitialized",
    "recordingPaused",
  ]);
  if (!trailInitialized || recordingPaused) return;

  const page = await addVisit({
    url: item.url,
    title: item.title || "",
    visitedAt: item.lastVisitTime || Date.now(),
  });
  if (!page) return;

  setTimeout(() => void recoverTrailTitle(page.url).catch((error) => console.error("更新足迹标题失败", error)), 1000);
  const text = embeddingText(page);
  if (page.embedding && page.embeddingText === text) return;
  try {
    const [embedding] = await embedTexts([text]);
    await saveEmbedding(page.url, embedding, text);
  } catch {
    // The page is saved first; opening the module retries missing embeddings.
  }
}

async function prepareTrailSearch() {
  const titles = await backfillTrailTitles();
  try {
    return { count: await backfillTrailEmbeddings(), titles, available: true };
  } catch {
    return { count: 0, titles, available: false };
  }
}

async function backfillTrailTitles() {
  const pages = (await getAllVisits()).filter((page) => !page.title);
  const results = await Promise.all(pages.map((page) => recoverTrailTitle(page.url)));
  return results.filter(Boolean).length;
}

async function recoverTrailTitle(url) {
  const matches = await chrome.history.search({ text: url, startTime: 0, maxResults: 10 });
  const match = matches.find((item) => item.url === url && item.title?.trim());
  if (!match) return false;
  return Boolean(await updatePageTitle(url, match.title));
}

async function backfillTrailEmbeddings() {
  let total = 0;
  while (true) {
    const pages = await getPagesMissingEmbeddings();
    if (!pages.length) {
      if (!total) await embedTexts(["连接测试"]);
      return total;
    }
    const texts = pages.map(embeddingText);
    const embeddings = await embedTexts(texts);
    await Promise.all(pages.map((page, index) => saveEmbedding(page.url, embeddings[index], texts[index])));
    total += pages.length;
  }
}

async function sortCurrentWindow(windowId, mode) {
  if (!["domain", "title", "recent"].includes(mode)) {
    throw new Error("无效的排序方式");
  }

  if (!Number.isInteger(windowId)) throw new Error("无效的窗口");

  const tabs = await chrome.tabs.query({ windowId });
  const pinnedCount = tabs.filter((tab) => tab.pinned).length;
  const sortableTabs = sortTabs(
    tabs.filter((tab) => !tab.pinned),
    mode,
  );

  if (sortableTabs.length > 1) {
    await chrome.tabs.move(
      sortableTabs.map((tab) => tab.id),
      { windowId, index: pinnedCount },
    );
  }

  return { count: sortableTabs.length };
}

async function moveDomainToWindow(value, includeSubdomains, incognito) {
  const domain = normalizeDomain(value);
  if (!domain) throw new Error("请输入有效域名");

  const tabs = (await chrome.tabs.query({})).filter(
    (tab) =>
      tab.id !== undefined &&
      tab.incognito === Boolean(incognito) &&
      matchesDomain(tab.url || tab.pendingUrl, domain, includeSubdomains),
  );
  if (!tabs.length) throw new Error("没有找到匹配标签");

  tabs.sort((left, right) =>
    left.windowId === right.windowId
      ? left.index - right.index
      : left.windowId - right.windowId,
  );

  const pinnedTabs = tabs.filter((tab) => tab.pinned);
  const unpinnedTabs = tabs.filter((tab) => !tab.pinned);
  const [firstTab, ...remainingTabs] = [...pinnedTabs, ...unpinnedTabs];
  const targetWindow = await chrome.windows.create({
    tabId: firstTab.id,
    focused: false,
  });

  if (firstTab.pinned) {
    await chrome.tabs.update(firstTab.id, { pinned: true });
  }

  const remainingPinnedTabs = remainingTabs.filter((tab) => tab.pinned);
  if (remainingPinnedTabs.length) {
    await chrome.tabs.move(
      remainingPinnedTabs.map((tab) => tab.id),
      { windowId: targetWindow.id, index: 1 },
    );
    for (const tab of remainingPinnedTabs) {
      await chrome.tabs.update(tab.id, { pinned: true });
    }
  }

  const remainingUnpinnedTabs = remainingTabs.filter((tab) => !tab.pinned);
  if (remainingUnpinnedTabs.length) {
    await chrome.tabs.move(
      remainingUnpinnedTabs.map((tab) => tab.id),
      { windowId: targetWindow.id, index: -1 },
    );
  }

  await chrome.windows.update(targetWindow.id, { focused: true });
  return { count: tabs.length };
}

async function mergeAllTabsToWindow(windowId, incognito) {
  if (!Number.isInteger(windowId)) throw new Error("无效的窗口");

  const tabs = (await chrome.tabs.query({})).filter(
    (tab) => tab.id !== undefined && tab.incognito === Boolean(incognito),
  );
  const targetTabs = tabs.filter((tab) => tab.windowId === windowId);
  if (!targetTabs.length) throw new Error("当前窗口已关闭");

  const movingTabs = tabs
    .filter((tab) => tab.windowId !== windowId)
    .sort((left, right) =>
      left.windowId === right.windowId
        ? left.index - right.index
        : left.windowId - right.windowId,
    );
  const pinnedTabs = movingTabs.filter((tab) => tab.pinned);
  const unpinnedTabs = movingTabs.filter((tab) => !tab.pinned);

  if (pinnedTabs.length) {
    await chrome.tabs.move(
      pinnedTabs.map((tab) => tab.id),
      {
        windowId,
        index: targetTabs.filter((tab) => tab.pinned).length,
      },
    );
    for (const tab of pinnedTabs) {
      await chrome.tabs.update(tab.id, { pinned: true });
    }
  }

  if (unpinnedTabs.length) {
    await chrome.tabs.move(
      unpinnedTabs.map((tab) => tab.id),
      { windowId, index: -1 },
    );
  }

  return { count: movingTabs.length, total: tabs.length };
}
