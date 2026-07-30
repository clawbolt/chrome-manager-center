import { formatDate, safeHttpUrl } from "./manager-state.mjs";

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
