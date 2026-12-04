// 命令面板（⌘K）。家族统一形态：过滤与导航算法、样式都由 packages/core-ui 提供，
// 这里只负责渲染与命令清单。
//
// 文案由调用方以 `labels` 传入而**不在组件内部查 i18n** —— 家族里四种 i18n 取法
// （点路径字典 / 模块函数 / 行内双语 / 无字典）各不相同，组件内部查表就会逼出
// 四份几乎一样的副本。传进来之后这份文件在六款 React 产品里逐字相同。
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import {
  ensurePaletteStyles,
  filterCommands,
  moveActive,
  type PaletteCommand,
} from "../family-core";

interface CommandPaletteProps {
  commands: PaletteCommand[];
  labels: {
    /** 输入框占位符，同时作 dialog 的无障碍名。 */
    placeholder: string;
    /** 无匹配项时的空态文案。 */
    empty: string;
  };
}

/** 截图夹具：headless 无法模拟按键，CI 用 `?cmdk=1` 让面板展开。生产环境无副作用。 */
function initialOpen(): boolean {
  if (typeof window === "undefined") return false;
  return new URLSearchParams(window.location.search).has("cmdk");
}

export function CommandPalette({ commands, labels }: CommandPaletteProps) {
  const [open, setOpen] = useState(initialOpen);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const filtered = useMemo(() => filterCommands(commands, query), [commands, query]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // 中文输入法选词时按 Enter 也会冒泡到这里 —— 不拦就是「选个字顺手执行了
      // 一条命令」。keyCode 229 是老 WebView2 在组合态下的兜底（isComposing 未必为真）。
      if (e.isComposing || e.keyCode === 229) return;
      const cmd = e.metaKey || e.ctrlKey;
      if (cmd && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((v) => !v);
        return;
      }
      if (!open) return;
      if (e.key === "Escape") {
        e.preventDefault();
        setOpen(false);
        return;
      }
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setActive((i) => moveActive(i, 1, filtered.length));
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setActive((i) => moveActive(i, -1, filtered.length));
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        const picked = filtered[active];
        if (picked) {
          close();
          picked.run();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  function close() {
    setOpen(false);
    setQuery("");
    setActive(0);
  }

  useEffect(() => {
    if (!open) return;
    ensurePaletteStyles();
    inputRef.current?.focus();
  }, [open]);

  useEffect(() => {
    setActive(0);
  }, [query]);

  if (!open) return null;

  return (
    <div className="cmdk-overlay" onMouseDown={close} role="presentation">
      <div
        className="cmdk-dialog"
        onMouseDown={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={labels.placeholder}
      >
        <input
          ref={inputRef}
          className="cmdk-input"
          type="text"
          value={query}
          spellCheck={false}
          autoComplete="off"
          placeholder={labels.placeholder}
          onChange={(e) => setQuery(e.target.value)}
        />
        {filtered.length === 0 ? (
          <div className="cmdk-empty">{labels.empty}</div>
        ) : (
          <ul className="cmdk-list">
            {filtered.map((c, i) => (
              <Fragment key={c.id}>
                {c.group && c.group !== filtered[i - 1]?.group ? (
                  <li className="cmdk-group">{c.group}</li>
                ) : null}
                <li
                  className="cmdk-item"
                  aria-selected={i === active}
                  onMouseEnter={() => setActive(i)}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    close();
                    c.run();
                  }}
                >
                  <span className="cmdk-title">{c.title}</span>
                  {c.hint ? <span className="cmdk-hint">{c.hint}</span> : null}
                </li>
              </Fragment>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
