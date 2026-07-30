---
date: 2026-07-30
topic: chrome-control-center-capability-research
---

# Chrome 管理中心能力矩阵

## 调研基线

- 目标平台：Manifest V3，第一版最低 Chrome 121。
- 调研依据：Chrome/Chromium 官方 API 定义，固定到 Chromium `d029f3f6ec3be116d5a96c996a6b6168cbfb1265`（2026-07-30）。
- 版本写作规则：`Chrome 121 基线内`表示该能力在本产品最低版本上可用；只有会改变产品基线或实现方案的版本门槛单独列出。
- `产品逻辑`不是额外浏览器能力，表示使用已开放 API 组合实现。

能力级别：

- **直接控制**：授权后可由扩展 API 读取或修改。
- **只读**：Chrome 只开放查询，或本产品只应读取。
- **Chrome 确认**：扩展可发起，但最终由 Chrome 原生流程确认。
- **原生跳转**：扩展不能直接控制，只能打开 Chrome 管理页面。
- **不可用**：Chrome 没有开放足够能力，产品不得承诺。
- **产品逻辑**：界面、校验、确认、组合操作或本地状态管理。

## 权限方案

| 权限 | 申请方式 | 用途 | 约束 |
|---|---|---|---|
| `tabs` | 安装时必需 | R1、R2、R4、R6 的标签页信息与操作 | 读取标题、URL 等敏感字段；现有产品核心已依赖 |
| `tabGroups` | 按需 | R6 标签组查询、创建和移动 | 分组能力自 Chrome 89 可用 |
| `management` | 按需 | R7 扩展列表、状态变更、卸载请求 | 修改通常要求用户手势；卸载由 Chrome 确认 |
| `history` | 按需 | R8 历史查询与删除；R25 在启用后接收新增访问事件 | 按 URL 删除会删除该 URL 的全部历史记录；浏览足迹只读取事件，不修改历史 |
| `storage`、`unlimitedStorage` | 安装时必需 | R25 本地保存浏览足迹和记录状态 | 数据位于当前扩展来源；旧插件数据通过 JSON 备份手动迁移 |
| `bookmarks` | 按需 | R9 书签查询与修改 | 根节点和特殊节点受 Chrome 保护 |
| `downloads` | 按需 | R10 下载查询、显示所在目录、移除记录 | 移除记录不删除文件 |
| `downloads.open` | 执行动作时按需 | R10 打开已下载文件 | 必须来自用户手势；文件不存在或未完成时不可用 |
| `browsingData` | 按需 | R11、R12 清理浏览数据 | 不能预览准确受影响项目或数量 |
| `contentSettings` | 按需 | R12 查询有效值、设置本扩展规则 | 不能改写用户、其他扩展或企业策略拥有的规则 |

第一版不申请 `cookies` 或任意网站主机权限，仅声明本机 Ollama 地址 `http://127.0.0.1:11434/*` 供 R25 语义搜索使用；不可用时回退到关键词搜索。按站点清理使用 `browsingData` 的来源范围；只有未来要逐条枚举 Cookie 时，才需要 `cookies` 加对应主机权限。

所有可选权限必须声明在 `optional_permissions`，且只能由明确的用户操作触发 `permissions.request()`。首页遇到未授权模块只显示“未授权”，不得自动弹出权限请求。

## 逐项能力矩阵

