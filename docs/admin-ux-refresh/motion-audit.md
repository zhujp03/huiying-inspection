# motion-audit.md — WP4-a 动效审计（2026-11-12）

口径：`~/.zcode/skills/animate/SKILL.md` 频率门（§1 Should this animate at all?）+ Never-Ship 自检表 + §7 reduced-motion 要求（随动画发布、保留有助理解的过渡、去位移）。
对象：`apps/admin/src/styles.css` 全部 `transition` / `animation` / `@keyframes` / `@starting-style` / JS 侧滚动（含 dashboard.css，后者无动效声明）。
频率档定义（沿用 animate skill）：**高频** = 表格/tab/筛选/按钮悬停等每日上百次触达；**中频** = 菜单/下拉/折叠/开关等每日十次级；**低频** = 弹窗/Toast/登录等偶发；**原型** = Inspector 手机预览（miniapp-*，非真实操作路径）。

## 0. 总判定

1. **高频操作（表格/tab/筛选）无任何拖慢操作的动效**：该档全部为 ≤120ms 的 background-color / border-color / color / box-shadow 反馈过渡，无 transform 位移、无入场动画、不阻塞交互（transition 不占用输入通道）——满足「tens of times/day → near-imperceptible only」与「高频键盘路径不做动画」的精神（无键盘路径动画：tab 切换、筛选应用均为瞬时状态切换）。
2. **全部动效均已被 prefers-reduced-motion 全局兜底覆盖**（styles.css 末尾 `@media (prefers-reduced-motion: reduce)` 通配块，逐条核验见各表末列）；reduced-motion 下：所有 animation 强制 0.01ms 单次（= 静止）、所有 transition 属性被限制为 opacity 80ms（= 位移动画全部消失，仅余淡入淡出）→ 满足 spec-WP4 验收 #6「无位移类动画」。
3. **一处覆盖缺口（JS 侧，不在本活修复范围）**：`scrollIntoView({ behavior: "smooth" })` 两处（AdminWorkbench `focusField` 门店校验定位、QuestionnaireEditor 发布检查定位）绕过 CSS 兜底——CSS 的 `scroll-behavior: auto !important` 只约束 CSS 声明的滚动行为，管不到 JS 显式 `behavior:"smooth"`。判定：不修（本活只修清单外；平滑滚动非循环/非阻塞，幅度小）。建议后续：`behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth"`。
4. Never-Ship 逐项核对：无 `transition: all`；无 `scale(0)`（入场均 scale .96/.97 + opacity 0）；无 UI 元素 `ease-in`（`--ease-pop: ease-out` / `--ease-modal: cubic-bezier(0.23,1,0.32,1)`；唯一 keyframes 用 ease-in-out 属「进行中的恒速进程」近似档，见 K1 记录）；时长全部 ≤200ms（<300ms 红线）；无 keyframes 用于 toast/开关等快速重触发元素（唯一 keyframes 是原型进度条）；无未门控的 `:hover` transform 动效（hover 过渡全为颜色/底色；transform 只出现在状态切换——caret 旋转、开关滑块、折叠箭头）。

## 1. 入场动效（@starting-style + transition）

| 位置 | 动效 | 频率档 | 判定 | reduced-motion 覆盖 |
|---|---|---|---|---|
| `.modal-backdrop`（确认/表单弹窗遮罩） | opacity 0→1，160ms ease-out | 低频 | 合规（标准弹窗档 ≤300ms，无位移） | ✓ 覆盖（transition-property 被限为 opacity 80ms，保持淡入） |
| `.modal-card`（弹窗卡片） | opacity + scale(.97)→1，200ms ease-modal | 低频 | 合规（200ms，缩放自 0.97 非 0，无 layout 位移） | ✓ 覆盖（transform 过渡被剥离，瞬达终态 + 80ms 淡入，无位移） |
| `.row-menu__list` / `.more-menu__list` / `.search-select__panel`（三个下拉/菜单面板） | opacity + scale(.96) translateY(-2px)→0，150ms ease-pop，transform-origin 对角（触发侧） | 中频（行内操作菜单/筛选下拉） | 合规（150ms 快而细微，origin 在触发侧符合空间连续性） | ✓ 同上，无位移 |
| `.toast`（全局通知） | opacity + translateY(8px)→0，180ms ease-pop；退出为卸载（无出场动画） | 低频 | 合规（180ms；「出场即消失」快于入场，符合 exit-faster-than-enter） | ✓ 无位移 |
| `.admin-login-card`（登录页卡片） | opacity + scale(.97)，200ms | 低频（首现/会话过期） | 合规 | ✓ |

## 2. 状态过渡（transition，颜色/描边类 —— 高频档）

> 判定统一依据：全部 ≤150ms、仅 background-color / border-color / color / box-shadow 属性、非位移、不阻塞操作、无 stagger/编排 → 「near-imperceptible only」达标；reduced-motion 覆盖统一为「属性被限制为 opacity 80ms，颜色过渡退化为瞬变」，逐行不再重复。

