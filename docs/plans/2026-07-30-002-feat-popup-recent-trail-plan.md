---
title: Popup 最近浏览足迹实现计划
type: feat
status: completed
date: 2026-07-30
origin: docs/brainstorms/2026-07-30-chrome-control-center-popup-requirements.md
---

# Popup 最近浏览足迹实现计划

## Summary

把现有 Popup 精简为最近浏览足迹列表，直接复用现有 IndexedDB 查询、URL 安全校验和管理中心页面；只增加一小段可测试的显示状态逻辑，不新增依赖，不改浏览足迹存储结构，也不移动完整页面已有的标签页和窗口管理能力。

## Requirements

- R1. Popup 打开后以本地浏览足迹为主内容，按访问时间从新到旧显示。
- R2. 根据列表实际可用高度只显示完整行，最多 10 条；记录不足时不补空白占位。
- R3. 每条记录显示标题、来源网站和访问时间，长文本不与其他内容重叠。
- R4. 列表外只保留“打开完整页面”，且新建或复用管理中心标签页时都落到首页。
- R5. 点击有效 HTTP/HTTPS 足迹时打开原网页；无效或不安全地址不跳转，并播报失败状态。
- R6. Popup 不提供标签排序、窗口合并、域名统计、按域名移窗、搜索、暂停、启用、导入导出或设置。
- R7. 未启用、无记录、读取失败为三个不同状态；每个状态仍保留完整页面入口。
- R8. 所有交互支持键盘访问、可见焦点、可访问名称和状态播报。

**Origin flows:** F1（查看并打开最近足迹）、F2（进入完整管理中心）

**Origin acceptance examples:** AE1（按可用高度显示最新完整记录）、AE2（记录不足不补位）、AE3（复杂管理留在完整页面）、AE4（安全打开原网页）、AE5（未启用状态）

## Scope Boundaries

- 不改 `trail-db.mjs` 的数据库名称、版本、对象仓库或导入导出格式。
- 不读取或替代 Chrome 自带历史记录；Popup 只读取独立浏览足迹 IndexedDB。
- 不改 `background.js` 的记录流程，不在 Popup 中请求历史权限或改变记录开关。
- 不删除 `tab-utils.mjs`、后台标签页消息处理或完整页面中的标签页/窗口管理功能。
- 不引入前端框架、组件库、路由库或测试框架。

## Context & Research

### Relevant Code and Patterns

- `trail-db.mjs` 的 `getVisits({ limit })` 已按访问时间倒序返回记录，可直接读取最多 10 条，无需新查询或数据库迁移。
- `manager-state.mjs` 的 `safeHttpUrl` 已集中限制 HTTP/HTTPS 地址，并已有断言测试；Popup 应复用该边界校验。
- `manager-state.mjs` 已提供 `deriveReadState`、`formatDate` 和 `errorMessage`；Popup 应复用这些通用状态、日期和错误工具，只把“未授权”在界面语境中呈现为“浏览足迹未启用”。
- `modules/trail.mjs` 已用 `chrome.storage.local.trailInitialized` 区分足迹是否启用；Popup 只读取该值，不复制启用流程。
- `popup.js` 已实现复用现有管理中心标签页或新建标签页的入口模式；保留该模式，但复用时必须把地址重置到管理中心首页。
- 当前测试采用 Node 内置断言与独立 `.mjs` 脚本，新增测试沿用这一模式。

### External References

- Chrome 官方文档在规划期间无法稳定取得；实现不依赖浏览器 Popup 的固定高度常量，而以运行时实际列表空间为准。

## Key Technical Decisions

