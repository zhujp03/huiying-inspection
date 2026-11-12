# Spec-WP3-B：探店任务列表操作收拢（AdminWorkbench.jsx + styles.css + MoreMenu.jsx 微扩展）

风险级：B 级。前置：WP1、WP3-A 已合入（串行）。
可改文件：`apps/admin/src/surfaces/AdminWorkbench.jsx`、`apps/admin/src/styles.css`、`apps/admin/src/components/MoreMenu.jsx`（**仅限新增可选 `note` prop**，见下）、`tests/e2e/admin*.spec.js`（仅机械适配）、`docs/admin-ux-refresh/test-changes.md`。

## 现状（AdminWorkbench.jsx:762-770，Campaigns 组件）

每行操作列（table-actions 内平铺）：
| 按钮 | 出现条件 | 行为 |
|---|---|---|
| 查看指派 | 恒显示 | onOpen(row) |
| 编辑 | `row.status === "draft"` | onEdit(row) |
| 发布 | `row.status === "draft"` | run 发布这个任务？ → POST publish |
| 删除 | `row.status === "draft"` | run 删除这个任务？ → DELETE |
| 整体取消 | `!["completed","cancelled"].includes(row.status)` | askReason 整体取消任务？ → POST cancel |
| 清理测试数据 | `canCleanup && row.status === "cancelled"` | setCleanupTarget(row) |

## 改什么

1. **每行一个主操作 + MoreMenu**：
   - 草稿（draft）：主操作 =「发布」（admin-primary 样式按钮，行为原样）；MoreMenu 收：「编辑」「删除」「整体取消」。
   - 其他状态：主操作 =「查看指派」；MoreMenu 收：该状态下其余现存操作（进行中/已完成/已取消等 →「整体取消」（按条件）、「清理测试数据」（canCleanup && cancelled））。无其余操作的状态（如 completed）MoreMenu 仍显示（空菜单处理：MoreMenu 需容忍空 items——显示「暂无更多操作」或隐藏触发器，二选一在交付说明写明，倾向隐藏触发器）。
   - **出现条件一字不改**：row.status === / canCleanup / !includes 判断原样搬进 items 数组。
   - run/askReason 调用参数（title/description/path/method/body/success）逐字节原样。
2. **行点击与说明文字保留**：PageHeader description「同店多人始终使用相互隔离的独立问卷。点击任务行查看指派明细。」不动；行 onClick onOpen 不动；td stopPropagation 结构保持（操作列点击不触发行跳转）。
3. **C1 结论落地**（investigation-C1.md：删除=硬删记录+审计；整体取消=软状态+留痕+残留列表）：两个都保留，MoreMenu 增加一行说明文字，帮助运营区分——文案：「删除将永久移除任务和指派；整体取消保留记录并标记已取消」。
   - 实现方式：给 MoreMenu 新增可选 `note` prop（string，渲染为菜单内非交互小字块 div.more-menu-note role="presentation"，出现在菜单项列表上方或下方均可，样式进 styles.css：12px slate-500，padding 同菜单项）。**MoreMenu.jsx 除该 prop 外一字不改**；该 prop 不传时行为与 WP1 版完全一致（向后兼容）。
   - 该说明只在草稿行的菜单上传（草稿才有两危险项并存的困惑）。
4. e2e 机械适配（admin.spec.js 中点「删除」「整体取消」「编辑」的用例）：点击前先点「更多」打开菜单（`getByRole("button", { name: "更多" }).click()` → `getByRole("menuitem", { name: "删除" }).click()`）。**断言一个不删**；登记 test-changes.md。注意行内主操作「发布」「查看指派」直接点，无需开菜单。

## 红线

- 六个操作的 onClick 内部（run/askReason/setCleanupTarget/onOpen/onEdit）零改动；出现条件零改动。
- `table-actions`、`row-link`、`data-table` 等结构 class 保留。
- 清理弹窗 CampaignCleanupDialog 不动。
- 冻结文件；SearchSelect/BusinessUI/RowMenu（详情页的 RowMenu 保留原样，本活不碰）。

## 验收

1. diff 范围 = 上述 5 个文件；MoreMenu.jsx 的 diff 仅 note prop 相关。
2. `git diff | grep -E "request\(|API\.admin|method:|body:"` 命中行全部为上下文行。
3. 逐条对照 action-inventory.md §3（campaigns 列表）：6 个操作全在、条件不变（Reviewer 列表核对）。
4. build:admin + npx playwright test 全绿；expect 总数不降。
5. 键盘：Tab 到「更多」→ Enter 开 → ↓ 移动 → Enter 触发 → Esc 关并回焦。
6. 危险项（删除/整体取消）红色 + 分隔线；note 文案可见。
7. 三尺寸无横向滚动；操作列不换行溢出。
