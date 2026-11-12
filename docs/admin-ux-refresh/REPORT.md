# 管理后台视觉重设计 + 交互改进 · 最终报告

日期：2026-11-12 ｜ 分支：`design/admin-ux-refresh`（基于 `fix/miniapp-h5-parity` @ `0d7ff54`，未推送、未合并、未部署）

## 1. 提交列表（12 个，每 WP 一个，可单独回退）

| commit | 内容 |
|---|---|
| c31ae1f | WP0 基线（测试/三清单/32 图/critique/action-inventory） |
| 8b3a213 | WP1 设计系统（styles.css 三层 token 重写 + MoreMenu + SearchSelect） |
| efda81f | 规格与调查文档（spec-*/investigation-C*/e2e 基线计数/样板页） |
| ad88792 | WP2-D 数据看板（门店 SearchSelect/区域提示/导出按钮/导出记录链接） |
| 935c35e | WP2-W 向导选店合并（SearchSelect + 加载更多插槽 + e2e 机械适配） |
| fed32ce | WP3-A 概览（待处理/概况分组 + 权限过滤卡片 + 文案） |
| 4b06c14 | WP3-B 任务列表（主操作+MoreMenu 收拢 + note 说明 + portal 定位） |
| f9c82dc | WP3-D 用户管理（搜索 + 行操作收拢 + 注册行换「去账号管理」） |
| 1fd617a | WP3-E 门店（品牌折叠 + 搜索 + 编辑范围→编辑） |
| ae49dbb | WP3-F 问卷+提交（面板换序折叠/筛选重组/题目视图切换/小票卡片） |
| ea491e4 | WP3-G 侧栏分组 + 导出空态 + 文案统一（copy-table） |
| 86eaf7c | WP4-a 无障碍（对比度/焦点环/SearchSelect 回焦/disabled 守护 + 两审计文档） |
| 78167ad | WP4-b 弹窗焦点管理（初始焦点按 danger 分流/Tab 陷阱/Esc/关闭回焦） |

代码量：apps/admin/src + tests/e2e 共 11 文件 +1950/−711。流程：每个 WP = Worker + 独立 Reviewer；WP1 与 WP3-B 各返工 1 轮（返工均由 Reviewer 打回驱动、限 3 轮内完成）；每活主控统一跑 `npm run test:frontend` + `npx playwright test` 门禁后才提交。

## 2. 测试对比（基线 → 现在）

| 套件 | 基线 | 现在 | 结论 |
|---|---|---|---|
| npm run test:frontend（含 543 单测/契约/构建） | 全绿 | **全绿**（543/543） | 基线通过项 100% 保持 |
| npx playwright test | 123 通过 | **124 通过** | 123 基线全保持 + 1 个新增键盘用例（WP2-W） |
| e2e expect 断言总数 | 668 | **680**（admin 194→206） | 只增不删、未放宽任何断言 |

注：① 过程中一次门禁 `local-storage.test.js > 并发重放竞态` 偶发失败 1 次，连续 3 次复跑全过——后端存储竞态用例的时序 flaky，与本次前端改动无关（该活仅改 admin 前端）。② `admin-routing.spec.js:25` 硬编码 `http://127.0.0.1:4174` 绝对 URL，在非默认端口的并行验证中必挂、默认端口通过——预存测试缺陷，未修改（见待用户决定）。

## 3. 三份清单 diff 结论

- **api-inventory**：条目集合完全相同；计数仅 `API.admin.disableUser 2→1`、`API.admin.enableUser 2→1`——C3+WP3-D 批准的注册审批行停用/启用替换为「去账号管理」链接（UsersPage 行内版本保留）。
- **method-inventory**：**完全相同**。
- **confirm-inventory**：仅减少两条「停用这名探店员？」「启用这名探店员？」（注册行 body {} 版本）——同上批准范围。**除这两条外全部 34 个弹窗标题逐字不变**（终审实测 42 个标题含模板字面量）。

## 4. 设计项状态

| 项 | 状态 |
|---|---|
| WP1 视觉方向/token/两组件 | ✅ 做（visual-direction：保留品牌橙调焦橙 #C2410C 系 + slate 中性 + Linear 式克制；拒绝 Google Fonts 外链改系统中文栈） |
| WP1 样板页 | ✅ 做（sample/campaigns-*.png，5/5 核对通过） |
| WP2-D 四项 | ✅ 全做 |
| WP2-W 选店合并 | ✅ 做（search.stores 由 SearchSelect 接管；brandOptions 改从 activeStores 派生——规格钦定；已选项两层兜底） |
| WP3-A 三项 | ✅ 全做（store 账号实测仅 2 卡） |
| WP3-B 收拢+C1 说明 | ✅ 全做（含 MoreMenu portal 化返工：修复表格容器纵向裁剪导致「整体取消」点不到的可用性问题） |
| WP3-C | ✅ **免做**（C2 证实前端已按指派状态主推「编辑要求」，服务端对草稿指派延期/豁免/取消全部 409 拒绝；「待开始+延期」是 fixture 数据 bug） |
| WP3-D 三项 | ✅ 全做（C3 落地） |
| WP3-E 三项 | ✅ 全做（e2e 21 处预估实为 20 处——第 21 处系 WP3-B 已改的 menuitem，如实登记） |
| WP3-F 四项 | ✅ 全做（含 showAdvanced 初值扩展保 URL 恢复、≤640px 既有溢出顺带修复） |
| WP3-G 三项 | ✅ 全做（眉标 5 处统一含用户编辑页连带；e2e 零改动达标） |
| WP4-a/4-b | ✅ 做（a11y.md/motion-audit.md 两审计 + 修复清单全落地） |

## 5. C 级调查结论

