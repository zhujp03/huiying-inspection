# C1 调查报告：「探店任务列表」草稿态「删除」vs「整体取消」是否功能重复

调查人：只读调查员 C1 · 日期：2026-11-11
范围：`apps/api/src`（路由+handler）、`apps/admin/src/surfaces/AdminWorkbench.jsx`、`packages/contracts/endpoint-registry.js`、`tests/integration`。全程只读，未改动任何业务文件。

## 结论（三选一）：A —— 两者效果不同，都保留，加说明文字区分

「删除」= 硬删除（记录从列表永久消失）；「整体取消」= 软状态变更（记录保留、标记"已取消"并留取消原因）。两者对草稿都**被服务端允许**，不存在草稿 cancel 被拒（无 409/422 + 错误码），因此选项 B 的前提（cancel 对草稿被服务端拒绝）不成立。这是真实代码逻辑，不是 fixture 数据造成的。

---

## 三问回答

### 问 1：这是 fixture 数据造成的还是真实代码逻辑造成的？

**真实代码逻辑。** 服务端两条路径对草稿都真实生效：

- 草稿 cancel **不被拒绝**：cancel handler 的唯一状态拦截是 `["completed","cancelled"].includes(status) || revision 不匹配 → 409 REVISION_CONFLICT`（`apps/api/src/batch2/routes.js:956`），草稿不在拒绝名单里。且草稿→已取消是**状态机文档明文设计**的合法迁移：`STATE_MACHINE_OVERVIEW.md:59` `CD["draft"] -->|"管理员整体取消"| CX["cancelled"]`。
- 草稿 delete 是**专门为草稿设计的**硬删除：`apps/api/src/batch2/routes.js:928` 反向限制——**只有**草稿能删（非草稿 → 409 `CAMPAIGN_DELETE_NOT_ALLOWED`，提示"已发布或已取消的任务不能删除，可整体取消"）。

### 问 2：证据（文件:行号）

**DELETE `/api/admin/campaigns/:id`（草稿）** — `apps/api/src/batch2/routes.js:919-946`：
- `routes.js:928`：`if (campaign.rows[0].status !== "draft") throw ... "CAMPAIGN_DELETE_NOT_ALLOWED" ... 409`（仅草稿可删）
- `routes.js:930-934`：锁指派行并防御性校验无打卡记录（有 checkin → 409）
- `routes.js:936-938`：**硬删除**三条 SQL——`DELETE FROM assignment_dish_requirements`、`DELETE FROM audit_assignments WHERE campaign_id=$1`、`DELETE FROM audit_campaigns WHERE id=$1`；外键冲突 23503 → 409（`routes.js:940`）
- `routes.js:943`：审计 `writeAudit(..., "campaign_deleted", "campaign", ...)`，写入 `audit_logs` 表（`apps/api/src/audit.js:6-11`）；campaign 行本身消失，审计日志按名字留底
- 集成测试佐证：`tests/integration/delete-entities.postgres.test.js:191-211`（删草稿任务后 campaign/assignment/dish 三表均查无此行）、`:213-227`（拒删已发布）

**POST `/api/admin/campaigns/:id/cancel`（草稿）** — `apps/api/src/batch2/routes.js:948-962`：
- `apps/api/src/campaign-state.js:24`：`advanceCampaignOverdue` 对 draft 是 no-op（直接 return，不改任何状态）
- `routes.js:956`：仅拒绝 completed/cancelled 或 revision 冲突；**草稿放行**
- `routes.js:957`：指派取消 UPDATE 只命中 `status IN ('assigned','in_progress','overdue')`——草稿任务的指派是 `'draft'`（创建时写死，`routes.js:791`），**一条也不会被更新**
- `routes.js:958`：campaign 行 UPDATE 为 `status='cancelled'` + `cancelled_at/cancelled_by/cancel_reason`，revision+1。**记录保留**，且任务列表 GET `/api/admin/campaigns` 无状态过滤（`routes.js:706-718`），已取消任务**继续出现在列表里**（带"已取消"徽标）
- `routes.js:959`：审计 `campaign_cancelled`（含 reason）
- 取消后的草稿任务彻底不可用：发布要求 `status==='draft'`（`routes.js:891`）、编辑要求 `status==='draft'`（`routes.js:766`）、加指派要求 `status==='draft'`（`routes.js:784`）；其残留的 draft 指派只有 super_admin 的「清理测试数据」能删（`apps/api/src/admin/campaign-cleanup.js:74,137` 显式接受 draft+cancelled，`:152` 连 campaign 行一起删）

