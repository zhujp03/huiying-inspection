import { Check, WarningCircle, X } from "@phosphor-icons/react";
import { useEffect, useId, useRef, useState } from "react";
import { registerNavigationGuard } from "../router.jsx";

// —— WP4-b 弹窗焦点管理（Modal/FormDialog 专用）——
// 只叠加焦点与键盘层：回调（onConfirm/onCancel）的调用时机与参数、className、DOM 结构
// 顺序、表单渲染逻辑、pending/error 的按钮禁用语义一律不动。

// 弹窗容器内可聚焦元素（按 DOM 顺序）；排除禁用与不可见（无盒模型）元素。
const DIALOG_FOCUSABLE_SELECTOR = "a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])";

function dialogFocusables(container) {
  if (!container) return [];
  return Array.from(container.querySelectorAll(DIALOG_FOCUSABLE_SELECTOR)).filter((node) => node.getClientRects().length > 0);
}

// 焦点归还锚点：打开弹窗的那次交互可能同步卸载了触发元素（如「更多」菜单项点击后
// 菜单整体收起，弹窗的 effect 执行时 document.activeElement 已回到 body）。这里在
// document 上捕获 mousedown/focusin，维护一个「最近真实落点」短历史；归还焦点时
// 优先还给打开前记录的 activeElement，若其已不在文档中，则沿历史从新到旧找第一个
// 仍在文档中的元素（菜单项已消失即落回仍挂载的「更多」触发按钮）。
// 弹窗打开期间（含初始落焦/陷阱环绕产生的 focusin）不记录：那些元素随弹窗卸载，
// 留在历史里只会把真正还能收焦的弹窗外落点挤出窗口。
const FOCUS_ANCHOR_LIMIT = 6;
const focusAnchors = [];
let openDialogCount = 0;
function recordFocusAnchor(node) {
  if (openDialogCount > 0) return;
  if (!(node instanceof HTMLElement) || node === document.body) return;
  if (focusAnchors[0] === node) return;
  focusAnchors.unshift(node);
  if (focusAnchors.length > FOCUS_ANCHOR_LIMIT) focusAnchors.length = FOCUS_ANCHOR_LIMIT;
}
function restoreDialogFocus(previous) {
  if (previous instanceof HTMLElement && previous.isConnected && previous !== document.body) {
    previous.focus();
    return;
  }
  for (const node of focusAnchors) {
    if (node instanceof HTMLElement && node.isConnected) {
      node.focus();
      return;
    }
  }
}
if (typeof document !== "undefined") {
  document.addEventListener("mousedown", (event) => recordFocusAnchor(event.target), true);
  document.addEventListener("focusin", (event) => recordFocusAnchor(event.target), true);
}

