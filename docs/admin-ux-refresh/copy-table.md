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
