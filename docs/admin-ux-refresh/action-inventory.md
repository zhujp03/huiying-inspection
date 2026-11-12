# 管理后台操作可达性清单（admin-ux-refresh 验收基线）

> 调查范围：`apps/admin/src/` 全部用户可见界面代码（只读调查，未改动任何源文件）。
> 每行的「源码位置」= 调查时的文件:行号，验收时按行号回查；按钮文案与代码字符串一字不差（含空格与标点）。
> 涉及文件（下文用短名）：
> - `Workbench` = `apps/admin/src/surfaces/AdminWorkbench.jsx`（1722 行）
> - `Dashboard` = `apps/admin/src/surfaces/Dashboard.jsx`
> - `Wizard` = `apps/admin/src/components/CampaignWizard.jsx`
> - `AssignEditor` = `apps/admin/src/components/AssignmentEditor.jsx`
> - `BusinessUI` = `apps/admin/src/components/BusinessUI.jsx`
> - `CleanupDialog` = `apps/admin/src/components/CampaignCleanupDialog.jsx`
> - `ReceiptCmp` = `apps/admin/src/components/ReceiptComparison.jsx`
> - `StoreMap` = `apps/admin/src/components/TencentStoreMap.jsx`
> - `Login` = `apps/admin/src/pages/AdminLogin.jsx`
> - `App` = `apps/admin/src/App.jsx`
> - `routes` = `apps/admin/src/routes.js`
> - `endpoints` = `packages/contracts/endpoint-registry.js`（API.admin.* 的真实路径出处）
>
> 「出现条件」列直接引用代码条件表达式。`canCleanup` = `role === "super_admin"`（Workbench:191）；
> `permissions` = `new Set(session.user.permissions)`（Workbench:78）；`self` = `row.id === currentUserId`（Workbench:381）。
> 注意：本文件中未单列「注册面板 registration-panel / 题目编辑 question-editor-panel」独立组件文件——它们是
> `Workbench` 内联组件（`RegistrationPanel` Workbench:385、`QuestionEvidenceEditor` Workbench:1029，class 名
> registration-panel / question-editor-panel 出现在其根节点），没有独立的 components/ 文件。

---

## 0. 全局框架（侧栏 / 用户区 / 通用弹窗挂载点）

### 0.1 侧栏导航（`admin-sidebar`，Workbench:225；菜单定义 NAV Workbench:27-37）

显隐统一逻辑：`allowedNav = NAV.filter((item) => !item.permission || permissions.has(item.permission))`（Workbench:79）。

| 菜单名 | 元素类型 | 出现条件（permission） | 点击后行为 | 源码位置 |
| --- | --- | --- | --- | --- |
| 运营概览 | 按钮（nav.item） | 恒显（permission: null） | navigate("/admin/overview")（routes:12） | Workbench:28、Workbench:225 |
| 数据看板 | 按钮（nav.item） | permissions 包含 `stats:read` | navigate("/admin/dashboard")（routes:13） | Workbench:29、Workbench:225 |
| 探店任务 | 按钮（nav.item） | permissions 包含 `campaign:manage` | navigate("/admin/campaigns")（routes:14） | Workbench:30、Workbench:225 |
| 用户管理 | 按钮（nav.item） | permissions 包含 `user:manage` | navigate("/admin/users")（routes:19） | Workbench:31、Workbench:225 |
| 门店管理 | 按钮（nav.item） | permissions 包含 `store:manage` | navigate("/admin/stores")（routes:22） | Workbench:32、Workbench:225 |
| 问卷题库 | 按钮（nav.item） | permissions 包含 `questionnaire:manage` | navigate("/admin/questionnaires")（routes:25） | Workbench:33、Workbench:225 |
| 提交记录 | 按钮（nav.item） | permissions 包含 `submission:read` | navigate("/admin/submissions")（routes:28） | Workbench:34、Workbench:225 |
| 导出中心 | 按钮（nav.item） | permissions 包含 `export:create` | navigate("/admin/exports")（routes:30） | Workbench:35、Workbench:225 |
| 操作审计 | 按钮（nav.item） | permissions 包含 `audit:read`（仅 super_admin / auditor / 勾选「允许查看操作审计」的管理员，Workbench:26 注释） | navigate("/admin/audits")（routes:31） | Workbench:36、Workbench:225 |

选中态：当前页对应按钮 class 为 `is-active`，图标 weight 为 `"fill"`，否则 `"regular"`（Workbench:225）。

### 0.2 侧栏用户区（Workbench:225）

| 按钮文案 | 元素类型 | 出现条件 | 点击后行为 | 源码位置 |
| --- | --- | --- | --- | --- |
| （图标按钮，aria-label="退出登录"，SignOut 图标） | 按钮 | 恒显 | 脏态时先弹「有未保存的修改」（guardedAction，Workbench:161-164）；否则调 `logout` → POST /api/admin/auth/logout（AdminAuth.jsx:71），清 session 回登录页 | Workbench:225 |
| {session.user.displayName.slice(0, 1)} / displayName / roleLabel(role) / scopeLabel | 纯展示 | 恒显 | 无 | Workbench:225（roleLabel 定义 Workbench:1619） |

### 0.3 工作台级通用弹窗（常挂载于 Workbench:225）

| 弹窗/组件 | 按钮（原文） | 出现条件 | 点击后行为 | 源码位置 |
| --- | --- | --- | --- | --- |
| confirm Modal（run 的载体） | 确认（confirm.pending 时「处理中…」；confirm.error 时 retryable 为「重试」、否则「返回修改」） | `Boolean(confirm)` | confirm.action（run 内 execute 或 request），失败按 SAFE_RETRY_CODES（Workbench:73）决定可否重试 | Workbench:225（run 定义 115-137） |
| confirm Modal | 取消（confirm.error 时「关闭」） | 同上 | setConfirm(null) | Workbench:225 |
| FormDialog（ask/askReason 的载体） | {formDialog.confirmLabel（默认「确认」）}（pending 时「处理中…」） | `Boolean(formDialog)` | submitFormDialog → request(config.path) / config.execute（Workbench:140-159） | Workbench:225、BusinessUI:126 |
| FormDialog | 取消（cancelLabel 默认「取消」） | 同上 | 干净直接关；脏时先弹「放弃填写的内容？」（BusinessUI:84-88） | Workbench:225、BusinessUI:125 |
| 离开确认 Modal（标题「有未保存的修改」） | 放弃并离开 | `Boolean(leaveConfirm)`（router 守卫拦截或 guardedAction） | resolveLeave(true)：关 formDialog/confirm 后 confirmLeave()（router.jsx:83-92 执行 pending 跳转/动作） | Workbench:225（resolveLeave 167-176） |
| 离开确认 Modal | 留在本页 | 同上 | resolveLeave(false) → cancelLeave()（router.jsx:93） | Workbench:225 |
| Toast | （图标按钮 aria-label="关闭提示"） | `Boolean(toast)` | setToastState(null) | Workbench:225、BusinessUI:154 |

导航守卫本体：`useNavigationGuard`（router.jsx:136-140），刷新/关闭标签页走 `beforeunload` 原生拦截（router.jsx:128-133）。

---

## 1. /admin/overview（运营概览，permission: null，routes:12）

组件 `Overview`（Workbench:309-358）。数据来源：GET /api/public/client-config + 5 个列表端点各取 100 条统计（Workbench:317-325）。

| 按钮文案 | 元素类型 | 出现条件 | 点击后行为 | 源码位置 |
| --- | --- | --- | --- | --- |
| {label}（7 张 metric-card，见下表） | 按钮（metric-card） | 恒显（7 张全部渲染，不按权限隐藏） | setPage(page) → navigate(`/admin/${page}`)；无权限时目标页渲染 NoPermission | Workbench:348-356、Workbench:357、Workbench:184 |

卡片明细（cards 数组 Workbench:348-356）：

| 卡片文案 | 跳转 page |
| --- | --- |
| 待审核申请 | users |
| 待发布任务 | campaigns |
| 进行中任务 | campaigns |
| 逾期指派 | campaigns |
| 已发布问卷 | questionnaires |
| 门店 | stores |
| 累计提交 | submissions |

| 按钮文案 | 元素类型 | 出现条件 | 点击后行为 | 源码位置 |
| --- | --- | --- | --- | --- |
| 查看全部 | 按钮（admin-secondary，位于「最近提交」panel-heading） | 恒显 | setPage("submissions") → navigate("/admin/submissions") | Workbench:357 |

「功能开关」面板为纯展示（OCR 开关，Workbench:357），无操作。卡片数值 `—`（统计失败）与文案「还没有提交记录」「正在加载…」为空态。

---

## 2. /admin/dashboard（数据看板，permission: stats:read，routes:13）

组件 `Dashboard`（Dashboard.jsx:48-234）。点查询模式：改筛选后需点「查询」才重渲染。

