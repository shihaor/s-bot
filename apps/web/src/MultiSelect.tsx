import { useEffect, useMemo, useRef, useState } from 'react';

export interface MultiSelectOption {
  value: string;
  label: string;
  meta?: string;
}

interface Props {
  options: MultiSelectOption[];
  value: string[];
  onChange: (next: string[]) => void;
  placeholder?: string;
  searchPlaceholder?: string;
  emptyText?: string;
  clearLabel?: string;
  /** 允许输入不存在的选项并回车/点击添加（例如标签） */
  allowCustom?: boolean;
  disabled?: boolean;
}

/** 可检索、可清空的下拉多选（展开面板在文档流中，不会被弹窗滚动区域裁剪） */
export default function MultiSelect({
  options,
  value,
  onChange,
  placeholder = '请选择',
  searchPlaceholder = '搜索…',
  emptyText = '没有匹配项',
  clearLabel = '清空',
  allowCustom = false,
  disabled = false,
}: Props) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  useEffect(() => {
    if (!open) setQuery('');
  }, [open]);

  const labelOf = (v: string) => options.find((o) => o.value === v)?.label ?? v;
  const q = query.trim().toLowerCase();
  const filtered = useMemo(
    () => options.filter((o) => !q || `${o.label} ${o.value} ${o.meta ?? ''}`.toLowerCase().includes(q)),
    [options, q],
  );
  const selected = Array.from(new Set(value));
  const hasExact = !!query.trim() && options.some((o) => o.value.toLowerCase() === q || o.label.toLowerCase() === q);

  const toggle = (v: string) => {
    onChange(selected.includes(v) ? selected.filter((x) => x !== v) : [...selected, v]);
  };
  const clear = () => onChange([]);
  const addCustom = (raw: string) => {
    const parts = raw.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
    if (!parts.length) return;
    const next = [...selected];
    for (const p of parts) if (!next.includes(p)) next.push(p);
    if (next.length !== selected.length) onChange(next);
  };

  return (
    <div className={`multi-select${open ? ' open' : ''}${disabled ? ' disabled' : ''}`} ref={rootRef}>
      <div
        className="multi-select-control"
        role="button"
        tabIndex={disabled ? -1 : 0}
        aria-expanded={open}
        aria-disabled={disabled}
        onClick={() => { if (!disabled) setOpen((v) => !v); }}
        onKeyDown={(e) => {
          if (disabled || e.target !== e.currentTarget) return;
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setOpen((v) => !v);
          }
        }}
      >
        <div className="multi-select-values">
          {selected.length === 0 ? (
            <span className="multi-select-placeholder">{placeholder}</span>
          ) : (
            selected.map((v) => (
              <span key={v} className="multi-select-chip" title={labelOf(v)}>
                <span className="multi-select-chip-text">{labelOf(v)}</span>
                <button
                  type="button"
                  title={`移除 ${labelOf(v)}`}
                  onClick={(e) => { e.stopPropagation(); toggle(v); }}
                >
                  ×
                </button>
              </span>
            ))
          )}
        </div>
        {selected.length > 0 && !disabled && (
          <button
            type="button"
            className="multi-select-clear"
            title={clearLabel}
            onClick={(e) => { e.stopPropagation(); clear(); }}
          >
            {clearLabel}
          </button>
        )}
        <span className="multi-select-caret" aria-hidden="true">{open ? '▴' : '▾'}</span>
      </div>

      {open && !disabled && (
        <div className="multi-select-panel">
          <div className="multi-select-search">
            <input
              autoFocus
              className="input"
              value={query}
              placeholder={searchPlaceholder}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== 'Enter') return;
                e.preventDefault();
                const text = query.trim();
                if (!text) return;
                const exact = options.find((o) => o.value.toLowerCase() === text.toLowerCase() || o.label.toLowerCase() === text.toLowerCase());
                if (exact) {
                  toggle(exact.value);
                  setQuery('');
                } else if (allowCustom) {
                  addCustom(text);
                  setQuery('');
                } else if (filtered.length === 1) {
                  toggle(filtered[0]!.value);
                  setQuery('');
                }
              }}
            />
            {query && (
              <button type="button" className="multi-select-search-clear" title="清空搜索" onClick={() => setQuery('')}>×</button>
            )}
          </div>
          <div className="multi-select-options">
            {filtered.map((o) => {
              const on = selected.includes(o.value);
              return (
                <button
                  key={o.value}
                  type="button"
                  className={`multi-select-option${on ? ' on' : ''}`}
                  aria-pressed={on}
                  onClick={() => toggle(o.value)}
                >
                  <span className="multi-select-check">{on ? '✓' : ''}</span>
                  <span className="multi-select-option-label">{o.label}</span>
                  {o.meta && <span className="multi-select-option-meta">{o.meta}</span>}
                </button>
              );
            })}
            {allowCustom && query.trim() && !hasExact && (
              <button type="button" className="multi-select-option multi-select-add" onClick={() => { addCustom(query); setQuery(''); }}>
                <span className="multi-select-check">＋</span>
                <span className="multi-select-option-label">添加「{query.trim()}」</span>
              </button>
            )}
            {filtered.length === 0 && !(allowCustom && query.trim()) && (
              <div className="multi-select-empty">{emptyText}</div>
            )}
          </div>
          <div className="multi-select-foot">
            <span>已选 {selected.length} 项</span>
            <div className="multi-select-foot-actions">
              <button type="button" disabled={!selected.length} onClick={clear}>{clearLabel}</button>
              <button type="button" onClick={() => setOpen(false)}>完成</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
