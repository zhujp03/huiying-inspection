import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { DotsThree } from "@phosphor-icons/react";

// 行内「更多」下拉菜单：收拢低频与危险操作。
// 行为基准：AdminWorkbench 的 RowMenu（点外关闭检查、aria-haspopup/expanded、
// role=menu/menuitem、危险项 danger 类），并补齐键盘：Enter/Space 开、Esc 关且回焦触发器、
// ↑↓/Home/End 在菜单项间移动、Tab/Shift+Tab 关闭、点击菜单外关闭。
// 纯展示组件：不发任何请求，点击菜单项先关菜单再调 item.onClick()。
// MoreMenu({ items, triggerLabel = "更多", align = "end", disabled = false, note = "" })
// items: [{ key, label, onClick, danger?, icon?, disabled?, title? }]
// disabled/title（WP3-D 扩展）：disabled 项渲染原生 disabled 属性 + aria-disabled="true"
// + 置灰类（.more-menu__item--disabled，样式见 styles.css WP3-D 段），键盘导航（含键盘
// 打开时落焦首项）跳过 disabled 项；title 透传为菜单项 button 的原生 title 提示
// （用户管理 self 保护：不能停用/删除当前登录的账号）。
// note: 可选说明文字（如区分「删除=硬删」与「整体取消=软取消留痕」），渲染为菜单项列表上方
// 的非交互小字块（div.more-menu-note role="presentation"）；不传时菜单结构与 WP1 版完全一致。
// 定位（WP3-B 返工）：菜单经 createPortal 渲染到 document.body（position: fixed），
// 避免被 .data-table-wrap（overflow-x: auto）等滚动容器纵向裁剪。坐标在打开时由触发器
// getBoundingClientRect() 计算：align="end" 菜单右边对齐触发器右边、align="start" 左对齐；
// 菜单在触发器下方留 6px；下方空间不足（rect.bottom + 间距 + 菜单高 > 视口高）且上方空间
// 更大时翻转到触发器上方展开（bottom 定位，transform-origin 改 bottom 方向）；左右超出
// 视口时 clamp 到 8px 边距。先按触发器 rect + 菜单预估高定位，挂载后 useLayoutEffect 用
// 实测尺寸校正（均在首帧绘制前完成，无闪跳）。菜单打开期间窗口滚动/resize 直接关闭
// （简单可靠：fixed 坐标不随内容滚动同步，不做逐帧重算）。
const VIEWPORT_MARGIN = 8;
const TRIGGER_GAP = 6;
// 预估高兜底（挂载实测前的初值；--menu-item-h 34 / 菜单上下 padding 8 / note 按两行 /
// 危险项分隔线 9）
const EST_ITEM_H = 34;
const EST_PAD = 8;
const EST_NOTE_H = 36;
const EST_SEPARATOR_H = 9;
const EST_MIN_W = 180; // var(--menu-min-w)