| 按钮文案 | 元素类型 | 出现条件 | 点击后行为 | 源码位置 |
| --- | --- | --- | --- | --- |
| 查看下载 | 链接（admin-secondary download-link，target=_blank） | `exportState.downloadUrl` 非空（导出成功后） | 打开下载链接 | Dashboard.jsx:162 |
| 刷新导出状态 | 按钮（admin-secondary） | `exportState.jobId && !exportState.pending && !exportState.downloadUrl` | recheckExport → GET /api/admin/exports/:id（API.admin.export）；成功则 window.open 下载 | Dashboard.jsx:164、Dashboard.jsx:112-124 |
| 导出 Excel{（status）}（按钮文案为 `导出 Excel`，exportState.status 非空时追加 `（${exportState.status}）`） | 按钮（admin-primary，DownloadSimple 图标） | 恒显；disabled = `exportState.pending || !result` | exportStats → POST /api/admin/exports（API.admin.exports，body {kind:"dashboard", dashboardFilters}）→ 每 2s 轮询 GET /api/admin/exports/:id，上限 30 次（Dashboard.jsx:90）→ 成功 window.open 下载 | Dashboard.jsx:165、Dashboard.jsx:81-111 |
| 查询 | 按钮（admin-primary，Funnel 图标） | 恒显；disabled = querying | query() → GET /api/admin/stats/dashboard?from&to&brandId&cityRegionId&regionId&storeId（API.admin.dashboardStats） | Dashboard.jsx:178、Dashboard.jsx:69-78 |
| 清空筛选条件 | 按钮（admin-secondary） | 恒显；disabled = querying | reset() → 恢复默认筛选（本月）并立即 query(fresh) | Dashboard.jsx:179、Dashboard.jsx:79 |
| 得分趋势 / 门店得分展示 / 门店单月得分展示 / 门店大项得分率对比 / 考核点整体得分率展示 | 按钮（report-nav.item，tab 型） | 恒显（REPORTS 数组 Dashboard.jsx:9-15） | setReport(item.id)，本地切换报表视图（不发请求） | Dashboard.jsx:184 |

筛选输入（不发请求，仅改草稿，Dashboard.jsx:170-175）：开始日期（date）、结束日期（date）、品牌（select，首个 option「全部品牌」）、门店城市（select，「全部城市」，改时联动清空 regionId）、区域（select「全部区域」，disabled = !filters.cityRegionId）、门店（select「全部门店」）。

| 按钮文案 | 元素类型 | 出现条件 | 点击后行为 | 源码位置 |
| --- | --- | --- | --- | --- |
| {label} ↓/↑（表头排序，如「门店名称」「提交数」「平均得分」「{month}月」「考核点」「平均得分率」「差值」） | th（class sortable，行点击型） | 各报表有 SortTh 的表格；`sort.key === sortKey` 时显示 ↓/↑ | toggle(sortKey)：同键 desc→asc，否则换键 desc（本地排序，无请求） | Dashboard.jsx:39-41、Dashboard.jsx:24-37 |
| 上一页 / 下一页 | 按钮（pager） | 仅「门店大项得分率对比」报表（Pager，50 条/页）；`page <= 1` / `page >= pages` 时分别 disabled | onPage(page±1)，本地分页 | Dashboard.jsx:43-46、Dashboard.jsx:224 |

---

## 3. /admin/campaigns（探店任务列表，permission: campaign:manage，routes:14）

组件 `Campaigns`（Workbench:763-769）。列表数据：GET /api/admin/campaigns?limit=100&order=desc&sort=dueAt（Workbench:45）。

| 按钮文案 | 元素类型 | 出现条件 | 点击后行为 | 源码位置 |
| --- | --- | --- | --- | --- |
| 新建探店任务 | 按钮（admin-primary，Plus 图标） | 恒显 | onNew → navigate("/admin/campaigns/new")（routes:124） | Workbench:768 |
| （整行，class row-link） | 行点击（tr.row-link） | 每行恒有 | onOpen(row) → navigate(`/admin/campaigns/${row.id}`) | Workbench:768 |
| 查看指派 | 按钮 | 每行恒有（td 已 stopPropagation） | 同上 onOpen(row) | Workbench:768 |
| 编辑 | 按钮 | `row.status === "draft"` | onEdit(row) → navigate(`/admin/campaigns/${row.id}/edit?from=list`)（routes:128-134） | Workbench:768 |
| 发布 | 按钮 | `row.status === "draft"` | run({title:"发布这个任务？", ...}) → 确认后 POST /api/admin/campaigns/:id/publish（API.admin.publishCampaign，body {revision}） | Workbench:768 |
| 删除 | 按钮（link-danger） | `row.status === "draft"` | run({title:"删除这个任务？", danger}) → 确认后 DELETE /api/admin/campaigns/:id（API.admin.deleteCampaign） | Workbench:768 |
| 整体取消 | 按钮（link-danger） | `!["completed", "cancelled"].includes(row.status)` | askReason({title:"整体取消任务？", reasonLabel:"整体取消原因", confirmLabel:"确认取消任务"}) → FormDialog 提交后 POST /api/admin/campaigns/:id/cancel（API.admin.cancelCampaign，body {revision, reason}） | Workbench:768、Workbench:1627-1629 |
| 清理测试数据 | 按钮（link-danger） | `canCleanup && row.status === "cancelled"`（canCleanup = role === "super_admin"） | setCleanupTarget(row) → 打开弹窗「清理这个测试任务的数据？」（见 §16） | Workbench:768、Workbench:766 |
| 加载更多（loadingMore 时「正在加载…」；左侧 span「已加载 {rows.length} 个任务」） | 按钮（admin-secondary，LoadMorePager） | `hasMore（nextCursor 非空）或 moreError`；到底整体隐藏 | pager.loadMore → GET /api/admin/campaigns?...&cursor=…（追加去重） | Workbench:768、Workbench:304-307、Workbench:278-297 |

---

## 4. /admin/campaigns/new 与 /admin/campaigns/:id/edit（任务向导，permission: campaign:manage，routes:15、17）

路由组件 `CampaignWizardRoute`（Workbench:1399-1432）→ `CampaignWizard`（Wizard:67-466）。step 由 URL `?step=` 驱动（Workbench:229-232）。向导步骤条 STEPS（Wizard:41-45）。

| 按钮文案 | 元素类型 | 出现条件 | 点击后行为 | 源码位置 |
| --- | --- | --- | --- | --- |
| 返回任务列表 / 返回任务详情 | 链接按钮（back-link） | 文案按 `returnTo === "detail"` 二选一（returnTo 来自 ?from=） | cancel() → onClose → closeWizard（Workbench:208-211）：from=list 回 /admin/campaigns 并 refresh；from=detail 回 /admin/campaigns/:id。脏态由 useNavigationGuard 拦截（Wizard:103） | Wizard:449、Wizard:319-322、Workbench:1420 |
| 任务信息 / 指派探店员 / 确认并发布（步骤条，序号 span 显示 1/2/3，已过步显示 ✓） | 按钮（wizard-step） | 恒显；`disabled={step <= n}`（只能回退到更早步，不能点击前进） | goStep(n) → forceNavigate 换 ?step=（Workbench:1429）；组件不卸载，输入保留 | Wizard:451-462、Wizard:318 |
| 取消（第 1 步页脚） | 按钮（admin-secondary） | step===1 恒显 | cancel()（同 back-link；新建且有草稿时 toast「任务草稿已保存在任务列表，可继续编辑或删除」） | Wizard:344、Wizard:319-322 |
| 下一步：指派探店员（busy 时「正在保存…」） | 按钮（admin-primary） | step===1 恒显；disabled = busy | saveCampaignInfo：校验（Wizard:196-211）后，已落库 → PATCH /api/admin/campaigns/:id（API.admin.campaign）后 goStep(2)；未落库 → POST /api/admin/campaigns（API.admin.campaigns）→ onCampaignCreated 触发 URL replace 为 /admin/campaigns/:id/edit?step=2（Workbench:1430）+ toast「任务草稿已创建，请继续指派探店员」 | Wizard:345、Wizard:212-234 |
| 加载更多门店（已加载 {activeStores.length} 家）（loadingMore 时「正在加载…」） | 按钮（admin-secondary） | step===1 且 `cursors.stores` 非空 | loadMore("stores") → GET /api/admin/stores?limit=100&cursor=… | Wizard:339、Wizard:126-140 |
| 添加探店员（第 2 步行区头部） | 按钮（admin-secondary，Plus 图标） | step===2；disabled = loading | addRow()：本地新增一行（默认窗口时间、含 1 条空菜品要求），无请求 | Wizard:352、Wizard:178-188 |
| 加载更多探店员（已加载 {activeUsers.length} 位） | 按钮（admin-secondary） | step===2 且 `cursors.users` 非空 | loadMore("users") → GET /api/admin/users?kind=inspector&limit=100&order=desc&cursor=… | Wizard:356 |
| 加载更多问卷（已加载 {activeVersions.length} 个） | 按钮（admin-secondary） | step===2 且 `cursors.versions` 非空 | loadMore("versions") → GET /api/admin/questionnaire-versions?limit=100&order=desc&cursor=… | Wizard:358 |
| 移除 | 按钮（link-danger） | step===2 每个指派行 | removeRow(row.key)：已落库行进 removedRows（第 2 步保存时删除），本地移除 | Wizard:365、Wizard:189-193 |
| 预算 / 小票 / 特别说明 / 菜品要求（展开后「收起详细设置」） | 按钮（wizard-row-more，CaretDown 图标翻转） | step===2 每行 | patchRow(key, {expanded: !row.expanded}) 本地展开/收起 | Wizard:373 |
| 添加菜品 | 按钮（admin-secondary） | step===2 行展开后 | patchRow 追加一条空菜品要求（本地） | Wizard:382 |
| 删除（菜品行） | 按钮（link-danger） | step===2 每条菜品要求 | patchDish 过滤掉该条（本地） | Wizard:389 |
| 上一步（第 2 步页脚） | 按钮（admin-secondary） | step===2；disabled = busy | goStep(1) | Wizard:402 |
| 下一步：确认并发布（busy 时「正在保存指派…」） | 按钮（admin-primary） | step===2；disabled = busy | saveRows：校验（Wizard:237-252）→ 依次 DELETE /api/admin/assignments/:id（removedRows，body {revision}）→ 对变更行 PATCH /api/admin/assignments/:id 或 POST /api/admin/campaigns/:id/assignments（API.admin.campaignAssignments）→ 每行 PUT /api/admin/assignments/:id/dish-requirements（API.admin.dishRequirements）→ GET /api/admin/campaigns/:id 对齐 → goStep(3) | Wizard:403、Wizard:263-292 |
| 上一步（第 3 步页脚） | 按钮（admin-secondary） | step===3；disabled = busy | goStep(2) | Wizard:438 |
| 仅存草稿 | 按钮（admin-secondary） | step===3；disabled = busy | cancel()（关闭向导，任务保持草稿） | Wizard:440 |
| 确认并发布（busy 时「正在发布…」） | 按钮（admin-primary） | step===3；disabled = `busy || blockers.length > 0`（blockers 见 Wizard:295-302：无指派/含明察/门店未校准） | publish → POST /api/admin/campaigns/:id/publish（body {revision}）→ 成功 toast「任务已发布，指派已同步到探店员日程」并 onClose | Wizard:441、Wizard:303-316 |