- 先读取 `trailInitialized`，仅在已启用时调用 `getVisits({ limit: 10 })`，避免未启用状态下无意义的数据库访问。
- 用一个纯函数根据“列表可用高度、稳定行高、现有记录数”计算显示条数，并限制在 0 到 10；DOM 只渲染能完整容纳的记录，避免出现被裁切的下一行。
- 记录展示模型复用 `safeHttpUrl`，通过 `URL` 原生 API 取得来源域名；所有数据库文本通过 DOM `textContent` 写入，不拼接 HTML。
- 打开原网页沿用管理中心现有的新标签页行为；仅在 `chrome.tabs.create` 成功后关闭 Popup，失败时保留 Popup 并在实时状态区播报。
- 完整页面入口统一指向无模块哈希的管理中心首页；发现已打开的管理中心标签页时也更新到首页后再聚焦。
- 加载、未启用、空列表和读取失败复用 `deriveReadState` 判定，并在同一状态区域用不同文案表达；交互失败使用实时状态区播报。

## Implementation Units

### U1. Popup 显示状态与自适应条数

**Goal:** 提供最小、无 Chrome API 依赖的纯逻辑，使 Popup 的可见记录数和记录展示映射可稳定验证。

**Requirements:** R2、R3、R5

**Dependencies:** 无

**Files:**
- Create: `popup-state.mjs`
- Create: `test-popup-state.mjs`
- Modify: `package.json`

**Approach:**
- 提供按可用高度、行高和记录总数计算可见条数的纯函数，向下取整并以 10 为上限；无完整行空间或无记录时返回 0。
- 提供足迹记录到展示数据的最小转换，复用 `safeHttpUrl`，为缺失标题提供来源网站回退，并让无效地址保持不可打开状态。
- 直接复用 `manager-state.mjs` 的 `deriveReadState`、`formatDate` 和 `errorMessage`，不创建 Popup 专用的重复状态或格式化逻辑。
- 将新模块纳入现有语法检查，并把新断言脚本纳入统一测试入口。

**Patterns to follow:**
- `manager-state.mjs` 的小型纯函数与 `test-manager-state.mjs` 的 Node 断言风格。
- `trail-db.mjs` 返回的足迹记录字段和排序约定。

**Test scenarios:**
- Happy path：20 条记录、可用空间恰好容纳 7 行时返回 7。
- Edge case：只有 3 条记录且空间更大时返回 3，不生成占位数据。
- Edge case：空间可容纳超过 10 行时仍只返回 10；不足一整行时返回 0。
- Error path：无效或非 HTTP/HTTPS 地址被标记为不可打开，转换过程不抛错。

**Verification:**
- 纯逻辑测试覆盖需求中的高度、上限、短列表和安全 URL，且通过项目统一测试入口执行。

### U2. 用最近足迹界面替换现有 Popup

**Goal:** 删除 Popup 中的标签页/窗口整理界面，接入足迹读取、记录跳转、管理中心首页入口和无障碍状态。

**Requirements:** R1、R2、R3、R4、R5、R6、R7、R8

**Dependencies:** U1

**Files:**
- Modify: `popup.html`
- Modify: `popup.css`
- Modify: `popup.js`
- Test: `test-popup-state.mjs`

**Approach:**
- 将 HTML 缩减为标题、状态/足迹列表、实时播报区和唯一的“打开完整页面”按钮；移除排序、合并、域名统计和移窗控件。
- Popup 初始化时先显示加载状态，读取启用标记；已启用时从 IndexedDB 读取最新 10 条，并明确区分未启用、空列表和读取失败。
- 以语义化列表和原生按钮呈现记录，显示标题、来源网站和格式化访问时间；用省略和稳定行高约束长标题，不允许文字改变行高或覆盖相邻内容。
- 首次渲染及 Popup 可用尺寸变化时，测量列表实际空间并通过 U1 逻辑截取记录；只渲染完整行，不使用滚动区域或空白占位。
- 点击记录前再次校验安全 URL；有效地址新建标签页，失败则保持 Popup 打开并播报，不尝试导航无效地址。
- 完整页面入口复用现有管理中心标签页；无论复用还是新建，都明确导航到管理中心首页，然后关闭 Popup。
- 为记录按钮和完整页面入口提供可见焦点；加载结果与错误使用 `aria-live` 状态区，不用颜色作为唯一状态表达。
- 删除 `popup.js` 对 `tab-utils.mjs` 的导入和旧操作监听，但不修改这些共享能力本身。

