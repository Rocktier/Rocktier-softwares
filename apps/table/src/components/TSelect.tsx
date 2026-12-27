import { useEffect, useRef, useState } from "react";

export interface TSelectOption {
  value: string | number;
  label: string;
}

interface TSelectProps {
  value: string | number;
  options: TSelectOption[];
  onChange: (value: string) => void;
  className?: string;
  disabled?: boolean;
  ariaLabel?: string;
  /** 弹出层最大高度（列很多时滚动），默认 320px。 */
  maxHeight?: number;
}

/**
 * WebView2 的原生 <select>/<option> 弹层是独立 HWND：即便声明 color-scheme: dark，
 * 在本机 WebView2 版本上仍会以系统浅色底渲染 <option>，与深色档 --text-primary
 * 叠加成「白底白字」。改为自绘 listbox，弹层走家族令牌，深浅两档都可读。
 */
export function TSelect({
  value,
  options,
  onChange,
  className = "",
  disabled = false,
  ariaLabel,
  maxHeight = 320,
}: TSelectProps) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const selectedIndex = Math.max(
    0,
    options.findIndex((o) => String(o.value) === String(value)),
  );
  const current = options[selectedIndex];

  useEffect(() => {
    if (open) setActive(selectedIndex);
  }, [open, selectedIndex]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
      } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        setActive((i) =>
          Math.min(options.length - 1, Math.max(0, i + (e.key === "ArrowDown" ? 1 : -1))),
        );
      } else if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        const opt = options[active];
        if (opt) {
          onChange(String(opt.value));
          setOpen(false);
        }
      }
    };
    document.addEventListener("mousedown", onDown, true);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDown, true);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open, options, active, onChange]);

  useEffect(() => {
    if (!open || !listRef.current) return;
    const el = listRef.current.children[active] as HTMLElement | undefined;
    el?.scrollIntoView({ block: "nearest" });
  }, [open, active]);

  return (
    <div className={`t-select-root${open ? " t-select-open" : ""}`} ref={rootRef}>
      <button
        type="button"
        className={`t-select${className ? ` ${className}` : ""}`}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(e) => {
          if (!open && (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ")) {
            e.preventDefault();
            setOpen(true);
          }
        }}
      >
        <span className="t-select-value">{current?.label ?? ""}</span>
        <span className="t-select-caret" aria-hidden="true">▾</span>
      </button>
      {open && (
        <div
          className="t-select-list"
          role="listbox"
          ref={listRef}
          style={{ maxHeight }}
        >
          {options.map((opt, i) => (
            <button
              type="button"
              key={String(opt.value)}
              role="option"
              aria-selected={String(opt.value) === String(value)}
              className={`t-select-option${i === active ? " t-select-option-active" : ""}${String(opt.value) === String(value) ? " t-select-option-selected" : ""}`}
              onMouseEnter={() => setActive(i)}
              onClick={() => {
                onChange(String(opt.value));
                setOpen(false);
              }}
            >
              {opt.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