第 1/2 步的表单控件（select/input/checkbox：任务名称、品牌、店名、店号只读、探店日期/时间段、问卷最终截止、检索门店、共用说明、探店员、任务类型（暗访/明察（仅可保存草稿））、已发布问卷版本、个人执行时间、预算上限（元）、要求上传消费小票、个人特别说明、菜品名称/数量/必点/允许替代）均为脏态守卫覆盖的输入，不单独触发 API（Wizard:325-399）。

---

## 5. /admin/campaigns/:id（任务详情，permission: campaign:manage，routes:16）

路由组件 `CampaignDetailRoute`（Workbench:1365-1390）→ `CampaignDetail`（Workbench:771-805）。数据：GET /api/admin/campaigns/:id（API.admin.campaign）。

### 5.1 页头与汇总区

| 按钮文案 | 元素类型 | 出现条件 | 点击后行为 | 源码位置 |
| --- | --- | --- | --- | --- |
| 返回任务列表 | 链接按钮（back-link） | 恒显 | onBack → navigate("/admin/campaigns") 并 refresh（Workbench:214） | Workbench:804、Workbench:1381 |
| 编辑探店任务 | 按钮（admin-secondary） | `campaign.status === "draft"` | onEdit → navigate(`/admin/campaigns/${id}/edit`)（from=detail） | Workbench:785、Workbench:1386 |
| 发布任务 | 按钮（admin-primary） | `campaign.status === "draft"` | run({title:"发布这个任务？", description:"所有指派将分别出现在对应探店员日程。第一阶段不发送通知。"}) → 确认后 POST /api/admin/campaigns/:id/publish（body {revision}），成功 reload | Workbench:785 |
| 添加探店员 | 按钮（admin-secondary，Plus 图标） | `campaign.status === "draft"`（位于「探店员指派表」panel-heading） | onAddInspector → navigate(`/admin/campaigns/${id}/edit?step=2`)（直达指派步，Workbench:1387；routes:128-134） | Workbench:804 |

### 5.2 指派表（状态筛选 chips + 每行操作）

| 按钮文案 | 元素类型 | 出现条件 | 点击后行为 | 源码位置 |
| --- | --- | --- | --- | --- |
| 全部 + {toStatusLabel(value)}（按出现状态动态生成的 chips） | 按钮（status-tabs） | 恒显（count>0 的状态才生成 chip，Workbench:789） | setStatusFilter(value)，本地过滤（无请求） | Workbench:804 |
| 编辑要求（行主按钮） | 按钮 | `row.status === "draft"`（mainActionOf Workbench:793） | onEditAssignment(row) → navigate(`/admin/campaigns/${campaignId}/assignments/${row.id}/edit`)（Workbench:1388、routes:135） | Workbench:793 |
| 延期（行主按钮） | 按钮 | `["assigned", "in_progress", "overdue"].includes(row.status)`（Workbench:794） | setExtendTarget(row) → 打开弹窗「延期这条指派？」（见 §16） | Workbench:794、Workbench:777 |
| 更多（CaretDown 图标） | 按钮（row-menu__trigger） | `menuItems.length > 0` 才渲染（RowMenu Workbench:1717） | setOpen(true) 展开行内菜单；点击行外自动关闭（Workbench:1710-1716） | Workbench:1719 |
| 编辑要求（菜单项） | 按钮（role=menuitem） | `row.status === "assigned"` | 同上行主按钮 onEditAssignment | Workbench:798 |
| 豁免记录（菜单项） | 按钮 | `["assigned", "in_progress"].includes(row.status)` | inspectExemptions(row) → GET /api/admin/assignments/:id/check-in-exemptions（API.admin.exemptions），展示 ExemptionPanel | Workbench:799、Workbench:780-784 |
| 撤销豁免（菜单项） | 按钮 | `row.activeExemption` 非空 | askRevokeExemption(ask, row) → FormDialog「撤销这次打卡豁免？」（reasonLabel「撤销原因」，confirmLabel「撤销豁免」）→ POST /api/admin/assignments/:id/check-in-exemptions/:exemptionId/revoke（API.admin.revokeExemption，body {revision, reason}） | Workbench:800、Workbench:1704-1706 |
| 打卡豁免（菜单项） | 按钮 | `row.status === "assigned"` 且无 activeExemption（`row.activeExemption ? 撤销豁免 : row.status === "assigned" ? 打卡豁免 : null`） | askExemption(ask, row) → FormDialog「创建单次打卡豁免？」（reasonLabel「打卡豁免原因」，confirmLabel「创建豁免」）→ POST /api/admin/assignments/:id/check-in-exemptions（API.admin.exemptions，body {assignmentRevision, reason, validForMinutes: 30}） | Workbench:800、Workbench:1701-1703 |
| 删除（菜单项，danger） | 按钮 | `row.status === "draft"` | run({title:"删除这条未发布指派？"}) → 确认后 DELETE /api/admin/assignments/:id（API.admin.assignment，method DELETE，body {revision}） | Workbench:801 |
| 取消指派（菜单项，danger） | 按钮 | `!["draft", "submitted", "cancelled"].includes(row.status)` | askReason({title:"取消这条指派？", reasonLabel:"取消原因", confirmLabel:"确认取消"}) → POST /api/admin/assignments/:id/cancel（API.admin.cancelAssignment，body {revision, reason}） | Workbench:802 |

### 5.3 豁免记录面板 ExemptionPanel（打开后追加于页面，Workbench:807-809）

| 按钮文案 | 元素类型 | 出现条件 | 点击后行为 | 源码位置 |
| --- | --- | --- | --- | --- |
| 关闭 | 按钮（admin-secondary） | 面板打开即显 | onClose → setExemptionView(null) | Workbench:808 |
| 撤销豁免 | 按钮（link-danger） | `item.status === "active"` | onRevoke(item) → askReason({title:"撤销这次打卡豁免？", reasonLabel:"撤销原因", confirmLabel:"撤销豁免"}) → POST /api/admin/assignments/:id/check-in-exemptions/:exemptionId/revoke（body {revision: exemption.revision, reason}），成功后重新拉取豁免列表 | Workbench:804（onRevoke）、Workbench:808 |

面板空态/加载文案：「正在加载豁免记录…」「当前没有打卡豁免记录」（Workbench:808）。

---

## 6. /admin/campaigns/:cid/assignments/:aid/edit（指派编辑，permission: campaign:manage，routes:18）

路由组件 `AssignmentEditorRoute`（Workbench:1435-1457）→ `AssignmentEditor`（AssignEditor:31-141）。按 assignmentId 定位，找不到时错误态「这条指派不存在或已被删除」+「返回任务详情」按钮（Workbench:1455）。**该路由恒为编辑模式**（assignment 必存在）。

| 按钮文案 | 元素类型 | 出现条件 | 点击后行为 | 源码位置 |
| --- | --- | --- | --- | --- |
| 返回指派列表 | 链接按钮（back-link） | 恒显 | onCancel → onBack → navigate(`/admin/campaigns/${campaignId}`)；脏态被守卫拦截（AssignEditor:52） | AssignEditor:140、Workbench:1451 |
| 加载更多探店员（已加载 {activeUsers.length} 位） | 按钮（admin-secondary） | `cursors.users` 非空 | loadMore("users") → GET /api/admin/users?kind=inspector&limit=100&order=desc&cursor=… | AssignEditor:140 |
| 加载更多问卷（已加载 {activeVersions.length} 个） | 按钮（admin-secondary） | `cursors.versions` 非空 | loadMore("versions") → GET /api/admin/questionnaire-versions?...&cursor=… | AssignEditor:140 |
| 添加菜品 | 按钮（admin-secondary） | 恒显（菜品要求 panel-heading） | patch 追加空菜品（本地） | AssignEditor:140 |
| 删除（菜品行） | 按钮（link-danger） | 每条菜品要求 | removeDish(index)（本地） | AssignEditor:140 |
| 取消 | 按钮（admin-secondary） | 恒显 | onCancel（同返回链接） | AssignEditor:140 |
| 保存指派 | 按钮（admin-primary） | 恒显；disabled = loading | run({title: editing ? "保存这条指派？" : "创建这条指派？", retryableExecute: true}) → 确认后 execute：PATCH /api/admin/assignments/:id 或 POST /api/admin/campaigns/:id/assignments（checkpoint 断点续跑，AssignEditor:103-134）→ PUT /api/admin/assignments/:id/dish-requirements；成功 toast「指派已保存」并 onSaved 回详情 | AssignEditor:140、AssignEditor:104-138 |

探店员/任务类型/已发布问卷版本三个 select 在 `editing && assignment.status !== "draft"` 时 disabled（AssignEditor:140）。

---

## 7. /admin/users（用户管理，permission: user:manage，routes:19）+ /admin/users/new（routes:20）+ /admin/users/:id/edit（routes:21）

列表组件 `UsersPage`（Workbench:360-383）；注册审批 `RegistrationPanel`（Workbench:385-390）；编辑器 `UserEditor`（Workbench:392-443）。tab 由 URL `?tab=inspector|admin|registrations` 驱动，非法值回退探员（Workbench:364）。

