import { rankPages } from "./semantic-search.mjs";

const DB_NAME = "page-trail-recorder";
const DB_VERSION = 2;
const STORE_NAME = "pages";
const LEGACY_STORE_NAME = "visits";
const BACKUP_FORMAT = "page-trail-recorder";
const BACKUP_VERSION = 1;
const MAX_IMPORT_PAGES = 100_000;
let databasePromise;

function openDatabase() {
  databasePromise ||= new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const database = request.result;
      const pages = database.createObjectStore(STORE_NAME, { keyPath: "url" });
      pages.createIndex("visitedAt", "visitedAt");

      if (!database.objectStoreNames.contains(LEGACY_STORE_NAME)) return;
      const cursorRequest = request.transaction.objectStore(LEGACY_STORE_NAME).openCursor();
      cursorRequest.onsuccess = () => {
        const cursor = cursorRequest.result;
        if (!cursor) return;
        const visit = cursor.value;
        const getRequest = pages.get(visit.url);
        getRequest.onsuccess = () => {
          const existing = getRequest.result;
          pages.put({
            url: visit.url,
            title: visit.title || existing?.title || "",
            firstVisitedAt: Math.min(existing?.firstVisitedAt ?? visit.visitedAt, visit.visitedAt),
            visitedAt: Math.max(existing?.visitedAt ?? 0, visit.visitedAt),
            visitCount: (existing?.visitCount || 0) + 1,
            embedding: null,
            embeddingText: "",
          });
          cursor.continue();
        };
      };
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return databasePromise;
}

export function isRecordableUrl(value) {
  try {
    return ["http:", "https:"].includes(new URL(value).protocol);
  } catch {
    return false;
  }
}

export async function addVisit({ url, title = "", visitedAt = Date.now() }) {
  if (!isRecordableUrl(url)) return null;
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, "readwrite");
    const store = transaction.objectStore(STORE_NAME);
    const request = store.get(url);
    let page;
    request.onsuccess = () => {
      const existing = request.result;
      page = {
        ...existing,
        url,
        title: title.trim() || existing?.title || "",
        firstVisitedAt: existing?.firstVisitedAt ?? visitedAt,
        visitedAt: Math.max(existing?.visitedAt ?? 0, visitedAt),
        visitCount: (existing?.visitCount || 0) + 1,
        embedding: existing?.embedding || null,
        embeddingText: existing?.embeddingText || "",
      };
      store.put(page);
    };
    transaction.oncomplete = () => resolve(page);
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

export function pageWithTitle(page, title) {
  const cleanTitle = title.trim();
  if (!page || !cleanTitle || page.title === cleanTitle) return page;
  return { ...page, title: cleanTitle, embedding: null, embeddingText: "" };
}

export async function updatePageTitle(url, title) {
  if (!isRecordableUrl(url) || !title.trim()) return null;
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, "readwrite");
    const store = transaction.objectStore(STORE_NAME);
    const request = store.get(url);
    let page;
    request.onsuccess = () => {
      page = pageWithTitle(request.result, title);
      if (page && page !== request.result) store.put(page);
    };
    transaction.oncomplete = () => resolve(page || null);
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

export async function saveEmbedding(url, embedding, embeddingText) {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, "readwrite");
    const store = transaction.objectStore(STORE_NAME);
    const request = store.get(url);
    request.onsuccess = () => {
      if (request.result) store.put({ ...request.result, embedding, embeddingText });
    };
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

export async function getPagesMissingEmbeddings(limit = 24) {
  const pages = await getAllVisits();
  return pages.filter((page) => !page.embedding).slice(0, limit);
}

export async function getStats() {
  const pages = await getAllVisits();
  return { pageCount: pages.length, visitCount: pages.reduce((total, page) => total + page.visitCount, 0) };
}

export async function getVisits({ query = "", queryEmbedding = null, limit = 80, offset = 0 } = {}) {
  const pages = await getAllVisits();
  const matches = query.trim() ? rankPages(pages, query, queryEmbedding) : pages;
  return matches.slice(offset, offset + limit);
}

export async function getAllVisits() {
  const database = await openDatabase();
  return transactionDone(database, "readonly", (store) => store.index("visitedAt").getAll())
    .then((pages) => pages.reverse());
}

