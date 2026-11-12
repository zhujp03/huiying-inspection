# copy-table（WP3-E 起建 · 文案变更登记表）

> 用途：登记 admin-ux-refresh 各 WP 对既有 UI 文案的改动（位置 / 旧 / 新 / 理由 / 波及面）。
> WP3-E 建表；后续 WP（WP3-G 等）往本表追加，不另建文件。

## WP3-E（门店管理，AdminWorkbench.jsx）

### 1. 门店行操作「编辑范围」→「编辑」

| 项 | 内容 |
| --- | --- |
| 位置 | /admin/stores 门店表每行「操作」列（Stores 组件，改前 Workbench.jsx:532） |
| 旧文案 | 编辑范围 |
| 新文案 | 编辑 |
| 理由 | 编辑的是整个门店（名称/品牌/区域/地址/坐标/半径/启停），「范围」只覆盖打卡半径一项，名不符实；与 WP3-B 行内主操作命名（编辑/删除）对齐 |
| 行为 | onClick/onEdit(row.id) 不变，仅改按钮可访问名（accessible name） |
| e2e 波及 | 20 处 `getByRole("button", { name: "编辑范围" })` → `{ name: "编辑" }`：admin.spec.js ×1（:366）、admin-recovery.spec.js ×13（:130/:151/:176/:203/:224/:321/:338/:358/:388/:419/:464/:558/:637）、admin-routing.spec.js ×6（:479/:537/:548/:560/:719/:726）。逐处核对：门店行内仅「编辑」「删除」两按钮，无同名歧义；断言零改动。任务派发口径为 21 处（routing ×7），但 HEAD f9c82dc 实际仅含 20 处——routing spec 现有 `{ name: "编辑" }` 共 7 处，其中 1 处是 WP3-B 任务行「更多」菜单里的 `menuitem`「编辑」（:313，非本次改动对象、改动前后均为「编辑」），故替换数按实际 20 处执行 |
| 附注 | 「编辑范围」仍在编辑页标题「编辑门店和范围」（StoreEditor PageHeader）中出现，不在本次改名范围（StoreEditor 红线冻结） |

### 2. 门店列表被过滤为空时的空态文案（新增分支，非替换）

| 项 | 内容 |
| --- | --- |
| 位置 | /admin/stores 门店表 DataPanel empty（Stores 组件，改前 Workbench.jsx:532） |
| 旧文案 | 当前授权范围内没有门店（无关键字时仍显示，未变） |
| 新文案 | 关键字过滤为空时显示：`没有匹配「{关键字}」的门店` |
| 理由 | 区分「范围内没有门店」与「有门店但被关键字过滤为空」，避免误判为授权问题；句式沿用 WP3-D 用户列表 `没有匹配「…」的账号` |
| e2e 波及 | 无既有断言涉及该空态 |
| 附注 | 关键字搜索框 placeholder「搜索门店名称或店号」、hint「仅在已加载的 {rows.length} 家门店中搜索」均为新增文案（对齐 WP3-D 用户列表搜索 hint 句式），非替换 |

### 3. 品牌面板折叠化（文案不变，登记结构变化备查）

| 项 | 内容 |
| --- | --- |
| 位置 | /admin/stores 品牌面板（Stores 组件，改前 Workbench.jsx:530） |
| 变化 | `section.panel.brand-panel`（panel-heading：h2「品牌」+「新建品牌」按钮）→ `CollapsiblePanel title="品牌" count={brandList.length} defaultOpen={false}`，「新建品牌」移入折叠头 action（右侧，收起态可见可点） |
| 理由 | 品牌为低频配置，默认收起给门店列表让位；计数徽标（count pill）承担原「品牌」标题的规模提示；「新建品牌」为面板唯一收起态必须可达的操作 |
| 文案 | 面板标题「品牌」不变；「新建品牌 / 重命名 / 停用 / 启用 / 删除」及各确认弹窗文案一字未动 |
| e2e 波及 | 无断言直接读品牌表行；admin-routing.spec.js:490 从列表页点「新建品牌」开弹窗——收起态下按钮仍可达（CollapsiblePanel action 恒渲染 + stopPropagation）。**派发外必要改动 1 处**：该行定位器 `getByRole("button", { name: "新建品牌" })` → `{ name: "新建品牌", exact: true }` + 注释。原因：折叠头本身是 role=button，其可访问名聚合了子级 action 按钮文本（「品牌 2 新建品牌 展开品牌」），Playwright getByRole 默认子串匹配 → 与 action 按钮构成 strict mode 歧义；`exact: true` 锚定按钮本身。属 UI 结构变化引发的定位器消歧，非断言语义改动（交互流程、断言均未动）。同 spec :438/:465/:481 的「新建品牌」在 StoreEditor 页（field-with-action，无可访问名聚合的父 role=button），不受影响、未改动 |