### 7.1 通用（tab 条 + 页头）

| 按钮文案 | 元素类型 | 出现条件 | 点击后行为 | 源码位置 |
| --- | --- | --- | --- | --- |
| 新建探员 / 新建管理员（Plus 图标；文案按 tab 二选一） | 按钮（admin-primary） | 非「注册审批」tab（`isRegistrationTab ? null : …`） | onNew(kind) → navigate(`/admin/users/new?kind=inspector|admin`)（routes:109） | Workbench:382 |
| 探员账号（计数 span：{inspectors.length}{hasMore ? "+" : ""}） | 按钮（status-tabs，tab） | 恒显 | setTab("inspector") → navigate("/admin/users")（routes:108） | Workbench:382 |
| 管理员账号（计数同上） | 按钮（status-tabs，tab） | 恒显 | setTab("admin") → navigate("/admin/users?tab=admin") | Workbench:382 |
| 注册审批（计数 = pending_approval 条数） | 按钮（status-tabs，tab） | 恒显 | setTab("registrations") → navigate("/admin/users?tab=registrations") | Workbench:382 |
| 加载更多（unit「个账号」） | 按钮（LoadMorePager） | 当前 tab 数据源 hasMore/moreError | activePager.loadMore（对应 GET /api/admin/users?kind=…&cursor=…） | Workbench:382、Workbench:306 |

### 7.2 探员/管理员 tab 行操作（Workbench:382；`self` = 当前行是当前登录账号）

| 按钮文案 | 元素类型 | 出现条件 | 点击后行为 | 源码位置 |
| --- | --- | --- | --- | --- |
| 编辑 | 按钮 | 每行恒有 | onEdit(row) → navigate(`/admin/users/${row.id}/edit`)（routes:110） | Workbench:382 |
| 停用 | 按钮（link-danger） | `row.status === "approved_active"`；`disabled={self}`（title「不能停用当前登录的账号」） | askReason({title: `停用这名${isInspectorTab ? "探员" : "管理员"}？`, reasonLabel:"停用原因", confirmLabel:"确认停用"}) → POST /api/admin/users/:id/disable（API.admin.disableUser，body {revision}） | Workbench:382 |
| 启用 | 按钮 | `row.status === "disabled"` | askReason({title: `启用这名${isInspectorTab ? "探员" : "管理员"}？`, reasonLabel:"启用原因", confirmLabel:"确认启用"}) → POST /api/admin/users/:id/enable（API.admin.enableUser，body {revision}） | Workbench:382 |
| 删除 | 按钮（link-danger） | 恒显；`disabled={self}`（title「不能删除当前登录的账号」） | run({title:"删除这个账号？", danger}) → 确认后 DELETE /api/admin/users/:id（API.admin.deleteUser，body {revision}） | Workbench:382 |

### 7.3 注册审批 tab（RegistrationPanel）

状态过滤 tabs（本地 setStatus，Workbench:389）：`待审核`（pending_approval）/`已批准`（approved_active）/`未通过`（rejected）/`已停用`（disabled）。

| 按钮文案 | 元素类型 | 出现条件 | 点击后行为 | 源码位置 |
| --- | --- | --- | --- | --- |
| 批准 | 按钮 | `row.status === "pending_approval"` | run({title:"批准这名探店员？"}) → 确认后 POST /api/admin/inspector-registrations/:id/approve（API.admin.approveRegistration，body {revision}） | Workbench:389 |
| 不批准 | 按钮（link-danger） | `row.status === "pending_approval"` | askReason({title:"不批准这次申请？", reasonLabel:"不批准原因", confirmLabel:"确认不批准"}) → POST /api/admin/inspector-registrations/:id/reject（API.admin.rejectRegistration，body {revision, reason}） | Workbench:389 |
| 重新打开 | 按钮 | `row.status === "rejected"` | askReason({title:"重新打开申请？", reasonLabel:"重新打开原因", confirmLabel:"重新打开"}) → POST /api/admin/inspector-registrations/:id/reopen（API.admin.reopenRegistration，body {revision, reason}） | Workbench:389 |
| 停用 | 按钮（link-danger） | `row.userId && row.status === "approved_active"`（**body 为 {}，不带 revision**） | askReason({title:"停用这名探店员？", reasonLabel:"停用原因", confirmLabel:"确认停用"}) → POST /api/admin/users/:userId/disable | Workbench:389 |
| 启用 | 按钮 | `row.userId && row.status === "disabled"`（body 为 {}） | askReason({title:"启用这名探店员？", reasonLabel:"启用原因", confirmLabel:"确认启用"}) → POST /api/admin/users/:userId/enable | Workbench:389 |
| 加载更多（unit「份申请」） | 按钮（LoadMorePager） | regsPage.hasMore/moreError | GET /api/admin/inspector-registrations?limit=100&order=desc&cursor=… | Workbench:389 |

### 7.4 /admin/users/new 与 /admin/users/:id/edit（UserEditor）

| 按钮文案 | 元素类型 | 出现条件 | 点击后行为 | 源码位置 |
| --- | --- | --- | --- | --- |
| 返回用户列表 | 链接按钮（back-link，CaretRight 图标） | 恒显 | onBack → navigate(`/admin/users` 或 `?tab=…`)（Workbench:201、203、1305） | Workbench:442 |
| 保存 | 按钮（admin-primary） | 恒显；`disabled={!required || scopeInvalid}`（required 新建时须填用户名/姓名/手机号/密码，Workbench:439；scopeInvalid 管理员按区域/门店未选，Workbench:440） | run({title: isNew ? "创建这个账号？" : "保存账号设置？", execute}) → 确认后 POST /api/admin/users（API.admin.createUser）或 PATCH /api/admin/users/:id（API.admin.user）；zod 校验失败只 toast 不发请求 | Workbench:442、Workbench:431-438 |

表单控件（Workbench:442）：用户名/姓名/手机号（新建）、账号类型 select（探员/管理员/审计员（查看全部内容与操作审计））、状态 select（启用=approved_active/停用=disabled，仅编辑）、初始密码 / 重置密码（留空不修改）、可见范围 select（全部/按区域/按门店，仅非探员）、省/市/区县三级联动、门店 select。均为脏态守卫输入（Workbench:401）。

---

## 8. /admin/stores（门店管理，permission: store:manage，routes:22）+ /admin/stores/new（routes:23）+ /admin/stores/:id/edit（routes:24）

列表组件 `Stores`（Workbench:445-495）；编辑器 `StoreEditorRoute`/`StoreEditor`（Workbench:1317-1342、551-761）。

### 8.1 门店列表页

| 按钮文案 | 元素类型 | 出现条件 | 点击后行为 | 源码位置 |
| --- | --- | --- | --- | --- |
| 新建门店（Plus 图标） | 按钮（admin-primary） | 恒显 | onNew → navigate("/admin/stores/new?list=…")（携带当前筛选，routes:121） | Workbench:490 |
| 新建品牌（Plus 图标，品牌 panel-heading） | 按钮（admin-secondary） | `brands !== null`（品牌列表加载成功才渲染面板） | askCreateBrand → FormDialog「新建品牌」→ POST /api/admin/brands（API.admin.createBrand，body {name, active:true}） | Workbench:491、Workbench:476-480 |
| 重命名 | 按钮 | 品牌表每行 | askRenameBrand(brand) → FormDialog「重命名品牌「{brand.name}」」→ PATCH /api/admin/brands/:id（API.admin.brand） | Workbench:491、Workbench:481-485 |
| 停用 | 按钮（link-danger） | `brand.active` | run({title: `停用品牌「${brand.name}」？`, danger}) → 确认后 PATCH /api/admin/brands/:id（body {name, active:false, revision}） | Workbench:491 |
| 启用 | 按钮 | `!brand.active` | run({title: `启用品牌「${brand.name}」？`}) → 确认后 PATCH /api/admin/brands/:id（body {name, active:true, revision}） | Workbench:491 |
| 删除（品牌行） | 按钮（link-danger） | 恒显 | run({title: `删除品牌「${brand.name}」？`, danger}) → 确认后 DELETE /api/admin/brands/:id（API.admin.deleteBrand，body {revision}） | Workbench:491 |
| 城市 select（aria-label="门店城市筛选"，首项「全部城市」） | select（变更即触发） | 恒显；disabled = cityOptions.length === 0 | patchFilter("cityRegionId", …) → navigate("/admin/stores?cityRegionId=…")（routes:111-120），换 path 重查 | Workbench:492 |
| 品牌 select（aria-label="门店品牌筛选"，首项「全部品牌」） | select（变更即触发） | 恒显；disabled = brandList.length === 0 | patchFilter("brandId", …) → navigate 同上 | Workbench:492 |
| 清除筛选 | 按钮（admin-secondary） | `hasFilter`（= cityRegionId 或 brandId 有值） | onFiltersChange({cityRegionId:"", brandId:""}) → navigate("/admin/stores") | Workbench:492 |
| 编辑范围 | 按钮 | 门店每行 | onEdit(row.id) → navigate(`/admin/stores/${id}/edit?list=…`)（routes:122） | Workbench:493 |
| 删除（门店行） | 按钮（link-danger） | 恒显 | run({title:"删除这家门店？", danger}) → 确认后 DELETE /api/admin/stores/:id（API.admin.deleteStore，body {revision}） | Workbench:493 |
| 加载更多（unit「家门店」） | 按钮（LoadMorePager） | storesPage.hasMore/moreError | GET /api/admin/stores?limit=100&…&cursor=… | Workbench:494 |

### 8.2 门店新建/编辑页（StoreEditor）

