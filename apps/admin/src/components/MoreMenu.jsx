import { useEffect, useId, useRef, useState } from "react";
import { DotsThree } from "@phosphor-icons/react";

// 行内「更多」下拉菜单：收拢低频与危险操作。
// 行为基准：AdminWorkbench 的 RowMenu（点外关闭用 closest 检查、aria-haspopup/expanded、
// role=menu/menuitem、危险项 danger 类），并补齐键盘：Enter/Space 开、Esc 关且回焦触发器、
// ↑↓/Home/End 在菜单项间移动、Tab/Shift+Tab 关闭、点击菜单外关闭。
// 纯展示组件：不发任何请求，点击菜单项先关菜单再调 item.onClick()。
// MoreMenu({ items, triggerLabel = "更多", align = "end", disabled = false })
// items: [{ key, label, onClick, danger?, icon? }]
export default function MoreMenu({ items, triggerLabel = "更多", align = "end", disabled = false }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef(null);
  const triggerRef = useRef(null);
  const rootId = useId();
  const triggerId = `${rootId}-trigger`;
  const listId = `${rootId}-list`;
  // 键盘打开时焦点应落入第一项；鼠标打开不动焦点
  const openByKeyboardRef = useRef(false);

  useEffect(() => {
    if (!open) return undefined;
    // 与 RowMenu 一致：mousedown 在菜单外才关闭（菜单内 mousedown 会先卸载项、onClick 不触发）。
    const close = (event) => { if (!event.target.closest?.(".more-menu")) setOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  useEffect(() => {
    if (!open || !openByKeyboardRef.current) return;
    openByKeyboardRef.current = false;
    rootRef.current?.querySelector?.("[role='menuitem']")?.focus();
  }, [open]);

  if (!items.length) return null;

  const openMenu = (byKeyboard) => {
    openByKeyboardRef.current = byKeyboard;
    setOpen(true);
  };
  const closeMenu = (refocusTrigger) => {
    setOpen(false);
    if (refocusTrigger) triggerRef.current?.focus();
  };
  const menuItems = () => Array.from(rootRef.current?.querySelectorAll?.("[role='menuitem']") || []);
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
    const className = item.danger ? "more-menu__item more-menu__item--danger" : "more-menu__item";
    rendered.push(
      <button
        key={item.key ?? item.label}
        type="button"
        role="menuitem"
        tabIndex={-1}
        className={className}
        onClick={() => { setOpen(false); item.onClick?.(); }}
      >
        {item.icon ? <span className="more-menu__icon" aria-hidden="true">{item.icon}</span> : null}
        <span className="more-menu__item-label">{item.label}</span>
      </button>,
    );
  });

  return (
    <div className="more-menu" ref={rootRef}>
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
      {open ? (
        <div
          id={listId}
          role="menu"
          aria-labelledby={triggerId}
          className={align === "start" ? "more-menu__list more-menu__list--start" : "more-menu__list"}
          onKeyDown={onListKeyDown}
        >
          {rendered}
        </div>
      ) : null}
    </div>
  );
}
