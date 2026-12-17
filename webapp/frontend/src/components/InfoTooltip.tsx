import React, { useEffect, useRef, useState } from 'react';
import { HelpCircle } from 'lucide-react';

interface InfoTooltipProps {
  text: string;
  title?: string;
  align?: 'center' | 'left' | 'right';
}

export function InfoTooltip({ text, title, align = 'center' }: InfoTooltipProps) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const posClass =
    align === 'left'
      ? 'left-0'
      : align === 'right'
        ? 'right-0'
        : 'left-1/2 -translate-x-1/2';

  return (
    <span
      ref={wrapRef}
      className="relative inline-flex items-center align-middle"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <button
        type="button"
        aria-label={title ? `Help: ${title}` : 'More info'}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        className="inline-flex items-center justify-center rounded-full p-0.5 text-zinc-400 hover:text-sky-500 dark:text-zinc-500 dark:hover:text-sky-400 focus:outline-none focus:ring-2 focus:ring-sky-500/40 transition"
      >
        <HelpCircle className="w-3.5 h-3.5" />
      </button>

      {open && (
        <div
          role="tooltip"
          className={`absolute bottom-full mb-2 z-50 w-64 sm:w-72 rounded-xl border border-zinc-200 dark:border-zinc-700/80 bg-white dark:bg-zinc-900 text-zinc-700 dark:text-zinc-200 shadow-2xl px-3.5 py-2.5 text-xs leading-relaxed pointer-events-none ${posClass}`}
        >
          {title && (
            <div className="font-semibold text-zinc-900 dark:text-white mb-0.5">{title}</div>
          )}
          <div>{text}</div>
        </div>
      )}
    </span>
  );
}

interface FieldLabelProps {
  label: string;
  tip: string;
  title?: string;
  rightSlot?: React.ReactNode;
}

export function FieldLabel({ label, tip, title, rightSlot }: FieldLabelProps) {
  return (
    <div className="flex items-center justify-between gap-2 mb-1.5">
      <span className="inline-flex items-center gap-1 text-xs font-medium text-zinc-600 dark:text-zinc-300">
        {label}
        <InfoTooltip text={tip} title={title || label} />
      </span>
      {rightSlot}
    </div>
  );
}
