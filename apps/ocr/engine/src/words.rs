//! Per-word boxes: the port of `cal_rec_boxes`.
//!
//! The recogniser yields, per line, the decoded text plus which network steps
//! produced which character. This module turns that into a quad per word
//! (per character for CJK) in the original image: cells across the crop's
//! width, CJK and latin sized by their own average cell width, overlap
//! adjusted, then mapped back through the crop's homography.

/// One decoded step's contribution, as `get_word_info` groups them.
pub struct WordInfo {
    /// Total network steps for this line (the cell-count denominator).
    pub col_num: usize,
    /// Groups of characters: CJK runs per character, latin runs per word.
    pub word_list: Vec<Vec<char>>,
    /// Network column index of each character in each group.
    pub word_col_list: Vec<Vec<usize>>,
    /// "cn" or "en&num" per group.
    pub state_list: Vec<String>,
}

fn is_cjk(c: char) -> bool {
    ('\u{4e00}'..='\u{9fff}').contains(&c)
}

/// `get_word_info`: group decoded characters into words, recording each
/// character's column. A group breaks when the script class changes or when
/// the gap between consecutive decoded columns exceeds four steps.
pub fn get_word_info(text: &[char], selection: &[usize]) -> (Vec<Vec<char>>, Vec<Vec<usize>>, Vec<String>) {
    let mut word_list = Vec::new();
    let mut word_col_list = Vec::new();
    let mut state_list = Vec::new();
    if selection.is_empty() {
        return (word_list, word_col_list, state_list);
    }
    // col_width[0] is the run-up before the first decoded column, capped by
    // the kind of character that starts the line.
    let mut col_width = vec![0f64; selection.len()];
    for i in 1..selection.len() {
        col_width[i] = (selection[i] - selection[i - 1]) as f64;
    }
    let first = text.first().copied().unwrap_or('a');
    col_width[0] = 3.0f64.min(if is_cjk(first) { 3.0 } else { 2.0 }).min(selection[0] as f64);

    let mut state: Option<String> = None;
    let mut word_content: Vec<char> = Vec::new();
    let mut word_col_content: Vec<usize> = Vec::new();
    for (ci, &ch) in text.iter().enumerate() {
        let c_state = if is_cjk(ch) { "cn" } else { "en&num" }.to_string();
        if state.is_none() {
            state = Some(c_state.clone());
        }
        let cur = state.clone().unwrap();
        if cur != c_state || col_width[ci] > 4.0 {
            if !word_content.is_empty() {
                word_list.push(word_content.clone());
                word_col_list.push(word_col_content.clone());
                state_list.push(cur.clone());
                word_content.clear();
                word_col_content.clear();
            }
            state = Some(c_state.clone());
        }
        word_content.push(ch);
        word_col_content.push(selection[ci]);
    }
    if !word_content.is_empty() {
        word_list.push(word_content);
        word_col_list.push(word_col_content);
        state_list.push(state.unwrap());
    }
    (word_list, word_col_list, state_list)
}

/// 从识别原文与解码列还原行文本：词组切分不变，只在拉丁词之间补空格。
pub fn line_text(text: &str, selection: &[usize]) -> String {
    let chars: Vec<char> = text.chars().collect();
    let (word_list, word_col_list, _) = get_word_info(&chars, selection);
    if word_list.is_empty() {
        return text.to_string();
    }
    let words: Vec<String> = word_list.iter().map(|w| w.iter().collect()).collect();
    restore_with_columns(&words, &word_col_list)
}

/// 英文词间空格恢复。
///
/// 识别器对拉丁文的词边界有两路信号：显式空格字符，以及解码列间距
/// （`get_word_info` 里 `col_width > 4` 的切分）。后者只影响词框，不会让
/// 文本多出空格 —— 一旦模型没吐空格字符，`Rocktier Write` 就被拼成
/// `RocktierWrite`。这里在**词组之间**补回一个空格：
///   - 两侧都是拉丁/数字（任一侧含 CJK 就不补，中文排版本不加空格）；
///   - 边界两侧已有空白或标点时不补，避免 `444` + `,` 变成 `444 ,`。
pub fn restore_latin_spaces(words: &[String]) -> String {
    restore_with_columns(words, &[])
}

/// 带列信息的版本：`line_text` 用它判断「这里到底是词间空隙，还是词内被
/// 拆开的假空隙」。没有列信息时退化为纯文本规则（`restore_latin_spaces`）。
fn restore_with_columns(words: &[String], cols: &[Vec<usize>]) -> String {
    let mut out = String::new();
    let mut prev_idx: Option<usize> = None;
    for (i, w) in words.iter().enumerate() {
        if w.is_empty() {
            continue;
        }
        if let Some(pi) = prev_idx {
            if needs_space(&words[pi], w, cols.get(pi), cols.get(i)) {
                out.push(' ');
            }
        }
        out.push_str(w);
        prev_idx = Some(i);
    }
    out
}

