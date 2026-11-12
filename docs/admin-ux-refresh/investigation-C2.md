# 调查报告 C2：草稿任务指派行的状态显示、主操作与服务端拒绝面

调查人：C2（只读）。仓库根：`/Users/michaelzhu/Documents/点评小程序`。
调查时间：2026-11-11。所有行号以当前工作区文件为准。

## 一句话结论

「草稿任务下指派显示『待开始』、主操作『延期』」**是 fixture 数据造成的假象，不是真实代码逻辑**。真实后端在草稿任务下创建的指派 `status='draft'`，前端现有代码对 `row.status === "draft"` 已经主推「编辑要求」并隐藏延期/豁免/取消。延期、豁免、取消指派三个接口对 draft 状态指派**全部拒绝**（409）。列表「3 人 vs 详情 2 人」同样是 fixture 硬编码不一致，真实后端两处口径一致（都含已取消/草稿指派）。

---

## 问 1：草稿任务下创建的指派，真实后端赋什么状态？

**答：`'draft'`（不是 fixture 里的 `'assigned'`）。**

证据：

- 创建指派 `POST /api/admin/campaigns/:id/assignments`，INSERT 语句把 `status` 硬编码为 `'draft'`：
  `apps/api/src/batch2/routes.js:791`
  ```
  INSERT INTO audit_assignments (... ,status,created_by) VALUES (...,'draft',$13)
  ```
  且该入口强制 `campaign.status === "draft"` 才能创建指派：`apps/api/src/batch2/routes.js:784`（否则 `REVISION_CONFLICT` 409）。
- 指派从 `'draft'` 翻转为 `'assigned'` 的唯一路径是任务发布，且与任务状态 `'published'` 同事务原子翻转：
  `apps/api/src/batch2/routes.js:912-913`。
  因此「campaign=draft 且 assignment=assigned」在真实后端**不可能出现**。
- 草稿任务不会被逾期推进改动：`apps/api/src/campaign-state.js:24`（draft/cancelled/completed 直接原样返回）。

前端标签映射（`packages/contracts/index.js:597-615`）：
- assignment `draft` → 「待发布」（index.js:602）
- assignment `assigned` → 「待开始」（index.js:604）

fixture 里 campaign-one（任务 draft）的两条指派写死为 `status: "assigned"`：
- `tests/fixtures/contract-server.mjs:211-214`（`campaignAssignments` 两条均 `"status": "assigned"`）
- `tests/fixtures/contract-server.mjs:532`（GET 详情直接返回该数组）

所以「草稿任务 + 待开始 + 延期主操作」只在 fixture/联调预览环境出现，属于**fixture 数据与真实状态机不一致**。

## 问 2：延期 / 豁免 / 取消指派，对草稿任务下的指派会不会拒绝？

**答：三个全部拒绝。** （均先经 `advanceCampaignOverdue`，草稿任务原样返回，见 campaign-state.js:24）

| 操作 | 接口 | 拒绝条件 | 错误码 | 证据 |
|---|---|---|---|---|
| 延期 | `POST /api/admin/assignments/:id/extend` | `assignment.status ∉ {assigned, in_progress, overdue}`（draft 命中） | `REVISION_CONFLICT` 409「内容已更新，请刷新后重试」 | `apps/api/src/batch2/routes.js:992` |
| 打卡豁免 | `POST /api/admin/assignments/:id/check-in-exemptions` | `assignment.status !== "assigned"` 或 `starts_at > now()`（draft 命中） | `CHECKIN_EXEMPTION_NOT_ALLOWED` 409「当前任务不能创建打卡豁免」 | `apps/api/src/batch2/routes.js:1110` |
| 取消指派 | `POST /api/admin/assignments/:id/cancel` | `assignment.status ∉ {assigned, in_progress, overdue}`（draft 命中） | `REVISION_CONFLICT` 409 | `apps/api/src/batch2/routes.js:972` |

注意：延期/取消的拒绝被笼统归入 `REVISION_CONFLICT`，用户文案是「内容已更新，请刷新后重试」——对「状态不允许」这一真实原因有误导性，但这是服务端既定行为，前端只能靠隐藏入口规避。

草稿指派**允许**的操作（「编辑要求」路径的服务端依据）：
- 编辑指派本体 `PATCH /api/admin/assignments/:id`：允许 `["draft","assigned"]` → `apps/api/src/batch2/routes.js:830`
- 删除未发布指派 `DELETE /api/admin/assignments/:id`：**要求** `status === "draft"` → `apps/api/src/batch2/routes.js:855`
- 菜品要求 `PUT /api/admin/assignments/:id/dish-requirements`：允许 draft/assigned → `apps/api/src/batch2/routes.js:874`
- 继续加人 `POST /api/admin/campaigns/:id/assignments`：要求任务 draft → `apps/api/src/batch2/routes.js:784`