export default function MoreMenu({ items, triggerLabel = "更多", align = "end", disabled = false, note = "" }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState(null);
  const triggerRef = useRef(null);
  // portal 后菜单 DOM 在 body 下、不在组件根 DOM 子树内，键盘导航与点外关闭都经此 ref 触达
  const menuRef = useRef(null);
  const rootId = useId();
  const triggerId = `${rootId}-trigger`;
  const listId = `${rootId}-list`;
  // 键盘打开时焦点应落入第一项；鼠标打开不动焦点
  const openByKeyboardRef = useRef(false);

  // 计算 fixed 坐标：menuEl 为空时用预估高（打开瞬间），否则用实测尺寸校正。
  // 菜单宽度由 .more-menu__list--fixed 的 width:max-content 固定（与展开位置无关），
  // 因此挂载后实测的 offsetWidth/offsetHeight 是稳定值。注意不能用
  // getBoundingClientRect：入场动画（@starting-style scale(.96)）进行中测矩形会把
  // transform 算进去，得到 96% 的尺寸导致对齐/clamp 偏差；offset* 是纯布局尺寸。
  const place = (menuEl) => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const width = menuEl?.offsetWidth || EST_MIN_W;
    const height = menuEl?.offsetHeight
      || items.length * EST_ITEM_H + EST_PAD + (note ? EST_NOTE_H : 0)
        + (items.some((item) => item.danger) ? EST_SEPARATOR_H : 0);
    const spaceBelow = window.innerHeight - rect.bottom;
    const spaceAbove = rect.top;
    // 下方放不下且上方更大 → 翻转到触发器上方展开
    const flip = rect.bottom + TRIGGER_GAP + height > window.innerHeight && spaceAbove > spaceBelow;
    let left = align === "start" ? rect.left : rect.right - width;
    left = Math.min(
      Math.max(VIEWPORT_MARGIN, left),
      Math.max(VIEWPORT_MARGIN, window.innerWidth - VIEWPORT_MARGIN - width),
    );
    const next = flip
      ? { left, bottom: window.innerHeight - rect.top + TRIGGER_GAP, flip: true }
      : { left, top: rect.bottom + TRIGGER_GAP, flip: false };
    setPos((prev) => (
      prev && prev.left === next.left && prev.top === next.top
        && prev.bottom === next.bottom && prev.flip === next.flip ? prev : next
    ));
  };

  useEffect(() => {
    if (!open) return undefined;
    // portal 后 e.target 不在组件根 DOM 子树内：改为 ref.contains 判断——
    // 点在菜单 DOM 内或触发器上都不关（触发器由 onClick 自己切换开合）。
    // 与 RowMenu 一致：mousedown 在菜单外才关闭（菜单内 mousedown 会先卸载项、onClick 不触发）。
    const close = (event) => {
      if (menuRef.current?.contains?.(event.target) || triggerRef.current?.contains?.(event.target)) return;
      setOpen(false);
    };
    // 打开期间窗口滚动/resize：fixed 坐标不随内容滚动同步，直接关闭（简单可靠）。
    const closeOnViewportChange = () => setOpen(false);
    document.addEventListener("mousedown", close);
    window.addEventListener("resize", closeOnViewportChange);
    window.addEventListener("scroll", closeOnViewportChange, true);
    return () => {
      document.removeEventListener("mousedown", close);
      window.removeEventListener("resize", closeOnViewportChange);
      window.removeEventListener("scroll", closeOnViewportChange, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open || !openByKeyboardRef.current) return;
    openByKeyboardRef.current = false;
    // 落焦首个可用项：disabled 项不可聚焦，选择器直接跳过（WP3-D）
    menuRef.current?.querySelector?.("[role='menuitem']:not(:disabled)")?.focus();
  }, [open]);

  // 打开流程：openMenu 先按触发器 rect + 预估高定位（setPos 与 setOpen 同批），
  // 挂载后此处用实测尺寸在首帧绘制前校正（含翻转/clamp 修正），动画在最终位置播放。
  useLayoutEffect(() => {
    if (open) place(menuRef.current);
  }, [open]);

  if (!items.length) return null;

  const openMenu = (byKeyboard) => {
    openByKeyboardRef.current = byKeyboard;
    place(null);
    setOpen(true);
  };
  const closeMenu = (refocusTrigger) => {
    setOpen(false);
    if (refocusTrigger) triggerRef.current?.focus();
  };
  // ↑↓/Home/End 导航只在可用项间移动：disabled 项跳过（WP3-D；activeElement 必为可用项，indexOf 不受影响）
  const menuItems = () => Array.from(menuRef.current?.querySelectorAll?.("[role='menuitem']") || []).filter((node) => !node.disabled);
  const moveFocus = (index) => {
    const nodes = menuItems();
    if (!nodes.length) return;
    const next = index < 0 ? nodes.length - 1 : index >= nodes.length ? 0 : index;
    nodes[next]?.focus();
  };

  const onTriggerKeyDown = (event) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      // Enter/Space 已开菜单时 open 不再变化、聚焦 effect 不会重跑，直接把焦点移入菜单
      if (open) moveFocus(event.key === "ArrowDown" ? 0 : -1);
      else openMenu(true);
      return;
    }
    if (event.key === "Escape" && open) closeMenu(false);
  };

  const onListKeyDown = (event) => {
    const nodes = menuItems();
    const current = nodes.indexOf(document.activeElement);
    if (event.key === "ArrowDown") { event.preventDefault(); moveFocus(current + 1); }
    else if (event.key === "ArrowUp") { event.preventDefault(); moveFocus(current - 1); }
    else if (event.key === "Home") { event.preventDefault(); moveFocus(0); }
    else if (event.key === "End") { event.preventDefault(); moveFocus(nodes.length - 1); }
    else if (event.key === "Escape") { event.preventDefault(); closeMenu(true); }
    else if (event.key === "Tab") setOpen(false); // Tab/Shift+Tab 关闭并放行默认焦点移动
  };

  // 危险项与普通项之间渲染 1px 分隔线（首个危险项之前）
  const rendered = [];
  let separatorDone = false;
  items.forEach((item) => {
    if (item.danger && !separatorDone && rendered.length) {
      rendered.push(<div key={`${rootId}-separator`} role="separator" className="more-menu__separator" />);
      separatorDone = true;
    }
    const className = `${item.danger ? "more-menu__item more-menu__item--danger" : "more-menu__item"}${item.disabled ? " more-menu__item--disabled" : ""}`;
    rendered.push(
      <button
        key={item.key ?? item.label}
        type="button"
        role="menuitem"
        tabIndex={-1}
        className={className}
        disabled={item.disabled ? true : undefined}
        aria-disabled={item.disabled ? "true" : undefined}
        title={item.title || undefined}
        onClick={() => { setOpen(false); item.onClick?.(); }}
      >
        {item.icon ? <span className="more-menu__icon" aria-hidden="true">{item.icon}</span> : null}
        <span className="more-menu__item-label">{item.label}</span>
      </button>,
    );
  });

  const listClassName = align === "start"
    ? "more-menu__list more-menu__list--fixed more-menu__list--start"
    : "more-menu__list more-menu__list--fixed";

  const menu = open && pos ? (
    <div
      id={listId}
      ref={menuRef}
      role="menu"
      aria-labelledby={triggerId}
      className={listClassName}
      style={{
        left: pos.left,
        top: pos.flip ? "auto" : pos.top,
        bottom: pos.flip ? pos.bottom : "auto",
        transformOrigin: `${pos.flip ? "bottom" : "top"} ${align === "start" ? "left" : "right"}`,
      }}
      onKeyDown={onListKeyDown}
    >
      {note ? <div className="more-menu-note" role="presentation">{note}</div> : null}
      {rendered}
    </div>
  ) : null;

  return (
    <div className="more-menu">
      <button
        ref={triggerRef}
        id={triggerId}
        type="button"
        className="more-menu__trigger"
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-label={triggerLabel ? undefined : "更多"}
        onClick={() => (open ? setOpen(false) : openMenu(false))}
        onKeyDown={onTriggerKeyDown}
      >
        <DotsThree size={15} weight="bold" aria-hidden="true" />
        {triggerLabel ? <span>{triggerLabel}</span> : null}
      </button>
      {menu ? createPortal(menu, document.body) : null}
    </div>
  );
}
