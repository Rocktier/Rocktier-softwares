<!--
  命令面板（⌘K）。家族统一形态：过滤与导航算法、样式都由 packages/core-ui 提供，
  这里只负责渲染与命令清单。

  与五款 React 产品的同款组件形状一致，只是模板换成 Svelte —— JSX 与 Svelte 模板
  不能共享，能共享的那部分（filterCommands / moveActive / COMMAND_PALETTE_CSS）
  已经在共享层里。
-->
<script lang="ts">
  import { ensurePaletteStyles, filterCommands, moveActive, type PaletteCommand } from "../family-core";
  import { t } from "../lib/i18n.svelte";

  let { commands }: { commands: PaletteCommand[] } = $props();

  /** 截图夹具：headless 无法模拟按键，CI 用 `?cmdk=1` 让面板展开。生产环境无副作用。 */
  const initialOpen =
    typeof window !== "undefined" && new URLSearchParams(window.location.search).has("cmdk");

  let open = $state(initialOpen);
  let query = $state("");
  let active = $state(0);
  let inputEl = $state<HTMLInputElement | null>(null);

  const filtered = $derived(filterCommands(commands, query));

  function close() {
    open = false;
    query = "";
    active = 0;
  }

  function onKey(e: KeyboardEvent) {
    const cmd = e.metaKey || e.ctrlKey;
    if (cmd && e.key.toLowerCase() === "k") {
      e.preventDefault();
      open = !open;
      return;
    }
    if (!open) return;
    if (e.key === "Escape") {
      e.preventDefault();
      open = false;
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      active = moveActive(active, 1, filtered.length);
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      active = moveActive(active, -1, filtered.length);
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
  }

  $effect(() => {
    if (!open) return;
    ensurePaletteStyles();
    inputEl?.focus();
  });
</script>

<svelte:window onkeydown={onKey} />

{#if open}
  <div class="cmdk-overlay" role="presentation" onmousedown={close}>
    <div
      class="cmdk-dialog"
      role="dialog"
      aria-modal="true"
      aria-label={t("cmdkPlaceholder")}
      onmousedown={(e) => e.stopPropagation()}
    >
      <input
        bind:this={inputEl}
        class="cmdk-input"
        type="text"
        value={query}
        spellcheck="false"
        autocomplete="off"
        placeholder={t("cmdkPlaceholder")}
        oninput={(e) => {
          query = (e.currentTarget as HTMLInputElement).value;
          // 过滤结果一变，选中项必须回到第一条：否则过滤到只剩一条时回车会打空。
          active = 0;
        }}
      />
      {#if filtered.length === 0}
        <div class="cmdk-empty">{t("cmdkEmpty")}</div>
      {:else}
        <ul class="cmdk-list">
          {#each filtered as c, i (c.id)}
            {#if c.group && c.group !== filtered[i - 1]?.group}
              <li class="cmdk-group">{c.group}</li>
            {/if}
            <li
              class="cmdk-item"
              aria-selected={i === active}
              onmouseenter={() => (active = i)}
              onmousedown={(e) => {
                e.preventDefault();
                close();
                c.run();
              }}
            >
              <span class="cmdk-title">{c.title}</span>
              {#if c.hint}<span class="cmdk-hint">{c.hint}</span>{/if}
            </li>
          {/each}
        </ul>
      {/if}
    </div>
  </div>
{/if}