| 按钮文案 | 元素类型 | 出现条件 | 点击后行为 | 源码位置 |
| --- | --- | --- | --- | --- |
| 返回门店列表 | 链接按钮（back-link） | 恒显 | onBack → navigate(`/admin/stores${listSearch}`)（Workbench:205） | Workbench:760 |
| 新建品牌（Plus 图标，品牌字段旁 field-with-action） | 按钮（admin-secondary，type=button） | 恒显（与品牌 select 并列；brands.error 时 select 被 error 文案替代，按钮仍在） | askInlineBrand → FormDialog「新建品牌」（描述「创建成功后将自动选为当前门店的品牌。」）→ execute POST /api/admin/brands 后自动选中（skipRefresh） | Workbench:760、Workbench:633-641 |
| 重试（品牌加载失败） | 按钮（admin-secondary） | `brands.error` | brands.reload() → GET /api/admin/brands | Workbench:760 |
| 重试（区域加载失败） | 按钮（admin-secondary） | `regionsState.status === "error"` | setRegionAttempt+1 → 重新 GET /api/admin/regions | Workbench:760 |
| 保存门店（pending 时「正在保存…」） | 按钮（admin-primary） | 恒显；disabled = saveState?.pending | beginSave：本地校验（validateStoreForm Workbench:522-549）→ 打开确认弹窗「保存门店和打卡范围？」（见 §16） | Workbench:760、Workbench:739-745 |
| 门店启用，可创建新任务 | checkbox（check-field） | 恒显 | patch("active", checked)（本地，保存时提交） | Workbench:760 |

地图区（TencentStoreMap.jsx）：

| 按钮文案 | 元素类型 | 出现条件 | 点击后行为 | 源码位置 |
| --- | --- | --- | --- | --- |
| 搜索（searching 时「搜索中…」） | 按钮（admin-secondary） | 恒显；disabled = `searching || !runtime.current` | search → 腾讯地图 Suggestion API（非 admin API），结果列出 | StoreMap:67、StoreMap:53-63 |
| {item.title}（搜索结果项） | 按钮 | `results.length > 0` | pick(item) → 地图定位 + onChange 回填坐标/地址/区县（coordinateSource: "poi"） | StoreMap:67、StoreMap:64 |
| 使用地图中心位置 | 按钮（admin-secondary） | 恒显；disabled = !runtime.current | useCenter → onChange 以地图中心为门店坐标（coordinateSource: "manual_adjusted"） | StoreMap:67、StoreMap:65 |

---

## 9. /admin/questionnaires（问卷题库，permission: questionnaire:manage，routes:25）+ /new（routes:26）+ /:id（routes:27）

### 9.1 列表页 `Questionnaires`（Workbench:813-836）

| 按钮文案 | 元素类型 | 出现条件 | 点击后行为 | 源码位置 |
| --- | --- | --- | --- | --- |
| 新建问卷（Plus 图标） | 按钮（admin-primary） | 恒显 | onNew → navigate("/admin/questionnaires/new")（routes:137） | Workbench:833 |
| 评估分类（panel-heading，collapsible，计数 span） | 行点击（role=button，aria-expanded） | `categories !== null`（分类加载成功才渲染面板） | toggle 展开/收起（本地）；Enter/Space 亦可（Workbench:1255） | Workbench:834、Workbench:1244-1269 |
| 收起/展开（collapsible-toggle，CaretDown 图标，aria-label= 收起评估分类 / 展开评估分类） | 按钮 | 面板渲染即有 | toggle（同上；stopPropagation 防止冒泡双触发） | Workbench:1263 |
| 新建分类（Plus 图标） | 按钮（admin-secondary） | 评估分类面板内恒显 | askCreateCategory → FormDialog「新建评估分类」→ POST /api/admin/question-categories（API.admin.createQuestionCategory） | Workbench:834、Workbench:823-827 |
| 重命名（分类行） | 按钮 | 分类每行 | askRenameCategory → FormDialog「重命名分类「{category.name}」」→ PATCH /api/admin/question-categories/:id（API.admin.questionCategory） | Workbench:834、Workbench:828-832 |
| 停用（分类行） | 按钮（link-danger） | `category.active` | run({title: `停用分类「${category.name}」？`, danger}) → 确认后 PATCH /api/admin/question-categories/:id（body {name, active:false, revision}） | Workbench:834 |
| 启用（分类行） | 按钮 | `!category.active` | run({title: `启用分类「${category.name}」？`}) → 确认后 PATCH /api/admin/question-categories/:id（body {name, active:true, revision}） | Workbench:834 |
| 删除（分类行） | 按钮（link-danger） | 恒显 | run({title: `删除分类「${category.name}」？`, danger}) → 确认后 DELETE /api/admin/question-categories/:id（API.admin.deleteQuestionCategory，body {revision}） | Workbench:834 |
| 问卷版本（panel-heading，collapsible，计数 span） | 行点击（role=button） | 恒显 | toggle 展开/收起 | Workbench:835、Workbench:1244-1269 |
| 查看题目 | 按钮 | 版本每行 | onOpen(row) → navigate(`/admin/questionnaires/${row.id}`)（routes:138-144） | Workbench:835 |
| 复制为新草稿 | 按钮 | `row.status === "published"` | run({title:"复制为新草稿？"}) → 确认后 POST /api/admin/questionnaire-versions/:id/copy（API.admin.copyQuestionnaireVersion，body {}） | Workbench:835 |
| 完成检查并发布 | 按钮 | `row.status === "draft"` | onOpen(row)（同「查看题目」，进入版本详情再发布） | Workbench:835 |
| 删除（版本行） | 按钮（link-danger） | `row.status === "draft"` | run({title:"删除这个问卷版本？", danger}) → 确认后 DELETE /api/admin/questionnaire-versions/:id（API.admin.deleteQuestionnaireVersion，body {revision}） | Workbench:835 |
| 加载更多（unit「个版本」） | 按钮（LoadMorePager） | pager.hasMore/moreError | GET /api/admin/questionnaire-versions?limit=100&order=desc&cursor=… | Workbench:835 |

### 9.2 /admin/questionnaires/new（QuestionnaireEditor，Workbench:957-1012）

| 按钮文案 | 元素类型 | 出现条件 | 点击后行为 | 源码位置 |
| --- | --- | --- | --- | --- |
| 返回版本列表 | 链接按钮（back-link） | 恒显 | onBack → navigate("/admin/questionnaires") 并 refresh（Workbench:218）；脏态被守卫拦截（Workbench:966） | Workbench:1011 |
| 添加题目（{questions.length} 道）（Plus 图标） | 按钮（admin-secondary） | 恒显 | addQuestion()：本地追加一道空题（无请求） | Workbench:1011、Workbench:968 |
| −（aria-label= 删除第 {number} 题） | 按钮（qw-remove） | 每题行；`disabled={questions.length <= 1}` | removeQuestion(number)：本地删行并重排题号 | Workbench:1011、Workbench:969 |
| 保存草稿 | 按钮（admin-secondary） | 恒显 | validateDraft（Workbench:982-993，失败 toast）→ run({title:"创建这个问卷版本？", execute}) → 确认后 POST /api/admin/questionnaire-versions（API.admin.createQuestionnaireVersion），成功回列表 | Workbench:1011、Workbench:994-998 |
| 创建并发布 | 按钮（admin-primary） | 恒显 | validateDraft + 本地发布检查（Workbench:999-1008，失败滚动定位 + toast）→ run({title:"创建并发布这个问卷版本？", execute}) → 确认后 POST /api/admin/questionnaire-versions 再 POST /api/admin/questionnaire-versions/:id/publish，成功回列表 | Workbench:1011、Workbench:999-1010 |

### 9.3 /admin/questionnaires/:id（版本详情，QuestionnaireDetailRoute + QuestionnaireDetail，Workbench:842-934）

| 按钮文案 | 元素类型 | 出现条件 | 点击后行为 | 源码位置 |
| --- | --- | --- | --- | --- |
| 返回版本列表 | 链接按钮（back-link） | 恒显（加载/错误态也有，Workbench:883-884） | navigate("/admin/questionnaires") | Workbench:933 |
| 重新加载 | 按钮（admin-primary） | 详情加载失败错误态 | setAttempt+1 → 重新拉取版本+题目+分类 | Workbench:884 |
| 添加题目（Plus 图标） | 按钮（admin-secondary） | `draftEditable`（version.status === "draft"） | askAddQuestion → FormDialog「添加题目」→ POST /api/admin/questionnaire-versions/:id/questions（API.admin.createQuestion）；成功 reload | Workbench:932、Workbench:923-927 |
| 发布版本（页头 action 区） | 按钮（admin-primary） | `draftEditable`；`disabled={!canPublish || publishBlocked}`（publishBlocked = editorDirty，Workbench:909-910；title「请先保存或放弃当前题目的修改」） | publishVersion → run({title:"发布这个问卷版本？"}) → 确认后 POST /api/admin/questionnaire-versions/:id/publish（body {revision}），成功 reload | Workbench:932、Workbench:929 |
| 全部 + {name}（分类筛选，从题目行派生） | 按钮（question-filter-row） | 恒显 | onCategoryFilter(code) → navigate 换 ?category=（保留 ?question=） | Workbench:933、Workbench:898 |
| {number} {text}（题目项主体，CaretRight 图标） | 按钮（question-pick-main） | 每道题 | onSelectQuestion(question) → navigate 换 ?question=；脏态由题目编辑器守卫拦截 | Workbench:933 |
| 上移（aria-label= 上移第 {number} 题，title「上移」，CaretUp 图标） | 按钮（question-pick-actions） | `draftEditable` 每题 | askMoveQuestion(question,"up") → run({title:`上移第 ${n} 题？`}) → 确认后 POST /api/admin/questionnaire-versions/:id/questions/:qid/move（body {revision, direction:"up"}） | Workbench:933、Workbench:920 |
| 下移（aria-label= 下移第 {number} 题，CaretDown 图标） | 按钮 | 同上 | 同上（direction:"down"，title `下移第 ${n} 题？`） | Workbench:933、Workbench:920 |
| 停用 / 启用（按 question.enabled 二选一） | 按钮 | `draftEditable` 每题 | askToggleQuestion → run({title:`${enabled ? "停用" : "启用"}第 ${n} 题？`}) → 确认后 PATCH /api/admin/questionnaire-versions/:id/questions/:qid（body {revision, enabled: !enabled}） | Workbench:933、Workbench:921 |
| 删除（题目项） | 按钮（link-danger） | `draftEditable` 每题 | askDeleteQuestion → run({title:`删除第 ${n} 题？`, danger}) → 确认后 DELETE /api/admin/questionnaire-versions/:id/questions/:qid（body {revision}） | Workbench:933、Workbench:922 |
| 发布版本（底部 action-bar） | 按钮（admin-primary） | `draftEditable`（footer Workbench:933）；disabled 条件同页头 | 同 publishVersion | Workbench:933 |