export async function clearVisits() {
  const database = await openDatabase();
  const storeNames = [STORE_NAME];
  if (database.objectStoreNames.contains(LEGACY_STORE_NAME)) storeNames.push(LEGACY_STORE_NAME);
  await new Promise((resolve, reject) => {
    const transaction = database.transaction(storeNames, "readwrite");
    for (const storeName of storeNames) transaction.objectStore(storeName).clear();
    transaction.oncomplete = resolve;
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

export function createTrailBackup(pages, exportedAt = new Date().toISOString()) {
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt,
    pages: pages.map(({ url, title, firstVisitedAt, visitedAt, visitCount, embedding, embeddingText }) => ({
      url,
      title,
      firstVisitedAt,
      visitedAt,
      visitCount,
      embedding: Array.isArray(embedding) ? embedding : null,
      embeddingText: typeof embeddingText === "string" ? embeddingText : "",
    })),
  };
}

export function parseTrailBackup(value) {
  if (value?.format !== BACKUP_FORMAT || value?.version !== BACKUP_VERSION || !Array.isArray(value?.pages)) {
    throw new Error("不支持的浏览足迹备份文件");
  }
  if (value.pages.length > MAX_IMPORT_PAGES) throw new Error("备份记录超过 10 万条，无法导入");

  const pages = new Map();
  let skipped = 0;
  for (const raw of value.pages) {
    const page = normalizeBackupPage(raw);
    if (!page) {
      skipped += 1;
      continue;
    }
    pages.set(page.url, mergeTrailPage(pages.get(page.url), page));
  }
  return { pages: [...pages.values()], skipped };
}

export function mergeTrailPage(existing, incoming) {
  if (!existing) return incoming;
  const incomingIsNewer = incoming.visitedAt >= existing.visitedAt;
  const title = (incomingIsNewer ? incoming.title : existing.title) || incoming.title || existing.title || "";
  const embeddingText = `${title}\n${incoming.url}`;
  const embeddingSource = [existing, incoming].find((page) => page.embedding && page.embeddingText === embeddingText);
  return {
    url: incoming.url,
    title,
    firstVisitedAt: Math.min(existing.firstVisitedAt, incoming.firstVisitedAt),
    visitedAt: Math.max(existing.visitedAt, incoming.visitedAt),
    visitCount: Math.max(existing.visitCount, incoming.visitCount),
    embedding: embeddingSource?.embedding || null,
    embeddingText: embeddingSource?.embeddingText || "",
  };
}

export async function importTrailBackup(value) {
  const { pages, skipped } = parseTrailBackup(value);
  const database = await openDatabase();
  let added = 0;
  let merged = 0;
  await new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, "readwrite");
    const store = transaction.objectStore(STORE_NAME);
    for (const page of pages) {
      const request = store.get(page.url);
      request.onsuccess = () => {
        request.result ? merged += 1 : added += 1;
        store.put(mergeTrailPage(request.result, page));
      };
    }
    transaction.oncomplete = resolve;
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
  return { imported: pages.length, added, merged, skipped };
}

export function visitsToCsv(visits) {
  const rows = [
    ["最近访问", "首次访问", "访问次数", "标题", "URL"],
    ...visits.map((visit) => [
      new Date(visit.visitedAt).toISOString(),
      new Date(visit.firstVisitedAt).toISOString(),
      visit.visitCount,
      visit.title,
      visit.url,
    ]),
  ];
  return `\uFEFF${rows.map((row) => row.map(csvCell).join(",")).join("\r\n")}`;
}

function csvCell(value) {
  const text = String(value ?? "");
  const safeText = /^[=+\-@]/.test(text) ? `'${text}` : text;
  return `"${safeText.replaceAll('"', '""')}"`;
}

function normalizeBackupPage(raw) {
  if (!raw || !isRecordableUrl(raw.url)) return null;
  const visitedAt = Number(raw.visitedAt);
  const firstVisitedAt = Number(raw.firstVisitedAt);
  const visitCount = Number(raw.visitCount);
  if (!Number.isFinite(visitedAt) || visitedAt <= 0 || !Number.isFinite(firstVisitedAt) || firstVisitedAt <= 0 || !Number.isSafeInteger(visitCount) || visitCount < 1) return null;
  const embedding = Array.isArray(raw.embedding) && raw.embedding.length === 256 && raw.embedding.every(Number.isFinite)
    ? raw.embedding
    : null;
  return {
    url: raw.url,
    title: typeof raw.title === "string" ? raw.title.slice(0, 4_000) : "",
    firstVisitedAt: Math.min(firstVisitedAt, visitedAt),
    visitedAt,
    visitCount,
    embedding,
    embeddingText: embedding && typeof raw.embeddingText === "string" ? raw.embeddingText.slice(0, 8_000) : "",
  };
}

function transactionDone(database, mode, operation) {
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, mode);
    const request = operation(transaction.objectStore(STORE_NAME));
    transaction.oncomplete = () => resolve(request.result);
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}
