import { X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';

/** Nobody can have read a question this quickly: the tap was meant for what was there before. */
const TOO_QUICK_MS = 500;

/** Shown for as long as it is rendered. Without onClose it can only be answered. */
export function Dialog(props: { title: string; onClose?: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const openedAt = useRef(0);
  const mustAnswer = !props.onClose;
  useEffect(() => {
    openedAt.current = performance.now();
    const dialog = ref.current!;
    dialog.showModal();
    if (mustAnswer) dialog.focus();
    return () => dialog.close();
  }, [mustAnswer]);

  return (
    <dialog
      ref={ref}
      className="glass"
      tabIndex={-1}
      onClickCapture={(e) => {
        const quick = performance.now() - openedAt.current < TOO_QUICK_MS;
        if (quick && mustAnswer) e.stopPropagation();
      }}
      aria-labelledby="dialog-title"
      onCancel={(e) => {
        e.preventDefault();
        props.onClose?.();
      }}
      onClick={(e) => {
        if (e.target === ref.current) props.onClose?.();
      }}
    >
      <div className="dialog-head">
        <h2 id="dialog-title">{props.title}</h2>
        {props.onClose && (
          <button className="btn btn-plain btn-icon" onClick={props.onClose} aria-label="Close">
            <X size={20} />
          </button>
        )}
      </div>
      {props.children}
    </dialog>
  );
}