## WP3-G（导航分组 + 导出中心空态 + 文案统一，AdminWorkbench.jsx / styles.css）

### 1. 眉标（PageHeader eyebrow）与菜单名统一 —— 改 5 处

| 项 | 内容 |
| --- | --- |
| 位置 1 | /admin/users 用户列表页 PageHeader（Users 组件，改后 Workbench.jsx:426） |
| 旧 → 新 | 「人员管理」→「用户管理」 |
| 理由 | 侧栏菜单名为「用户管理」，眉标应与菜单名一致（spec 明列） |
| e2e 波及 | 无（全量 grep tests/e2e 无「人员管理」getByText/getByRole 断言） |

| 项 | 内容 |
| --- | --- |
| 位置 2 | /admin/users/:id 账号编辑/新建页 PageHeader（UserEditor 组件，改后 Workbench.jsx:495） |
| 旧 → 新 | 「人员管理」→「用户管理」 |
| 理由 | 同位置 1；该页是用户管理的子页（back-link「返回用户列表」），眉标沿用同一菜单名，避免同一模块两页眉标不一致。spec 派发口径只列了列表页行号，此为同类别核对后的连带统一（逐页核对允许类） |
| e2e 波及 | 无（无断言引用「人员管理」） |

| 项 | 内容 |
| --- | --- |
| 位置 3 | /admin/submissions 提交记录页 PageHeader（Submissions 组件，改后 Workbench.jsx:1218） |
| 旧 → 新 | 「运营管理」→「提交记录」 |
| 理由 | 眉标与菜单名/页标题一致（spec 明列）；「运营管理」是泛化词，与任何菜单都不对应 |
| e2e 波及 | 无（grep tests/e2e 无 getByText("提交记录") 精确断言；眉标是 span 非 button，getByRole("button", { name: "提交记录" }) 指侧栏按钮不受影响） |

| 项 | 内容 |
| --- | --- |
| 位置 4 | /admin/exports 导出中心页 PageHeader（Exports 组件，改后 Workbench.jsx:1262） |
| 旧 → 新 | 「数据导出」→「导出中心」 |
| 理由 | 眉标与菜单名/页标题一致（spec 明列「查现状，如已是则不动」——现状为「数据导出」，故改） |
| e2e 波及 | 无（admin.spec.js:59/:109 用 getByRole("button", { name: "导出中心" }) 定位侧栏按钮，眉标 span 不参与） |

| 项 | 内容 |
| --- | --- |
| 位置 5 | /admin/audits 操作审计页 PageHeader（Audits 组件，改后 Workbench.jsx:1321） |
| 旧 → 新 | 「安全与审计」→「操作审计」 |
| 理由 | spec 明列「操作审计页核对（应『操作审计』）」——现状为「安全与审计」，故改；与菜单名一致 |
| e2e 波及 | 无（admin.spec.js:112 用 getByRole("button", { name: "操作审计" }) 定位侧栏按钮；无 getByText 精确断言） |

**核对未改（眉标逐页清单）**：运营概览=运营概览✓（:388）、探店任务=探店任务✓（:834）、任务详情=任务详情（:882，详情子页保留更具体眉标，spec 判✓口径）、门店管理=门店管理✓（列表 :552 / 编辑 :826）、问卷题库=问卷题库✓（列表 :911 / 编辑器 :1012 / 新建 :1090）、提交详情=提交详情（:1708，同「任务详情」口径：详情子页眉标描述当前对象，非菜单名不一致）、数据看板=数据看板✓（Dashboard.jsx:164）。

### 2. 「编辑」类按钮命名 —— 核对后改 0 处，登记 1 项决定

| 项 | 内容 |
| --- | --- |
| 决定 | 任务详情页头「编辑探店任务」保留，不统一为「编辑」（改后 Workbench.jsx:863） |
| 理由 | 它是页头主操作区（与「发布任务」并排）而非表格行内操作，指向整个任务的编辑器跳转；「编辑探店任务」比裸「编辑」更明确，且 WP3-B/WP3-E 统一的对象是「行内操作命名」（编辑/删除），页头主按钮保留具体命名不产生歧义。e2e 有 6 处 `getByRole("heading", { name: "编辑探店任务" })`（那是编辑页 h1，非按钮）+ 0 处按钮名断言，保留零波及 |
| 其余核对 | 门店行「编辑」WP3-E 已改✓；用户行「编辑」✓（:435）；问卷行「查看题目」为查看语义，非编辑类，不动；问卷编辑器/新建页无「编辑」类按钮 |