发布检查条文案：`检查 {passedCount}/4 通过` 或 `（未过：{failedLabels}）`；脏态时显示「当前题目有未保存的修改，保存或放弃后才能发布」（Workbench:933；checks 定义 Workbench:1014-1027）。

### 9.4 题目证据编辑器 QuestionEvidenceEditor（选中题目后渲染，Workbench:1029-1068）

| 按钮文案 | 元素类型 | 出现条件 | 点击后行为 | 源码位置 |
| --- | --- | --- | --- | --- |
| 保存题目设置 | 按钮（admin-primary） | `!disabled`（version.status !== "published"，Workbench:1053）；disabled = invalid（要求证据但未选图片/录音，Workbench:1054） | run({title:"保存题目设置？", execute}) → 确认后 PATCH /api/admin/questionnaire-versions/:id/questions/:qid（body {revision, text, maxScore, scoreWipe, evidence}）；空文本只 toast「题目内容不能为空」 | Workbench:1067、Workbench:1055-1066 |

输入控件（Workbench:1067，disabled = 已发布）：题目内容 textarea、分值 number、分数清零题 toggle、不得分时要求上传证据 toggle、需要图片/需要音频 checkbox（evidenceRequired 开启时显示）、照片最多（张）/录音最长（秒） number（对应勾选后显示）。脏态注册导航守卫并上报父级禁用发布（Workbench:1041-1049）。

---

## 10. /admin/submissions（提交记录，permission: submission:read，routes:28）+ /admin/submissions/:id（routes:29）

### 10.1 列表页 `Submissions`（Workbench:1070-1139）

筛选区（草稿态输入，不发请求；`已应用筛选` 写在列表 URL 查询串，Workbench:1072-1084）：品牌 select（「全部品牌」，disabled = options.brands 空）、门店 select（「全部门店」）、区域 select（「全部区域」）、探店员 select（「全部探店员」）、问卷状态 select（「全部状态」/「已提交」）、提交开始时间/提交截止时间（datetime-local，aria-label）、高级区（`showAdvanced` 才渲染）：任务 select（「全部任务」）、任务编号 input、最低得分率 number、最多不得分数 number。

| 按钮文案 | 元素类型 | 出现条件 | 点击后行为 | 源码位置 |
| --- | --- | --- | --- | --- |
| 更多筛选 / 收起高级筛选（CaretDown/CaretUp 图标） | 按钮（admin-secondary filter-toggle） | 恒显；初始 `showAdvanced = campaignName/businessNo/minScoreRate/maxIssueCount 有已应用值`（Workbench:1085） | setShowAdvanced 取反（本地展开/收起高级筛选区） | Workbench:1138 |
| 重置 | 按钮（admin-secondary） | 恒显；disabled = listPage.loading | reset() → 清空草稿并 onApply(emptyFilters) → navigate("/admin/submissions")（写 URL） | Workbench:1138、Workbench:1135 |
| 应用筛选（loading 时「正在查询…」） | 按钮（admin-primary） | 恒显；disabled = listPage.loading | query() → onApply(filters) → navigate("/admin/submissions?…")（白名单键 routes:83、145-154），换 path 重查 | Workbench:1138、Workbench:1134 |
| 加载更多探店员（loadingMore 时「正在加载…」；左侧 span「已加载 {n} 位探店员」） | 按钮（admin-secondary） | `inspectorsPage.hasMore` | inspectorsPage.loadMore → GET /api/admin/users?kind=inspector&…&cursor=… | Workbench:1138 |
| 导出当前结果 / 导出结果（按 `hasFilter` 二选一；DownloadSimple 图标） | 按钮（admin-secondary） | 恒显 | exportResult → run({title:"导出当前结果？"}) → 确认后 POST /api/admin/exports（body {filters: 仅时间与 maxIssueCount 的映射，Workbench:1124-1130}）；有文本类筛选时描述提示「导出仅支持时间范围和不得分数筛选…」 | Workbench:1138、Workbench:1137、Workbench:1132 |
| 清除筛选（空态内） | 按钮（admin-secondary） | `hasFilter` 且结果为空 | reset()（同上） | Workbench:1138 |
| （整行，class row-link） | 行点击（tr.row-link） | 每行恒有 | onOpen(row) → navigate(`/admin/submissions/${row.id}?list=…`)（routes:155） | Workbench:1138 |
| 查看详情 | 按钮 | 每行（td stopPropagation） | 同上 onOpen(row) | Workbench:1138 |
| 加载更多（unit「条记录」） | 按钮（LoadMorePager） | listPage.hasMore/moreError | GET /api/admin/submissions?…&cursor=… | Workbench:1138 |

结果区头部：「提交结果」「共 {total} 条」「导出将忽略文本类筛选」（`hasTextFilter && hasFilter`，Workbench:1138）。

### 10.2 提交详情页 `SubmissionDetailRoute`（Workbench:1589-1612）

| 按钮文案 | 元素类型 | 出现条件 | 点击后行为 | 源码位置 |
| --- | --- | --- | --- | --- |
| 返回提交列表 | 链接按钮（back-link） | 恒显（加载/错误态也有，Workbench:1607-1608） | navigate(`/admin/submissions${listSearch}`)（携带父列表筛选） | Workbench:1606 |
| 重新加载 | 按钮（admin-primary） | 详情加载失败错误态 | setAttempt+1 → 重新 GET /api/admin/submissions/:id | Workbench:1608 |

导出条 `SubmissionExport`（Workbench:1477-1586）：

| 按钮文案 | 元素类型 | 出现条件 | 点击后行为 | 源码位置 |
| --- | --- | --- | --- | --- |
| 导出这份问卷 Excel（creating 时「正在创建导出任务…」，pending 时「导出进行中…」；DownloadSimple 图标） | 按钮（admin-secondary） | 恒显；disabled = `pending || creating` | setConfirming(true) → 弹窗「导出这份问卷？」（见 §16） | Workbench:1578-1580 |
| 重新检查 | 按钮（admin-secondary） | `pending && !watching`（轮询暂停/查询失败且任务仍在排队/生成中） | recheck → watch(job.id) 恢复轮询 GET /api/admin/exports/:id | Workbench:1582、Workbench:1561-1565 |
| 重新生成 | 按钮（admin-secondary） | `canRegenerate`（job.status 为 "failed" 或 "expired"，Workbench:1567） | create → POST /api/admin/exports（body {submissionId}）重建任务并重新轮询 | Workbench:1583、Workbench:1535-1559 |
| 下载 Excel | 链接（target=_blank） | `job.status === "succeeded"`（状态文案「Excel 文件已生成；下载链接有时效，请尽快下载：」之后） | 直接打开 downloadUrl | Workbench:1571 |

### 10.3 提交详情内容区 `SubmissionDetail`（Workbench:1141-1159）与 ReceiptComparison（ReceiptCmp.jsx:23-32）

| 按钮文案 | 元素类型 | 出现条件 | 点击后行为 | 源码位置 |
| --- | --- | --- | --- | --- |
| 恢复原图（restorePending 时「正在请求恢复…」） | 按钮（admin-secondary） | 小票 `previewStatus !== "ready"`（归档冷存储）且非 "restoring"；disabled = restorePending | restoreReceipt(receipt.id) → POST /api/admin/submissions/:id/attachments/:attachmentId/restore（API.admin.restoreAttachment）→ 成功 reload | Workbench:1158、Workbench:1149-1157 |
| 查看证据 | 链接（target=_blank） | `question.previewUrls` 有值（历史提交兜底） | 新窗口打开证据图 | Workbench:1158 |
| {previewUrl} 证据图片 / audio 控件 | 链接（a > img，target=_blank）/ audio | `question.attachments` 每项（image / 其他为音频） | 新窗口打开原图；音频为浏览器原生播放控件 | Workbench:1158 |
| 第 {n} 张（小票缩略图，aria-label= 查看第 {n} 张消费小票原图，small 文案「查看短时原图」） | 链接（a > img，target=_blank） | `comparison.receipts` 且 `receipt.thumbnailUrl` 有值 | 打开 `receipt.previewUrl` 短时原图 | ReceiptCmp.jsx:27 |

其余为纯展示：总分/得分率/不得分汇总、分类得分、完整题目、菜品记录、其他记录（闪光点）、提交审计记录（Workbench:1158）。ReceiptComparison 面板整体只读（「已锁定」badge，ReceiptCmp.jsx:26）。

---

## 11. /admin/exports（导出中心，permission: export:create，routes:30）

组件 `Exports`（Workbench:1161-1169）。列表数据：GET /api/admin/exports?limit=100（Workbench:50）。

