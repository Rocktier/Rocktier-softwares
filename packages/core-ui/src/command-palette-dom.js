/**
 * 命令面板（Cmd/Ctrl+K）—— **原生 JS / 无构建**版。
 *
 * 为什么另有一份：
 * OCR 的前端是 `frontendDist: "../ui"` 的静态目录，靠 `<script src>` 依次加载，
 * 没有打包器、没有 TS —— `packages/core-ui/src/command-palette.ts` 里的
 * `export interface` 它一行都吃不到。Pic2Webp 虽然过了 Vite，但也**不跨仓库根
 * 引文件**：一旦 `packages/` 改动把构建带崩，本地没有 node_modules、只能等 CI 报红。
 * 所以两款各存一份本文件的**逐字副本**，由 `core-ui-contract` 判据 5 比对
 * 副本 md5 与 CSS 常量，任何一边单独改动都会红。
 *
 * 为什么写成 IIFE 而不是 ESM：
 * OCR 用 `<script src>`（classic），Pic2Webp 用 `import`（module）。同一段文件
 * 文本被两种方式加载时，只有把导出挂到 globalThis 才两边都成立。
 *
 * 渲染用 innerHTML + textContent：命令标题是用户可见文案（可能含 `<>`），
 * 一律走 textContent，不拼进 HTML 字符串。
 */
