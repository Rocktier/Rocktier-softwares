//! 单元格读数保真判据：一条文本喂进来，判断它一旦被当成数字保存会不会读不回原样。
//!
//! 真源在此。此前这套规则长在 `apps/table/src-tauri/src/engine.rs`（列类型预检），
//! 而 Web 单点工具需要同一判据的另一个消费方；两处各写一份必然漂移，
//! 故整体上收到本 crate，Table 改 path 依赖调用（2026-12-20）。
//!
//! 判据本身来自「CSV 直接双击进表格软件」的事故形态：15 位以上有效数字被
//! IEEE-754 双精度截断、前导零被吞、`2025-01-02` 被认成日期、`1E5` 被认成科学计数。

/// 返回需要按文本保护的规则名；`None` 表示可按普通值处理。
pub fn protection_reason(value: &str) -> Option<&'static str> {
    let text = value.trim();
    if text.is_empty() {
        return None;
    }
    if text.len() >= 2 && text.starts_with('0') && text.bytes().all(|b| b.is_ascii_digit()) {
        return Some("LEADING_ZERO");
    }
    if text.len() >= 16 && text.bytes().all(|b| b.is_ascii_digit()) {
        return Some("LONG_DIGITS");
    }
    if is_plain_number(text) {
        return None;
    }
    if looks_like_date_or_sci(text) {
        return Some("DATE_OR_SCIENTIFIC");
    }
    None
}

/// 有效数字位数（前导零与末尾零不计）；非数字字面量返回 `None`。
pub fn numeric_literal_digits(value: &str) -> Option<usize> {
    let text = value.trim();
    let core = text
        .strip_prefix('-')
        .or_else(|| text.strip_prefix('+'))
        .unwrap_or(text);
    let mut parts = core.split('.');
    let int_part = parts.next().unwrap_or("");
    let frac_part = parts.next();
    if parts.next().is_some() {
        return None;
    }
    if !int_part.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let frac = match frac_part {
        Some(part) => {
            if part.is_empty() || !part.bytes().all(|b| b.is_ascii_digit()) {
                return None;
            }
            part
        }
        None => "",
    };
    if int_part.is_empty() && frac.is_empty() {
        return None;
    }
    let int_sig = int_part.trim_start_matches('0').len();
    let frac_sig = frac.trim_end_matches('0').trim_start_matches('0').len();
    Some(int_sig + frac_sig)
}

/// 双精度只有约 15 位有效数字，超过就会静默改掉末位。
pub fn has_precision_risk(value: &str) -> bool {
    matches!(numeric_literal_digits(value), Some(digits) if digits > 15)
}

/// 能安全存成数字的普通十进制字面量（≤15 位有效数字、无前导零、无指数）。
pub fn is_plain_number(value: &str) -> bool {
    let bytes = value.as_bytes();
    if bytes.is_empty() {
        return false;
    }
    let mut i = 0usize;
    if bytes[0] == b'-' {
        i = 1;
    }
    let int_start = i;
    while i < bytes.len() && bytes[i].is_ascii_digit() {
        i += 1;
    }
    if i == int_start {
        return false;
    }
    let int_part = &value[int_start..i];
    if int_part.len() > 1 && int_part.starts_with('0') {
        return false;
    }
    let mut frac_part = "";
    if i < bytes.len() && bytes[i] == b'.' {
        i += 1;
        let frac_start = i;
        while i < bytes.len() && bytes[i].is_ascii_digit() {
            i += 1;
        }
        if i == frac_start {
            return false;
        }
        frac_part = &value[frac_start..i];
    }
    if i != bytes.len() {
        return false;
    }
    let int_sig = int_part.trim_start_matches('0').len();
    let frac_sig = frac_part.trim_end_matches('0').trim_start_matches('0').len();
    int_sig + frac_sig <= 15
}