| 需求 | 承诺操作 | 能力级别 | Chrome API / 实现 | 权限 | 最低版本与限制 |
|---|---|---|---|---|---|
| R1 | 当前窗口、总标签页/窗口、域名统计 | 直接控制 + 产品逻辑 | `tabs.query`、`windows.getAll`，统计在本地完成 | `tabs` | Chrome 121 基线内；只统计普通浏览上下文 |
| R1 | 按域名、标题、最近访问排序 | 直接控制 + 产品逻辑 | `tabs.move`；最近访问读取 `Tab.lastAccessed` | `tabs` | **Chrome 121**，由 `lastAccessed` 决定产品基线 |
| R1 | 按域名移至新窗口、合并普通窗口 | 直接控制 + 产品逻辑 | `windows.create`、`tabs.move`、必要时 `windows.remove` | `tabs` | Chrome 121 基线内；不可处理未授权无痕上下文 |
| R2 | 在独立标签页打开并完整使用 | 直接控制 | `runtime.getURL` + `tabs.create` 打开扩展页面 | `tabs` | Chrome 121 基线内 |
| R3 | 模块导航和任务型首页 | 产品逻辑 | 扩展页面路由与界面状态 | 无额外权限 | Chrome 121 基线内 |
| R4 | 首页显示模块数量或可用状态 | 只读 + 产品逻辑 | 各模块查询 API；无权限时显示授权状态 | 各模块权限 | Chrome 121 基线内；不得为取数自动请求权限 |
| R5 | 搜索、筛选、选择及失效项处理 | 产品逻辑 | 基于各模块查询结果维护临时选择 | 各模块权限 | Chrome 121 基线内 |
| R6 | 查看、搜索、激活、移动、排序、关闭、合并 | 直接控制 | `tabs.query/update/move/remove`、`windows.*` | `tabs` | Chrome 121 基线内 |
| R6 | 标签页分组、取消分组、移动标签组 | 直接控制 | `tabs.group/ungroup`、`tabGroups.query/update/move` | `tabs`、`tabGroups` | 标签组 API 自 Chrome 89 可用 |
| R7 | 查看、搜索扩展及状态 | 只读 | `management.getAll/get`、`ExtensionInfo` | `management` | Chrome 121 基线内 |
| R7 | 启用或停用扩展 | 直接控制 | `management.setEnabled`，先检查 `mayEnable/mayDisable` | `management` | 需要用户手势；Chrome 可能显示确认；受管扩展不可改 |
| R7 | 卸载扩展 | Chrome 确认 | `management.uninstall` | `management` | 其他扩展的卸载始终由 Chrome 原生确认 |
| R7 | 打开设置或管理入口 | 原生跳转 | 可访问时打开 `optionsUrl`，否则打开 `chrome://extensions` | `management`、`tabs` | 不能保证访问另一扩展的私有设置页 |
| R8 | 搜索、筛选、打开历史记录 | 直接控制 | `history.search/getVisits`，安全 URL 经 `tabs.create` 打开 | `history`、`tabs` | Chrome 121 基线内；搜索结果以 URL 聚合 |
| R8 | 删除选中 URL 或时间范围 | 直接控制 | `history.deleteUrl/deleteRange` | `history` | `deleteUrl` 删除该 URL 全部记录；**不能删除单次 VisitItem** |
| R9 | 搜索、浏览、打开、编辑、移动、删除书签 | 直接控制 | `bookmarks.search/getTree/update/move/remove/removeTree` | `bookmarks`、`tabs` | Chrome 121 基线内；根节点和受保护节点不可修改 |
| R10 | 搜索和筛选下载记录 | 只读 | `downloads.search` | `downloads` | Chrome 121 基线内 |
| R10 | 打开文件、显示所在目录 | 直接控制 | `downloads.open/show` | `downloads`；打开另需 `downloads.open` | 打开文件必须由用户手势触发，且文件存在并已完成 |
| R10 | 访问来源、移除下载记录 | 直接控制 | 校验 `referrer/url` 后打开；`downloads.erase` 移除记录 | `downloads`、`tabs` | 来源字段可能为空；移除记录不删除文件 |
| R11 | 按时间和数据类别清理 | 直接控制 | `browsingData.remove` 及分类移除方法 | `browsingData` | Chrome 121 基线内；下载类别仅删除下载历史 |
| R11 | 按来源清理 Cookie、缓存和存储 | 直接控制 | `RemovalOptions.origins` + `browsingData.remove` | `browsingData` | 来源范围自 Chrome 74 可用；Cookie 按可注册域处理 |
| R11 | 清理前精确枚举项目和数量 | 不可用 | Chrome 未提供统一预览接口 | 不适用 | 只能显示类别、时间、来源范围摘要 |
| R12 | 输入 URL 后查看支持的网站设置有效值 | 只读 | 支持的 `contentSettings.<type>.get` | `contentSettings` | Chrome 121 基线内；只展示运行时存在且经测试的类型 |
| R25 | 记录、暂停、搜索、分页、备份导入/导出和清空浏览足迹 | 产品逻辑 | `history.onVisited` + IndexedDB；本机 Ollama 可选生成向量 | `history`、`storage`、`unlimitedStorage`，本机 Ollama 主机权限 | 只记录用户启用后的 HTTP/HTTPS 页面；不直接读取旧扩展来源的数据 |
| R12 | 修改或撤销网站权限规则 | 直接控制（有限） | `contentSettings.<type>.set/clear`，产品记录本扩展创建的规则 | `contentSettings` | 只能管理本扩展规则；不能重置用户、其他扩展或策略规则 |
| R12 | 清理指定网站支持的存储 | 直接控制 | `browsingData.remove` + `origins` | `browsingData` | 仅 Cookie、存储和缓存支持来源限定 |
| R12 | 枚举全部网站、存储内容或精确大小 | 不可用 | 无通用扩展 API | 不适用 | 只接受用户输入 URL 或域名查询 |
| R13 | 弹窗限制高影响操作 | 产品逻辑 | 弹窗只导航到独立页面流程 | 无额外权限 | Chrome 121 基线内 |
| R14 | 危险操作展示范围并确认 | 产品逻辑 + Chrome 确认 | 应用确认页；卸载等使用 Chrome 原生确认 | 取决于操作 | 不得在 Chrome 确认完成前报告成功 |
| R15 | 完成、部分完成、取消、失败及原生跳转 | 产品逻辑 + 原生跳转 | 归一化 API 结果；不支持项打开对应 Chrome 页面 | 取决于操作 | `chrome://` 页面只做导航，不承诺内部自动操作 |
| R16 | 模块职责和统一执行反馈 | 产品逻辑 | 共用范围描述、执行结果结构和导航参数 | 取决于操作 | Chrome 121 基线内 |
| R17 | 按模块和操作渐进授权 | 直接控制 + 产品逻辑 | `permissions.contains/request/remove`、`onAdded/onRemoved` | `permissions` API 无额外声明 | 请求必须来自用户手势；拒绝不影响其他模块 |
| R18 | 区分加载、空、无结果、失败、未授权 | 产品逻辑 | 权限状态 + API 结果状态机 | 取决于模块 | Chrome 121 基线内 |
| R19 | 响应标签、窗口、组、扩展、历史、书签、下载变化 | 直接控制 + 产品逻辑 | 各 API 的 `on*` 事件 | 取决于模块 | Chrome 121 基线内 |
| R19 | 响应浏览数据和网站设置外部变化 | 只读刷新（有限） | 进入模块、窗口聚焦、权限变化及自身操作后重新查询 | `browsingData`、`contentSettings` | 两类 API 没有完整通用变更事件，不能承诺实时推送 |
| R20 | 浏览器来源值按不可信内容处理 | 产品逻辑 | `textContent`/框架文本转义；URL 协议白名单 | 无额外权限 | 只允许明确支持的 `http:`、`https:` 等安全目标 |
| R21 | 不写遥测、持久日志或不必要副本 | 产品逻辑 | 临时内存状态；仅保存必要偏好和本扩展设置规则 | `storage` 仅在确有持久偏好时加入 | Chrome 同步可能传播书签、历史等修改，确认时说明 |
| R22 | 键盘、焦点、名称、播报、窄宽适配 | 产品逻辑 | 原生语义元素、焦点管理、ARIA 状态播报、响应式 CSS | 无额外权限 | Chrome 121 基线内 |
| R23 | 批量尽力执行和逐项结果 | 产品逻辑 | 调用单项 API 并汇总 settled 结果 | 取决于操作 | Chrome 不提供跨 API 原子事务或通用回滚 |
| R24 | 冻结确认快照并在变化时停止 | 产品逻辑 | 保存临时 ID/关键字段，执行前重新读取比较 | 取决于操作 | 快照只存内存，操作或页面关闭后清除 |

