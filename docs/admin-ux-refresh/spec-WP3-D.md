# Spec-WP3-D：用户管理（AdminWorkbench.jsx + styles.css + MoreMenu.jsx 微扩展）

风险级：B 级（+C3 已获批的链接替换）。前置：WP1、WP3-B 已合入（串行）。
可改文件：`apps/admin/src/surfaces/AdminWorkbench.jsx`、`apps/admin/src/styles.css`、`apps/admin/src/components/MoreMenu.jsx`（仅限 item 的 disabled/title 支持）、`tests/e2e/admin*.spec.js`（机械适配）、`docs/admin-ux-refresh/test-changes.md`。

## 现状（UsersPage:360-383、RegistrationPanel:385-389）

- 探员/管理员行操作：编辑（恒有）、停用（approved_active，self 禁）、启用（disabled）、删除（恒有，self 禁，link-danger）。
- 注册审批行（已批准）：停用（askReason，body **{}**）；已停用：启用（askReason，body {}）。
- 三个 tab 都靠 LoadMorePager 游标加载，无搜索。

## 改什么

1. **关键字搜索框**（探员 tab 与管理员 tab，各一个或共用一个均可——两 tab 是同一张表的互斥数据，建议共用一个 state）：
   - 位置：status-tabs 之下、表格面板之上；新 class `list-search`（样式进 styles.css）。
   - 过滤维度：displayName（姓名）、username（用户名）、maskedPhone 的**后四位**。纯前端过滤**已加载行**，大小写不敏感。
   - 搜索框下小字（12px slate-500）：「仅在已加载的 {rows.length} 条中搜索」。
   - 被过滤的是表格渲染的行；**tab 上的计数 span（inspectors.length/admins.length）与 LoadMorePager 的 rows 传参保持未过滤值**（它们本来就是「已加载总数」语义）。
   - 注册审批 tab 不加搜索（有状态 chips 二级筛选，保持）。
2. **行操作收拢**（探员/管理员两个 tab 同规则）：
   - 主操作区：「编辑」（恒有）+「启用」（disabled 状态时；被停用账号唯一需要的操作）。
   - MoreMenu 收：「停用」（approved_active）、「删除」（恒有，danger）。
   - **出现条件、self 保护（disabled={self} + title 提示「不能停用/删除当前登录的账号」）、run/askReason 全部参数原样搬移**。
   - MoreMenu.jsx 本次允许的扩展：items 支持 `disabled?: boolean` 与 `title?: string`（透传到菜单项 button；disabled 项 aria-disabled="true"、disabled 属性、置灰样式，键盘跳过）。**除此外一字不改**。
3. **注册审批重复操作换链接**（C3 结论，investigation-C3.md：允许）：
   - 删除 RegistrationPanel 中 `row.status === "approved_active"` 的「停用」与 `row.status === "disabled"` 的「启用」两个按钮（askReason body {} 版本）。
   - 原位置换成文字链接「去账号管理」：条件 `row.userId && (row.status === "approved_active" || row.status === "disabled")`，点击 `navigate(adminPaths.userEdit(row.userId))`。
   - import：`import { navigate } from "../router.jsx"; import { adminPaths } from "../routes.js";`（模块级函数；**注意必须用 row.userId，不是 row.id**）。
   - 其余操作（批准/不批准/重新打开）不动。
   - **预期清单 diff（登记进交付报告，WP5 复核用）**：confirm-inventory 将减少两条标题「停用这名探店员？」「启用这名探店员？」；api-inventory 中 API.admin.disableUser/enableUser 计数各 -1（UsersPage 行内版本保留）。这是任务书 WP3-D-3 + C3 明确批准的唯一请求面变化。
4. e2e 机械适配：原直接点「停用/删除」的用例 → 先点「更多」再点 menuitem；若 e2e 覆盖注册审批行的停用/启用（搜 RegistrationPanel 相关断言），改为断言「去账号管理」链接存在并点击后落在编辑页（等价能力验证），**expect 数不减**；登记 test-changes.md。

## 红线

- UsersPage 的 usePagedRemote 三数据源、reload、tab 切换逻辑不动。
- UsersPage 行内停用/启用/删除的 run/askReason 参数（含 body {revision}）不动——只是挪位置。
- RegistrationPanel 的批准/不批准/重新打开及其弹窗参数不动。
- `.registration-panel` class 与其内部结构（e2e 定位）保留。
- 冻结文件、SearchSelect/BusinessUI。

## 验收

1. diff 范围 = 上述 5 文件；MoreMenu diff 仅 disabled/title。
2. `git diff | grep -E "request\(|API\.admin|method:|body:"` 命中行逐条解释：预期仅 RegistrationPanel 两处 askReason+API 调用删除（C3 批准），其余为上下文。
3. action-inventory §6 用户管理逐条核对：编辑/停用/启用/删除/批准/不批准/重新打开全部可达、条件不变；新增：搜索框、「去账号管理」链接（条件如上）。
4. build:admin + playwright 全绿；expect 不降。
5. 键盘：搜索框过滤后表格可 Tab 操作；MoreMenu 含 disabled 项时键盘跳过且不置焦。
6. 搜索 hint 数字随加载更多增长；清空搜索恢复全量。
7. 三尺寸无横向滚动。