(function (g) {
  "use strict";

  /** 面板外观。与 packages/core-ui/src/command-palette.ts 的常量逐字相同（闸门比对）。 */
  var COMMAND_PALETTE_CSS = `
.cmdk-overlay {
  position: fixed;
  inset: 0;
  z-index: 900;
  display: flex;
  align-items: flex-start;
  justify-content: center;
  padding-top: 14vh;
  background: var(--overlay-scrim, rgba(0, 0, 0, 0.42));
  -webkit-backdrop-filter: blur(var(--glass-blur, 12px));
  backdrop-filter: blur(var(--glass-blur, 12px));
  animation: cmdk-fade var(--dur-enter, 140ms) ease-out;
}
.cmdk-dialog {
  width: min(560px, 86vw);
  max-height: 60vh;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--bg-secondary);
  color: var(--text-primary);
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-md);
  box-shadow: 0 24px 60px var(--shadow);
  animation: cmdk-rise var(--dur-enter, 160ms) cubic-bezier(0.22, 1, 0.36, 1);
}
.cmdk-input {
  flex: none;
  width: 100%;
  box-sizing: border-box;
  padding: 14px 16px;
  font-size: 15px;
  color: var(--text-primary);
  background: transparent;
  border: 0;
  border-bottom: 1px solid var(--border);
  outline: none;
}
.cmdk-input::placeholder { color: var(--text-tertiary); }
.cmdk-list {
  flex: 1 1 auto;
  min-height: 0;
  margin: 0;
  padding: 6px;
  overflow-y: auto;
  list-style: none;
}
.cmdk-group {
  padding: 8px 10px 4px;
  font-size: 11px;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--text-tertiary);
}
.cmdk-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  font-size: 13px;
  color: var(--text-secondary);
  cursor: pointer;
}
.cmdk-item[aria-selected="true"] {
  /* 选中必须有两个通道：深色档阴影为 none，只靠底色会看不出来（R4 判据） */
  color: var(--text-primary);
  background: var(--bg-primary);
  box-shadow: inset 0 0 0 1px var(--border-hover);
}
.cmdk-title { flex: 1 1 auto; }
.cmdk-hint {
  flex: none;
  font-size: 11px;
  color: var(--text-tertiary);
  font-variant-numeric: tabular-nums;
}
.cmdk-empty {
  padding: 22px 16px;
  text-align: center;
  font-size: 12px;
  color: var(--text-tertiary);
}
@keyframes cmdk-fade { from { opacity: 0; } to { opacity: 1; } }
@keyframes cmdk-rise { from { opacity: 0; transform: translateY(-6px); } to { opacity: 1; transform: none; } }
@media (prefers-reduced-motion: reduce) {
  .cmdk-overlay, .cmdk-dialog { animation: none; }
}
`;

  var injected = false;

  /** 注入面板样式。幂等；没有 document（单测 / SSR）时直接返回。 */
  function ensurePaletteStyles(doc) {
    if (injected) return;
    var d = doc || (typeof document !== "undefined" ? document : null);
    if (!d) return;
    var id = "rocktier-cmdk-styles";
    if (d.getElementById(id)) {
      injected = true;
      return;
    }
    var el = d.createElement("style");
    el.id = id;
    el.textContent = COMMAND_PALETTE_CSS;
    d.head.appendChild(el);
    injected = true;
  }

  /**
   * 过滤。空查询返回全部（保持原顺序 —— 排序权在各款手里）。
   * 多词按 AND，命中面覆盖标题、快捷键提示、分组名与别名。
   */
  function filterCommands(commands, query) {
    var q = String(query || "").trim().toLowerCase();
    if (!q) return commands;
    var tokens = q.split(/\s+/).filter(Boolean);
    return commands.filter(function (c) {
      var hay = [c.title, c.hint || "", c.group || ""]
        .concat(c.keywords || [])
        .join(" ")
        .toLowerCase();
      return tokens.every(function (tok) {
        return hay.indexOf(tok) !== -1;
      });
    });
  }

  /** 上下移动选中项，两端循环。空列表返回 0 而不是抛错。 */
  function moveActive(index, delta, length) {
    if (length <= 0) return 0;
    return (((index + delta) % length) + length) % length;
  }

  /**
   * 挂载面板。
   *
   * @param {object} opts
   * @param {Array|Function} opts.commands 命令数组，或返回命令数组的函数
   *        （传函数时每次打开都重取，切语言后标题才是新的）
   * @param {Function} opts.labels 返回 `{ placeholder, empty }` 的函数
   * @param {Document} [opts.doc]
   * @returns {{open:Function, close:Function, toggle:Function, refresh:Function, destroy:Function}}
   */
  function mountCommandPalette(opts) {
    var doc = opts.doc || (typeof document !== "undefined" ? document : null);
    if (!doc) {
      return {
        open: function () {},
        close: function () {},
        toggle: function () {},
        refresh: function () {},
        destroy: function () {},
      };
    }

    var getCommands =
      typeof opts.commands === "function" ? opts.commands : function () { return opts.commands; };
    var getLabels =
      typeof opts.labels === "function"
        ? opts.labels
        : function () { return opts.labels || { placeholder: "", empty: "" }; };

    var overlay = null;
    var inputEl = null;
    var listEl = null;
    var emptyEl = null;
    var isOpen = false;
    var query = "";
    var active = 0;

    function current() {
      return getCommands() || [];
    }
    function filtered() {
      return filterCommands(current(), query);
    }

    function build() {
      overlay = doc.createElement("div");
      overlay.className = "cmdk-overlay";
      overlay.setAttribute("role", "presentation");
      overlay.addEventListener("mousedown", close);

      var dialog = doc.createElement("div");
      dialog.className = "cmdk-dialog";
      dialog.setAttribute("role", "dialog");
      dialog.setAttribute("aria-modal", "true");
      dialog.addEventListener("mousedown", function (e) { e.stopPropagation(); });

      inputEl = doc.createElement("input");
      inputEl.className = "cmdk-input";
      inputEl.type = "text";
      inputEl.spellcheck = false;
      inputEl.autocomplete = "off";
      inputEl.addEventListener("input", function () {
        query = inputEl.value;
        active = 0;
        paint();
      });

      listEl = doc.createElement("ul");
      listEl.className = "cmdk-list";
      emptyEl = doc.createElement("div");
      emptyEl.className = "cmdk-empty";
      emptyEl.hidden = true;

      dialog.appendChild(inputEl);
      dialog.appendChild(listEl);
      dialog.appendChild(emptyEl);
      overlay.appendChild(dialog);
      doc.body.appendChild(overlay);
    }

    function paint() {
      var labels = getLabels();
      overlay.setAttribute("aria-label", labels.placeholder);
      inputEl.setAttribute("placeholder", labels.placeholder);
      inputEl.setAttribute("aria-label", labels.placeholder);
      emptyEl.textContent = labels.empty;

      var items = filtered();
      listEl.textContent = "";
      var prevGroup = null;
      items.forEach(function (c, i) {
        if (c.group && c.group !== prevGroup) {
          var gh = doc.createElement("li");
          gh.className = "cmdk-group";
          gh.textContent = c.group;
          listEl.appendChild(gh);
        }
        prevGroup = c.group || null;

        var li = doc.createElement("li");
        li.className = "cmdk-item";
        li.setAttribute("aria-selected", i === active ? "true" : "false");
        li.addEventListener("mouseenter", function () {
          if (active === i) return;
          active = i;
          paint();
        });
        li.addEventListener("mousedown", function (e) {
          e.preventDefault();
          close();
          c.run();
        });

        var title = doc.createElement("span");
        title.className = "cmdk-title";
        title.textContent = c.title;
        li.appendChild(title);
        if (c.hint) {
          var hint = doc.createElement("span");
          hint.className = "cmdk-hint";
          hint.textContent = c.hint;
          li.appendChild(hint);
        }
        listEl.appendChild(li);
      });

      var isEmpty = items.length === 0;
      emptyEl.hidden = !isEmpty;
      listEl.hidden = isEmpty;
      if (!isEmpty) {
        var sel = listEl.querySelector('.cmdk-item[aria-selected="true"]');
        if (sel && typeof sel.scrollIntoView === "function") {
          sel.scrollIntoView({ block: "nearest" });
        }
      }
    }

    function open() {
      if (!overlay) build();
      isOpen = true;
      query = "";
      active = 0;
      inputEl.value = "";
      ensurePaletteStyles(doc);
      paint();
      overlay.hidden = false;
      inputEl.focus();
    }

    function close() {
      if (!overlay) return;
      isOpen = false;
      overlay.hidden = true;
      if (doc.activeElement === inputEl) inputEl.blur();
    }

    function toggle() {
      if (isOpen) close();
      else open();
    }

    /** 外部改了语言 / 命令集之后调用：面板开着就重绘。 */
    function refresh() {
      if (isOpen) paint();
    }

    function onKey(e) {
      // 中文输入法选词时按 Enter 也会冒泡到这里 —— 不拦就是「选个字顺手执行了
      // 一条命令」。keyCode 229 是老 WebView2 在组合态下的兜底（isComposing 未必为真）。
      if (e.isComposing || e.keyCode === 229) return;
      var cmd = e.metaKey || e.ctrlKey;
      if (cmd && String(e.key).toLowerCase() === "k") {
        e.preventDefault();
        toggle();
        return;
      }
      if (!isOpen) return;
      if (e.key === "Escape") {
        e.preventDefault();
        close();
        return;
      }
      var items = filtered();
      if (e.key === "ArrowDown") {
        e.preventDefault();
        active = moveActive(active, 1, items.length);
        paint();
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        active = moveActive(active, -1, items.length);
        paint();
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        var picked = items[active];
        if (picked) {
          close();
          picked.run();
        }
      }
    }

    doc.addEventListener("keydown", onKey);

    /* 截图夹具：headless 无法模拟按键，CI 用 `?cmdk=1` 让面板展开。
       位置检索在 tauri:// 下可用；拿不到就忽略。 */
    try {
      if (new URLSearchParams(g.location.search).has("cmdk")) open();
    } catch (e) {
      /* ignore */
    }

    return {
      open: open,
      close: close,
      toggle: toggle,
      refresh: refresh,
      destroy: function () {
        doc.removeEventListener("keydown", onKey);
        if (overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay);
        overlay = null;
        inputEl = null;
        listEl = null;
        emptyEl = null;
        isOpen = false;
      },
    };
  }

  g.FamilyCommandPalette = {
    COMMAND_PALETTE_CSS: COMMAND_PALETTE_CSS,
    ensurePaletteStyles: ensurePaletteStyles,
    filterCommands: filterCommands,
    moveActive: moveActive,
    mountCommandPalette: mountCommandPalette,
  };
})(typeof globalThis !== "undefined" ? globalThis : this);