fn needs_space(
    prev: &str,
    next: &str,
    prev_cols: Option<&Vec<usize>>,
    next_cols: Option<&Vec<usize>>,
) -> bool {
    let (Some(pc), Some(nc)) = (prev.chars().last(), next.chars().next()) else {
        return false;
    };
    if pc.is_whitespace()
        || nc.is_whitespace()
        || is_cjk(pc)
        || is_cjk(nc)
        || is_punct(pc)
        || is_punct(nc)
    {
        return false;
    }
    // 「Invoice 2 0 48」：数字被按列拆开时不能插空格。
    if pc.is_ascii_digit() && nc.is_ascii_digit() {
        return false;
    }
    // 「H A R B O U R」：全大写字距拉开时每个字母成了独立组，
    // 两两相邻的单字母大写之间不补空格。
    if is_single_upper(prev) && is_single_upper(next) {
        return false;
    }
    // 有列信息时再核一次间距：词内被阈值误拆的组（如「volu mes」）
    // 间隙远小于真实词距，按局部字符步长比较后不补空格。
    if let (Some(pcols), Some(ncols)) = (prev_cols, next_cols) {
        if let (Some(&plast), Some(&nfirst)) = (pcols.last(), ncols.first()) {
            let gap = nfirst as f64 - plast as f64;
            if gap <= 4.0 {
                return false;
            }
            let advance = group_advance(pcols)
                .or_else(|| group_advance(ncols))
                .unwrap_or(1.0);
            if gap < 2.0 * advance {
                return false;
            }
        }
    }
    true
}

fn is_single_upper(w: &str) -> bool {
    let mut it = w.chars();
    match (it.next(), it.next()) {
        (Some(c), None) => c.is_ascii_uppercase(),
        _ => false,
    }
}

fn group_advance(cols: &[usize]) -> Option<f64> {
    if cols.len() < 2 {
        return None;
    }
    Some((cols[cols.len() - 1] - cols[0]) as f64 / (cols.len() - 1) as f64)
}

fn is_punct(c: char) -> bool {
    matches!(c, ',' | '.' | ';' | ':' | '!' | '?' | ')' | ']' | '}' | '|' | '"' | '\'' | '、' | '，' | '。' | '；' | '：' | '！' | '？')
}

/// A word's box in the crop's coordinate frame, before the trip back.
struct CropWord {
    text: String,
    x0: f64,
    x1: f64,
}

/// `cal_ocr_word_box` + `adjust_box_overlap`, on a crop of width `w`.
///
/// y 方向不参与计算：word box 的高度就是 crop 高度，`CropWord` 也没有 y 字段。
/// PaddleOCR 原版里对称保留的 `bbox_y_start/end` 在这里是死变量（只被赋值、
/// 从不被读），已删 —— 留着会让读者以为 y 范围在别处生效。
fn cal_word_boxes(
    text: &[char],
    w: usize,
    info: &WordInfo,
) -> Vec<CropWord> {
    let bbox_x_start = 0.0f64;
    let bbox_x_end = w as f64;
    let cell_width = (bbox_x_end - bbox_x_start) / info.col_num as f64;

    let mut cn_widths: Vec<f64> = Vec::new();
    let mut en_widths: Vec<f64> = Vec::new();
    let mut cn_cols: Vec<usize> = Vec::new();
    let mut en_cols: Vec<usize> = Vec::new();
    let mut cn_content: Vec<char> = Vec::new();
    let mut en_content: Vec<char> = Vec::new();

    // cal_char_width: the average cell width of one multi-column word.
    let char_width = |cols: &[usize]| -> Option<f64> {
        if cols.len() < 2 {
            return None;
        }
        Some((cols[cols.len() - 1] - cols[0]) as f64 * cell_width / (cols.len() - 1) as f64)
    };

    for ((word, cols), state) in info.word_list.iter().zip(&info.word_col_list).zip(&info.state_list) {
        if let Some(cw) = char_width(cols) {
            if state == "cn" {
                cn_widths.push(cw);
            } else {
                en_widths.push(cw);
            }
        }
        if state == "cn" {
            cn_cols.extend(cols.iter().copied());
            cn_content.extend(word.iter().copied());
        } else {
            en_cols.extend(cols.iter().copied());
            en_content.extend(word.iter().copied());
        }
    }

    let mut out: Vec<CropWord> = Vec::new();
    let mut cal_box = |cols: &[usize], widths: &[f64], content: &[char]| {
        if cols.is_empty() {
            return;
        }
        let avg_char_width = if !widths.is_empty() {
            widths.iter().sum::<f64>() / widths.len() as f64
        } else {
            (bbox_x_end - bbox_x_start) / text.len().max(1) as f64
        };
        for &center_idx in cols {
            let center_x = (center_idx as f64 + 0.5) * cell_width;
            let cell_x_start =
                (center_x - avg_char_width / 2.0).max(0.0).floor() as i64 as f64 + bbox_x_start;
            let cell_x_end = (center_x + avg_char_width / 2.0)
                .min(bbox_x_end - bbox_x_start)
                .floor() as i64 as f64
                + bbox_x_start;
            out.push(CropWord {
                text: String::new(),
                x0: cell_x_start,
                x1: cell_x_end,
            });
        }
        // Content follows the same order as the boxes.
        let mut ci = out.len() - cols.len();
        for ch in content {
            if let Some(cw) = out.get_mut(ci) {
                cw.text.push(*ch);
            }
            ci += 1;
        }
    };
    cal_box(&cn_cols, &cn_widths, &cn_content);
    cal_box(&en_cols, &en_widths, &en_content);

    // Word boxes come out CJK-first and latin-second; re-sort by x.
    // total_cmp：见 det.rs 的说明 —— 畸形框坐标可能是 NaN，不能 panic。
    out.sort_by(|a, b| a.x0.total_cmp(&b.x0));

    // adjust_box_overlap: split any overlap evenly between neighbours.
    for i in 0..out.len().saturating_sub(1) {
        let (before, after) = out.split_at_mut(i + 1);
        let cur = &mut before[i];
        let nxt = &mut after[0];
        if cur.x1 > nxt.x0 {
            let distance = cur.x1 - nxt.x0;
            cur.x1 -= distance / 2.0;
            nxt.x0 += distance - distance / 2.0;
        }
    }
    out
}

