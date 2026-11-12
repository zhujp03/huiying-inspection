# C3 调查报告：注册审批行「停用/启用」与探员列表「停用/启用」是否重复

调查日期：2026-11-11。只读调查，未修改任何业务文件。仓库根：`/Users/michaelzhu/Documents/点评小程序`。

## 结论先行

1. **两处按钮打的是同一组端点**（`POST /api/admin/users/:id/disable`、`POST /api/admin/users/:id/enable`），是**真实代码逻辑造成的重复**，与 fixture 无关。
2. **body `{}` vs `{revision}` 的差别对服务端无影响**：disable/enable 端点根本不读取 revision，`{}` 能正常解析并成功执行；`{revision}` 只是冗余字段（zod object 默认 strip）。真正的冲突防护是服务端按用户当前状态做状态机守卫（0 行更新 → 409），不是乐观锁。
3. **已批准的注册必然有对应 user 记录，且该 user 必然带 inspector 角色出现在探员 tab**（注册提交时即建 user + registration 两行；批准时更新 user 状态并补挂 inspector 角色；用户列表按角色 EXISTS 过滤、无状态过滤、无数据范围过滤）。唯一能使其离开探员 tab 的操作是把账号类型改成管理员/审计员（编辑页），此为存量边缘场景。
4. **判定：允许把注册行的「停用/启用」换成「去账号管理」链接**（`navigate(adminPaths.userEdit(row.userId))`）。编辑页确实具备等价的停用/启用能力（状态下拉 + 保存，PATCH `/api/admin/users/:id`）。需注意的一个行为差异见 §2.4（PATCH 不回写 registration 状态），该差异反而使链接方案更一致，不构成阻塞。

---

## 一、前端两处调用对比（问题 1a / 1b）

两处调用最终都走 `packages/contracts/endpoint-registry.js:17` 的同两条端点定义：

- `disableUser: item("POST", "/api/admin/users/:id/disable")`
- `enableUser: item("POST", "/api/admin/users/:id/enable")`

### 1.1 探员/管理员列表行（`UsersPage`）

文件：`apps/admin/src/surfaces/AdminWorkbench.jsx:382`（探员 tab 与管理员 tab 共用同一张表，同一 JSX）

停用（`row.status === "approved_active"` 时渲染）：

```jsx
path: API.admin.disableUser(row.id), body: { revision: row.revision }, success: "账号已停用", onSuccess: reload
```

启用（`row.status === "disabled"` 时渲染）：

```jsx
path: API.admin.enableUser(row.id), body: { revision: row.revision }, success: "账号已启用", onSuccess: reload
```

- method：POST（`run` 默认 `method = "POST"`，见 `AdminWorkbench.jsx:115`）
- body：**带 `revision: row.revision`**（该 revision 来自用户列表 SQL 的 `u.session_version AS revision`，见 §2.2）
- 同一行的「删除」也带 revision（`API.admin.deleteUser(row.id)`，DELETE + `{revision}`，`AdminWorkbench.jsx:382`）

### 1.2 注册审批行（`RegistrationPanel`）

文件：`apps/admin/src/surfaces/AdminWorkbench.jsx:389`

停用（渲染条件 `row.userId && row.status === "approved_active"`）：

```jsx
path: API.admin.disableUser(row.userId), body: {}, success: "账号已停用", onSuccess: reload
```

启用（渲染条件 `row.userId && row.status === "disabled"`）：

```jsx
path: API.admin.enableUser(row.userId), body: {}, success: "账号已启用", onSuccess: reload
```

- method：POST
- body：**空对象 `{}`，不带 revision**
- 路径参数用 `row.userId`（注册记录关联的用户 id），而列表行用 `row.id`（本身就是用户 id）——目标一致，只是行对象不同。

### 1.3 差别汇总表

| 调用点 | 端点 | method | body | revision |
|---|---|---|---|---|
| 探员/管理员行 停用 | `POST /api/admin/users/:id/disable` | POST | `{ revision: row.revision }` | 带 |
| 探员/管理员行 启用 | `POST /api/admin/users/:id/enable` | POST | `{ revision: row.revision }` | 带 |
| 注册行 停用 | `POST /api/admin/users/:userId/disable` | POST | `{}` | **不带** |
| 注册行 启用 | `POST /api/admin/users/:userId/enable` | POST | `{}` | **不带** |

