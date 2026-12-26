import { CarFront, Info, Plus, X } from "lucide-react";
import { useEffect, useRef } from "react";
import type { ReactNode } from "react";

const modalCloseStack: Array<() => boolean> = [];
export function requestModalClose() { return modalCloseStack.at(-1)?.() ?? true; }

export function needsModalUnsavedConfirmation(initial:string|null,current:string|null,userEdited:boolean) {
  return userEdited&&initial!==null&&current!==initial;
}

export type CalculationDetail = { label: string; value: string };

export function Metric({
  label,
  value,
  hint,
  icon,
  tone,
  onInfo,
}: {
  label: string;
  value: string;
  hint: string;
  icon: ReactNode;
  tone: string;
  onInfo?: () => void;
}) {
  return (
    <div className="metric-card">
      <div className="metric-top">
        <span>{label}</span>
        <div className="metric-top-actions">
          <div className={`metric-icon ${tone}`}>{icon}</div>
          {onInfo && (
            <button
              className="metric-info"
              type="button"
              aria-label={`Explain ${label}`}
              title={`Explain ${label}`}
              onClick={onInfo}
            >
              <Info size={13} />
            </button>
          )}
        </div>
      </div>
      <strong className="metric-value">{value}</strong>
      <span className="metric-hint">{hint}</span>
    </div>
  );
}

export function CalculationModal({
  title,
  definition,
  formula,
  items,
  onClose,
}: {
  title: string;
  definition: string;
  formula: string;
  items: CalculationDetail[];
  onClose: () => void;
}) {
  return (
    <Modal title={`${title} — calculation`} onClose={onClose}>
      <div className="calculation-details">
        <p>{definition}</p>
        <div className="calculation-formula">
          <span>Formula</span>
          <code>{formula}</code>
        </div>
        <div className="calculation-items">
          {items.map((item) => (
            <div key={item.label}>
              <span>{item.label}</span>
              <strong>{item.value}</strong>
            </div>
          ))}
        </div>
      </div>
    </Modal>
  );
}

export function Empty({
  text,
  action,
  onClick,
}: {
  text: string;
  action: string;
  onClick: () => void;
}) {
  return (
    <div className="empty-state">
      <div className="empty-illustration">
        <CarFront size={30} />
      </div>
      <h3>Nothing here yet</h3>
      <p>{text}</p>
      <button className="primary" onClick={onClick}>
        <Plus size={16} />
        {action}
      </button>
    </div>
  );
}

export function Modal({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const closeRef = useRef(onClose);
  const initialFormState = useRef<string | null>(null);
  closeRef.current = onClose;
  useEffect(() => {
    previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = dialogRef.current;
    const snapshot = () => {
      const forms = [...(dialog?.querySelectorAll("form") || [])];
      if (!forms.length) return null;
      return forms.map((form) => Array.from(form.elements).map((node: any) => {
          if (!node || !("value" in node)) return null;
          return { name: node.name || "", type: node.type || "", value: node.type === "file" ? [...(node.files || [])].map((file: File) => `${file.name}:${file.size}`) : node.value, checked: "checked" in node ? node.checked : undefined };
        }));
    };
    initialFormState.current = JSON.stringify(snapshot());
    let userEditedForm=false;
    const markUserEdit=(event:Event)=>{
      const target=event.target;
      if(!(target instanceof Element)||target.closest('button[aria-label^="Close "]')) return;
      if(target.closest('input,select,textarea,button,[role="button"]')) userEditedForm=true;
    };
    dialog?.addEventListener("input",markUserEdit,true);
    dialog?.addEventListener("change",markUserEdit,true);
    dialog?.addEventListener("click",markUserEdit,true);
    const observer = new MutationObserver(() => {
      if (initialFormState.current === "null" && dialog?.querySelector("form")) {
        initialFormState.current = JSON.stringify(snapshot());
        observer.disconnect();
      }
    });
    observer.observe(dialog!, { childList: true, subtree: true });
    const requestClose = () => {
      const current = JSON.stringify(snapshot());
      const initial = initialFormState.current;
      if (needsModalUnsavedConfirmation(initial,current,userEditedForm) && !window.confirm("You have unsaved changes. Close without saving?")) return false;
      closeRef.current();
      return true;
    };
    modalCloseStack.push(requestClose);
    const first = dialog?.querySelector<HTMLElement>('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])');
    first?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); requestModalClose(); return; }
      if (event.key !== "Tab" || !dialog) return;
      const items = [...dialog.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')];
      if (!items.length) { event.preventDefault(); dialog.focus(); return; }
      const firstItem = items[0]; const lastItem = items[items.length - 1];
      if (event.shiftKey && document.activeElement === firstItem) { event.preventDefault(); lastItem.focus(); }
      else if (!event.shiftKey && document.activeElement === lastItem) { event.preventDefault(); firstItem.focus(); }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => { observer.disconnect(); dialog?.removeEventListener("input",markUserEdit,true); dialog?.removeEventListener("change",markUserEdit,true); dialog?.removeEventListener("click",markUserEdit,true); document.removeEventListener("keydown", onKeyDown); const index = modalCloseStack.lastIndexOf(requestClose); if (index >= 0) modalCloseStack.splice(index, 1); previousFocus.current?.focus(); };
  }, []);
  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) requestModalClose();
      }}
    >
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="active-modal-title" ref={dialogRef} tabIndex={-1}>
        <div className="modal-header">
          <h2 id="active-modal-title">{title}</h2>
          <button className="icon-button" aria-label={`Close ${title}`} onClick={requestModalClose}>
            <X size={18} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function Field({
  label,
  children,
  wide = false,
}: {
  label: string;
  children: ReactNode;
  wide?: boolean;
}) {
  return (
    <label className={`field ${wide ? "wide" : ""}`}>
      <span>{label}</span>
      {children}
    </label>
  );
}

export function FormActions({
  onCancel,
  submit = "Save record",
}: {
  onCancel: () => void;
  submit?: string;
}) {
  return (
    <div className="form-actions">
      <button type="button" className="secondary" onClick={onCancel}>
        Cancel
      </button>
      <button type="submit" className="primary">
        {submit}
      </button>
    </div>
  );
}
