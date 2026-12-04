import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { t, tp } from "../i18n";
import { pickOnThisDay } from "../utils/otd";

/* 「那年今日」—— 打开今天的日记时，把往年同一天写过的东西摆出来。

   为什么只在这一天做：日记的价值随时间增长，但用户不会主动翻三年前的
   某一天。今天是个提示器 —— 只有「与今天同月同日」才不需要用户先想起
   去翻哪一天。这也是本款唯一一处「日期巧合」驱动的入口。

   数据全部来自已有的 list_diaries（日期、标题、字数）与 load_diary（正文），
   不新增 Rust 命令：往年同日的条目一年最多一条，逐条解密读正文在本地
   是毫秒级，为此加一个后端聚合命令不划算。

   不读正文的替代方案是只显示「320 字」，那样卡片等于没有信息量 ——
   用户点进去之前完全不知道值不值得看。摘要取首 60 字符，剥掉 HTML。 */

/** list_diaries 的返回形状（Rust 侧 DiarySummary，snake_case 原样过来）。 */
interface DiarySummary {
  date: string;
  title?: string | null;
  word_count: number;
}

interface Past {
  date: string;
  year: string;
  excerpt: string;
  words: number;
}

/** 一年最多一条，三年封顶：再多就不是「那年今日」而是一个列表视图了。 */
const MAX_ITEMS = 3;
const EXCERPT_LEN = 60;

interface Props {
  /** 当前编辑器正在看的日期（YYYY-MM-DD）。 */
  date: string;
  /** 只在 date 就是今天时显示。由调用方算（Editor 拿不到「今天」的权威定义）。 */
  isToday: boolean;
  /** 当前语言：切换语言要立刻反映在年份写法上，所以当参数传而不在组件内订阅。 */
  locale: string;
  /** 点一条 → 打开那天的日记。 */
  onOpen: (date: string) => void;
}

export default function OnThisDay({ date, isToday, locale, onOpen }: Props) {
  const [items, setItems] = useState<Past[] | null>(null);

  useEffect(() => {
    if (!isToday) {
      setItems(null);
      return;
    }
    let cancelled = false;

    invoke<DiarySummary[]>("list_diaries")
      .then(async (list) => {
        const hits = pickOnThisDay(list, date, MAX_ITEMS);

        const withText = await Promise.all(
          hits.map(async (d) => {
            /* 单条读失败不该让整块消失 —— 正文读不到就退回标题/字数。 */
            const entry = await invoke<{ content: string } | null>("load_diary", { date: d.date }).catch(
              () => null,
            );
            return {
              date: d.date,
              year: d.date.slice(0, 4),
              excerpt: stripHtml(entry?.content ?? "").slice(0, EXCERPT_LEN),
              words: d.word_count,
            };
          }),
        );
        if (!cancelled) setItems(withText);
      })
      .catch(() => {
        if (!cancelled) setItems([]);
      });

    return () => {
      cancelled = true;
    };
  }, [date, isToday]);

  /* 没有往年同日内容时整块不出现。空壳卡片比没有更糟：
     它每年只会对「用满一年以上」的用户有内容，新用户不该看见一个永远空着的框。 */
  if (!items || items.length === 0) return null;

  const yearText = (y: string) => (locale === "zh-CN" ? `${y} 年` : y);

  return (
    <div className="onthisday" role="group" aria-label={t("otd.label")}>
      <span className="otd-label">{t("otd.label")}</span>
      <span className="otd-items">
        {items.map((it) => (
          <button
            key={it.date}
            type="button"
            className="otd-item"
            onClick={() => onOpen(it.date)}
            title={t("otd.openHint", { date: it.date })}
          >
            <span className="otd-year">{yearText(it.year)}</span>
            <span className="otd-excerpt">
              {it.excerpt || t("otd.noText")}
            </span>
            <span className="otd-words">{tp("otd.words", it.words)}</span>
          </button>
        ))}
      </span>
    </div>
  );
}

/** 剥标签 + 收空白。与 Editor 里那份同形，但两者的容错取舍不同：
    Editor 的数字要精确到「用户看到的字数」，这里只要一句能读的摘要，
    所以实体不解码、只做空白折叠。 */
function stripHtml(html: string): string {
  return html
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