请求序列化无差异：`apps/admin/src/api/client.js:133-134` 对两种 body 都做 `JSON.stringify(body)` 并附 CSRF + Idempotency-Key 头。

## 二、服务端行为（问题 2a / 2b / 2c）

### 2.1 是不是同一端点？——是

`apps/api/src/auth/routes.js`：

- `app.post("/api/admin/users/:id/disable", ...)` — **routes.js:527**
- `app.post("/api/admin/users/:id/enable", ...)` — **routes.js:540**

前端两处按钮没有任何一处分流到其他端点，只有路径参数来源（用户行 `row.id` / 注册行 `row.userId`）和 body 的差别。

### 2.2 body 不带 revision 会发生什么？——什么都不发生，正常成功

disable handler（`auth/routes.js:527-539`）：

```js
const body = UserStatusChangeSchema.parse(request.body);            // :529
const user = await client.query(
  "UPDATE users SET status = 'disabled',disabled_at = now(),session_version = session_version + 1
   WHERE id = $1 AND status = 'approved_active' RETURNING id",       // :531
  [request.params.id]);
if (!user.rows[0]) throw businessError("REVISION_CONFLICT", "内容已更新，请刷新后重试", 409);  // :532
```

enable handler 同构（`auth/routes.js:540-551`，`:544` 要求当前状态 `='disabled'`）。

关键点：

1. `UserStatusChangeSchema` 定义在 `auth/routes.js:21`：`z.object({ reason: z.string().trim().min(1).max(1000).optional() })` —— **没有 revision 字段，reason 也是可选**，因此 `{}` 解析通过，`{revision}` 里的 revision 被当作未知键直接 strip（zod 默认行为）。两种 body 服务端读到的东西完全一样：都是「可能带一个 reason，其余忽略」。
2. **这里的 409 `REVISION_CONFLICT` 不是乐观锁**：SQL 的守卫条件是 `AND status = 'approved_active'`（状态机幂等守卫），更新条件里没有 revision。0 行更新只会发生在「该用户不处于预期状态」时（比如已被别人停用、或用户不存在）。也就是说：**冲突检测靠的是服务端状态，而不是客户端上报的 revision；带不带 revision 不影响任何校验**。
3. 真正使用 revision 做乐观锁的是注册审批转移（approve/reject/reopen，`auth/routes.js:505-526`）：`:512` 的 SQL 带 `AND revision = $6`，0 行更新同样抛 409（`:513`）。所以「注册 tab 里其他按钮（批准/不批准/重新打开）必须带 revision，而停用/启用不需要」是两套端点的设计差异，不是注册行代码漏写。
4. 附带观察：用户行的 `row.revision` 实际是 `u.session_version`（`auth/routes.js:333`），传给 disable/enable 也只是被 strip，没有任何消费者。

**回答问题 2b：注册行不带 revision 的调用在真实后端不会失败，也不会绕过任何冲突检测——因为该端点从设计上就不做 revision 校验，防护由状态条件承担（停用一个已不是 approved_active 的用户会得到 409，与带不带 revision 无关）。**

### 2.3 注册行的 userId 从哪来？已批准注册是否必然有对应 user？——必然有

- **注册提交即建 user**：小程序注册 `POST /api/auth/register`（`auth/routes.js:135-152`）在同一事务里先 `INSERT INTO users (... status='pending_approval')`（`:142-143`），再 `INSERT INTO inspector_registrations (id,user_id,status) VALUES ($1,$2,'pending_approval')`（`:144`）。重新提交通道同理（`auth/routes.js:269`）。每条 registration 记录天生带 `user_id`。
- **列表强连接受余人**：注册列表 `GET /api/admin/inspector-registrations`（`auth/routes.js:290-303`）SQL 是 `FROM inspector_registrations r JOIN users u ON u.id = r.user_id`（`:295-297`，INNER JOIN），返回行固定带 `userId: row.user_id`（`:300`）。user_id 为空的行根本不会出现在列表里。
- **批准只是更新既有 user**：approve（`registrationTransition("approved_active")`，`auth/routes.js:505-526`）在事务里 `UPDATE users SET status=$2 ... WHERE id=$1`（`:514`）并补挂 inspector 角色（`:516-519`）——不创建 user，只改状态 + 挂角色。
- **状态同步闭环**：disable/enable 端点会反向回写 registration 状态（disable 同步 `inspector_registrations SET status='disabled'`，`auth/routes.js:534`；enable 同步回 `'approved_active'`，`:546`）——这就是注册 tab 里出现「已批准/已停用」两种行、且按钮条件与用户状态一一对应的原因。

