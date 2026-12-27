<script lang="ts">
  import { tick } from "svelte";
  import { app, closeSearch, setSearchTarget } from "../lib/state.svelte";
  import { t } from "../lib/i18n.svelte";
  import { buildTextIndex, searchTextIndex, type TextMatch } from "../lib/search";

  let inputEl: HTMLInputElement | undefined = $state();
  let query = $state("");
  let activeIndex = $state(0);

  const index = $derived.by(() => {
    void app.hidden.size;
    return buildTextIndex(app.scene?.meta.texts ?? [], app.activeLayout, app.hidden);
  });
  const results = $derived(searchTextIndex(index, query, 80));

  $effect(() => {
    if (!app.searchOpen) return;
    void app.searchFocusTick;
    void tick().then(() => {
      inputEl?.focus();
      inputEl?.select();
    });
  });

  function partList(text: string, ranges: Array<[number, number]>) {
    const out: Array<{ text: string; hit: boolean }> = [];
    let at = 0;
    for (const [s, e] of ranges) {
      const start = Math.max(at, Math.min(text.length, s));
      const end = Math.max(start, Math.min(text.length, e));
      if (start > at) out.push({ text: text.slice(at, start), hit: false });
      if (end > start) out.push({ text: text.slice(start, end), hit: true });
      at = Math.max(at, end);
    }
    if (at < text.length) out.push({ text: text.slice(at), hit: false });
    return out;
  }

  function layerName(layer: number): string {
    return app.scene?.meta.layers[layer]?.name ?? "";
  }

  function selectMatch(m: TextMatch) {
    activeIndex = results.findIndex((r) => r.id === m.id);
    setSearchTarget({
      id: m.id,
      text: m.text,
      layer: m.layer,
      minX: m.bbox.minX,
      minY: m.bbox.minY,
      maxX: m.bbox.maxX,
      maxY: m.bbox.maxY,
    });
  }

  function onKeydown(e: KeyboardEvent) {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closeSearch();
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (results.length) activeIndex = (activeIndex + 1) % results.length;
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (results.length) activeIndex = (activeIndex - 1 + results.length) % results.length;
    } else if (e.key === "Enter") {
      const m = results[Math.min(Math.max(0, activeIndex), Math.max(0, results.length - 1))];
      if (m) {
        e.preventDefault();
        selectMatch(m);
      }
    }
  }
</script>

{#if app.searchOpen && app.scene}
  <aside class="search-panel" role="search" aria-label={t("searchTitle")}>
    <div class="search-head">
      <span class="search-title">{t("searchTitle")}</span>
      <span class="search-count">{results.length}</span>
      <button class="search-close" onclick={closeSearch} aria-label={t("searchClose")} title={t("searchClose")}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
          <path d="M6 6l12 12M18 6L6 18" />
        </svg>
      </button>
    </div>
    <input
      bind:this={inputEl}
      class="panel-search search-input"
      type="search"
      placeholder={t("searchPlaceholder")}
      aria-label={t("searchPlaceholder")}
      autocomplete="off"
      spellcheck="false"
      bind:value={query}
      oninput={() => (activeIndex = 0)}
      onkeydown={onKeydown}
    />
    {#if !query.trim()}
      <div class="search-empty">{t("searchHint")}</div>
    {:else if results.length === 0}
      <div class="search-empty">{t("searchEmpty")}</div>
    {:else}
      <div class="search-results" role="listbox" aria-label={t("searchResults")}>
        {#each results as m, i (m.id)}
          {@const segs = partList(m.text, m.ranges)}
          <button
            class="search-result"
            class:active={i === activeIndex}
            role="option"
            aria-selected={i === activeIndex}
            title={m.text}
            onclick={() => selectMatch(m)}
          >
            <span class="search-result-text">
              {#each segs as seg}<span class:search-hit={seg.hit}>{seg.text}</span>{/each}
            </span>
            <span class="search-result-meta">{layerName(m.layer)}</span>
          </button>
        {/each}
      </div>
    {/if}
  </aside>
{/if}
