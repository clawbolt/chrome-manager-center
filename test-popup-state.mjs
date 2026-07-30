import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { trailView, visibleTrailCount } from "./popup-state.mjs";

assert.equal(visibleTrailCount({ availableHeight: 440, rowHeight: 44, total: 10 }), 10);
assert.equal(visibleTrailCount({ availableHeight: 400, rowHeight: 44, total: 10 }), 9);
assert.equal(visibleTrailCount({ availableHeight: 200, rowHeight: 44, total: 10 }), 8);
assert.equal(visibleTrailCount({ availableHeight: 440, rowHeight: 44, total: 5 }), 5);
assert.equal(visibleTrailCount({ availableHeight: 440, rowHeight: 0, total: 10 }), 0);

const valid = trailView({
  url: "https://www.example.com/path",
  title: "  示例页面  ",
  visitedAt: Date.now(),
});
assert.equal(valid.site, "www.example.com");
assert.equal(valid.title, "示例页面");
assert.equal(valid.url, "https://www.example.com/path");
assert.notEqual(valid.visitedAt, "未知");

assert.deepEqual(trailView({ url: "javascript:alert(1)", visitedAt: "invalid" }), {
  site: "未知网站",
  title: "未知网站",
  url: null,
  visitedAt: "未知",
});

const popupHtml = await readFile(new URL("./popup.html", import.meta.url), "utf8");
const popupJs = await readFile(new URL("./popup.js", import.meta.url), "utf8");
assert.match(popupJs, /getVisits\(\{ limit: 10 \}\)/);
assert.deepEqual(
  [...popupHtml.matchAll(/data-route="([a-z-]+)"/g)].map((match) => match[1]),
  ["tabs", "extensions", "history", "trail", "bookmarks", "downloads", "privacy", "site-settings"],
);

console.log("popup-state: ok");
