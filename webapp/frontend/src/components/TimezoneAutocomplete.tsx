import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Search } from 'lucide-react';
import { formatTzOffset, getAllTimezones } from '../timezone';

interface Props {
  value: string;
  onChange: (tz: string) => void;
  placeholder?: string;
}

interface TzOption {
  tz: string;
  offset: string;
  searchKey: string;
}

/**
 * Searchable IANA timezone combobox with live UTC offset badges and keyboard navigation.
 */
export function TimezoneAutocomplete({
  value,
  onChange,
  placeholder = 'Search city or region (e.g. America/Edmonton)',
}: Props) {
  const [query, setQuery] = useState(value);
  const [open, setOpen] = useState(false);
  const [hasOpened, setHasOpened] = useState(false);
  const [activeIdx, setActiveIdx] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setQuery(value);
  }, [value]);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  // Lazily build full 400+ Intl timezone offset table only on first focus/open
  const allOptions = useMemo<TzOption[]>(() => {
    if (!hasOpened) return [];
    return getAllTimezones().map((tz) => {
      const offset = formatTzOffset(tz);
      const searchKey = `${tz.toLowerCase()} ${tz.replace(/_/g, ' ').toLowerCase()} ${offset.toLowerCase()}`;
      return { tz, offset, searchKey };
    });
  }, [hasOpened]);

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase().replace(/_/g, ' ');
    if (!q) return allOptions.slice(0, 60);
    return allOptions.filter((o) => o.searchKey.includes(q)).slice(0, 60);
  }, [allOptions, query]);

  useEffect(() => {
    setActiveIdx(0);
  }, [query]);

  const selectOption = (tz: string) => {
    setQuery(tz);
    setOpen(false);
    onChange(tz);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      setOpen(true);
      return;
    }
    if (!open) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIdx((i) => Math.min(Math.max(matches.length - 1, 0), i + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIdx((i) => Math.max(0, i - 1));
    } else if (e.key === 'Enter' && matches[activeIdx]) {
      e.preventDefault();
      selectOption(matches[activeIdx].tz);
    } else if (e.key === 'Escape') {
      setOpen(false);
    }
  };

  return (
    <div ref={containerRef} className="relative">
      <div className="relative">
        <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          type="text"
          value={query}
          placeholder={placeholder}
          onFocus={() => {
            setHasOpened(true);
            setOpen(true);
          }}
          onChange={(e) => {
            const next = e.target.value;
            setQuery(next);
            setHasOpened(true);
            setOpen(true);
            onChange(next);
          }}
          onKeyDown={handleKeyDown}
          autoComplete="off"
          role="combobox"
          aria-expanded={open}
          aria-autocomplete="list"
          className="ui-input !pl-8"
        />
      </div>

      {open && (
        <div
          role="listbox"
          className="absolute z-40 left-0 right-0 mt-1.5 max-h-60 overflow-y-auto rounded-xl border border-zinc-200 dark:border-white/[0.1] bg-white dark:bg-zinc-900 shadow-xl py-1"
        >
          {matches.length === 0 ? (
            <div className="px-3 py-2 text-xs text-zinc-500 dark:text-zinc-400">
              No matching IANA timezone found.
            </div>
          ) : (
            matches.map((item, idx) => {
              const selected = item.tz === value;
              const active = idx === activeIdx;
              return (
                <button
                  key={item.tz}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    selectOption(item.tz);
                  }}
                  onMouseEnter={() => setActiveIdx(idx)}
                  className={`w-full px-3 py-2 text-left text-xs flex items-center justify-between gap-2 transition ${
                    active
                      ? 'bg-sky-500/15 text-sky-700 dark:text-sky-300'
                      : 'text-zinc-800 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.06]'
                  }`}
                >
                  <span className="truncate flex items-center gap-1.5 font-medium">
                    {selected && <Check className="w-3.5 h-3.5 text-emerald-500 shrink-0" />}
                    {item.tz.replace(/_/g, ' ')}
                  </span>
                  {item.offset && (
                    <span className="text-[10px] font-mono text-zinc-500 dark:text-zinc-400 shrink-0">
                      {item.offset}
                    </span>
                  )}
                </button>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}