### 3. 空状态 —— 导出中心改造（唯一改动）

| 项 | 内容 |
| --- | --- |
| 位置 | /admin/exports 空态（Exports 组件，改后 Workbench.jsx:1264） |
| 旧文案 | 纯文字 StatePanel：「还没有导出记录——在「数据看板」页点击「导出 Excel」，或在「提交记录」页导出当前结果」 |
| 新文案 | 空状态卡片（`.panel.exports-empty`）：Export 图标（Phosphor duotone 30px）+ 标题「还没有导出记录」+ 说明「导出任务创建后会在这里显示进度和下载链接。」+ 两按钮「去数据看板导出」「去提交记录导出」（admin-secondary，分别 navigate 到 /admin/dashboard、/admin/submissions） |
| 理由 | 空态从「说明去哪」升级为「直接带你去」：原句要求用户自己去侧栏找页面，新卡片提供一步直达入口；布局对齐既有 .submission-empty 空态卡片模式（WP3-F 已建立的空态范式） |
| 行为 | rows 非空分支的表格 JSX 一字未动（DataPanel 包裹原样保留）；列表请求、筛选、下载链接渲染零改动（红线）。跳转走既有模块级 navigate/adminPaths import，无新 import |
| e2e 波及 | admin.spec.js:110 `getByText(/还没有导出记录/)` 仍命中（新标题含该子串）；断言零改动。登记 test-changes.md「无改动」 |

**核对未改（其余空态）**：探店任务「当前没有探店任务」、用户列表「当前没有探员/管理员账号」「没有匹配「…」的账号」（WP3-D 已做关键词区分）、注册审批「当前没有…申请」、提交记录「暂无提交记录/暂无匹配结果」（WP3-F 已区分筛选态）、门店「当前授权范围内没有门店/没有匹配「…」的门店」（WP3-E 已区分）——语义均清楚无误导，零改动。

### 4. PageHeader description —— 核对后改 0 处

逐页核对（overview/users/users editor/stores/store editor/campaigns/campaign detail/questionnaires×3/submissions/exports/audits/dashboard）：描述均用业务语言、无技术词汇（无 API/字段名/组件名），且与页面功能相符（导出中心描述「新的导出在「数据看板」页…或「提交记录」页发起」与实际导出入口一致）。零改动。

### 5. 侧栏导航分组（结构登记，文案新增「业务」「系统」两个组标题）

| 项 | 内容 |
| --- | --- |
| 位置 | 侧栏 nav 渲染（改后 Workbench.jsx:235-240，NAV_GROUPS 常量 :44） |
| 变化 | `<nav>{allowedNav.map(...)}</nav>` → 按 NAV_GROUPS 分组渲染：组标题 `span.nav-group-label`（aria-hidden="true"）+ 该组按钮（Fragment 平铺，按钮仍为 nav 直接子节点） |
| 文案 | 新增组标题「业务」（overview/dashboard/campaigns/users/stores/questionnaires/submissions）、「系统」（exports/audits）；菜单项文案零改动 |
| 红线遵守 | NAV 数组、allowedNav useMemo 权限过滤、navigate 调用一字未动；过滤后组内无项则整组不渲染（store 角色 3 项全在业务组，「系统」组不出现） |
| e2e 波及 | getByRole("button") 定位不受组标题影响；admin-routing.spec.js:30 `.admin-sidebar` 内 getByRole 按钮定位原样通过 |
| 样式 | styles.css 末尾追加（未改既有行）：`.nav-group-label` 11.5px/500/var(--color-sidebar-fg-muted)，组间上留白用相邻选择器 `button + .nav-group-label`（首组标题贴 logo 不加）；≤820px 横向侧栏隐藏组标题 |

### 6. 顺手修正（WP3-F Reviewer 🟢 注释失准，非文案改动）

Workbench.jsx:1230-1231 SubmissionDetail 注释：「reload 换新 detail 不重置手动选择」→「reload 会先回到 loading 态（本组件随之卸载），加载完成后重挂载、useState 重新求初值——即重挂载后恢复默认视图」。仅注释行，代码零改动。失准原因：SubmissionDetailRoute 的 loading 早退使 SubmissionDetail 在 reload 时卸载重挂，视图选择实际会重置。