### 2.4 补充：编辑页改状态与专用端点的一个行为差异

编辑页保存走 `PATCH /api/admin/users/:id`（`auth/routes.js:402-453`）：状态变更在 `:426-429`，停用时同样会吊销全部会话（`:428`），效果等价。**但它不回写 `inspector_registrations.status`**（对比 `:534`/`:546`）。后果：如果管理员在编辑页把一个注册来源的探员停用，注册 tab 里该行仍显示「已批准」（并继续渲染「停用」按钮），点下去会因用户已不是 `approved_active` 撞 409「内容已更新，请刷新后重试」。这是存量逻辑的既有瑕疵，与本调查的替换方案无关；替换成链接后，用户在编辑页看到的是权威实时状态（详情 GET `auth/routes.js:356-367`），反而避免了这条陈旧按钮路径。

## 三、「一定出现在探员列表」与编辑页能力（问题 3）

### 3.1 已批准注册的 user 一定出现在探员 tab？

探员列表 `GET /api/admin/users?kind=inspector`（`auth/routes.js:321-353`）：

- 过滤条件只有角色 EXISTS：`EXISTS (... r.code = 'inspector')`（`:340`），**没有状态过滤**（停用用户也在列表里，显示「停用」状态），**没有数据范围过滤**（`:322` 仅校验 `user:manage` 权限，任何持权管理员看到全量）。
- inspector 角色在批准时由服务端补挂（`auth/routes.js:516-519`），disable/enable 不动角色。
- 结论：**每条 `approved_active` / `disabled` 状态的注册记录，其 user 必然带 inspector 角色并出现在探员 tab**（停用的也在，只是状态列不同）。前端注册行按钮的渲染条件（`row.userId &&`）因此恒真，userId 永远存在。
- 唯一边缘场景：管理员在编辑页把该账号「账号类型」改成管理员/审计员（PATCH 撤销旧角色挂新角色，`auth/routes.js:430-434`），该用户随即从探员 tab 消失、出现在管理员 tab，但注册记录仍为 approved_active。此时「注册行必有对应探员列表行」不再成立——不过用户仍然存在、仍可经编辑页管理，链接方案（跳编辑页）在这种场景下依旧正确，甚至比按钮更稳。

### 3.2 权限可达性

- 注册 tab 按钮调用的 disable/enable 要求 `user:disable`（`auth/routes.js:528`、`:541`）；编辑页详情与 PATCH 要求 `user:manage`（`:357`、`:403`）。
- 种子角色授予（`db/seeds/rbac.mjs:30-33`）：`admin`、`operations_admin`、`super_admin`、`auditor` 全部同时持有 `registration:review` + `user:disable` + `user:manage`（`:19-21`，auditor 为全量、其余为全量减 audit:read）。凡能进入用户管理页（前端 NAV 要求 `user:manage`，`AdminWorkbench.jsx:31`）的角色，两套权限都齐，链接跳转后不会出现「看得到点不动」。

### 3.3 编辑页有没有等价的停用/启用操作？——有

