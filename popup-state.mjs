import { formatDate, safeHttpUrl } from "./manager-state.mjs";

export const MIN_VISIBLE_TRAILS = 8;
export const MAX_VISIBLE_TRAILS = 10;

export function visibleTrailCount({ availableHeight, rowHeight, total }) {
  if (![availableHeight, rowHeight, total].every(Number.isFinite) || rowHeight <= 0 || total <= 0) {
    return 0;
  }

  const fitting = Math.floor(availableHeight / rowHeight);
  return Math.min(total, MAX_VISIBLE_TRAILS, Math.max(MIN_VISIBLE_TRAILS, fitting));
}

export function trailView(visit = {}) {
  const url = safeHttpUrl(visit.url);
  const site = url ? new URL(url).hostname : "未知网站";
  let visitedAt = "未知";

  try {
    visitedAt = formatDate(visit.visitedAt);
  } catch {
    // Imported databases may contain malformed timestamps.
  }

  return {
    site,
    title: String(visit.title || "").trim() || site,
    url,
    visitedAt,
  };
}