**Patterns to follow:**
- `popup.js` 现有的管理中心标签页复用方式。
- `manager.js` 的安全 URL 打开模式和管理中心默认首页路由。
- `modules/trail.mjs` 的启用状态读取与足迹字段展示约定。

**Test scenarios:**
- Integration：已启用且有 20 条记录时，真实 Popup 只显示当前高度能完整容纳的最新记录，最多 10 条且无被裁切行。
- Integration：只有 3 条记录时仅显示 3 条；长标题被截断但标题、来源和时间不重叠。
- Integration：未启用、无记录和 IndexedDB 读取异常分别显示对应状态，且完整页面按钮始终可用。
- Integration：点击有效 HTTP/HTTPS 记录打开原网页；无效协议不打开标签页并出现可被辅助技术获知的失败状态。
- Integration：管理中心未打开时新建首页；已在任意模块打开时复用该标签页并回到首页。
- Accessibility：仅用键盘可依次聚焦并触发所有记录与完整页面入口，焦点可见，状态变化会播报。
- Regression：Popup 不再出现排序、合并、域名、搜索、暂停、启用、导入导出或设置控件；完整管理中心原有功能仍可使用。

**Verification:**
- 项目统一语法检查和断言测试通过。
- 在 Chrome 扩展 Popup 中完成上述集成、尺寸和键盘场景验收。

## System-Wide Impact

- **Interaction graph:** Popup 从调用标签页整理工具改为读取 `chrome.storage.local`、`trail-db.mjs`，并通过 `chrome.tabs` 打开足迹或管理中心；后台记录链路不变。
- **Error propagation:** 存储或 IndexedDB 异常进入读取失败状态；标签页创建或更新异常进入实时失败状态，不伪装为空列表。
- **State lifecycle risks:** Popup 只读足迹和启用标记，不写入、迁移、删除或导入数据，因此不会改变 IndexedDB 生命周期。
- **API surface parity:** 完整页面继续负责 Chrome 自带历史、浏览足迹管理、标签页和窗口操作；无需同步改变其他入口。
- **Integration coverage:** DOM 高度和 Chrome Popup 约束需要在真实扩展环境验证，Node 纯逻辑测试不能单独证明布局完整性。
- **Unchanged invariants:** 足迹仍独立于 Chrome 自带历史；IndexedDB 导入导出继续只由完整页面承载；Ollama 不可用时的关键词搜索降级与本计划无关且保持不变。

## Risks & Dependencies

| Risk | Mitigation |
|------|------------|
| Popup 高度由内容和浏览器共同约束，错误测量可能产生多渲染一行或尺寸反馈循环 | 使用稳定行高和实际列表空间向下取整；只在显示条数变化时重绘，并在真实 Chrome Popup 验收不同可用高度 |
| 导入的旧数据或异常记录包含无效 URL | 展示转换和点击前都复用 `safeHttpUrl`；无效记录可辨认但不可跳转，并明确播报失败 |
| 复用已打开的管理中心标签页时保留旧模块哈希 | Popup 入口显式更新为管理中心首页 URL 后再聚焦 |

## Sources & References

- **Origin document:** [docs/brainstorms/2026-07-30-chrome-control-center-popup-requirements.md](../brainstorms/2026-07-30-chrome-control-center-popup-requirements.md)
- Product requirements: [docs/brainstorms/2026-07-30-chrome-control-center-requirements.md](../brainstorms/2026-07-30-chrome-control-center-requirements.md)
- Capability research: [docs/brainstorms/2026-07-30-chrome-control-center-capability-matrix.md](../brainstorms/2026-07-30-chrome-control-center-capability-matrix.md)
- Related code: `popup.html`, `popup.css`, `popup.js`, `trail-db.mjs`, `manager-state.mjs`, `modules/trail.mjs`, `manager.js`