- 编辑页（`UserEditor`，`apps/admin/src/surfaces/AdminWorkbench.jsx:392-443`）在编辑模式下渲染「状态」下拉：`<option value="approved_active">启用</option><option value="disabled">停用</option>`（`:442`），保存经 `run(...)` → `PATCH API.admin.user(row.id)`（`:437`），body 含 `status`（`:434`），契约允许 `UserUpdateSchema.status ∈ {approved_active, disabled}`（`packages/contracts/index.js:338`）。
- 服务端 PATCH 停用效果与专用端点等价：置 status/disabled_at、`session_version+1`、吊销全部 auth_sessions（`auth/routes.js:427-428`），并做「不能停用自己 / 最后一名管理员」保护（`:414-420`）。
- 路由链路：`adminPaths.userEdit(userId)` = `/admin/users/:userId/edit`（`apps/admin/src/routes.js:110`）→ `UserEditorRoute` 按 id 拉 `GET /api/admin/users/:id`（`AdminWorkbench.jsx:1296`）→ 渲染编辑表单。链接方案的导航目标成立。
- 注意任务书给的示例 `navigate(adminPaths.userEdit(row.userId))` 参数应为注册行的 `row.userId`（不是 `row.id`——注册行的 id 是申请记录 id，编辑页要的是用户 id），前端现有按钮已经用了正确的 `row.userId`。

### 3.4 结论判定

**允许把注册行的「停用/启用」换成「去账号管理」链接。** 理由：

1. 功能完全重复：同一端点（§2.1）、同一用户对象（§2.3）、探员 tab 必有该行（§3.1），注册行内的按钮没有独立价值。
2. 链接目标页具备等价操作能力（§3.3），且权限可达（§3.2）。
3. `{}` vs `{revision}` 不构成任何技术障碍或风险差异（§2.2）——但值得在代码注释/交付说明中写明：**disable/enable 端点按设计不校验 revision，冲突防护是服务端状态守卫**，避免后来者把「注册行没带 revision」当成 bug 修回去。
4. 替换后注意保留渲染条件语义：`row.userId` 恒存在（§2.3），但若 UI 需要，也可沿用 `row.status === "approved_active" || row.status === "disabled"` 才显示链接（待审核/未通过状态不显示，与现状一致）。
5. 唯一的功能损失：注册行内失去一键停用/启用的快捷路径（需两跳：列表 → 编辑页 → 改状态下拉 → 保存）。这是交互成本差异，不是能力缺失；且顺带规避了 §2.4 所述「注册行状态与用户状态脱节时按钮 409」的存量瑕疵。
6. 前端能否只靠隐藏/换位置解决而不改请求？——**能**。删按钮 + 加链接不触碰任何请求逻辑；探员 tab 的停用/启用按钮原样保留（它才是主操作入口），没有任何请求需要新增或修改。

## 四、任务书三问的直答

1. **fixture 数据造成还是真实代码逻辑造成？** 真实代码逻辑。两处按钮都在生产 JSX（`AdminWorkbench.jsx:382` 与 `:389`），端点为真实后端路由（`auth/routes.js:527`、`:540`）；`apps/admin/src` 内无任何 fixture/mock 层（仅 `routes.js:4` 注释提到 id 字段兼容 fixture 字符串，与运行时无关）。
2. **证据（文件:行号）？** 见上文各节，核心：`AdminWorkbench.jsx:382`（用户行，带 revision）、`:389`（注册行，body `{}`）、`packages/contracts/endpoint-registry.js:17`（同端点定义）、`apps/api/src/auth/routes.js:21`（`UserStatusChangeSchema` 无 revision）、`:527-539`（disable：状态守卫非乐观锁）、`:540-551`（enable 同构）、`:142-144`（注册即建 user）、`:295-297`（注册列表 INNER JOIN users）、`:514-519`（批准只更新 user + 挂角色）、`:534`/`:546`（停用/启用回写注册状态）、`:321-353`（探员列表按角色过滤、无状态/范围过滤）、`:426-429`（PATCH 用户改状态 + 吊销会话）、`db/seeds/rbac.mjs:19-33`（权限并集授予）、`apps/admin/src/routes.js:110`（userEdit 路径）。
3. **前端能否只靠隐藏/换位置解决而不改请求？** 能。换成链接是纯展示层改动；探员 tab 行内按钮保留为唯一快捷停用/启用入口，注册行跳编辑页后经状态下拉 + 保存（PATCH）完成同样操作。**最终结论：允许替换**（理由与注意点见 §3.4）。
