import React, { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';

interface FormDialogProps {
  title: string;
  onClose: () => void;
  busy?: boolean;
  children: React.ReactNode;
}

export function FormDialog({ title, onClose, busy, children }: FormDialogProps) {
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const element = dialog.current;
    const previous = document.activeElement;
    element?.showModal();
    return () => {
      element?.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);

  return createPortal(
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      aria-busy={busy}
      className="m-auto w-[calc(100%-2rem)] max-w-lg max-h-[calc(100dvh-2rem)] overflow-hidden rounded-2xl border border-slate-200 bg-white p-0 text-slate-900 shadow-2xl backdrop:bg-slate-900/60 dark:border-slate-800 dark:bg-slate-900 dark:text-white"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
    >
      <div className="flex max-h-[calc(100dvh-2rem-2px)] flex-col">
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-slate-200 px-5 py-3 dark:border-slate-800">
          <h2 id={titleId} className="text-lg font-bold">{title}</h2>
          <button type="button" autoFocus aria-label="Close dialog" disabled={busy} onClick={onClose}
            className="rounded p-1 text-slate-500 hover:text-slate-900 focus-visible:outline focus-visible:outline-indigo-600 dark:text-slate-300">
            <X className="h-5 w-5" />
          </button>
        </header>
        {children}
      </div>
    </dialog>,
    document.body,
  );
}