// 打开时焦点移入弹窗（落点由调用方决定）；关闭/卸载时焦点归还（见 restoreDialogFocus）。
// 仅依赖 open：落点闭包捕获打开当帧的 props，弹窗存续期间不重复抢焦点、不覆盖归还目标。
function useDialogInitialFocus(open, getInitialFocus) {
  useEffect(() => {
    if (!open) return undefined;
    const previous = document.activeElement;
    openDialogCount += 1;
    getInitialFocus()?.focus();
    return () => {
      restoreDialogFocus(previous);
      openDialogCount -= 1;
    };
    // getInitialFocus 每次渲染重建，只需随 open 变化执行一次。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
}

// 弹窗键盘层（仅 open 期间挂在 document 上）：Escape 走调用方传入的既有取消路径
// （与取消按钮同一函数，天然继承调用方的 pending 拦截）；Tab/Shift+Tab 在容器内
// 首尾环绕（焦点陷阱），焦点漂移到容器外时 Tab 把焦点拉回弹窗。
function useDialogKeyboard(open, containerRef, onEscape) {
  const escapeRef = useRef(onEscape);
  escapeRef.current = onEscape;
  useEffect(() => {
    if (!open) return undefined;
    const handleKeyDown = (event) => {
      if (event.key === "Escape") {
        escapeRef.current();
        return;
      }
      if (event.key !== "Tab") return;
      const container = containerRef.current;
      if (!container) return;
      const focusables = dialogFocusables(container);
      if (!focusables.length) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const current = document.activeElement;
      if (!container.contains(current)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      } else if (event.shiftKey && current === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && current === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
    // containerRef 是稳定 ref；onEscape 经 escapeRef 每帧取最新值，都不进依赖。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
}

export function StatusBadge({ children, tone = "neutral" }) {
  return <span className={`status-badge status-badge--${tone}`}>{children}</span>;
}

export function EmptyState({ icon: Icon, title, description, action }) {
  return (
    <div className="empty-state">
      {Icon && <Icon size={34} weight="duotone" />}
      <strong>{title}</strong>
      <p>{description}</p>
      {action}
    </div>
  );
}

export function Modal({ open, title, description, error = "", confirmLabel = "确定", cancelLabel = "取消", onConfirm, onCancel, danger = false }) {
  // 每个实例独立的无障碍标题 id：同屏多个弹窗（如「保存题目设置？」确认 + 「有未保存的修改」
  // 离开警告）时，可访问名称互不串扰、顶层提示可被准确定位。
  const titleId = useId();
  const cardRef = useRef(null);
  // 初始焦点（WP4-b）：danger/error 弹窗落「取消」——破坏性操作默认停在安全侧，误按
  // Enter/Space 不会直接确认删除类动作；普通弹窗落「确认」主按钮——高频路径少一次 Tab。
  // 弹窗内 DOM 顺序固定为 [取消, 确认]，首尾元素即对应二者。
  useDialogInitialFocus(open, () => {
    const focusables = dialogFocusables(cardRef.current);
    return danger || error ? focusables[0] : focusables[focusables.length - 1];
  });
  // Esc 与取消按钮走同一 onCancel（各调用方自带 pending 拦截，如 !confirm?.pending）。
  useDialogKeyboard(open, cardRef, onCancel);
  if (!open) return null;
  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={onCancel}>
      <section ref={cardRef} className="modal-card" role="dialog" aria-modal="true" aria-labelledby={titleId} onMouseDown={(event) => event.stopPropagation()}>
        <div className={`modal-card__icon ${danger || error ? "is-danger" : ""}`}>
          {danger || error ? <WarningCircle size={26} weight="fill" /> : <Check size={24} weight="bold" />}
        </div>
        <h2 id={titleId}>{title}</h2>
        {description ? <p>{description}</p> : null}
        {error ? <p className="form-message" role="alert">{error}</p> : null}
        <div className="modal-actions">
          <button className="button button--ghost" onClick={onCancel}>{cancelLabel}</button>
          <button className={`button ${danger || error ? "button--danger" : "button--primary"}`} onClick={onConfirm}>{confirmLabel}</button>
        </div>
      </section>
    </div>
  );
}

// 表单确认弹窗：替代原生 window.prompt 的统一入口。
// fields: [{ name, label, type: "textarea" | "datetime-local" | "text", required, placeholder }]
// initialValues 可为字段提供初始值（如重命名时预填当前名称）。
// 必填项缺失或时间非法时禁用提交并就地提示，onConfirm(values) 由调用方执行业务请求。
// 表单确认弹窗：替代原生 window.prompt 的统一入口。
// fields: [{ name, label, type: "textarea" | "datetime-local" | "select" | "text", required, placeholder }]
// initialValues 可为字段提供初始值（如重命名时预填当前名称）。
// 必填项缺失或时间非法时禁用提交并就地提示，onConfirm(values) 由调用方执行业务请求。
// 未保存保护：弹窗内有用户改动（与 initialValues 不一致）时注册导航守卫——返回/前进、菜单、
// 刷新、退出登录都会先经统一确认；弹窗自身的取消/遮罩关闭在脏态下先弹「放弃填写内容」确认，
// 干净弹窗直接关闭（守卫是叠加的，底层编辑器的脏态由其自己的守卫拦截，互不误报）。
export function FormDialog({ open, title, description, fields = [], initialValues = null, danger = false, pending = false, error = "", confirmLabel = "确认", cancelLabel = "取消", onConfirm, onCancel }) {
  const [values, setValues] = useState({});
  const [touched, setTouched] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const titleId = useId();
  const discardTitleId = useId();
  useEffect(() => {
    if (open) {
      setValues(Object.fromEntries(fields.map((field) => [field.name, initialValues?.[field.name] ?? ""])));
      setTouched(false);
      setConfirmDiscard(false);
    }
    // fields 由弹窗打开时的配置决定，仅随 open 重置，避免输入过程中被覆盖。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const valuesRef = useRef({});
  valuesRef.current = values;
  const fieldsRef = useRef(fields);
  fieldsRef.current = fields;
  const initialValuesRef = useRef(initialValues);
  initialValuesRef.current = initialValues;
  const openRef = useRef(open);
  openRef.current = open;
  // 脏 = 与当前弹窗的 initialValues 逐字段不一致（改动后改回原值即视为干净，不永久滞留脏态）。
  const isDirty = () => {
    if (!openRef.current) return false;
    return fieldsRef.current.some((field) => String(valuesRef.current[field.name] ?? "") !== String(initialValuesRef.current?.[field.name] ?? ""));
  };
  // 弹窗常挂载（随 open 显隐），守卫常注册；关闭时 isDirty 恒为 false，不拦截。
  useEffect(() => registerNavigationGuard(isDirty), []);
  const attemptCancel = () => {
    if (pending) return;
    if (isDirty()) { setConfirmDiscard(true); return; }
    onCancel();
  };
  // —— WP4-b 焦点管理 ——
  const formCardRef = useRef(null);
  const discardCardRef = useRef(null);
  // 表单弹窗初始焦点落第一个可聚焦控件（fields 渲染在动作按钮之前，即第一个输入框；
  // 若打开时输入框处于禁用态则自然落到首个可用元素）。
  useDialogInitialFocus(open, () => dialogFocusables(formCardRef.current)[0]);
  // 脏态「放弃确认」是最上层弹窗：打开时焦点移入其首个按钮（「继续填写」= 安全侧，
  // 与 Modal danger 规则一致），关闭（继续填写/Esc）时焦点回表单内原位置；整个
  // FormDialog 同时关闭时，归还逻辑会沿锚点历史落到原始触发按钮。
  useDialogInitialFocus(open && confirmDiscard, () => dialogFocusables(discardCardRef.current)[0]);
  // Esc/Tab 作用域跟随最上层弹窗：确认层打开期间表单层键盘让位。
  useDialogKeyboard(open && !confirmDiscard, formCardRef, attemptCancel);
  useDialogKeyboard(open && confirmDiscard, discardCardRef, () => setConfirmDiscard(false));
  if (!open) return null;
  const invalid = (field) => {
    const value = String(values[field.name] || "").trim();
    if (field.required && !value) return true;
    if (field.type === "datetime-local" && value && Number.isNaN(new Date(value).getTime())) return true;
    return false;
  };
  const hasInvalid = fields.some(invalid);
  // 用户一旦输入/离开字段即视为已交互：错误提示不再只等点击提交才出现。
  const updateValue = (name, value) => {
    setTouched(true);
    setValues((current) => ({ ...current, [name]: value }));
  };
  const submit = () => {
    if (hasInvalid) { setTouched(true); return; }
    onConfirm(values);
  };
  return (
    <>
      <div className="modal-backdrop" role="presentation" onMouseDown={attemptCancel}>
        <section ref={formCardRef} className="modal-card modal-card--form" role="dialog" aria-modal="true" aria-labelledby={titleId} onMouseDown={(event) => event.stopPropagation()}>
          <div className={`modal-card__icon ${danger ? "is-danger" : ""}`}>
            {danger ? <WarningCircle size={26} weight="fill" /> : <Check size={24} weight="bold" />}
          </div>
          <h2 id={titleId}>{title}</h2>
          {description ? <p>{description}</p> : null}
          <div className="form-dialog-fields">
            {fields.map((field) => (
              <label key={field.name} className="admin-field">
                <span>{field.label}{field.required ? "（必填）" : ""}</span>
                {field.type === "textarea"
                  ? <textarea rows="3" value={values[field.name] || ""} placeholder={field.placeholder} disabled={pending} onChange={(event) => updateValue(field.name, event.target.value)} onBlur={() => setTouched(true)} />
                  : field.type === "select"
                    ? <select value={values[field.name] || ""} disabled={pending} onChange={(event) => updateValue(field.name, event.target.value)} onBlur={() => setTouched(true)}>
                        {/* 无默认值的下拉必须显式给出占位选项：否则空值不匹配任何 option，界面看似已选中首项但校验永远失败。 */}
                        {(field.options || []).some((option) => option.value === "") ? null : <option value="" disabled>请选择</option>}
                        {(field.options || []).map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                      </select>
                    : <input type={field.type || "text"} value={values[field.name] || ""} placeholder={field.placeholder} disabled={pending} onChange={(event) => updateValue(field.name, event.target.value)} onBlur={() => setTouched(true)} />}
                {touched && invalid(field) ? <small className="form-dialog-error">{field.type === "datetime-local" ? "请选择有效时间" : `请填写${field.label}`}</small> : null}
              </label>
            ))}
          </div>
          {error ? <p className="form-message" role="alert">{error}</p> : null}
          <div className="modal-actions">
            <button className="button button--ghost" disabled={pending} onClick={attemptCancel}>{cancelLabel}</button>
            <button className={`button ${danger ? "button--danger" : "button--primary"}`} disabled={pending || hasInvalid} onClick={submit}>{pending ? "处理中…" : confirmLabel}</button>
          </div>
        </section>
      </div>
      {confirmDiscard && (
        <div className="modal-backdrop" role="presentation" onMouseDown={() => setConfirmDiscard(false)}>
          <section ref={discardCardRef} className="modal-card" role="dialog" aria-modal="true" aria-labelledby={discardTitleId} onMouseDown={(event) => event.stopPropagation()}>
            <div className="modal-card__icon is-danger"><WarningCircle size={26} weight="fill" /></div>
            <h2 id={discardTitleId}>放弃填写的内容？</h2>
            <p>关闭弹窗将丢失已填写但未提交的内容。</p>
            <div className="modal-actions">
              <button className="button button--ghost" onClick={() => setConfirmDiscard(false)}>继续填写</button>
              <button className="button button--danger" onClick={() => { setConfirmDiscard(false); onCancel(); }}>放弃内容</button>
            </div>
          </section>
        </div>
      )}
    </>
  );
}

export function Toast({ toast, onClose }) {
  if (!toast) return null;
  const isError = toast.type === "error";
  return (
    <div className={`toast${isError ? " toast--error" : ""}`} role={isError ? "alert" : "status"}>
      {isError ? <WarningCircle size={18} weight="bold" /> : <Check size={18} weight="bold" />}
      <span>{toast.text}</span>
      <button aria-label="关闭提示" onClick={onClose}><X size={16} /></button>
    </div>
  );
}

export function LoadingRows({ count = 4 }) {
  return <div className="loading-rows">{Array.from({ length: count }, (_, index) => <span key={index} />)}</div>;
}

// 页头：eyebrow 小标 + 标题 + 可选描述 + 右侧动作区（工作台各页面与数据看板共用）。
export function PageHeader({ eyebrow, title, description, action }) {
  return <div className="page-heading"><div><span>{eyebrow}</span><h1>{title}</h1>{description ? <p className="page-description">{description}</p> : null}</div>{action}</div>;
}
