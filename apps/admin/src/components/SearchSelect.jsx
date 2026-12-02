import { useEffect, useId, useMemo, useRef, useState } from "react";
import { CaretDown } from "@phosphor-icons/react";

// 可搜索下拉：value/onChange 契约与原生 <select> 一致（value 为字符串、onChange 收 value 字符串、
// 仅在值变化时回调），后续替换原生 select 时父组件逻辑零改动。
// 只在传入的 options 内做 contains 过滤（value/label/hint 三段、大小写不敏感），不发任何请求。
// ARIA：role="combobox" + aria-expanded/aria-controls，弹层 role="listbox"，项 role="option" +
// aria-selected，输入框 aria-autocomplete="list"，高亮项走 aria-activedescendant。
// 键盘：输入即过滤；↑↓ 移动高亮（滚动跟随）；Enter 选中；Esc 关闭并还原为已选 label；
// Home/End 跳首尾；Tab/点外关闭；底部「加载更多」插槽（loadingMore 时禁点）。
// SearchSelect({ options, value, onChange, placeholder, disabled, id, ariaLabel, hint, onLoadMore, hasMore, loadingMore, emptyText })
// options: [{ value, label, hint? }]
const normalize = (text) => String(text ?? "").toLowerCase();

export default function SearchSelect({
  options,
  value,
  onChange,
  placeholder = "请选择",
  disabled = false,
  id,
  ariaLabel,
  hint,
  onLoadMore,
  hasMore = false,
  loadingMore = false,
  emptyText = "无匹配项",
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(-1);
  const rootRef = useRef(null);
  const inputRef = useRef(null);
  const triggerRef = useRef(null);
  // WP4-a 回焦修复：打开态触发按钮被条件渲染卸载（同一位置渲染过滤输入框），
  // React 卸载时把 triggerRef.current 置回 null，closePanel(true) 里同步 focus() 空转。
  // 改为登记「待回焦」，等 open=false 的提交完成（触发器重挂载、ref 重新接上）后由 effect 落焦；
  // props 签名、过滤与键盘逻辑、DOM 结构均不变。
  const pendingRefocusRef = useRef(false);
  const reactId = useId();
  const rootId = id ?? reactId;
  const listboxId = `${rootId}-listbox`;

  const filtered = useMemo(() => {
    const needle = normalize(query).trim();
    if (!needle) return options;
    return options.filter((option) =>
      normalize(option.value).includes(needle) ||
      normalize(option.label).includes(needle) ||
      normalize(option.hint).includes(needle));
  }, [options, query]);

  const selected = options.find((option) => option.value === value) ?? null;
  const activeId = activeIndex >= 0 ? `${listboxId}-option-${activeIndex}` : undefined;

  useEffect(() => {
    if (!open) return undefined;
    // 点外关闭按本实例根节点判定（不能看全局 .search-select 类：同页多实例时，
    // 点击另一个实例内部会被误认为「仍在本实例内」而互不关闭）。
    const close = (event) => { if (!rootRef.current?.contains(event.target)) setOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    // 打开时高亮当前选中项；无选中则停第一项
    const currentIndex = filtered.findIndex((option) => option.value === value);
    setActiveIndex(currentIndex >= 0 ? currentIndex : filtered.length ? 0 : -1);
    inputRef.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    // 关闭回焦（Enter 选中 / Esc）：open=false 的提交已完成、触发器重挂载且 ref 已接上，
    // 这里落焦才是有效的；打开分支（open=true）直接放行。
    if (open || !pendingRefocusRef.current) return;
    pendingRefocusRef.current = false;
    triggerRef.current?.focus();
  }, [open]);

  useEffect(() => {
    // 过滤后高亮越界时收敛到最后一项
    if (activeIndex >= filtered.length) setActiveIndex(filtered.length ? filtered.length - 1 : -1);
  }, [filtered, activeIndex]);

  useEffect(() => {
    // 键盘移动高亮时滚动跟随
    if (activeIndex < 0) return;
    document.getElementById(`${listboxId}-option-${activeIndex}`)?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, listboxId]);

  // options 为空数组时保持触发器可渲染，打开后显示 emptyText（不可选中）

  const openPanel = () => {
    if (disabled) return;
    setQuery("");
    setOpen(true);
  };
  const closePanel = (refocusTrigger) => {
    // 此刻触发器处于卸载态（ref 为 null），同步 focus() 落不到任何元素；
    // 先登记待回焦，open→false 渲染提交后由下方 effect 在触发器重挂载完成时落焦。
    pendingRefocusRef.current = Boolean(refocusTrigger);
    setOpen(false);
    setQuery("");
    setActiveIndex(-1);
  };
  const select = (option) => {
    if (!option) return;
    // 与原生 select 一致：仅值变化才触发 onChange；onChange 直接收 value 字符串
    if (option.value !== value) onChange(option.value);
    closePanel(true);
  };

  const onInputKeyDown = (event) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (!filtered.length) return;
      setActiveIndex((current) => (current < 0 ? 0 : Math.min(current + 1, filtered.length - 1)));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      if (!filtered.length) return;
      setActiveIndex((current) => (current <= 0 ? 0 : current - 1));
    } else if (event.key === "Home" && filtered.length) {
      event.preventDefault();
      setActiveIndex(0);
    } else if (event.key === "End" && filtered.length) {
      event.preventDefault();
      setActiveIndex(filtered.length - 1);
    } else if (event.key === "Enter") {
      event.preventDefault();
      select(filtered[activeIndex]);
    } else if (event.key === "Escape") {
      event.preventDefault();
      closePanel(true); // 关闭并还原为已选 label（关闭态由触发器展示）
    } else if (event.key === "Tab") {
      setOpen(false); // Tab 关闭并放行默认焦点移动
      setQuery("");
      setActiveIndex(-1);
    }
  };

  const displayLabel = selected ? selected.label : (value === "" || value == null ? placeholder : String(value));

  return (
    <div className={`search-select${disabled ? " search-select--disabled" : ""}`} ref={rootRef}>
      {open ? (
        <>
          <input
            ref={inputRef}
            id={rootId}
            role="combobox"
            className="search-select__input"
            type="text"
            value={query}
            disabled={disabled}
            placeholder={displayLabel}
            aria-autocomplete="list"
            aria-haspopup="listbox"
            aria-expanded="true"
            aria-controls={listboxId}
            aria-activedescendant={activeId}
            aria-label={ariaLabel}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onInputKeyDown}
          />
          <div className="search-select__panel">
            <div id={listboxId} role="listbox" className="search-select__list" aria-label={ariaLabel}>
              {filtered.map((option, index) => (
                <div
                  key={option.value}
                  id={`${listboxId}-option-${index}`}
                  role="option"
                  data-value={option.value}
                  aria-selected={option.value === value}
                  className={`search-select__option${index === activeIndex ? " is-active" : ""}${option.value === value ? " is-selected" : ""}`}
                  // mousedown 选中并阻止默认，保住输入框焦点（点击后输入框仍在，可继续过滤）
                  onMouseDown={(event) => { event.preventDefault(); select(option); }}
                >
                  <span className="search-select__option-label">{option.label}</span>
                  {option.hint ? <span className="search-select__option-hint">{option.hint}</span> : null}
                </div>
              ))}
              {!filtered.length ? (
                <div role="option" aria-disabled="true" aria-selected="false" className="search-select__empty">{emptyText}</div>
              ) : null}
            </div>
            {onLoadMore && hasMore ? (
              <button
                type="button"
                className="search-select__more"
                disabled={loadingMore}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => onLoadMore()}
              >
                {loadingMore ? "正在加载…" : "加载更多"}
              </button>
            ) : null}
          </div>
        </>
      ) : (
        <button
          ref={triggerRef}
          id={rootId}
          type="button"
          role="combobox"
          aria-haspopup="listbox"
          aria-expanded="false"
          aria-controls={listboxId}
          aria-label={ariaLabel}
          disabled={disabled}
          className={`search-select__trigger${selected || !(value === "" || value == null) ? "" : " is-placeholder"}`}
          onClick={openPanel}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              openPanel();
            }
          }}
        >
          <span className="search-select__trigger-label">{displayLabel}</span>
          <CaretDown size={14} aria-hidden="true" className="search-select__caret" />
        </button>
      )}
      {hint ? <p className="search-select__hint">{hint}</p> : null}
    </div>
  );
}
