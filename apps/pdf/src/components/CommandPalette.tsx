// 命令面板（⌘K）。家族统一形态：过滤与导航算法、样式都由 packages/core-ui 提供，
// 这里只负责渲染与命令清单。
//
// 命令清单从**菜单动作分发**那一份来（App.tsx 里 switch(e.payload) 的那串），
// 不另起一套动作实现 —— 否则面板里「导出 PDF」和菜单里「导出 PDF」早晚走出两种行为。
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { t, useUiLang } from "../i18n";
import {
  ensurePaletteStyles,
  filterCommands,
  moveActive,
  type PaletteCommand,
} from "../family-core";

interface CommandPaletteProps {
  commands: PaletteCommand[];
}

/** 截图夹具：headless 无法模拟按键，CI 用 `?cmdk=1` 让面板展开。生产环境无副作用。 */
function initialOpen(): boolean {
  if (typeof window === "undefined") return false;
  return new URLSearchParams(window.location.search).has("cmdk");
}

export function CommandPalette({ commands }: CommandPaletteProps) {
  useUiLang(); // 语言切换时命令标题要跟着变
  const [open, setOpen] = useState(initialOpen);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const filtered = useMemo(() => filterCommands(commands, query), [commands, query]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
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
        aria-label={t("cmdk.placeholder")}
      >
        <input
          ref={inputRef}
          className="cmdk-input"
          type="text"
          value={query}
          spellCheck={false}
          autoComplete="off"
          placeholder={t("cmdk.placeholder")}
          onChange={(e) => setQuery(e.target.value)}
        />
        {filtered.length === 0 ? (
          <div className="cmdk-empty">{t("cmdk.empty")}</div>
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