## 第一版结论

1. **可以落地**：R1-R25 均有实现路径，独立管理页可直接作为扩展标签页运行。
2. **必须降级表达**：历史删除按 URL 或时间范围；下载记录移除不删文件；浏览数据清理无精确预览；网站权限只管理本扩展规则；扩展卸载交给 Chrome 确认。
3. **最低版本定为 Chrome 121**：这是“最近访问排序”的真实依赖，不需要为其他更早可用的 API 再抬高版本。
4. **权限保持最小**：保留核心 `tabs`，其余按模块或动作申请；第一版不引入 `cookies` 和全站主机权限。

## 官方依据

- [Chromium 扩展 API 定义（固定提交）](https://github.com/chromium/chromium/tree/d029f3f6ec3be116d5a96c996a6b6168cbfb1265/chrome/common/extensions/api)
- [Tabs API](https://developer.chrome.com/docs/extensions/reference/api/tabs)
- [Windows API](https://developer.chrome.com/docs/extensions/reference/api/windows)
- [Tab Groups API](https://developer.chrome.com/docs/extensions/reference/api/tabGroups)
- [Management API](https://developer.chrome.com/docs/extensions/reference/api/management)
- [History API](https://developer.chrome.com/docs/extensions/reference/api/history)
- [Bookmarks API](https://developer.chrome.com/docs/extensions/reference/api/bookmarks)
- [Downloads API](https://developer.chrome.com/docs/extensions/reference/api/downloads)
- [Browsing Data API](https://developer.chrome.com/docs/extensions/reference/api/browsingData)
- [Content Settings API](https://developer.chrome.com/docs/extensions/reference/api/contentSettings)
- [Permissions API](https://developer.chrome.com/docs/extensions/reference/api/permissions)
