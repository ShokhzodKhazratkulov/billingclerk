"use client";

/**
 * Ant AutoComplete broker picker. Free text is allowed; `onSelect` remains a
 * discrete confirmed-selection signal, separate from per-keystroke change.
 */
import * as React from "react";
import { AutoComplete, Input as AntdInput } from "antd";

const MAX_RESULTS = 8;

export interface BrokerComboboxProps {
  name: string;
  value: string;
  onChange: (value: string) => void;
  onSelect: (name: string) => void;
  options: string[];
  placeholder?: string;
  required?: boolean;
  className?: string;
  inputKey?: string;
  id?: string;
  "aria-invalid"?: boolean;
  "aria-describedby"?: string;
}

export function BrokerCombobox({
  value,
  onChange,
  onSelect,
  options,
  placeholder,
  className,
  inputKey,
  name,
  required,
  id,
  "aria-invalid": ariaInvalid,
  "aria-describedby": ariaDescribedBy,
}: BrokerComboboxProps) {
  const lastSelectedRef = React.useRef<string | null>(null);
  const matches = React.useMemo(() => {
    const query = value.trim().toLowerCase();
    const pool = query
      ? options.filter((option) => option.toLowerCase().includes(query))
      : options;
    return pool.slice(0, MAX_RESULTS);
  }, [options, value]);

  const pick = (name: string) => {
    onChange(name);
    onSelect(name);
    lastSelectedRef.current = name;
  };

  return (
    <AutoComplete
      key={inputKey}
      value={value}
      options={matches.map((name) => ({ value: name, label: name }))}
      filterOption={false}
      popupMatchSelectWidth
      onChange={onChange}
      onSelect={pick}
      onBlur={() => {
        const exact = options.find(
          (option) => option.toLowerCase() === value.trim().toLowerCase()
        );
        if (exact && exact !== lastSelectedRef.current) {
          onSelect(exact);
          lastSelectedRef.current = exact;
        }
      }}
      placeholder={placeholder}
      className={className}
      id={id}
      status={ariaInvalid ? "error" : undefined}
      aria-invalid={ariaInvalid}
      aria-describedby={ariaDescribedBy}
      aria-label={id ? undefined : placeholder ?? "Broker"}
    >
      <AntdInput name={name} required={required} />
    </AutoComplete>
  );
}
