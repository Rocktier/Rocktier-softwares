import { useEffect, useRef, useState } from 'react';
import { useI18n, useT } from '../i18n';
import { nextLampState, BREATH_DONE_MS, type BreathLampState } from '../family-core';
import type { AnnotTool, DocumentInfo } from '../types';
import {
  IconCompress,
  IconCrop,
  IconExportImages,
  IconExtractImage,
  IconFlatten,
  IconForm,
  IconHighlight,
  IconImagesToPdf,
  IconInfo,
  IconLock,
  IconLongImage,
  IconMarkdown,
  IconMerge,
  IconMinus,
  IconMore,
  IconNote,
  IconOpen,
  IconPlus,
  IconRedact,
  IconRedo,
  IconRotateLeft,
  IconRotateRight,
  IconSave,
  IconSearch,
  IconSign,
  IconSpread,
  IconSplit,
  IconStamp,
  IconStrikeout,
  IconSun,
  IconUnderline,
  IconUndo,
  Logo,
} from './Logo';

interface ToolbarProps {
  doc: DocumentInfo | null;
  busy: boolean;
  zoom: number;
  spread: boolean;
  theme: 'light' | 'dark';
  markupTool: AnnotTool | null;
  onMarkupTool: (tool: AnnotTool | null) => void;
  redactActive: boolean;
  onRedactTool: () => void;
  onOpen: () => void;
  onSave: () => void;
  onSaveAs: () => void;
  onMerge: () => void;
  onSplit: () => void;
  onStamp: () => void;
  onExportImages: () => void;
  onExportLongImage: () => void;
  /** 提取页面里内嵌的原图（与"导出图片"渲染页面是两件事）。 */
  onExtractImages: () => void;
  onImageify: () => void;
  onImagesToPdf: () => void;
  onCrop: () => void;
  onMetadata: () => void;
  onReveal: () => void;
  canReopenLast: boolean;
  onReopenLast: () => void;
  onSign: () => void;
  /** 数字签名（密码学）—— 与上面那个图片印章是两回事。 */
  onDigitalSign: () => void;
  /** 签名引擎在不在包里：不在就禁用入口，并在 title 里说明原因。 */
  signEngineAvailable: boolean;
  onSecurity: () => void;
  onCompress: () => void;
  onMarkdown: () => void;
  onForm: () => void;
  /** 压平：把表单域/签名栏/批注烧进页面，压完不可再编辑。 */
  onFlatten: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onRotate: (degrees: number) => void;
  onFind: () => void;
  onToggleSpread: () => void;
  onZoom: (zoom: number) => void;
  onToggleTheme: () => void;
}

const ZOOM_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3];

/**
 * 外壳顶部：一行自述（产品名 + 一句话 + 当前文件），一行页面/标注工具。
 *
 * 页面优先：带文字的按钮只留「打开 / 保存 / 另存为 / 数字签名」，
 * 其余低频能力收进「更多」菜单与右侧检查器。这里只决定入口的位置，
 * 所有 action 仍由 App 传入，未接管任何业务逻辑。
 */