| 按钮文案 | 元素类型 | 出现条件 | 点击后行为 | 源码位置 |
| --- | --- | --- | --- | --- |
| 下载 | 链接（a href） | `row.downloadUrl` 非空；否则按状态显示 muted 文案：failed → exportFailureHint（Workbench:1617-1618）、expired → "—"、其余 → 「生成中」 | 浏览器直接下载文件 | Workbench:1167 |
| 重新导出 | 按钮 | 每行恒有 | reexport(row) → run({title:"重新导出？"}) → 确认后 POST /api/admin/exports/:id/reexport（API.admin.reexportExport） | Workbench:1167、Workbench:1164 |
| 加载更多（unit「条记录」） | 按钮（LoadMorePager） | pager.hasMore/moreError | GET /api/admin/exports?limit=100&cursor=… | Workbench:1168 |

---

## 12. /admin/audits（操作审计，permission: audit:read，routes:31）

组件 `Audits`（Workbench:1184-1242）。自带筛选 + 游标分页（limit 50，Workbench:1182）。筛选：时间范围 select（近 7 天/近 30 天/近 90 天/近一年，Workbench:1181）、动作类别 select（全部类别/账号与权限/探店任务/探店执行（探员端）/问卷题库/门店与品牌/导出与归档，Workbench:1172-1180）、操作人 input（placeholder「姓名或账号，支持模糊匹配」，Enter 触发 apply，Workbench:1229）。

| 按钮文案 | 元素类型 | 出现条件 | 点击后行为 | 源码位置 |
| --- | --- | --- | --- | --- |
| 重置 | 按钮（admin-secondary） | 恒显；disabled = loading | reset() → 恢复默认筛选 {days:30, group:"", actor:""} 并立即应用重查 | Workbench:1232、Workbench:1222 |
| 应用筛选（loading 时「正在查询…」） | 按钮（admin-primary） | 恒显；disabled = loading | apply() → GET /api/admin/audit-logs?days&group&actor&limit=50（API.admin.audits） | Workbench:1233、Workbench:1195-1204、Workbench:1221 |
| 查看详情 | details/summary（折叠元素） | `detailKeys.length > 0`（该行 details 非空）；否则显示 muted「—」 | 展开/收起 JSON details（本地，无请求） | Workbench:1240 |
| 加载更多（loadingMore 时「正在加载…」；左侧 span「已显示 {rows.length} 条」） | 按钮（admin-secondary） | `hasMore` | loadMore → GET /api/admin/audit-logs?…&cursor=…（沿用当前条件） | Workbench:1241、Workbench:1215-1219 |

---

## 13. 登录页 / 会话恢复 / 过期遮罩（App.jsx、AdminLogin.jsx）

| 按钮文案 | 元素类型 | 出现条件 | 点击后行为 | 源码位置 |
| --- | --- | --- | --- | --- |
| 登录（pending 时「正在登录…」） | 按钮（admin-primary，form submit） | 未登录（或过期遮罩态，标题变「登录已过期，请重新登录」） | login({username, password}) → POST /api/admin/auth/login（API.auth.adminLogin，AdminAuth.jsx:55）；成功后同账号恢复被遮罩现场 | Login:22、Login:12-20 |
| 重试（恢复失败页） | 按钮（admin-primary） | `!session && restoreError`（冷加载时网络/服务不可用） | restore() → 重新探测 GET /api/me（API.auth.me，AdminAuth.jsx:38） | App:14、AdminAuth.jsx:93 |

过期遮罩：`authExpired` 时工作台被 inert 遮罩覆盖、不可交互，遮罩上渲染 `<AdminLogin expired />`（App:22-25）。

---

## 14. 二次确认弹窗汇总（run() → 工作台 Modal；标题原文 + 触发按钮）

run 的确认按钮文案统一为「确认」（pending「处理中…」；错误态「重试/返回修改」，取消按钮「取消/关闭」）（Workbench:225）。

| 弹窗标题（原文） | 触发它的按钮 | 所在页面 | 确认后调用 | 源码位置 |
| --- | --- | --- | --- | --- |
| 删除这个账号？ | 删除 | /admin/users 行内 | DELETE /api/admin/users/:id | Workbench:382 |
| 批准这名探店员？ | 批准 | /admin/users?tab=registrations | POST /api/admin/inspector-registrations/:id/approve | Workbench:389 |
| 停用品牌「{name}」？ | 停用 | /admin/stores 品牌表 | PATCH /api/admin/brands/:id | Workbench:491 |
| 启用品牌「{name}」？ | 启用 | /admin/stores 品牌表 | PATCH /api/admin/brands/:id | Workbench:491 |
| 删除品牌「{name}」？ | 删除 | /admin/stores 品牌表 | DELETE /api/admin/brands/:id | Workbench:491 |
| 删除这家门店？ | 删除 | /admin/stores 门店行 | DELETE /api/admin/stores/:id | Workbench:493 |
| 发布这个任务？ | 发布（列表行） | /admin/campaigns | POST /api/admin/campaigns/:id/publish | Workbench:768 |
| 删除这个任务？ | 删除（列表行） | /admin/campaigns | DELETE /api/admin/campaigns/:id | Workbench:768 |
| 创建这个账号？ / 保存账号设置？ | 保存 | /admin/users/new、/:id/edit | POST /api/admin/users 或 PATCH /api/admin/users/:id（execute 复合） | Workbench:437 |
| 发布这个任务？ | 发布任务（页头） | /admin/campaigns/:id | POST /api/admin/campaigns/:id/publish | Workbench:785 |
| 删除这条未发布指派？ | 更多 → 删除 | /admin/campaigns/:id 指派行 | DELETE /api/admin/assignments/:id | Workbench:801 |
| 上移第 {n} 题？ / 下移第 {n} 题？ | 上移 / 下移 | /admin/questionnaires/:id 题目项 | POST /api/admin/questionnaire-versions/:id/questions/:qid/move | Workbench:920 |
| 停用第 {n} 题？ / 启用第 {n} 题？ | 停用 / 启用 | 同上 | PATCH /api/admin/questionnaire-versions/:id/questions/:qid | Workbench:921 |
| 删除第 {n} 题？ | 删除（题目项） | 同上 | DELETE /api/admin/questionnaire-versions/:id/questions/:qid | Workbench:922 |
| 发布这个问卷版本？ | 发布版本（页头 + 底部 bar 各一处） | /admin/questionnaires/:id | POST /api/admin/questionnaire-versions/:id/publish | Workbench:929（按钮 Workbench:932、933） |
| 复制为新草稿？ | 复制为新草稿 | /admin/questionnaires 版本行 | POST /api/admin/questionnaire-versions/:id/copy | Workbench:835 |
| 删除这个问卷版本？ | 删除（版本行，draft） | /admin/questionnaires | DELETE /api/admin/questionnaire-versions/:id | Workbench:835 |
| 停用分类「{name}」？ / 启用分类「{name}」？ / 删除分类「{name}」？ | 停用 / 启用 / 删除（分类行） | /admin/questionnaires 评估分类面板 | PATCH / DELETE /api/admin/question-categories/:id | Workbench:834 |
| 创建这个问卷版本？ | 保存草稿 | /admin/questionnaires/new | POST /api/admin/questionnaire-versions（execute） | Workbench:997 |
| 创建并发布这个问卷版本？ | 创建并发布 | /admin/questionnaires/new | POST create + POST publish（execute 复合） | Workbench:1009 |
| 保存题目设置？ | 保存题目设置 | /admin/questionnaires/:id 题目编辑器 | PATCH question（execute） | Workbench:1058 |
| 导出当前结果？ | 导出当前结果 / 导出结果 | /admin/submissions | POST /api/admin/exports | Workbench:1137 |
| 重新导出？ | 重新导出 | /admin/exports 行内 | POST /api/admin/exports/:id/reexport | Workbench:1164 |
| 保存这条指派？ / 创建这条指派？ | 保存指派 | /admin/campaigns/:cid/assignments/:aid/edit | PATCH/POST assignment + PUT dish-requirements（execute，retryableExecute） | AssignEditor:110-137 |

注：Modal 的 danger 态（红色图标/红色确认键）由 run({danger:true}) 控制：删除类、整体取消、取消指派等为 danger；发布/批准/复制/导出等非 danger。

---

## 15. 表单确认弹窗汇总（ask/askReason → FormDialog；标题原文 + 字段 + 确认按钮文案）

FormDialog 提交按钮文案 = 调用方 confirmLabel（未传时默认「确认」）；必填字段缺失时禁用提交（BusinessUI:96-99）。脏态取消先弹「放弃填写的内容？」（BusinessUI:130-142）。