/// Order four points top-left, top-right, bottom-right, bottom-left. The
/// sum/diff trick orders rectangles; anything else falls back to an angular
/// sort around the centroid.
fn order_points(pts: Vec<(f64, f64)>) -> [(f64, f64); 4] {
    let cx = pts.iter().map(|p| p.0).sum::<f64>() / pts.len() as f64;
    let cy = pts.iter().map(|p| p.1).sum::<f64>() / pts.len() as f64;
    let mut sorted = pts;
    sorted.sort_by(|a, b| {
        let aa = (a.0 - cx).atan2(a.1 - cy);
        let bb = (b.0 - cx).atan2(b.1 - cy);
        aa.total_cmp(&bb)
    });
    // Angular sort runs clockwise-from-south in image coordinates; rotate so
    // the smallest-sum point (top-left) leads.
    let lead = sorted
        .iter()
        .enumerate()
        .min_by(|a, b| {
            let sa = a.1 .0 + a.1 .1;
            let sb = b.1 .0 + b.1 .1;
            sa.total_cmp(&sb)
        })
        .unwrap()
        .0;
    let mut out = [(0.0, 0.0); 4];
    for k in 0..4 {
        out[k] = sorted[(lead + k) % 4];
    }
    out
}

/// Map a point from the crop's frame back to the original image through the
/// inverse of the crop's homography. `quad` is the detection box.
fn crop_to_image(pt: (f64, f64), quad: &[(f64, f64); 4], crop_w: f64, crop_h: f64, direction: &str) -> (f64, f64) {
    let (mut px, mut py) = pt;
    if direction == "h" {
        // Undo np.rot90's counter-clockwise turn: rotate clockwise about the
        // origin, then shift onto the crop's width.
        let (nx, ny) = (-py, px);
        px = nx + crop_w;
        py = ny;
    }
    // The crop's own frame, normalised to its top-left corner.
    let left = quad
        .iter()
        .map(|p| p.0)
        .fold(f64::MAX, f64::min);
    let top = quad
        .iter()
        .map(|p| p.1)
        .fold(f64::MAX, f64::min);
    let s: [(f64, f64); 4] = [
        (quad[0].0 - left, quad[0].1 - top),
        (quad[1].0 - left, quad[1].1 - top),
        (quad[2].0 - left, quad[2].1 - top),
        (quad[3].0 - left, quad[3].1 - top),
    ];
    let d = [(0.0, 0.0), (crop_w, 0.0), (crop_w, crop_h), (0.0, crop_h)];
    let inv = crate::pipeline::homography(&d, &s);
    let den = inv[6] * px + inv[7] * py + 1.0;
    let x = (inv[0] * px + inv[1] * py + inv[2]) / den + left;
    let y = (inv[3] * px + inv[4] * py + inv[5]) / den + top;
    (x, y)
}

