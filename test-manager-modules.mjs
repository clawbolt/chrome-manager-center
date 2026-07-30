import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const manifest = JSON.parse(await readFile(new URL("./manifest.json", import.meta.url), "utf8"));
assert.equal(manifest.manifest_version, 3);
assert.equal(manifest.options_page, "manager.html");
assert.deepEqual(manifest.permissions, ["tabs", "storage", "unlimitedStorage"]);
assert.deepEqual(manifest.host_permissions, ["http://127.0.0.1:11434/*"]);
assert.deepEqual(new Set(manifest.optional_permissions), new Set([
  "tabGroups", "management", "history", "bookmarks", "downloads", "downloads.open",
  "browsingData", "contentSettings",
]));

for (const file of ["tabs", "extensions", "history", "trail", "bookmarks", "downloads", "site-data"]) {
  const module = await import(`./modules/${file}.mjs`);
  assert.equal(typeof module.createModule, "function", `${file} must export createModule`);
}

const { createTrailBackup, isRecordableUrl, mergeTrailPage, pageWithTitle, parseTrailBackup, visitsToCsv } = await import("./trail-db.mjs");
assert.equal(isRecordableUrl("https://example.com"), true);
assert.equal(isRecordableUrl("chrome://history"), false);
assert.equal(pageWithTitle({ title: "", embedding: [1], embeddingText: "old" }, "新标题").embedding, null);
assert.match(visitsToCsv([{ visitedAt: 1, firstVisitedAt: 1, visitCount: 1, title: "=公式", url: "https://example.com" }]), /"'=公式"/);

const backup = createTrailBackup([{ url: "https://example.com", title: "旧标题", firstVisitedAt: 10, visitedAt: 20, visitCount: 2 }], "2026-07-30T00:00:00.000Z");
assert.equal(backup.version, 1);
const parsed = parseTrailBackup({ ...backup, pages: [...backup.pages, { url: "chrome://history", visitedAt: 1, firstVisitedAt: 1, visitCount: 1 }] });
assert.equal(parsed.pages.length, 1);
assert.equal(parsed.skipped, 1);
assert.deepEqual(mergeTrailPage(parsed.pages[0], { ...parsed.pages[0], title: "新标题", visitedAt: 30, visitCount: 1 }), {
  ...parsed.pages[0], title: "新标题", visitedAt: 30, embedding: null, embeddingText: "",
});
assert.throws(() => parseTrailBackup({ version: 1, pages: [] }), /不支持/);

console.log("manager module checks passed");
