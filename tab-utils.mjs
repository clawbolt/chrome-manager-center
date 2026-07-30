const collator = new Intl.Collator("zh-CN", {
  numeric: true,
  sensitivity: "base",
});

export function getHostname(url = "") {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

export function normalizeDomain(value = "") {
  const candidate = value.trim().replace(/^\*\./, "");
  if (!candidate) return "";

  try {
    const url = /^[a-z][a-z\d+.-]*:\/\//i.test(candidate)
      ? candidate
      : `https://${candidate}`;
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

export function matchesDomain(url, domain, includeSubdomains = true) {
  const hostname = getHostname(url);
  return Boolean(
    hostname &&
      domain &&
      (hostname === domain ||
        (includeSubdomains && hostname.endsWith(`.${domain}`))),
  );
}

export function countTabsByDomain(tabs) {
  const counts = new Map();

  for (const tab of tabs) {
    const url = tab.url || tab.pendingUrl || "";
    if (!/^https?:\/\//i.test(url)) continue;

    const domain = getHostname(url);
    if (domain) counts.set(domain, (counts.get(domain) ?? 0) + 1);
  }

  return [...counts]
    .map(([domain, count]) => ({ domain, count }))
    .sort(
      (left, right) =>
        right.count - left.count || collator.compare(left.domain, right.domain),
    );
}

export function sortTabs(tabs, mode) {
  return [...tabs].sort((left, right) => {
    if (mode === "recent") {
      return (
        (right.lastAccessed ?? 0) - (left.lastAccessed ?? 0) ||
        left.index - right.index
      );
    }

    const leftValue =
      mode === "title"
        ? left.title ?? ""
        : getHostname(left.url || left.pendingUrl);
    const rightValue =
      mode === "title"
        ? right.title ?? ""
        : getHostname(right.url || right.pendingUrl);

    return (
      collator.compare(leftValue, rightValue) ||
      collator.compare(left.title ?? "", right.title ?? "") ||
      left.index - right.index
    );
  });
}
