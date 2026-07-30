import assert from "node:assert/strict";
import {
  countTabsByDomain,
  matchesDomain,
  normalizeDomain,
  sortTabs,
} from "./tab-utils.mjs";

const tabs = [
  { index: 0, title: "Zeta", url: "https://b.example.com", lastAccessed: 1 },
  { index: 1, title: "Alpha", url: "https://a.example.com", lastAccessed: 3 },
  { index: 2, title: "Beta", url: "chrome://settings", lastAccessed: 2 },
  { index: 3, title: "Loading", pendingUrl: "https://c.example.com", lastAccessed: 0 },
];

assert.equal(normalizeDomain("https://GitHub.com/openai"), "github.com");
assert.equal(matchesDomain("https://gist.github.com/x", "github.com", true), true);
assert.equal(matchesDomain("https://gist.github.com/x", "github.com", false), false);
assert.deepEqual(
  countTabsByDomain([
    ...tabs,
    { url: "https://a.example.com/again" },
    { url: "file:///tmp/example.html" },
  ]),
  [
    { domain: "a.example.com", count: 2 },
    { domain: "b.example.com", count: 1 },
    { domain: "c.example.com", count: 1 },
  ],
);
assert.deepEqual(sortTabs(tabs, "domain").map((tab) => tab.index), [1, 0, 3, 2]);
assert.deepEqual(sortTabs(tabs, "title").map((tab) => tab.index), [1, 2, 3, 0]);
assert.deepEqual(sortTabs(tabs, "recent").map((tab) => tab.index), [1, 2, 0, 3]);
assert.deepEqual(tabs.map((tab) => tab.index), [0, 1, 2, 3]);

const moves = [];
const updates = [];
const createdWindows = [];
const focusedWindows = [];
let messageListener;
globalThis.chrome = {
  runtime: {
    onMessage: {
      addListener(listener) {
        messageListener = listener;
      },
    },
  },
  tabs: {
    query: async () => [
      { id: 1, windowId: 10, index: 0, pinned: true, incognito: false, url: "https://example.com" },
      { id: 2, windowId: 10, index: 1, pinned: false, incognito: false, url: "https://github.com/openai" },
      { id: 3, windowId: 20, index: 1, pinned: false, incognito: false, url: "https://gist.github.com/demo" },
      { id: 4, windowId: 20, index: 0, pinned: true, incognito: false },
      { id: 5, windowId: 30, index: 0, pinned: true, incognito: false },
      { id: 6, windowId: 30, index: 1, pinned: false, incognito: false },
      { id: 7, windowId: 40, index: 0, pinned: false, incognito: true },
    ],
    move: async (ids, options) => moves.push({ ids, options }),
    update: async (id, options) => updates.push({ id, options }),
  },
  windows: {
    create: async (options) => {
      createdWindows.push(options);
      return { id: 50 };
    },
    update: async (id, options) => focusedWindows.push({ id, options }),
  },
};
await import("./background.js");

const response = await new Promise((resolve) => {
  messageListener(
    {
      type: "merge-all-tabs-to-window",
      windowId: 10,
      incognito: false,
    },
    {},
    resolve,
  );
});
assert.deepEqual(response, { ok: true, count: 4, total: 6 });
assert.deepEqual(moves, [
  { ids: [4, 5], options: { windowId: 10, index: 1 } },
  { ids: [3, 6], options: { windowId: 10, index: -1 } },
]);
assert.deepEqual(updates, [
  { id: 4, options: { pinned: true } },
  { id: 5, options: { pinned: true } },
]);

moves.length = 0;
const domainResponse = await new Promise((resolve) => {
  messageListener(
    {
      type: "move-domain-to-window",
      domain: "github.com",
      includeSubdomains: true,
      incognito: false,
    },
    {},
    resolve,
  );
});
assert.deepEqual(domainResponse, { ok: true, count: 2 });
assert.deepEqual(createdWindows, [{ tabId: 2, focused: false }]);
assert.deepEqual(moves, [{ ids: [3], options: { windowId: 50, index: -1 } }]);
assert.deepEqual(focusedWindows, [{ id: 50, options: { focused: true } }]);

console.log("extension checks: ok");
