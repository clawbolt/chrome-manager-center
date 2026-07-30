export const READ_STATES = Object.freeze([
  "loading",
  "ready",
  "empty",
  "no-results",
  "unauthorized",
  "error",
]);

export function deriveReadState({
  loading = false,
  authorized = true,
  error = null,
  total = 0,
  visible = total,
} = {}) {
  if (loading) return "loading";
  if (!authorized) return "unauthorized";
  if (error) return "error";
  if (total === 0) return "empty";
  return visible === 0 ? "no-results" : "ready";
}

export class SelectionModel {
  #ids = new Set();

  get size() {
    return this.#ids.size;
  }

  has(id) {
    return this.#ids.has(String(id));
  }

  toggle(id, selected) {
    const key = String(id);
    if (selected) this.#ids.add(key);
    else this.#ids.delete(key);
  }

  selectVisible(ids) {
    for (const id of ids) this.#ids.add(String(id));
  }

  clearVisible(ids) {
    for (const id of ids) this.#ids.delete(String(id));
  }

  reconcile(existingIds) {
    const existing = new Set([...existingIds].map(String));
    const removed = [];
    for (const id of this.#ids) {
      if (!existing.has(id)) {
        this.#ids.delete(id);
        removed.push(id);
      }
    }
    return removed;
  }

  hiddenCount(visibleIds) {
    const visible = new Set([...visibleIds].map(String));
    let count = 0;
    for (const id of this.#ids) {
      if (!visible.has(id)) count += 1;
    }
    return count;
  }

  values() {
    return [...this.#ids];
  }
}

export function createSnapshot(operation, items, {
  idOf = (item) => item.id,
  versionOf = (item) => JSON.stringify(item),
  meta = {},
} = {}) {
  return Object.freeze({
    operation,
    createdAt: Date.now(),
    meta: structuredClone(meta),
    entries: items.map((item) => Object.freeze({
      id: String(idOf(item)),
      version: String(versionOf(item)),
    })),
  });
}

export function validateSnapshot(snapshot, currentItems, {
  idOf = (item) => item.id,
  versionOf = (item) => JSON.stringify(item),
} = {}) {
  const current = new Map(
    currentItems.map((item) => [String(idOf(item)), String(versionOf(item))]),
  );
  const changed = snapshot.entries
    .filter(({ id, version }) => current.get(id) !== version)
    .map(({ id }) => id);
  return { valid: changed.length === 0, changed };
}

export async function runBatch(items, action) {
  const succeeded = [];
  const failed = [];
  const stale = [];

  for (const item of items) {
    try {
      const result = await action(item);
      if (result?.stale) stale.push({ item, reason: result.reason || "对象已变化" });
      else succeeded.push({ item, value: result });
    } catch (error) {
      failed.push({ item, error: errorMessage(error) });
    }
  }
  return { succeeded, failed, stale };
}

export function applyBatchSelection(selection, result, idOf = (item) => item.id) {
  for (const { item } of [...result.succeeded, ...result.stale]) {
    selection.toggle(idOf(item), false);
  }
}

export function safeHttpUrl(value) {
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

export function safeOptionsUrl(value, extensionId) {
  try {
    const url = new URL(value);
    return url.protocol === "chrome-extension:" && url.hostname === extensionId
      ? url.href
      : null;
  } catch {
    return null;
  }
}

export function normalizeOrigin(value) {
  const input = value.trim();
  if (!input) return null;
  try {
    const url = new URL(input.includes("://") ? input : `https://${input}`);
    return ["http:", "https:"].includes(url.protocol) ? url.origin : null;
  } catch {
    return null;
  }
}

export function errorMessage(error) {
  return error instanceof Error ? error.message : String(error || "未知错误");
}

export function debounce(callback, delay = 160) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => callback(...args), delay);
  };
}

export function formatDate(value) {
  if (!value) return "未知";
  return new Intl.DateTimeFormat("zh-CN", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}

export function formatBytes(value = 0) {
  if (!Number.isFinite(value) || value <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const index = Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1);
  return `${(value / 1024 ** index).toFixed(index ? 1 : 0)} ${units[index]}`;
}