/// 形如日期或科学计数法的串（`2025-01-02` / `0012-03` / `1E5`）。
pub fn looks_like_date_or_sci(value: &str) -> bool {
    let bytes = value.as_bytes();
    if bytes.is_empty() {
        return false;
    }
    let mut i = 0usize;
    if matches!(bytes.get(i).copied(), Some(b'+') | Some(b'-')) {
        i += 1;
    }
    let mant_start = i;
    while i < bytes.len() && (bytes[i].is_ascii_digit() || bytes[i] == b'.') {
        i += 1;
    }
    if i > mant_start && i < bytes.len() && (bytes[i] == b'e' || bytes[i] == b'E') {
        let mantissa = &value[mant_start..i];
        if mantissa.bytes().any(|b| b.is_ascii_digit()) {
            i += 1;
            if matches!(bytes.get(i).copied(), Some(b'+') | Some(b'-')) {
                i += 1;
            }
            let exp_start = i;
            while i < bytes.len() && bytes[i].is_ascii_digit() {
                i += 1;
            }
            if i > exp_start && i == bytes.len() {
                return true;
            }
        }
    }
    let mut groups = 1usize;
    let mut separators = 0usize;
    let mut digits = 0usize;
    for &b in bytes {
        if b.is_ascii_digit() {
            digits += 1;
            if digits > 4 {
                return false;
            }
        } else if matches!(b, b'-' | b'/' | b'.' | b':') {
            if digits == 0 {
                return false;
            }
            separators += 1;
            groups += 1;
            digits = 0;
            if groups > 3 {
                return false;
            }
        } else {
            return false;
        }
    }
    separators > 0 && digits > 0
}

/// 已经存成 `<v>` 数字的单元格能否安全读回文本。
///
/// 与 [`protection_reason`] 的差别不是口径松紧，而是**信息量**：数字单元格里
/// 前导零早已丢失（`001234` 只剩 `1234`），照抄 `protection_reason` 会把
/// `<v>` 的字面量当成原始输入。所以这里只认「纯十进制字面量」，指数写法
/// （`1.2345E+15`）直接跳过——它的末位已经被改过，写回文本只是把错值钉住，
/// 那件事该由列类型预检去做，不由 rescue 冒充。
pub fn numeric_lock_reason(value: &str) -> Option<&'static str> {
    if !is_plain_numeric_literal(value) {
        return None;
    }
    protection_reason(value)
        .or_else(|| has_precision_risk(value).then_some("LONG_DIGITS"))
}

/// `123` / `-1.5` 这类无指数、无分组分隔符的十进制字面量。
fn is_plain_numeric_literal(value: &str) -> bool {
    let text = value.trim();
    let core = text.strip_prefix('-').unwrap_or(text);
    if core.is_empty() || core.starts_with('.') || core.ends_with('.') {
        return false;
    }
    let mut digits = 0usize;
    let mut dots = 0usize;
    for b in core.bytes() {
        if b.is_ascii_digit() {
            digits += 1;
        } else if b == b'.' {
            dots += 1;
        } else {
            return false;
        }
    }
    digits > 0 && dots <= 1
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 与 Table 原单测逐条对齐：上收过程不得改变任何一条判定的结果。
    #[test]
    fn text_protection_classifier_matches_prd_rules() {
        assert_eq!(protection_reason("001234"), Some("LEADING_ZERO"));
        assert_eq!(protection_reason("0"), None);
        assert_eq!(protection_reason("1234567890123456"), Some("LONG_DIGITS"));
        assert_eq!(protection_reason("123456789012345"), None);
        assert_eq!(protection_reason("1E5"), Some("DATE_OR_SCIENTIFIC"));
        assert_eq!(protection_reason("0012-03"), Some("DATE_OR_SCIENTIFIC"));
        assert_eq!(protection_reason("2025-01-02"), Some("DATE_OR_SCIENTIFIC"));
        assert_eq!(protection_reason("hello"), None);
        assert_eq!(protection_reason("1234.50"), None);
    }

    #[test]
    fn numeric_cells_only_lock_recoverable_literals() {
        // 16 位订单号：真被截断，必须锁
        assert_eq!(
            numeric_lock_reason("1234567890123456"),
            Some("LONG_DIGITS")
        );
        // 15 位以内且无小数：原样可读回，不动
        assert_eq!(numeric_lock_reason("123456789012345"), None);
        // 有效数字 16 位的小数：末位已丢，同样锁
        assert_eq!(numeric_lock_reason("123456789012345.6"), Some("LONG_DIGITS"));
        // 指数写法：跳过，不冒充能还原
        assert_eq!(numeric_lock_reason("1.2345E+15"), None);
        // 前导零在数字单元格里已不存在（存储层就是 1234）
        assert_eq!(numeric_lock_reason("1234"), None);
        // 普通小数与负数
        assert_eq!(numeric_lock_reason("-12.5"), None);
        assert_eq!(numeric_lock_reason("0.5"), None);
    }

    #[test]
    fn literal_gate_rejects_things_that_are_not_numbers() {
        assert_eq!(numeric_lock_reason(""), None);
        assert_eq!(numeric_lock_reason("2025-01-02"), None);
        assert_eq!(numeric_lock_reason("1,234,567,890,123,456"), None);
        assert_eq!(numeric_lock_reason("."), None);
        assert_eq!(numeric_lock_reason("1."), None);
    }
}
