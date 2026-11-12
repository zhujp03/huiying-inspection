# Spec-WP3-A：运营概览（独占 AdminWorkbench.jsx + styles.css）

风险级：B 级。前置：WP1 已合入。本活独占 `apps/admin/src/surfaces/AdminWorkbench.jsx` 与 `apps/admin/src/styles.css`（本活期间无其他任务可碰这两个文件）。

## 改什么（3 项）

改动位置：`Overview` 组件（AdminWorkbench.jsx:309-358）。

1. **卡片分两组**（AdminWorkbench.jsx:348-357 cards 数组 + :357 metric-grid 渲染）：
   - 上组「待处理」：待审核申请、待发布任务、逾期指派；
   - 下组「概况」：进行中任务、已发布问卷、门店、累计提交；
   - 两组各一个分组小标题（新 class，如 `metric-group-title`，样式加进 styles.css：13px/600 slate-600，上组之上与两组之间）；下组视觉弱化（卡片数值/图标降一档，如数值 22px、图标 regular、卡片底 slate-50——具体按 visual-direction 的层级语言）。
   - `metric-card` class 保留（按钮元素、onClick setPage 不变）。
2. **无权限卡片不渲染**：
   - Overview 内部自取权限：`const { session } = useAdminAuth(); const permissionSet = new Set(session.user.permissions);`（参考同文件 UsersPage:361 的用法；**不改 Overview 的 props 签名**）。
   - 卡片→权限映射（与 NAV:27-36 一致）：待审核申请→`user:manage`；待发布任务/进行中任务/逾期指派→`campaign:manage`；已发布问卷→`questionnaire:manage`；门店→`store:manage`；累计提交→`submission:read`。
   - 无权限的卡片**不渲染**（不是显示「—」）。store 角色（store:manage + submission:read）将只见「门店」「累计提交」。
   - **数据请求段（:315-347 Promise.allSettled 与 clientConfig）一字不动**——无权限时请求仍会发出并被拒，忽略即可。
   - 若某组过滤后为空：该组标题也隐藏（store 角色下「待处理」整组消失）。
3. **功能开关说明文案**（:357 feature-flag-hint）：
   - 改为：「开启后探店员可在菜品页识别小票并带入菜品；由技术人员在服务端配置，如需开启请联系技术支持。」
   - StatusBadge 及其状态逻辑（读取中/状态未知/已开启/未开启）不动。

## 红线

- Promise.allSettled 段、API.public.clientConfig 请求、count() 口径、recentSubmissions 渲染、「查看全部」按钮：一字不动。
- e2e 检查（admin.spec.js）对概览的断言：卡片文案如「待审核申请」在 ops 账号下仍可见（ops 有全权限，卡片不减少）——改完 ops 视图卡片数量与文案不变。
- 冻结文件、Dashboard/CampaignWizard/BusinessUI/MoreMenu/SearchSelect。

## 验收

1. diff 只含 AdminWorkbench.jsx + styles.css。
2. `git diff | grep -E "request\(|API\.admin|method:|body:"` 零新增删除行。
3. build:admin 通过；npx playwright test 全绿。
4. store 账号实测（Reviewer 用 fixture 起服务或脚本验证）：/admin/overview 只显示「门店」「累计提交」两张卡 + 最近提交/功能开关面板；「待处理」组与标题整体消失。
5. ops 账号：7 张卡全在、两组分组正确、下组弱化。
6. 1440/1280/1920 三尺寸无横向滚动、无重叠。