**审计差异**（后台审计日志页展示层）：`apps/api/src/batch5/routes.js:30` 两个动作各有独立中文标签（"删除探店任务" vs "整体取消探店任务"）；`:41` 结果标签不同（"已删除" vs "已取消"）；`:42` `campaign_cancelled` 记为 error 级，`campaign_deleted` 为 info 级。

**前端现状**：`apps/admin/src/surfaces/AdminWorkbench.jsx:763`（Campaigns 组件）、`:768`（单行渲染）：
- 「删除」条件 `row.status === "draft"`，DELETE + `{revision}`，确认文案已写明"仅待发布任务可删除，其下未发布的指派将一并删除；已发布任务请用整体取消"
- 「整体取消」条件 `!["completed","cancelled"].includes(row.status)`——草稿行同时命中两个按钮；确认文案"该任务下所有未提交的指派都会取消，探店员将在小程序中看到取消原因"（该文案对草稿并不准确：草稿指派从未下发给探员，一条也不会被置为 cancelled，探员也看不到任何东西）
- 「清理测试数据」条件 `canCleanup && row.status === "cancelled"`（`:768`），仅 super_admin

### 问 3：前端能不能只靠「隐藏/换位置」解决而不改请求？

**能。** 两条请求都是服务端完备、有测试覆盖的现状能力，任何纯前端调整都不需要改 API：
- 若想在草稿态只留一个动作：隐藏「整体取消」（把条件收紧为仅 published/in_progress）即可，草稿仍可用「删除」彻底移除——不产生任何服务端报错；反之隐藏「删除」也自洽（草稿改走 cancel 留痕，但普通管理员将失去删除草稿的唯一入口，仅 super_admin 可事后清理），**前者更安全**。
- 若两个都保留（推荐，见结论 A）：无需改任何请求，只需在草稿态给两个按钮加区分说明（删除=记录消失；整体取消=留已取消记录+原因，可追溯），并顺带修正「整体取消」确认文案在草稿态下不准确的承诺。

---

## 对草稿两动作的效果对照表

| 维度 | 删除（DELETE，仅草稿） | 整体取消（POST cancel） |
|---|---|---|
| 服务端对草稿 | 专门允许（`routes.js:928`） | 允许，无拒绝分支（`routes.js:956`；设计文档 `STATE_MACHINE_OVERVIEW.md:59`） |
| campaign 记录 | 硬删除，列表永久消失（`routes.js:938`） | 保留，状态=cancelled，仍出现在列表（`routes.js:958` + `:706-718`） |
| 草稿指派/菜品要求 | 一并硬删除（`routes.js:936-937`；测试 `delete-entities.postgres.test.js:191-211`） | 不动（`routes.js:957` 不命中 draft 状态；残留物归 super_admin 清理，`campaign-cleanup.js:74,137,152`） |
| 取消原因 | 不需要 reason | 必填 reason，落库 `cancel_reason`（`routes.js:951,958`） |
| 审计 | `campaign_deleted`（info 级"已删除"，`routes.js:943`；`batch5/routes.js:41,42`） | `campaign_cancelled`（error 级"已取消"，含 reason，`routes.js:959`） |
| 后续可否反悔/复用 | 不可（记录已不存在） | 不可复用但可追溯（publish/edit/加指派均要求 draft，`routes.js:891,766,784`） |

## 给主控的建议（对应结论 A 的落地方式）

草稿态两个按钮都保留，纯前端改动（不动请求）：
1. 草稿态的「整体取消」按钮加区分说明（tooltip/菜单副标题），例如"保留任务记录并标记为已取消（需填原因）；若要彻底移除请用删除"。
2. 修正「整体取消」确认弹窗文案的状态分支：草稿态不应写"探店员将在小程序中看到取消原因"（`AdminWorkbench.jsx:768`，该承诺仅对已发布任务成立）。
3. 「删除」现有文案已准确描述两者分工（"仅待发布任务可删除……已发布任务请用整体取消"），可保留。