- **C1**（investigation-C1.md）：删除=硬删三表+审计 `campaign_deleted`；整体取消=软状态+留痕+审计，草稿 cancel 服务端**放行不拒**（状态机明文迁移）。判定 A：都保留，菜单内加说明「删除将永久移除任务和指派；整体取消保留记录并标记已取消」。
- **C2**（investigation-C2.md）：真实后端草稿任务指派=status `draft`（发布时原子翻转 assigned）；延期/豁免/取消三接口对 draft 指派全部 409。列表 3 人 vs 详情 2 人是 fixture 硬编码不一致（真实后端两口径恒等、均含已取消）。→ WP3-C 前端已达标免做；不加「含已取消 N」文案（真实系统无口径差）。
- **C3**（investigation-C3.md）：同一端点；body {} vs {revision} 服务端均正常（无乐观锁校验，防护靠状态机 SQL 守卫）；已批准注册必然对应探员列表中的用户；编辑页有等价状态修改。→ 允许换「去账号管理」链接，已落地（且规避了 PATCH 用户不回写注册状态的存量 409 路径）。

## 6. 待用户决定清单

**评审发现的新问题（只记录未做）**：
- U1 原生日期/时间输入英文格式（mm/dd/yyyy）——修需自研日期控件，超范围
- U2 长列表无表头吸顶；U3 无虚拟滚动——性能/滚动行为变化，风险大
- U4 看板折线图在 fixture 下疑似绘制不全——疑数据/渲染 bug，非样式
- U5 概览上组 3 卡右侧留白的跨列策略
- U6 任务详情「共用说明」文字疑似与标题重叠（截图观测、未复现）
- U7 品牌接口失败时品牌面板整体消失无重试——改错误分支渲染逻辑未授权
- U8 评估分类「关联题目 0 题」口径疑问——疑 fixture 现象
- U9 概览副标题信息架构

**执行中发现的存量问题（拿不准/未授权，均未改）**：
1. **fixture 数据 bug**（C2）：campaign-one 的指派被写死 `assigned`+列表 assignmentCount=3 与详情 2 行不一致 → 后台显示「待开始/延期」与「3 人/2 人」。修 fixture 违反铁律（禁改 fixture），建议单独修 tests/fixtures/contract-server.mjs（改 status:"draft"、assignmentCount:2）
2. `admin-routing.spec.js:25` 硬编码 4174 绝对 URL（预存）——建议改相对/baseURL 断言
3. 草稿任务「整体取消」弹窗文案承诺「探店员将在小程序中看到取消原因」，但草稿指派从未下发（C1 附带发现；弹窗文案属冻结，未改）
4. PATCH 用户改状态不回写 registration 状态（C3 附带发现，后端行为）
5. 叠层弹窗（脏态表单+离开确认）Esc 同时作用于两层（WP4-b 🟡，行为增强未授权）
6. 详情页 RowMenu 未换 MoreMenu/未 portal 化——其裁剪问题 HEAD 预存；换组件属结构调整
7. JS `scrollIntoView({behavior:"smooth"})` 2 处不受 reduced-motion 兜底（motion-audit 记录）
8. 概览「概况」组弱化幅度偏温和（如需更强层级差改一处 token 即可）
9. styles.css 仍有 ~493 处 px 尺寸提示（间距/圆角已 token 化，逐 px 清零未做；验收口径为裸色值=0）

## 7. 测试修改登记摘要（详见 test-changes.md）

| 文件 | 变化 | 类型 |
|---|---|---|
| admin.spec.js | 194→206 expect / 35→36 test：向导店名 selectOption→combobox 等价点击（12 处）+ 新增键盘用例（+5）+「去账号管理」断言（+5）+ 提交详情默认视图断言（+2） | 机械适配+纯增 |
| admin-routing.spec.js | 向导 helper wizardFillStore 同源适配（1 处）+ 任务列表编辑/删除走菜单（3 处）+「编辑范围→编辑」文字（6 处）+ 新建品牌 exact 消歧（1 处） | 机械适配 |
| admin-recovery.spec.js | 查看指派行点击（2 处）+ 清理/编辑走菜单（2 处）+「编辑范围→编辑」（13 处） | 机械适配 |
| admin-campaign-ordering.spec.js | 零改动 | — |

全部改动遵守「只加步骤/换定位文字」；无 expect 删除、无放宽（toHaveText→toContainText）、无 skip、无 fixture 改动。

## 8. 终审核对（WP5 第 3 步）

独立 Reviewer 以 ops/super/store 三账号逐条核对 action-inventory 全部 253 条操作：**0 失败**。所有位置变化均为已授权设计项；出现条件逐字一致（row.status/canCleanup/self 保护/权限过滤）；42 个弹窗标题逐字命中（注册行 2 个按批准删除）；MoreMenu/SearchSelect/弹窗焦点全键盘抽查通过。

## 9. 交付物索引

- 改前/改后对照：`docs/admin-ux-refresh/compare.html`（16 组页面，双击打开）
- 截图：`before/`、`after/`、`sample/`（各 32/32/2 张，3 账号 × 2 尺寸）
- 评审：`critique-before.md` / `critique-after.md`；无障碍与动效：`a11y.md` / `motion-audit.md`
- 防改坏证据：`api-inventory.*` / `method-inventory.*` / `confirm-inventory.*`（基线+after）、`action-inventory.md`、`e2e-baseline-counts.md`
- 决策链：`visual-direction.md`、`spec-WP*.md` ×10、`investigation-C*.md` ×3、`copy-table.md`、`test-changes.md`、`baseline.md`

> 所有提交仅在本地分支，未推送。建议用户浏览器实测 compare.html 与 /admin/overview、/admin/campaigns、/admin/submissions 三页后再决定合并。