| 弹窗标题（原文） | 触发按钮 | 表单字段（label 原文） | 确认按钮 | 确认后调用 | 源码位置 |
| --- | --- | --- | --- | --- | --- |
| 停用这名${isInspectorTab ? "探员" : "管理员"}？ | 停用（用户行） | 停用原因（textarea 必填） | 确认停用 | POST /api/admin/users/:id/disable | Workbench:382（askReason 封装 Workbench:1627-1629） |
| 启用这名${isInspectorTab ? "探员" : "管理员"}？ | 启用（用户行） | 启用原因 | 确认启用 | POST /api/admin/users/:id/enable | Workbench:382 |
| 不批准这次申请？ | 不批准 | 不批准原因 | 确认不批准 | POST …/reject | Workbench:389 |
| 重新打开申请？ | 重新打开 | 重新打开原因 | 重新打开 | POST …/reopen | Workbench:389 |
| 停用这名探店员？（注册审批行） | 停用 | 停用原因 | 确认停用 | POST /api/admin/users/:userId/disable | Workbench:389 |
| 启用这名探店员？（注册审批行） | 启用 | 启用原因 | 确认启用 | POST /api/admin/users/:userId/enable | Workbench:389 |
| 整体取消任务？ | 整体取消 | 整体取消原因 | 确认取消任务 | POST /api/admin/campaigns/:id/cancel | Workbench:768 |
| 取消这条指派？ | 更多 → 取消指派 | 取消原因 | 确认取消 | POST /api/admin/assignments/:id/cancel | Workbench:802 |
| 撤销这次打卡豁免？（ExemptionPanel） | 撤销豁免（豁免条目） | 撤销原因 | 撤销豁免 | POST …/check-in-exemptions/:exemptionId/revoke | Workbench:804 |
| 撤销这次打卡豁免？（行菜单） | 更多 → 撤销豁免 | 撤销原因 | 撤销豁免 | 同上（activeExemption） | Workbench:1704-1706 |
| 创建单次打卡豁免？ | 更多 → 打卡豁免 | 打卡豁免原因 | 创建豁免 | POST /api/admin/assignments/:id/check-in-exemptions（validForMinutes: 30） | Workbench:1701-1703 |
| 新建品牌（列表页） | 新建品牌 | 品牌名称（必填，placeholder「例如：肯德基」） | 确认（默认） | POST /api/admin/brands | Workbench:476-480 |
| 重命名品牌「{name}」 | 重命名 | 品牌名称（必填，预填） | 确认（默认） | PATCH /api/admin/brands/:id | Workbench:481-485 |
| 新建品牌（门店编辑器内） | 新建品牌 | 品牌名称（必填） | 确认（默认） | POST /api/admin/brands（execute 后自动选中） | Workbench:633-641 |
| 新建评估分类 | 新建分类 | 分类名称（必填，placeholder「例如：口味」） | 确认（默认） | POST /api/admin/question-categories | Workbench:823-827 |
| 重命名分类「{name}」 | 重命名 | 分类名称（必填，预填） | 确认（默认） | PATCH /api/admin/question-categories/:id | Workbench:828-832 |
| 添加题目 | 添加题目（版本详情页头） | 题目分类（select 必填）/ 题目内容（textarea 必填）/ 分值（number，默认 2） | 确认（默认） | POST /api/admin/questionnaire-versions/:id/questions | Workbench:923-927 |

---

## 16. 其他独立弹窗（非 run/ask 通道）

| 弹窗标题（原文） | 打开条件/触发按钮 | 弹窗内按钮（原文） | 行为 | 源码位置 |
| --- | --- | --- | --- | --- |
| 保存门店和打卡范围？ | 「保存门店」且本地校验通过 | 确认保存（pending「保存中…」；错误态「重试/返回修改」）/ 取消（错误态「关闭」） | performSave → POST /api/admin/stores 或 PATCH /api/admin/stores/:id（含 REVISION_CONFLICT → 冲突弹窗、STORE_CONFLICT/超时 → 编号对账） | Workbench:760（弹窗）、Workbench:711-753（逻辑） |
| 门店编号已被其他门店使用 | 新建保存遇 STORE_CONFLICT 且对账发现内容不同的同编号门店 | 返回修改 / 查看现有门店 / 修改门店编号 | 返回修改=关弹窗；查看现有门店=navigate 到 /admin/stores/:id/edit；修改门店编号=聚焦编号输入框；点遮罩关闭 | Workbench:760、Workbench:672-696 |
| 门店已被他人更新 | 保存遇 REVISION_CONFLICT（409） | 返回修改 / 采用服务器内容 / 以我的修改为准保存 | 采用服务器内容=采纳权威行（无请求）；以我的修改为准保存=以服务器 revision 重发 PATCH | Workbench:760、Workbench:697-759 |
| 延期这条指派？ | 指派行「延期」 | 取消 / 确认延期（pending「处理中…」） | 确认延期 → POST /api/admin/assignments/:id/extend（body {revision, reason, dueAt?, questionnaireDeadlineAt?}，两时间至少一项 + 原因必填，行内校验 Workbench:1657-1661）；成功 toast「任务已延期」；脏态关闭先弹「放弃填写的内容？」（「放弃内容/继续填写」） | Workbench:1680、Workbench:1655-1676、Workbench:1697 |
| 清理这个测试任务的数据？ | 列表行「清理测试数据」（canCleanup && cancelled） | 取消 / 确认清理（disabled = `!preview || blocked || !nameMatches || pending`；pending「清理中…」；错误内联「重试」） | 打开时 GET /api/admin/campaigns/:id/cleanup-preview；确认清理 → POST /api/admin/campaigns/:id/cleanup（body {revision, confirmName}，须逐字输入任务名称）；点遮罩可关 | CleanupDialog:74、CleanupDialog:48-66、CleanupDialog:97-99 |
| 导出这份问卷？ | 「导出这份问卷 Excel」 | 确认导出（creating「创建中…」）/ 取消 | 确认导出 → POST /api/admin/exports（body {submissionId}）→ 2s 间隔轮询 GET /api/admin/exports/:id（上限 5 分钟） | Workbench:1584、Workbench:1535-1559 |
| 放弃填写的内容？（FormDialog 内嵌） | FormDialog 脏态时点取消/遮罩 | 继续填写 / 放弃内容 | 继续填写=留弹窗；放弃内容=onCancel 关闭 | BusinessUI:130-142 |
| 放弃填写的内容？（ExtendDialog 内嵌） | 延期弹窗脏态时点取消/遮罩 | 继续填写 / 放弃内容 | 同上（onClose） | Workbench:1696-1698 |
| 有未保存的修改 | 导航守卫拦截（浏览器返回/菜单/退出登录） | 放弃并离开 / 留在本页 | 放弃并离开=丢弃弹窗并执行 pending 导航/动作 | Workbench:225、Workbench:167-176 |
| 页面不存在或链接有误（RouteNotFound） | 未知路由 | 返回运营概览 | navigate("/admin/overview") | Workbench:1280-1282 |
| 你没有权限访问此页面（NoPermission） | 手动输入无权限路由 | 返回首页 | navigate 到 allowedNav[0] 或 overview | Workbench:182、Workbench:1278 |

列表加载失败通用错误态（StatePanel）：标题 = 错误消息，按钮「重新加载」→ refresh（Workbench:188；门店页 Workbench:489；各详情路由 Workbench:1307、1340、1383、1422、1453、1608）。

---

## 17. 待确认事项（本次调查未能从 admin 前端代码确证）

1. **CleanupDialog 阻断原因文案**：弹窗内 `preview.blockers[].message` 由服务端 `CampaignCleanupPreviewSchema` 返回，前端无文案常量（CleanupDialog:88）。重设计若改动该弹窗版式，阻断提示文案以服务端为准——服务端文件不在本次调查范围。**待确认**。
2. **toStatusLabel 的中文映射**：列表状态徽章与指派表筛选 chips（「全部」以外）的文案来自 `toStatusLabel`（packages/contracts 导出，Workbench:11、789）。本次未逐条核对该映射表内容；验收「全部」以外 chip 文案前需回查 contracts。**待确认**。
3. **「创建这条指派？」弹窗实际不可达**：指派编辑路由按 assignmentId 定位（Workbench:1454-1456），assignment 必存在，故 AssignEditor 恒为 editing=true；标题 `创建这条指派？`（AssignEditor:111）在正常 UI 入口下不可触发。保留为代码事实，验收时不应在界面出现。**待确认**（是否存在其他入口）。
4. **Dashboard「查询」空态文案**：`选择筛选条件后点击「查询」查看统计数据`（Dashboard.jsx:186）理论上仅在 `!result && !querying && !error` 时出现，但组件挂载即自动 query()（Dashboard.jsx:140），正常流程看不到该空态。重设计如保留该文案需确认其实际可达性。**待确认**。
5. **Metric 卡片跳转无权限过滤**：概览 7 张卡片恒渲染、点击直达目标路由，无权限时落在 NoPermission 页（Workbench:182）。这是现状行为；重设计若改为按权限隐藏卡片，属于行为变更而非还原。已按现状记录，是否维持由设计定夺。**待确认**（设计意图）。
6. **门店页品牌面板收起逻辑**：`brands !== null` 控制面板渲染（Workbench:491），品牌接口失败时面板整体消失且无重试入口（仅门店列表正常）；是否需要补「重试」属设计决策。**待确认**。
7. **FormDialog 与 ExtendDialog 的「放弃填写的内容？」**存在两份实现（BusinessUI:134 与 Workbench:1697），文案一致但组件不同；重设计统一弹窗组件时注意两者都要覆盖。已核对文案一致，无待确认项，列出仅供验收对照。

---

## 附：路由 → 页面 → 权限总表（routes.js:11-32）

| 路由 | screen | permission | 对应章节 |
| --- | --- | --- | --- |
| /admin/overview | list | null | §1 |
| /admin/dashboard | list | stats:read | §2 |
| /admin/campaigns | list | campaign:manage | §3 |
| /admin/campaigns/new | campaign-new | campaign:manage | §4 |
| /admin/campaigns/:id | campaign-detail | campaign:manage | §5 |
| /admin/campaigns/:id/edit | campaign-edit | campaign:manage | §4 |
| /admin/campaigns/:id/assignments/:assignmentId/edit | assignment-edit | campaign:manage | §6 |
| /admin/users | list | user:manage | §7 |
| /admin/users/new | user-new | user:manage | §7.4 |
| /admin/users/:id/edit | user-edit | user:manage | §7.4 |
| /admin/stores | list | store:manage | §8 |
| /admin/stores/new | store-new | store:manage | §8.2 |
| /admin/stores/:id/edit | store-edit | store:manage | §8.2 |
| /admin/questionnaires | list | questionnaire:manage | §9.1 |
| /admin/questionnaires/new | questionnaire-new | questionnaire:manage | §9.2 |
| /admin/questionnaires/:id | questionnaire-version | questionnaire:manage | §9.3 |
| /admin/submissions | list | submission:read | §10.1 |
| /admin/submissions/:id | submission-detail | submission:read | §10.2-10.3 |
| /admin/exports | list | export:create | §11 |
| /admin/audits | list | audit:read | §12 |