前端现有实现已经与上述服务端规则对齐（`apps/admin/src/surfaces/AdminWorkbench.jsx`）：
- 主按钮：draft → 「编辑要求」（:793）；assigned/in_progress/overdue → 「延期」（:794）
- 菜单：删除仅 draft（:801，走 DELETE）；「取消指派」对 draft/submitted/cancelled 隐藏（:802）；「打卡豁免」仅 assigned（:800）；「豁免记录」仅 assigned/in_progress（:799）
- 延期调用 `API.admin.extendAssignment`（:1668），取消指派 `API.admin.cancelAssignment`（:802），豁免 `API.admin.exemptions`（:1702）

## 问 3：「3 人 vs 2 人」是口径不同吗？

**答：不是。真实后端两处口径一致（都统计含 cancelled/draft 在内的全部指派行）；3 vs 2 纯属 fixture 硬编码不一致。**

- 列表 `assignmentCount`：SQL 为 `count(a.id)`（LEFT JOIN audit_assignments，**无任何 status 过滤**，含已取消）：
  `apps/api/src/batch2/routes.js:683-685`；透出为 `assignmentCount`：同文件 :139。
- 详情指派列表：`WHERE a.campaign_id=$1`（**无 status 过滤**）：`apps/api/src/batch2/routes.js:745-747`。
- 前端列表「指派」列 `{row.assignmentCount} 人`：`AdminWorkbench.jsx:768`；详情「指派人数」`assignmentRows.length`（`campaign.assignments || []`，无过滤）：`AdminWorkbench.jsx:779、804`。
- 两者在真实后端恒相等（都是全量行数）。

fixture 的 3 vs 2：
- 列表行写死 `assignmentCount: 3`：`tests/fixtures/contract-server.mjs:208`
- 详情数组只有 2 行：`tests/fixtures/contract-server.mjs:211-214`、:532
- （同一文件 :593 用 `campaignAssignments.length`=2，fixture 自身前后也不一致）

**口径差异若要体现在文案**：真实系统两处一致，不需要「（含已取消 N）」的补丁文案；若产品上希望「指派人数」只统计有效指派，那是改计算口径的诉求（本任务明确不改计算）。建议不改文字。

## 问 4：草稿任务下指派行的合理主操作是什么？

**答：正是「编辑要求」——现有代码已实现，无需改动。**

理由链：草稿任务下指派必为 draft（routes.js:791）→ 延期/豁免/取消全部 409（:992/:1110/:972）→ 唯一有意义的行内操作是编辑（PATCH :830 允许）与删除（DELETE :855 专供 draft）。`AdminWorkbench.jsx:793/801` 已把主按钮设为「编辑要求」、菜单仅留「删除」，且指派编辑器由路由 `/admin/campaigns/:campaignId/assignments/:assignmentId/edit` 承载（:772）。

## 对任务书结论项的回填

1. **fixture 数据造成还是真实代码逻辑造成？** —— fixture 造成。两处问题（待开始+延期、3 人 vs 2 人）都源于 `tests/fixtures/contract-server.mjs:208、211-214` 的硬编码数据与真实状态机不符；真实代码路径（routes.js:791/912、684/745）自洽。
2. **证据？** —— 见上文各行号。
3. **前端能否只靠隐藏/换位置解决而不改请求？** —— 对真实后端：已经解决，前端无需任何改动（现有 `row.status === "draft"` 分支就是正确形态）。对 fixture 环境：改前端也解决不了——fixture 返回的数据本身就是「assigned」，任何按 `row.status` 的隐藏/换位逻辑都会照常显示「延期」；**必须改 fixture 数据**（把 campaignAssignments 两条的 `status` 改为 `"draft"`、`assignmentCount` 与数组长度对齐）才与真实行为一致。改 fixture 时注意：契约用例若断言了「待开始」文案或 extend 成功回显，需同步调整断言（fixture 的 extend 路由 contract-server.mjs:583-594 不校验状态，改数据不影响其返回 200）。
4. **WP3-C 判定：服务端会拒绝 → 按任务书「WP3-C 可做」。** 但实施结论修正为：**前端零改动**（AdminWorkbench.jsx:792-803 已满足「draft 时主操作=编辑要求、隐藏会拒绝的操作」）；真正的待办是修正 fixture 数据（属测试资产，不是 UI 改动）。若 WP3-C 仍想在 `campaign.status === "draft"` 层面再加一道保险（如详情页 draft 时整表隐藏延期类入口），属于冗余防御，非必需。

## 附注（调查中发现的相邻事实，供主控参考）

- 整体取消草稿任务是允许的（routes.js:956 只拦 completed/cancelled），但其下 draft 指派**不会**被取消（:957 只取消 assigned/in_progress/overdue），任务变 cancelled 后这些指派永远停在 draft；PATCH 编辑（:830）不校验任务状态，仍可编辑。与本次 UI 判定无冲突，仅提示边界。
- 延期/取消指派对状态不允许的情形复用 `REVISION_CONFLICT` 文案（「内容已更新，请刷新后重试」），错误语义与真实原因不符；如需根治要动服务端错误码，超出本次视觉重设计范围。