export function Toolbar({
  doc,
  busy,
  zoom,
  spread,
  theme,
  markupTool,
  onMarkupTool,
  redactActive,
  onRedactTool,
  onOpen,
  onSave,
  onSaveAs,
  onMerge,
  onSplit,
  onStamp,
  onExportImages,
  onExportLongImage,
  onExtractImages,
  onImageify,
  onImagesToPdf,
  onCrop,
  onMetadata,
  onReveal,
  canReopenLast,
  onReopenLast,
  onSign,
  onDigitalSign,
  signEngineAvailable,
  onSecurity,
  onCompress,
  onMarkdown,
  onForm,
  onFlatten,
  onUndo,
  onRedo,
  onRotate,
  onFind,
  onToggleSpread,
  onZoom,
  onToggleTheme,
}: ToolbarProps) {
  const t = useT();
  const { lang, setLang } = useI18n();
  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useRef<HTMLDivElement>(null);

  /* 窄窗（≤1180px，与 .tool-label 收起的断点一致）：合并/拆分/旋转/查找
     从 dock 收进「更多」菜单。此前这一排会在 900–1150px 折成两行，
     第二行只剩「更多」和缩放、中间大片留白，并遮挡文档。 */
  const [narrow, setNarrow] = useState(
    () => window.matchMedia('(max-width: 1180px)').matches
  );
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 1180px)');
    const sync = () => setNarrow(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  /* 抬头呼吸灯三档：忙碌时快呼吸，忙转闲那一拍常亮 3s 再回空闲（规范 v2 §5.1）。
     语义在共享层 nextLampState，这里只负责定时器。 */
  const [lamp, setLamp] = useState<BreathLampState>('idle');
  useEffect(() => {
    setLamp((p) => nextLampState(p, busy));
    if (busy) return;
    const id = setTimeout(() => setLamp((s) => (s === 'done' ? 'idle' : s)), BREATH_DONE_MS);
    return () => clearTimeout(id);
  }, [busy]);

  // 菜单：点外面或按 Esc 收起。没有焦点陷阱 —— 菜单里全是普通按钮，
  // Tab 顺序天然接回工具条。
  useEffect(() => {
    if (!moreOpen) return;
    const onPointer = (e: MouseEvent) => {
      if (!moreRef.current?.contains(e.target as Node)) setMoreOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMoreOpen(false);
    };
    document.addEventListener('mousedown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [moreOpen]);

  /** 菜单项触发后先收起菜单，动作本身仍走 App 的回调。 */
  const pick = (run: () => void) => () => {
    setMoreOpen(false);
    run();
  };

  const stepZoom = (direction: 1 | -1) => {
    const index = ZOOM_STEPS.findIndex((z) => Math.abs(z - zoom) < 0.001);
    if (index === -1) {
      // Current zoom is off-preset: snap to the nearest step in that direction.
      const next =
        direction === 1
          ? ZOOM_STEPS.find((z) => z > zoom)
          : [...ZOOM_STEPS].reverse().find((z) => z < zoom);
      if (next) onZoom(next);
      return;
    }
    const next = ZOOM_STEPS[Math.min(ZOOM_STEPS.length - 1, Math.max(0, index + direction))];
    if (next !== zoom) onZoom(next);
  };

  const toggleMarkup = (tool: AnnotTool) => () =>
    onMarkupTool(markupTool === tool ? null : tool);

  return (
    <>
      <header className="topbar">
        <div className="brand">
          <Logo size={22} />
          <span className="brand-name">Rocktier PDF</span>
          <span className="breath-lamp" data-state={lamp} aria-hidden="true">
            <span className="breath-lamp-core" />
          </span>
        </div>
        <span className="brand-tagline">{t('tagline')}</span>

        {doc ? (
          <div className="topbar-file-wrap">
            <span className="topbar-file" title={doc.path}>
              {doc.name}
            </span>
            {doc.dirty ? (
              <span
                className="topbar-dirty"
                role="img"
                aria-label={t('status.unsaved')}
                title={t('status.unsaved')}
              />
            ) : null}
            {doc.path ? (
              <button
                type="button"
                className="topbar-reveal"
                onClick={onReveal}
                disabled={busy}
                title={t('toolbar.reveal')}
                aria-label={t('toolbar.reveal')}
              >
                <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
                  <polyline points="15 3 21 3 21 9" />
                  <line x1="10" y1="14" x2="21" y2="3" />
                </svg>
              </button>
            ) : null}
          </div>
        ) : null}

        <div className="topbar-spacer" />

        {doc ? (
          <>
            <button className="btn" onClick={onOpen} disabled={busy}>
              <IconOpen />
              {t('toolbar.open')}
            </button>
            {/* 只读（已签名）文档原地保存必然被后端 SIGNED_READ_ONLY 拒掉，
                所以这里禁用；「另存为」保持可用 —— 那正是取可编辑副本的合法路径。 */}
            <button
              className="btn"
              onClick={onSave}
              disabled={busy || doc.readOnly}
              title={doc.readOnly ? t('error.signedReadOnly') : undefined}
            >
              <IconSave />
              {t('toolbar.save')}
            </button>
            <button className="btn btn-quiet" onClick={onSaveAs} disabled={busy}>
              {t('toolbar.saveAs')}
            </button>
            <button
              className="btn btn-primary"
              onClick={onDigitalSign}
              disabled={busy || !signEngineAvailable}
              title={signEngineAvailable ? t('toolbar.digitalSign') : t('dsign.engineMissing')}
            >
              <IconSign />
              {t('toolbar.digitalSign')}
            </button>
          </>
        ) : (
          <button className="btn btn-primary" onClick={onOpen} disabled={busy}>
            <IconOpen />
            {t('toolbar.open')}
          </button>
        )}

        {/* Tahoe 分段操作胶囊组（规范 v2 §5.3）：主题与语言两枚同属「本机偏好」，
            收进一条胶囊、中间一道 1px 竖线，免得顶栏右侧散成两颗孤立按钮。 */}
        <div className="cap-group">
          {/* 家族唯一主题按钮：.icon-btn（28×28 + 40px 命中区），两态 light ⇄ dark。
              2026-11-15 二次简化：固定一枚太阳，颜色随主题走（currentColor），
              当前档位由角标 + title/aria 说明。 */}
          <button
            className="icon-btn"
            data-mode={theme}
            onClick={onToggleTheme}
            title={`${t('toolbar.theme')} · ${t(`theme.mode.${theme}`)}`}
            aria-label={`${t('toolbar.theme')}: ${t(`theme.mode.${theme}`)}`}
          >
            <IconSun />
          </button>

          <span className="cap-sep" aria-hidden="true" />

          {/* 语言切换：固定一枚地球（2026-11-15 用户令：去掉 A，只留地球），
              en/zh 对切，与主题按钮同款交互。 */}
          <button
            className="icon-btn"
            onClick={() => setLang(lang === 'en' ? 'zh' : 'en')}
            title={t('toolbar.language')}
            aria-label={t('toolbar.language')}
          >
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <circle cx="12" cy="12" r="9" />
              <ellipse cx="12" cy="12" rx="3.8" ry="9" />
              <path d="M3 12h18" />
            </svg>
          </button>
        </div>
      </header>

      <div className="toolstrip tool-dock" role="toolbar" aria-label={t('toolbar.toolsLabel')}>
        {(() => {
          const undoTitle = doc?.undoLabel
            ? t('toolbar.undoNamed', { action: t(`history.${doc.undoLabel}`) })
            : t('toolbar.undo');
          const redoTitle = doc?.redoLabel
            ? t('toolbar.redoNamed', { action: t(`history.${doc.redoLabel}`) })
            : t('toolbar.redo');
          return (
            <>
              <button
                className="tool"
                onClick={onUndo}
                disabled={!doc || busy || !doc.undoLabel}
                title={undoTitle}
                aria-label={undoTitle}
              >
                <IconUndo />
              </button>
              <button
                className="tool"
                onClick={onRedo}
                disabled={!doc || busy || !doc.redoLabel}
                title={redoTitle}
                aria-label={redoTitle}
              >
                <IconRedo />
              </button>
            </>
          );
        })()}

        <span className="tool-sep" />

        {/* 2026-12-05：互斥标注工具收进一体化分段控件，不再是一排独立边框按钮。 */}
        <div className="tool-segment" role="group" aria-label={t('toolbar.toolsLabel')}>
        <button
          className="tool"
          aria-pressed={markupTool === 'highlight'}
          onClick={toggleMarkup('highlight')}
          disabled={!doc || busy}
          title={t('markup.highlight')}
          aria-label={t('markup.highlight')}
        >
          <IconHighlight />
          <span className="tool-label">{t('markup.highlight')}</span>
        </button>
        <button
          className="tool"
          aria-pressed={markupTool === 'underline'}
          onClick={toggleMarkup('underline')}
          disabled={!doc || busy}
          title={t('markup.underline')}
          aria-label={t('markup.underline')}
        >
          <IconUnderline />
          <span className="tool-label">{t('markup.underline')}</span>
        </button>
        <button
          className="tool"
          aria-pressed={markupTool === 'strikeout'}
          onClick={toggleMarkup('strikeout')}
          disabled={!doc || busy}
          title={t('markup.strikeout')}
          aria-label={t('markup.strikeout')}
        >
          <IconStrikeout />
          <span className="tool-label">{t('markup.strikeout')}</span>
        </button>
        <button
          className="tool"
          aria-pressed={markupTool === 'note'}
          onClick={toggleMarkup('note')}
          disabled={!doc || busy}
          title={t('markup.note')}
          aria-label={t('markup.note')}
        >
          <IconNote />
          <span className="tool-label">{t('markup.note')}</span>
        </button>
        {/* 图片印章（视觉图章，不是密码学签名）。数字签名在顶栏与检查器。 */}
        <button
          className="tool"
          aria-pressed={markupTool === 'sign'}
          onClick={onSign}
          disabled={!doc || busy}
          title={t('sign.tooltip')}
          aria-label={t('toolbar.sign')}
        >
          <IconSign />
          <span className="tool-label">{t('toolbar.sign')}</span>
        </button>
        <button
          className="tool tool-danger"
          aria-pressed={redactActive}
          onClick={onRedactTool}
          disabled={!doc || busy}
          title={t('redact.toolbar')}
          aria-label={t('redact.toolbar')}
        >
          <IconRedact />
          <span className="tool-label">{t('redact.toolbar')}</span>
        </button>
        </div>

        {!narrow ? (
          <>
            <span className="tool-sep" />

            <button
              className="tool"
              onClick={onFind}
              disabled={!doc || busy}
              title={t('toolbar.find')}
              aria-label={t('toolbar.find')}
            >
              <IconSearch />
            </button>

            <span className="tool-sep" />

            {/* 合并 / 拆分（R5）：图标本身可读（箭头汇入 / 剪切分离），降为纯图标。
                降权不是藏起来 —— 它们仍在常显位，只是不再和标注工具抢同一档视觉权重；
                带文字的常显位留给五个易混的标注工具。窄窗时这四枚连同查找一起
                收进「更多」菜单，dock 保持单行。 */}
            <button
              className="tool"
              onClick={onMerge}
              disabled={busy}
              title={t('toolbar.merge')}
              aria-label={t('toolbar.merge')}
            >
              <IconMerge />
            </button>
            <button
              className="tool"
              onClick={onSplit}
              disabled={!doc || busy}
              title={t('toolbar.split')}
              aria-label={t('toolbar.split')}
            >
              <IconSplit />
            </button>
            <button
              className="tool"
              onClick={() => onRotate(-90)}
              disabled={!doc || busy}
              title={t('toolbar.rotateLeft')}
              aria-label={t('toolbar.rotateLeft')}
            >
              <IconRotateLeft />
            </button>
            <button
              className="tool"
              onClick={() => onRotate(90)}
              disabled={!doc || busy}
              title={t('toolbar.rotateRight')}
              aria-label={t('toolbar.rotateRight')}
            >
              <IconRotateRight />
            </button>
          </>
        ) : null}

        <span className="tool-sep" />

        {/* 低频工具收进菜单：页码/水印、压缩、密码、表单、Markdown、导出图片、图片转 PDF。 */}
        <div className="menu-wrap" ref={moreRef}>
          <button
            className="tool"
            aria-haspopup="menu"
            aria-expanded={moreOpen}
            onClick={() => setMoreOpen((v) => !v)}
            title={t('toolbar.more')}
            aria-label={t('toolbar.more')}
          >
            <IconMore />
          </button>
          {moreOpen ? (
            /* 12 项平铺 = 「雾里一排点」（R5）。分三组：改页面 / 改文档 / 导出转换。
               组标题只做视觉分区与 a11y 归组，不是可点项 —— 菜单项一件没少，
               menu-click 闸门数的还是原来那些入口。 */
            <div className="menu" role="menu">
              <div className="menu-section" role="group" aria-label={t('toolbar.groupPages')}>
                <div className="menu-section-title">{t('toolbar.groupPages')}</div>
                {/* 窄窗时 dock 里收起的五枚（查找/合并/拆分/旋转）在这里复现，
                    保证任何宽度下都有入口。 */}
                {narrow ? (
                  <>
                    <button
                      className="menu-item"
                      role="menuitem"
                      onClick={pick(onFind)}
                      disabled={!doc || busy}
                    >
                      <IconSearch />
                      {t('toolbar.find')}
                    </button>
                    <button
                      className="menu-item"
                      role="menuitem"
                      onClick={pick(onMerge)}
                      disabled={busy}
                    >
                      <IconMerge />
                      {t('toolbar.merge')}
                    </button>
                    <button
                      className="menu-item"
                      role="menuitem"
                      onClick={pick(onSplit)}
                      disabled={!doc || busy}
                    >
                      <IconSplit />
                      {t('toolbar.split')}
                    </button>
                    <button
                      className="menu-item"
                      role="menuitem"
                      onClick={pick(() => onRotate(-90))}
                      disabled={!doc || busy}
                    >
                      <IconRotateLeft />
                      {t('toolbar.rotateLeft')}
                    </button>
                    <button
                      className="menu-item"
                      role="menuitem"
                      onClick={pick(() => onRotate(90))}
                      disabled={!doc || busy}
                    >
                      <IconRotateRight />
                      {t('toolbar.rotateRight')}
                    </button>
                  </>
                ) : null}
                <button
                  className="menu-item"
                  role="menuitem"
                  onClick={pick(onStamp)}
                  disabled={!doc || busy}
                >
                  <IconStamp />
                  {t('toolbar.stamp')}
                </button>
                <button
                  className="menu-item"
                  role="menuitem"
                  onClick={pick(onCrop)}
                  disabled={!doc || busy}
                >
                  <IconCrop />
                  {t('toolbar.crop')}
                </button>
                <button
                  className="menu-item"
                  role="menuitem"
                  onClick={pick(onCompress)}
                  disabled={!doc || busy}
                >
                  <IconCompress />
                  {t('toolbar.compress')}
                </button>
              </div>

              <div className="menu-section" role="group" aria-label={t('toolbar.groupDoc')}>
                <div className="menu-section-title">{t('toolbar.groupDoc')}</div>
                <button
                  className="menu-item"
                  role="menuitem"
                  onClick={pick(onSecurity)}
                  disabled={!doc || busy}
                >
                  <IconLock />
                  {t('toolbar.security')}
                </button>
                <button
                  className="menu-item"
                  role="menuitem"
                  onClick={pick(onForm)}
                  disabled={!doc || busy}
                >
                  <IconForm />
                  {t('toolbar.fillForm')}
                </button>
                {/* 压平和填表是一对反操作：一个让字段可改，一个把字段钉死。 */}
                <button
                  className="menu-item"
                  role="menuitem"
                  onClick={pick(onFlatten)}
                  disabled={!doc || busy}
                >
                  <IconFlatten />
                  {t('toolbar.flatten')}
                </button>
                {/* 文档属性与上面的逐页操作不是一类，放本组末位。 */}
                <button
                  className="menu-item"
                  role="menuitem"
                  onClick={pick(onMetadata)}
                  disabled={!doc || busy}
                >
                  <IconInfo />
                  {t('toolbar.metadata')}
                </button>
                <button
                  className="menu-item"
                  role="menuitem"
                  onClick={pick(onReveal)}
                  disabled={!doc || !doc.path || busy}
                >
                  <IconOpen />
                  {t('toolbar.reveal')}
                </button>
                <button
                  className="menu-item"
                  role="menuitem"
                  onClick={pick(onReopenLast)}
                  disabled={!canReopenLast || busy}
                >
                  <IconUndo />
                  {t('toolbar.reopenLast')}
                </button>
              </div>

              <div className="menu-section" role="group" aria-label={t('toolbar.groupExport')}>
                <div className="menu-section-title">{t('toolbar.groupExport')}</div>
                <button
                  className="menu-item"
                  role="menuitem"
                  onClick={pick(onExportImages)}
                  disabled={!doc || busy}
                >
                  <IconExportImages />
                  {t('toolbar.exportImages')}
                </button>
                <button
                  className="menu-item"
                  role="menuitem"
                  onClick={pick(onExportLongImage)}
                  disabled={!doc || busy}
                >
                  <IconLongImage />
                  {t('toolbar.exportLongImage')}
                </button>
                {/* 「导出图片」把页面渲染成图，「提取内嵌图片」取的是原图像素 —— 
                    名字必须能一眼分开，否则用户会以为同一件事有两个入口。 */}
                <button
                  className="menu-item"
                  role="menuitem"
                  onClick={pick(onExtractImages)}
                  disabled={!doc || busy}
                >
                  <IconExtractImage />
                  {t('toolbar.extractImages')}
                </button>
                <button
                  className="menu-item"
                  role="menuitem"
                  onClick={pick(onMarkdown)}
                  disabled={!doc || busy}
                >
                  <IconMarkdown />
                  {t('toolbar.markdown')}
                </button>
                <button
                  className="menu-item"
                  role="menuitem"
                  onClick={pick(onImageify)}
                  disabled={!doc || busy}
                >
                  <IconImagesToPdf />
                  {t('toolbar.imageify')}
                </button>
                <button
                  className="menu-item"
                  role="menuitem"
                  onClick={pick(onImagesToPdf)}
                  disabled={busy}
                >
                  <IconImagesToPdf />
                  {t('toolbar.imagesToPdf')}
                </button>
              </div>
            </div>
          ) : null}
        </div>

        <span className="tool-sep" />

        {/* 双页并排（双页阅读模式）：默认单页不变，开启后按书页对显示当前页+下一页。 */}
        <button
          className="tool"
          aria-pressed={spread}
          onClick={onToggleSpread}
          disabled={!doc || busy}
          title={spread ? t('viewer.single') : t('viewer.spread')}
          aria-label={spread ? t('viewer.single') : t('viewer.spread')}
        >
          <IconSpread />
        </button>

        <div className="zoom">
          <button
            className="tool"
            onClick={() => stepZoom(-1)}
            disabled={!doc}
            title={t('zoom.out')}
            aria-label={t('zoom.out')}
          >
            <IconMinus />
          </button>
          <span className="zoom-value">{Math.round(zoom * 100)}%</span>
          <button
            className="tool"
            onClick={() => stepZoom(1)}
            disabled={!doc}
            title={t('zoom.in')}
            aria-label={t('zoom.in')}
          >
            <IconPlus />
          </button>
        </div>
      </div>
    </>
  );
}
