# Spec-WP3-F：问卷题库 + 提交记录 + 提交详情（AdminWorkbench.jsx + styles.css + e2e 机械适配）

风险级：B 级。前置：WP1、WP3-E 已合入（串行）。
可改文件：`apps/admin/src/surfaces/AdminWorkbench.jsx`、`apps/admin/src/styles.css`、`tests/e2e/admin*.spec.js`（机械适配）、`docs/admin-ux-refresh/test-changes.md`、`copy-table.md`（如涉及文案）。

## 改什么

### 1. 问卷题库（Questionnaires 组件 :834-835）

- 交换顺序：`问卷版本` CollapsiblePanel 放上、`评估分类` 放下。
- 评估分类 `defaultOpen={false}`（CollapsiblePanel :1244 已有该 prop）；问卷版本保持默认展开。
- 两面板内部内容（题目表/分类表/操作按钮/run·ask 参数）一字不动。

### 2. 提交记录筛选区（Submissions :1138）

现状：第一行 filter-grid 5 个（品牌/门店/区域/探店员/问卷状态）+ 第二行提交时间 + showAdvanced（任务/任务编号/最低得分率/最多不得分数）。

- **第一行只留 4 个常用**：品牌、门店、探店员、提交时间（时间字段从第二行挪入第一行）。
- **其余全部进「更多筛选」**（showAdvanced 区）：区域、问卷状态、任务、任务编号、最低得分率、最多不得分数。
- 「探店员」原生 select（:1138 inspectorName）→ **SearchSelect**：
  - `options = inspectorOptions.map(name => ({ value: name, label: name }))`（此筛选按名字过滤，value 即名字——与原生语义一致）；首项「全部探店员」{value:"", label:"全部探店员"}。
  - `value={filters.inspectorName}`、`onChange={(v) => patchFilter("inspectorName", v)}`。
  - `onLoadMore={inspectorsPage.loadMore}`、`hasMore={inspectorsPage.hasMore}`、`loadingMore={inspectorsPage.loadingMore}` 接到插槽。
  - 删除筛选卡底部的独立 pager（「已加载 N 位探店员 / 加载更多探店员」div.pager）——功能已并入 SearchSelect。
  - 可访问名保持「探店员」（aria-label="探店员筛选" 原文保留在 SearchSelect 上）。
- **筛选的 URL 编码（appliedQuery/onApply/adminPaths.submissions）、patchFilter、query()、reset()、exportFiltersOf 一律不动**——SearchSelect 的 onChange 走同一个 patchFilter。

### 3. 提交详情（SubmissionDetail :1158）

- 「完整题目」加视图切换（panel-heading 右侧，两枚小 tab 或分段控件）：
  - 「只看不得分（N）」/「全部题目（M）」；N = questions.filter(q => q.answer !== "scored").length，M = questions.length。
  - 默认：N > 0 → 只看不得分；N === 0 → 全部题目（且切换仍可手动切到「只看不得分（0）」显示空态说明「本题单没有不得分题」）。
  - 列表渲染本身（article 结构、证据预览）不动，只是过滤 questions 数组。
- 「小票原图归档」区块（:1158 archivedReceipts 段）布局修复：
  - 现状：`receipts.map(receipt => <div className="table-actions">…)` 裸 div 掉出卡片视觉。
  - 改：每张小票一行卡片化（新 class 如 `receipt-archive-row`：白底/边框/圆角、两端对齐：左侧「第 N 张小票」+状态说明、右侧「恢复原图」按钮）；样式进 styles.css。
  - 「恢复原图」按钮的 onClick/restoreReceipt/disabled 逻辑、previewStatus 分支文案**一字不动**。

### 4. e2e 机械适配（先跑测试看哪些挂，逐个改）

- 预期受影响：探店员筛选 selectOption（如有）、区域/问卷状态筛选位置变化不影响 getByLabel 定位（label 还在，位置变了没关系——getByLabel 不依赖 grid 位置）；「更多筛选」若原来默认展开测试直接点区域/状态筛选，需先点「更多筛选」。**只允许**：加「点开更多筛选」步骤、文字按 copy-table 替换；断言不减。登记 test-changes.md。

## 红线

- Submissions 的 listPage/inspectorsPage/regions 请求与 usePagedRemote 配置；query/reset/exportResult/exportFiltersOf。
- SubmissionDetail 的 detail 请求、restoreReceipt 请求、ReceiptComparison 组件。
- Questionnaires 的请求与全部操作按钮。
- `.submission-filters`、`.question-editor-panel`、`.wizard-row`（不涉及）等 e2e class。
- 冻结文件、MoreMenu/BusinessUI。

## 验收

1. diff 范围 = 上述文件。
2. `git diff | grep -E "request\(|API\.admin|method:|body:"` 零增删。
3. action-inventory §10/§11/§12 逐条核对（筛选器算新交互，操作按钮全在）。
4. build:admin + playwright 全绿；expect 不降。
5. 键盘：探店员 SearchSelect 过滤/选择/加载更多；题目切换 tab 键盘可达。
6. 提交详情默认只看不得分时 N 正确；fixture 的 submission-one 有 3 道不得分题（列表「不得分」列=3），默认视图应显示 3 题。
7. 三尺寸无横向滚动；小票归档区块有卡片样式不溢出。
