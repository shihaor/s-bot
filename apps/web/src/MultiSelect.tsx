import { useMemo } from 'react';
import { Select } from 'antd';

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

/** 可检索、可清空的下拉多选（基于 antd Select，弹层挂载到 body，不会被弹窗滚动区域裁剪） */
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
  const selected = useMemo(() => Array.from(new Set(value)), [value]);
  const optionValues = useMemo(() => new Set(options.map((o) => o.value)), [options]);

  const selectOptions = useMemo(
    () => options.map((o) => ({ value: o.value, label: o.label, meta: o.meta })),
    [options],
  );

  const handleChange = (next: string[]) => {
    const out: string[] = [];
    for (const raw of next) {
      // 已有选项按原值保留；自定义输入按中英文逗号拆分为多个标签
      const parts = allowCustom && !optionValues.has(raw)
        ? raw.split(/[,，]/).map((s) => s.trim()).filter(Boolean)
        : [raw];
      for (const p of parts) if (!out.includes(p)) out.push(p);
    }
    onChange(out);
  };

  return (
    <Select<string[], { value: string; label: string; meta?: string }>
      className="multi-select"
      style={{ width: '100%' }}
      mode={allowCustom ? 'tags' : 'multiple'}
      value={selected}
      onChange={handleChange}
      options={selectOptions}
      placeholder={selected.length ? searchPlaceholder : placeholder}
      disabled={disabled}
      allowClear={{
        clearIcon: (
          <span title={clearLabel} aria-label={clearLabel}>{clearLabel}</span>
        ),
      }}
      showSearch
      filterOption={(input, option) => {
        const q = input.trim().toLowerCase();
        if (!q) return true;
        const o = options.find((x) => x.value === option?.value);
        return `${o?.label ?? option?.label ?? ''} ${o?.value ?? option?.value ?? ''} ${o?.meta ?? ''}`
          .toLowerCase()
          .includes(q);
      }}
      notFoundContent={emptyText}
      optionRender={(option) => (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, width: '100%' }}>
          <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>{option.data.label}</span>
          {option.data.meta && (
            <span style={{ flex: '0 0 auto', maxWidth: '45%', fontSize: 10, opacity: 0.6, overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {option.data.meta}
            </span>
          )}
        </span>
      )}
      maxTagPlaceholder={(omitted) => `+${omitted.length}`}
    />
  );
}
