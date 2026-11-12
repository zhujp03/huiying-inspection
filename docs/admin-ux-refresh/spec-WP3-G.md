# Spec-WP3-G：导航分组、导出中心空态、文案统一（AdminWorkbench.jsx + styles.css + copy-table + e2e）

风险级：A/B 级。前置：WP1、WP3-F 已合入（串行）。
可改文件：`apps/admin/src/surfaces/AdminWorkbench.jsx`、`apps/admin/src/styles.css`、`docs/admin-ux-refresh/copy-table.md`、`tests/e2e/admin*.spec.js`（仅文案替换类）。

## 改什么

### 1. 侧栏两组（:225 aside 渲染 + :27-36 NAV）

- NAV 数据不变（id/label/icon/permission 原样）；渲染时按 id 分组：
  - 「业务」：overview、dashboard、campaigns、users、stores、questionnaires、submissions
  - 「系统」：exports、audits
- 两组之间加分组标题（11.5px/500 侧栏灰字 class 如 `nav-group-label`，样式进 styles.css；组标题不上 focus、aria-hidden 可选）。
- **菜单项一个不删、allowedNav 权限过滤逻辑不动**；分组对 store 角色（只见 3 项）同样适用：overview 单独成组（业务），或组内过滤后为空则不显示组标题——采用「过滤后组内无项则该组标题不渲染」。
- `.admin-sidebar`、`.admin-user` 等结构 class 保留；nav 内按钮 DOM 结构保持（分组只加标题节点，不包新容器也行——若包新容器，确保 e2e getByRole("button", { name: "探店任务" }) 等仍能定位——role 定位不受容器影响）。

### 2. 导出中心空态（Exports 组件，约 :1185-1240）

- 现状空态文案：「还没有导出记录——在「数据看板」页点击「导出 Excel」，或在「提交记录」页导出当前结果」纯文字。
- 改为空状态卡片：图标（Export/下载类 Phosphor 图标）+ 标题「还没有导出记录」+ 说明「导出任务创建后会在这里显示进度和下载链接」+ 两个可点按钮：
  - 「去数据看板导出」→ navigate(adminPaths.page("dashboard"))
  - 「去提交记录导出」→ navigate(adminPaths.page("submissions"))
- import：navigate 自 `../router.jsx`、adminPaths 自 `../routes.js`（模块级，参照 WP2-D）。
- e2e：admin.spec.js 断言 `getByText(/还没有导出记录/)` 仍匹配（标题含该前缀即可，保持子串可命中）；若断言写死整句则按 copy-table 换新文案。断言不减。

### 3. 文案对照表 + 四类允许的统一（copy-table.md）

先产出 `docs/admin-ux-refresh/copy-table.md`：全量列出拟改文案（位置、旧、新、理由、e2e 影响），只允许四类：
- **眉标 eyebrow**：与菜单名一致。已知不一致：提交记录页 eyebrow「运营管理」→「提交记录」（:1138）；用户管理页 eyebrow「人员管理」→「用户管理」（:382）；其余逐页核对（探店任务=探店任务✓、任务详情=任务详情✓、门店管理=门店管理✓、问卷题库=问卷题库✓、导出中心=数据导出→「导出中心」（:见 Exports PageHeader）、数据看板=数据看板✓、运营概览=运营概览✓、操作审计=? 核对后改）。
- **「编辑」类按钮命名统一**：门店「编辑范围」已在 WP3-E 改「编辑」；复核其余（用户「编辑」✓、任务「编辑/编辑探店任务」统一性——「编辑探店任务」是页头主按钮，可保留更具体命名或统一为「编辑」，二选一登记 copy-table 并保持 e2e 同步）。
- **空状态文案**：导出中心（上述）+ 其他页面空态核对（DataPanel empty 文案属此类，仅当语义不清时改，逐条登记）。
- **页面说明（PageHeader description）**：仅当与页面实际功能不符或含技术词汇时改，逐条登记。
- **冻结不动**：确认弹窗标题/描述、错误提示、toast 成功文案、表单 label（getByLabel 定位）、状态徽章文字（toStatusLabel）。

### 4. e2e 适配

仅文案替换类（getByText 精确串变化），逐处登记 test-changes.md + copy-table.md 双登记；断言不减、不放宽。

## 红线

- NAV 数组本身、allowedNav useMemo、navigate 调用。
- Exports 的列表请求、筛选、下载链接渲染逻辑。
- 冻结文案类别（见上）。

## 验收

1. diff 范围 = 上述文件。
2. `git diff | grep -E "request\(|API\.admin|method:|body:"` 零增删。
3. 侧栏：super 9 项两组、ops 8 项两组（系统组只剩导出中心）、store 3 项（概览+门店+提交，业务组）——Reviewer 三账号核对，与 NAV 权限表一致。
4. build:admin + playwright 全绿；expect 不降。
5. copy-table.md 完整（每条改动可追溯）；冻结文案零改动（diff 里不得出现 Modal title/description/toast 文案改动）。
6. 三尺寸无横向滚动。