| 位置 | 动效 | 频率档 | 判定 |
|---|---|---|---|
| `.button` / `.admin-primary` / `.admin-secondary` / `.button--danger` | bg/border/color 120ms | 高频 | 合规 |
| `.data-table tbody tr`（行悬停底色） | bg 120ms | 高频 | 合规 |
| `.admin-sidebar nav button`（导航悬停/激活） | bg/color 120ms | 高频 | 合规 |
| `.filter-bar > button`（死样式）*.status-tabs / .segmented / .question-filter-row / .pager / .report-nav / .wizard-step / .table-actions / .table-link / .back-link / .panel-heading > button / .risk-list button / .wizard-row-more（文字色） | bg/border/color 120ms | 高频（筛选/tab/翻页/排序入口） | 合规 |
| `.admin-field` input/textarea/select、`.form-dialog-fields`、`.search-select__input/.search-select__trigger`、`.list-search input`、`.cleanup-confirm-input`、`.admin-login-card label div`、`.map-search label`（死样式） | border-color/box-shadow(/bg) 120ms（focus/hover 反馈） | 高频 | 合规 |
| `.search-select__option` / `.more-menu__item` / `.row-menu__list button` / `.map-search-results button` / `.evidence-preview button` / `.question-pick-actions` / `.question-write-row` / `.toggle-row i` / `.evidence-checks span` / `.receipt-thumbnail-list a` / `.metric-card` / `.collapsible-toggle` / `.qw-remove` / `.miniapp` 系列（原型） | bg/color/border 120ms 悬停/激活反馈 | 高频～中频 | 合规 |

*.filter-bar 与标注死样式的条目：JSX 零消费者（见 a11y.md G7），不参与运行时判定，动效本身亦合规。

## 3. 状态过渡（transform 类 —— 中频档）

| 位置 | 动效 | 频率档 | 判定 | reduced-motion 覆盖 |
|---|---|---|---|---|
| `.search-select__caret`（下拉箭头，展开态 rotate 180°） | transform 120ms | 中频（随下拉开合） | 合规（状态指示性动效，≤150ms；下游输入框即时聚焦不等待它） | ✓ transform 过渡被剥离，箭头瞬达终态 |
| `.toggle-row i::after`（开关滑块 translateX） | transform 150ms ease-pop | 中频 | 合规（属性名明确，非 transition:all） | ✓ 瞬达 |
| `.collapsible-toggle svg` / `.wizard-row-more svg`（折叠箭头 rotate/-90°、180°） | transform 150ms | 中频 | 合规 | ✓ 瞬达 |
| `button:active { transform: translateY(1px) }` | 无 transition 的瞬时按压位移 | 高频 | 合规（press-feedback，瞬时状态切换非动画；reduced-motion 块不约束静态 transform，行业惯例保留 1px 按压反馈） | N/A（非动画） |

## 4. keyframes

| 位置 | 动效 | 频率档 | 判定 | reduced-motion 覆盖 |
|---|---|---|---|---|
| `.progress-line span`（`@keyframes loading` translateX 0→82%，1.1s ease-in-out infinite alternate；手机原型「问卷已提交」进度条） | 无限循环位移动画 | 原型/低频 | 合规但记录两点：(a) 恒速进程按 skill 表宜用 linear（差异属可感知度微调，本活不改样式逻辑，仅记录）；(b) 循环动画仅存在于原型演示屏 | ✓（animation-duration 强制 .01ms + iteration 1 → 静止于基态 55% 位置，无循环） |

## 5. JS 侧滚动

| 位置 | 动效 | 频率档 | 判定 | reduced-motion 覆盖 |
|---|---|---|---|---|
| SearchSelect 键盘高亮跟随 `scrollIntoView({ block: "nearest" })` | 滚动跟随（默认 behavior:auto → 遵循 CSS scroll-behavior） | 中频 | 合规（nearest 最小滚动量） | ✓（CSS 兜底 `scroll-behavior: auto !important` 生效 → 瞬时滚动） |
| AdminWorkbench `focusField`（门店表单校验失败定位）`scrollIntoView({ behavior:"smooth", block:"center" })` | 平滑滚动定位 | 低频 | 合规（错误恢复路径的定位辅助） | **✗ 缺口**：JS 显式 smooth 绕过 CSS 兜底（见 §0.3），不修，记录建议 |
| QuestionnaireEditor `saveAndPublish` 发布检查定位（rowRefs smooth） | 同上 | 低频 | 同上 | 同上 |

## 6. reduced-motion 全局兜底块核验（styles.css 末尾）

```css
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    scroll-behavior: auto !important;
    animation-duration: .01ms !important;
    animation-iteration-count: 1 !important;
    transition-property: opacity !important;
    transition-duration: 80ms !important;
  }
}
```

- 通配 `*, *::before, *::after` + `!important`：优先级高于一切组件级 transition/animation 声明 → **覆盖完整性成立**（§1–§4 全部 CSS 动效收敛为「80ms opacity 过渡」，§3 位移动效瞬达终态）。
- @starting-style 交互验证：starting-style 只提供起始值，动画由 transition 承载；transition 属性被限为 opacity 后，transform 起始值被跳过（元素直接以终态位置渲染 + 淡入）→ 弹窗/菜单/Toast 在 reduced-motion 下**零位移**。
- 唯一缺口：JS `behavior:"smooth"`（§5，2 处），已记录不修理由与后续建议。
- 附注：`backdrop-filter: blur(3px)`（modal-backdrop）为静态效果非动效，reduced-motion 口径不涉及，保留。

## 7. 死样式动效（不参与判定，供清理任务参考）

`.studio-*`（surface-switcher 按钮 bg/color 120ms）、`.trace-*`（侧栏按钮 120ms、列表项 bg 120ms、详情关闭按钮 120ms）、`.filter-bar`（button/label 120ms）——JSX 零消费者；动效形态本身与上表同档合规。