/// The full pass: text, word info and crop geometry in, word quads in the
/// original image out.
pub fn word_boxes(
    text: &str,
    selection: &[usize],
    steps: usize,
    crop: (usize, usize),
    quad: &[(f64, f64); 4],
) -> Vec<(String, [(i64, i64); 4])> {
    let chars: Vec<char> = text.chars().collect();
    // get_word_info runs on the decoded text and selection; the cell-count
    // denominator is the full step count, blanks included.
    let (word_list, word_col_list, state_list) = get_word_info(&chars, selection);
    let info = WordInfo {
        col_num: steps.max(1),
        word_list,
        word_col_list,
        state_list,
    };
    let (crop_w, crop_h) = (crop.0 as f64, crop.1 as f64);
    let direction = if crop_h / crop_w >= 1.5 { "h" } else { "w" };
    let words = cal_word_boxes(&chars, crop.0, &info);
    let mut out = Vec::new();
    for cw in words {
        if cw.text.is_empty() || cw.x1 <= cw.x0 {
            continue;
        }
        let corners = [
            (cw.x0, 0.0),
            (cw.x1, 0.0),
            (cw.x1, crop_h),
            (cw.x0, crop_h),
        ];
        let mapped: Vec<(f64, f64)> = corners
            .iter()
            .map(|&(x, y)| crop_to_image((x, y), quad, crop_w, crop_h, direction))
            .collect();
        let ordered = order_points(mapped);
        let conv: [(i64, i64); 4] = ordered.map(|(x, y)| (x.round() as i64, y.round() as i64));
        out.push((cw.text.clone(), conv));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 英文行：模型只给列间距、没吐空格字符时，词与词之间必须补回空格。
    /// 修复前 `line_text` 直接返回原文，这条会红（`RocktierWrite`）。
    #[test]
    fn latin_words_regain_gaps() {
        let text = "RocktierWrite";
        // 8 个字符铺满 40 列，词边界在 t|W 之间留了 6 列空隙。
        let selection = vec![1, 2, 3, 4, 5, 6, 7, 8, 15, 16, 17, 18, 19];
        assert_eq!(line_text(text, &selection), "Rocktier Write");
    }

    #[test]
    fn existing_spaces_are_not_doubled() {
        let text = "The keeper";
        let selection = vec![1, 2, 3, 6, 7, 8, 9, 10, 11, 12];
        assert_eq!(line_text(text, &selection), "The keeper");
    }

    #[test]
    fn cjk_boundaries_get_no_spaces() {
        let text = "库存汇总";
        let selection = vec![1, 5, 9, 13];
        assert_eq!(line_text(text, &selection), "库存汇总");
    }

    #[test]
    fn punctuation_is_not_pushed_away() {
        // 逗号前不补空格；CJK 与拉丁交界也不补。
        assert_eq!(restore_latin_spaces(&["444".into(), ",".into(), "元".into()]), "444,元");
        assert_eq!(restore_latin_spaces(&["Total".into(), ":".into(), "475".into()]), "Total:475");
    }

    /// 阶段 346 P2-2：数字串被按列拆开时不得插空格（`2 0 48` → `2048`）。
    #[test]
    fn digit_groups_merge_without_spaces() {
        assert_eq!(
            restore_latin_spaces(&["2".into(), "0".into(), "48".into()]),
            "2048"
        );
        assert_eq!(
            restore_latin_spaces(&["Invoice".into(), "2048".into(), "117".into()]),
            "Invoice 2048 117"
        );
    }

    /// 阶段 346 P2-2：全大写单词被字距拆成单字母组时不补空格（`H A R B O U R`）。
    #[test]
    fn spaced_capitals_join() {
        let words: Vec<String> = "HARBOUR".chars().map(|c| c.to_string()).collect();
        assert_eq!(restore_latin_spaces(&words), "HARBOUR");
    }

    /// 阶段 346 P2-2：词内误拆（列距 5、字符步长 3）不补空格；
    /// 真实词距（列距 7）仍补。
    #[test]
    fn in_word_split_needs_real_gap() {
        let text = "volumes";
        // v o l u | m e s：边界 10→15 只差 5 列，按步长 3 判定为词内。
        let tight = vec![1, 4, 7, 10, 15, 18, 21];
        assert_eq!(line_text(text, &tight), "volumes");
        // 边界 10→17 差 7 列，超过 2× 步长，判定为真实词距。
        let wide = vec![1, 4, 7, 10, 17, 20, 23];
        assert_eq!(line_text(text, &wide), "volu mes");
    }
}
