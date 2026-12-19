import { useT } from '../i18n';
import { sizeCompare } from '../utils';

interface ResultSummaryProps {
  /** 输入体积。拿不到时只报产物体积 —— 没有基线就不虚构百分比。 */
  before: number | null;
  /** 产物体积（多文件时是总和）。后端 stat 失败为 0 → 整条对比不渲染。 */
  after: number;
  /** 产物文件数；>1 时把「这是几个文件加起来」写在数字后面。 */
  fileCount?: number;
  /** 一键接力：把结果装进当前窗口继续编辑。缺省则只显示对比。 */
  onOpen?: () => void;
  /** 多产物时按钮必须说清打开的是哪一个。 */
  openLabel?: string;
}

/**
 * 生成新文件之后的收尾条：体积前后对比 + 「在当前窗口打开结果继续编辑」。
 *
 * 它替代的是「toast 一闪而过」：压缩/合并/拆分的产物是一个**新文件**，
 * 用户的下一步通常就是接着处理它，而 toast 3 秒就没了，接力等于没有。
 * 所以这个组件出现在结果还留在眼前的地方（对话框/面板的完成态），
 * 并且带 `role="status"` —— 数字是这一轮操作的结论，不是背景装饰。
 */
export function ResultSummary({
  before,
  after,
  fileCount = 1,
  onOpen,
  openLabel,
}: ResultSummaryProps) {
  const t = useT();
  const cmp = sizeCompare(before, after);
  if (!cmp) return null;

  return (
    <div className="result-strip" role="status">
      <div className="result-sizes">
        <span className="mono">{cmp.sizes}</span>
        {cmp.delta ? (
          <span className={`result-delta mono${cmp.grew ? ' is-up' : ''}`}>{cmp.delta}</span>
        ) : null}
        {fileCount > 1 ? (
          <span className="result-count">{t('result.files', { count: fileCount })}</span>
        ) : null}
      </div>
      {onOpen ? (
        <button type="button" className="btn btn-primary btn-sm" onClick={onOpen}>
          {openLabel ?? t('result.relay')}
        </button>
      ) : null}
    </div>
  );
}
