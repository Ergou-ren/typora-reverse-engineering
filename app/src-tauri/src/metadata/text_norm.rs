//! Selective Unicode NFKC and cross-line text normalization for PDF search
//! indexing and matching, preserving a byte-level map back to original offsets.
//!
//! Normalizes the exact same selective NFKC ranges as PDF excerpts
//! (U+2E80..=U+2EFF CJK Radicals Supplement, U+2F00..=U+2FDF Kangxi Radicals,
//! U+F900..=U+FAFF CJK Compatibility Ideographs, U+FB00..=U+FB06 Latin
//! ligatures) while leaving fullwidth CJK punctuation untouched.

pub fn is_cjk_char(ch: char) -> bool {
    let cp = ch as u32;
    matches!(
        cp,
        0x3000..=0x303F
            | 0x3400..=0x9FFF
            | 0xF900..=0xFAFF
            | 0xFF00..=0xFFEF
            | 0x20000..=0x2FFFF
    )
}

pub fn selective_nfkc_char(ch: char) -> Option<&'static str> {
    let cp = ch as u32;
    if !matches!(
        cp,
        0x2E80..=0x2EFF | 0x2F00..=0x2FDF | 0xF900..=0xFAFF | 0xFB00..=0xFB06
    ) {
        return None;
    }
    SELECTIVE_NFKC_TABLE
        .binary_search_by_key(&ch, |(k, _)| *k)
        .ok()
        .map(|idx| SELECTIVE_NFKC_TABLE[idx].1)
}

pub fn contains_cjk(s: &str) -> bool {
    s.chars().any(is_cjk_char)
}

#[derive(Clone, Debug)]
pub struct NormalizedText {
    pub text: String,
    /// For each UTF-8 byte index `i` in `text`, `(orig_starts[i], orig_ends[i])`
    /// is the inclusive-exclusive byte span in the original input string.
    pub orig_starts: Vec<usize>,
    pub orig_ends: Vec<usize>,
}

impl NormalizedText {
    /// Maps a valid non-empty UTF-8 byte range `[start, end)` in `self.text`
    /// back to its original UTF-8 byte span `(orig_start, orig_end)`.
    pub fn map_range(&self, start: usize, end: usize) -> Option<(usize, usize)> {
        if start >= end || end > self.text.len() {
            return None;
        }
        Some((self.orig_starts[start], self.orig_ends[end - 1]))
    }
}

fn is_line_hyphen(ch: char) -> bool {
    matches!(ch, '-' | '\u{00AD}' | '\u{2010}')
}

fn is_horizontal_ws(ch: char) -> bool {
    ch.is_whitespace() && ch != '\n' && ch != '\r'
}

/// Normalizes PDF text-layer or annotation text for cross-line search:
/// - Selective NFKC for Kangxi radicals, CJK compatibility ideographs, and Latin ligatures
/// - Removes line-ending hyphens (`-` immediately followed by a line break)
/// - Collapses line breaks and runs of whitespace to one ASCII space
/// - Joins CJK characters across line breaks without inserting a space
/// - Preserves fullwidth CJK punctuation and a byte-level map back to original positions
pub fn normalize_pdf_search_text(raw: &str) -> NormalizedText {
    let chars: Vec<(usize, char)> = raw.char_indices().collect();
    let mut text = String::with_capacity(raw.len());
    let mut orig_starts: Vec<usize> = Vec::with_capacity(raw.len());
    let mut orig_ends: Vec<usize> = Vec::with_capacity(raw.len());

    let mut i = 0usize;
    let mut last_out_char: Option<char> = None;
    let mut pending_ws: Option<(usize, usize, bool)> = None;

    while i < chars.len() {
        let (byte_idx, ch) = chars[i];
        let byte_end = byte_idx + ch.len_utf8();

        // Line-ending hyphen immediately followed by a line break (e.g. "algo-\nrithm").
        if is_line_hyphen(ch)
            && last_out_char.is_some()
            && pending_ws.is_none()
            && i + 1 < chars.len()
            && matches!(chars[i + 1].1, '\n' | '\r')
        {
            i += 1;
            if chars[i].1 == '\r' && i + 1 < chars.len() && chars[i + 1].1 == '\n' {
                i += 2;
            } else {
                i += 1;
            }
            // Skip indentation spaces on the continuation line (but keep a blank line
            // as a normal whitespace separator if another newline follows).
            while i < chars.len() && is_horizontal_ws(chars[i].1) {
                i += 1;
            }
            continue;
        }

        if ch.is_whitespace() {
            let is_nl = ch == '\n' || ch == '\r';
            pending_ws = match pending_ws {
                Some((ws_start, _, had_nl)) => Some((ws_start, byte_end, had_nl || is_nl)),
                None => Some((byte_idx, byte_end, is_nl)),
            };
            i += 1;
            continue;
        }

        let replacement = selective_nfkc_char(ch);
        let first_norm_char = replacement.and_then(|s| s.chars().next()).unwrap_or(ch);

        if let Some((ws_start, ws_end, had_nl)) = pending_ws.take() {
            if let Some(prev_ch) = last_out_char {
                if !(had_nl && is_cjk_char(prev_ch) && is_cjk_char(first_norm_char)) {
                    text.push(' ');
                    orig_starts.push(ws_start);
                    orig_ends.push(ws_end);
                }
            }
        }

        if let Some(rep) = replacement {
            text.push_str(rep);
            for _ in 0..rep.len() {
                orig_starts.push(byte_idx);
                orig_ends.push(byte_end);
            }
            last_out_char = rep.chars().last();
        } else {
            text.push(ch);
            for _ in 0..ch.len_utf8() {
                orig_starts.push(byte_idx);
                orig_ends.push(byte_end);
            }
            last_out_char = Some(ch);
        }

        i += 1;
    }

    NormalizedText {
        text,
        orig_starts,
        orig_ends,
    }
}

/// Sorted Unicode selective-NFKC lookup table covering U+2E80..=U+2EFF,
/// U+2F00..=U+2FDF, U+F900..=U+FAFF, and U+FB00..=U+FB06.
const SELECTIVE_NFKC_TABLE: &[(char, &str)] = &[
    ('\u{2E9F}', "\u{6BCD}"),
    ('\u{2EF3}', "\u{9F9F}"),
    ('\u{2F00}', "\u{4E00}"),
    ('\u{2F01}', "\u{4E28}"),
    ('\u{2F02}', "\u{4E36}"),
    ('\u{2F03}', "\u{4E3F}"),
    ('\u{2F04}', "\u{4E59}"),
    ('\u{2F05}', "\u{4E85}"),
    ('\u{2F06}', "\u{4E8C}"),
    ('\u{2F07}', "\u{4EA0}"),
    ('\u{2F08}', "\u{4EBA}"),
    ('\u{2F09}', "\u{513F}"),
    ('\u{2F0A}', "\u{5165}"),
    ('\u{2F0B}', "\u{516B}"),
    ('\u{2F0C}', "\u{5182}"),
    ('\u{2F0D}', "\u{5196}"),
    ('\u{2F0E}', "\u{51AB}"),
    ('\u{2F0F}', "\u{51E0}"),
    ('\u{2F10}', "\u{51F5}"),
    ('\u{2F11}', "\u{5200}"),
    ('\u{2F12}', "\u{529B}"),
    ('\u{2F13}', "\u{52F9}"),
    ('\u{2F14}', "\u{5315}"),
    ('\u{2F15}', "\u{531A}"),
    ('\u{2F16}', "\u{5338}"),
    ('\u{2F17}', "\u{5341}"),
    ('\u{2F18}', "\u{535C}"),
    ('\u{2F19}', "\u{5369}"),
    ('\u{2F1A}', "\u{5382}"),
    ('\u{2F1B}', "\u{53B6}"),
    ('\u{2F1C}', "\u{53C8}"),
    ('\u{2F1D}', "\u{53E3}"),
    ('\u{2F1E}', "\u{56D7}"),
    ('\u{2F1F}', "\u{571F}"),
    ('\u{2F20}', "\u{58EB}"),
    ('\u{2F21}', "\u{5902}"),
    ('\u{2F22}', "\u{590A}"),
    ('\u{2F23}', "\u{5915}"),
    ('\u{2F24}', "\u{5927}"),
    ('\u{2F25}', "\u{5973}"),
    ('\u{2F26}', "\u{5B50}"),
    ('\u{2F27}', "\u{5B80}"),
    ('\u{2F28}', "\u{5BF8}"),
    ('\u{2F29}', "\u{5C0F}"),
    ('\u{2F2A}', "\u{5C22}"),
    ('\u{2F2B}', "\u{5C38}"),
    ('\u{2F2C}', "\u{5C6E}"),
    ('\u{2F2D}', "\u{5C71}"),
    ('\u{2F2E}', "\u{5DDB}"),
    ('\u{2F2F}', "\u{5DE5}"),
    ('\u{2F30}', "\u{5DF1}"),
    ('\u{2F31}', "\u{5DFE}"),
    ('\u{2F32}', "\u{5E72}"),
    ('\u{2F33}', "\u{5E7A}"),
    ('\u{2F34}', "\u{5E7F}"),
    ('\u{2F35}', "\u{5EF4}"),
    ('\u{2F36}', "\u{5EFE}"),
    ('\u{2F37}', "\u{5F0B}"),
    ('\u{2F38}', "\u{5F13}"),
    ('\u{2F39}', "\u{5F50}"),
    ('\u{2F3A}', "\u{5F61}"),
    ('\u{2F3B}', "\u{5F73}"),
    ('\u{2F3C}', "\u{5FC3}"),
    ('\u{2F3D}', "\u{6208}"),
    ('\u{2F3E}', "\u{6236}"),
    ('\u{2F3F}', "\u{624B}"),
    ('\u{2F40}', "\u{652F}"),
    ('\u{2F41}', "\u{6534}"),
    ('\u{2F42}', "\u{6587}"),
    ('\u{2F43}', "\u{6597}"),
    ('\u{2F44}', "\u{65A4}"),
    ('\u{2F45}', "\u{65B9}"),
    ('\u{2F46}', "\u{65E0}"),
    ('\u{2F47}', "\u{65E5}"),
    ('\u{2F48}', "\u{66F0}"),
    ('\u{2F49}', "\u{6708}"),
    ('\u{2F4A}', "\u{6728}"),
    ('\u{2F4B}', "\u{6B20}"),
    ('\u{2F4C}', "\u{6B62}"),
    ('\u{2F4D}', "\u{6B79}"),
    ('\u{2F4E}', "\u{6BB3}"),
    ('\u{2F4F}', "\u{6BCB}"),
    ('\u{2F50}', "\u{6BD4}"),
    ('\u{2F51}', "\u{6BDB}"),
    ('\u{2F52}', "\u{6C0F}"),
    ('\u{2F53}', "\u{6C14}"),
    ('\u{2F54}', "\u{6C34}"),
    ('\u{2F55}', "\u{706B}"),
    ('\u{2F56}', "\u{722A}"),
    ('\u{2F57}', "\u{7236}"),
    ('\u{2F58}', "\u{723B}"),
    ('\u{2F59}', "\u{723F}"),
    ('\u{2F5A}', "\u{7247}"),
    ('\u{2F5B}', "\u{7259}"),
    ('\u{2F5C}', "\u{725B}"),
    ('\u{2F5D}', "\u{72AC}"),
    ('\u{2F5E}', "\u{7384}"),
    ('\u{2F5F}', "\u{7389}"),
    ('\u{2F60}', "\u{74DC}"),
    ('\u{2F61}', "\u{74E6}"),
    ('\u{2F62}', "\u{7518}"),
    ('\u{2F63}', "\u{751F}"),
    ('\u{2F64}', "\u{7528}"),
    ('\u{2F65}', "\u{7530}"),
    ('\u{2F66}', "\u{758B}"),
    ('\u{2F67}', "\u{7592}"),
    ('\u{2F68}', "\u{7676}"),
    ('\u{2F69}', "\u{767D}"),
    ('\u{2F6A}', "\u{76AE}"),
    ('\u{2F6B}', "\u{76BF}"),
    ('\u{2F6C}', "\u{76EE}"),
    ('\u{2F6D}', "\u{77DB}"),
    ('\u{2F6E}', "\u{77E2}"),
    ('\u{2F6F}', "\u{77F3}"),
    ('\u{2F70}', "\u{793A}"),
    ('\u{2F71}', "\u{79B8}"),
    ('\u{2F72}', "\u{79BE}"),
    ('\u{2F73}', "\u{7A74}"),
    ('\u{2F74}', "\u{7ACB}"),
    ('\u{2F75}', "\u{7AF9}"),
    ('\u{2F76}', "\u{7C73}"),
    ('\u{2F77}', "\u{7CF8}"),
    ('\u{2F78}', "\u{7F36}"),
    ('\u{2F79}', "\u{7F51}"),
    ('\u{2F7A}', "\u{7F8A}"),
    ('\u{2F7B}', "\u{7FBD}"),
    ('\u{2F7C}', "\u{8001}"),
    ('\u{2F7D}', "\u{800C}"),
    ('\u{2F7E}', "\u{8012}"),
    ('\u{2F7F}', "\u{8033}"),
    ('\u{2F80}', "\u{807F}"),
    ('\u{2F81}', "\u{8089}"),
    ('\u{2F82}', "\u{81E3}"),
    ('\u{2F83}', "\u{81EA}"),
    ('\u{2F84}', "\u{81F3}"),
    ('\u{2F85}', "\u{81FC}"),
    ('\u{2F86}', "\u{820C}"),
    ('\u{2F87}', "\u{821B}"),
    ('\u{2F88}', "\u{821F}"),
    ('\u{2F89}', "\u{826E}"),
    ('\u{2F8A}', "\u{8272}"),
    ('\u{2F8B}', "\u{8278}"),
    ('\u{2F8C}', "\u{864D}"),
    ('\u{2F8D}', "\u{866B}"),
    ('\u{2F8E}', "\u{8840}"),
    ('\u{2F8F}', "\u{884C}"),
    ('\u{2F90}', "\u{8863}"),
    ('\u{2F91}', "\u{897E}"),
    ('\u{2F92}', "\u{898B}"),
    ('\u{2F93}', "\u{89D2}"),
    ('\u{2F94}', "\u{8A00}"),
    ('\u{2F95}', "\u{8C37}"),
    ('\u{2F96}', "\u{8C46}"),
    ('\u{2F97}', "\u{8C55}"),
    ('\u{2F98}', "\u{8C78}"),
    ('\u{2F99}', "\u{8C9D}"),
    ('\u{2F9A}', "\u{8D64}"),
    ('\u{2F9B}', "\u{8D70}"),
    ('\u{2F9C}', "\u{8DB3}"),
    ('\u{2F9D}', "\u{8EAB}"),
    ('\u{2F9E}', "\u{8ECA}"),
    ('\u{2F9F}', "\u{8F9B}"),
    ('\u{2FA0}', "\u{8FB0}"),
    ('\u{2FA1}', "\u{8FB5}"),
    ('\u{2FA2}', "\u{9091}"),
    ('\u{2FA3}', "\u{9149}"),
    ('\u{2FA4}', "\u{91C6}"),
    ('\u{2FA5}', "\u{91CC}"),
    ('\u{2FA6}', "\u{91D1}"),
    ('\u{2FA7}', "\u{9577}"),
    ('\u{2FA8}', "\u{9580}"),
    ('\u{2FA9}', "\u{961C}"),
    ('\u{2FAA}', "\u{96B6}"),
    ('\u{2FAB}', "\u{96B9}"),
    ('\u{2FAC}', "\u{96E8}"),
    ('\u{2FAD}', "\u{9751}"),
    ('\u{2FAE}', "\u{975E}"),
    ('\u{2FAF}', "\u{9762}"),
    ('\u{2FB0}', "\u{9769}"),
    ('\u{2FB1}', "\u{97CB}"),
    ('\u{2FB2}', "\u{97ED}"),
    ('\u{2FB3}', "\u{97F3}"),
    ('\u{2FB4}', "\u{9801}"),
    ('\u{2FB5}', "\u{98A8}"),
    ('\u{2FB6}', "\u{98DB}"),
    ('\u{2FB7}', "\u{98DF}"),
    ('\u{2FB8}', "\u{9996}"),
    ('\u{2FB9}', "\u{9999}"),
    ('\u{2FBA}', "\u{99AC}"),
    ('\u{2FBB}', "\u{9AA8}"),
    ('\u{2FBC}', "\u{9AD8}"),
    ('\u{2FBD}', "\u{9ADF}"),
    ('\u{2FBE}', "\u{9B25}"),
    ('\u{2FBF}', "\u{9B2F}"),
    ('\u{2FC0}', "\u{9B32}"),
    ('\u{2FC1}', "\u{9B3C}"),
    ('\u{2FC2}', "\u{9B5A}"),
    ('\u{2FC3}', "\u{9CE5}"),
    ('\u{2FC4}', "\u{9E75}"),
    ('\u{2FC5}', "\u{9E7F}"),
    ('\u{2FC6}', "\u{9EA5}"),
    ('\u{2FC7}', "\u{9EBB}"),
    ('\u{2FC8}', "\u{9EC3}"),
    ('\u{2FC9}', "\u{9ECD}"),
    ('\u{2FCA}', "\u{9ED1}"),
    ('\u{2FCB}', "\u{9EF9}"),
    ('\u{2FCC}', "\u{9EFD}"),
    ('\u{2FCD}', "\u{9F0E}"),
    ('\u{2FCE}', "\u{9F13}"),
    ('\u{2FCF}', "\u{9F20}"),
    ('\u{2FD0}', "\u{9F3B}"),
    ('\u{2FD1}', "\u{9F4A}"),
    ('\u{2FD2}', "\u{9F52}"),
    ('\u{2FD3}', "\u{9F8D}"),
    ('\u{2FD4}', "\u{9F9C}"),
    ('\u{2FD5}', "\u{9FA0}"),
    ('\u{F900}', "\u{8C48}"),
    ('\u{F901}', "\u{66F4}"),
    ('\u{F902}', "\u{8ECA}"),
    ('\u{F903}', "\u{8CC8}"),
    ('\u{F904}', "\u{6ED1}"),
    ('\u{F905}', "\u{4E32}"),
    ('\u{F906}', "\u{53E5}"),
    ('\u{F907}', "\u{9F9C}"),
    ('\u{F908}', "\u{9F9C}"),
    ('\u{F909}', "\u{5951}"),
    ('\u{F90A}', "\u{91D1}"),
    ('\u{F90B}', "\u{5587}"),
    ('\u{F90C}', "\u{5948}"),
    ('\u{F90D}', "\u{61F6}"),
    ('\u{F90E}', "\u{7669}"),
    ('\u{F90F}', "\u{7F85}"),
    ('\u{F910}', "\u{863F}"),
    ('\u{F911}', "\u{87BA}"),
    ('\u{F912}', "\u{88F8}"),
    ('\u{F913}', "\u{908F}"),
    ('\u{F914}', "\u{6A02}"),
    ('\u{F915}', "\u{6D1B}"),
    ('\u{F916}', "\u{70D9}"),
    ('\u{F917}', "\u{73DE}"),
    ('\u{F918}', "\u{843D}"),
    ('\u{F919}', "\u{916A}"),
    ('\u{F91A}', "\u{99F1}"),
    ('\u{F91B}', "\u{4E82}"),
    ('\u{F91C}', "\u{5375}"),
    ('\u{F91D}', "\u{6B04}"),
    ('\u{F91E}', "\u{721B}"),
    ('\u{F91F}', "\u{862D}"),
    ('\u{F920}', "\u{9E1E}"),
    ('\u{F921}', "\u{5D50}"),
    ('\u{F922}', "\u{6FEB}"),
    ('\u{F923}', "\u{85CD}"),
    ('\u{F924}', "\u{8964}"),
    ('\u{F925}', "\u{62C9}"),
    ('\u{F926}', "\u{81D8}"),
    ('\u{F927}', "\u{881F}"),
    ('\u{F928}', "\u{5ECA}"),
    ('\u{F929}', "\u{6717}"),
    ('\u{F92A}', "\u{6D6A}"),
    ('\u{F92B}', "\u{72FC}"),
    ('\u{F92C}', "\u{90CE}"),
    ('\u{F92D}', "\u{4F86}"),
    ('\u{F92E}', "\u{51B7}"),
    ('\u{F92F}', "\u{52DE}"),
    ('\u{F930}', "\u{64C4}"),
    ('\u{F931}', "\u{6AD3}"),
    ('\u{F932}', "\u{7210}"),
    ('\u{F933}', "\u{76E7}"),
    ('\u{F934}', "\u{8001}"),
    ('\u{F935}', "\u{8606}"),
    ('\u{F936}', "\u{865C}"),
    ('\u{F937}', "\u{8DEF}"),
    ('\u{F938}', "\u{9732}"),
    ('\u{F939}', "\u{9B6F}"),
    ('\u{F93A}', "\u{9DFA}"),
    ('\u{F93B}', "\u{788C}"),
    ('\u{F93C}', "\u{797F}"),
    ('\u{F93D}', "\u{7DA0}"),
    ('\u{F93E}', "\u{83C9}"),
    ('\u{F93F}', "\u{9304}"),
    ('\u{F940}', "\u{9E7F}"),
    ('\u{F941}', "\u{8AD6}"),
    ('\u{F942}', "\u{58DF}"),
    ('\u{F943}', "\u{5F04}"),
    ('\u{F944}', "\u{7C60}"),
    ('\u{F945}', "\u{807E}"),
    ('\u{F946}', "\u{7262}"),
    ('\u{F947}', "\u{78CA}"),
    ('\u{F948}', "\u{8CC2}"),
    ('\u{F949}', "\u{96F7}"),
    ('\u{F94A}', "\u{58D8}"),
    ('\u{F94B}', "\u{5C62}"),
    ('\u{F94C}', "\u{6A13}"),
    ('\u{F94D}', "\u{6DDA}"),
    ('\u{F94E}', "\u{6F0F}"),
    ('\u{F94F}', "\u{7D2F}"),
    ('\u{F950}', "\u{7E37}"),
    ('\u{F951}', "\u{964B}"),
    ('\u{F952}', "\u{52D2}"),
    ('\u{F953}', "\u{808B}"),
    ('\u{F954}', "\u{51DC}"),
    ('\u{F955}', "\u{51CC}"),
    ('\u{F956}', "\u{7A1C}"),
    ('\u{F957}', "\u{7DBE}"),
    ('\u{F958}', "\u{83F1}"),
    ('\u{F959}', "\u{9675}"),
    ('\u{F95A}', "\u{8B80}"),
    ('\u{F95B}', "\u{62CF}"),
    ('\u{F95C}', "\u{6A02}"),
    ('\u{F95D}', "\u{8AFE}"),
    ('\u{F95E}', "\u{4E39}"),
    ('\u{F95F}', "\u{5BE7}"),
    ('\u{F960}', "\u{6012}"),
    ('\u{F961}', "\u{7387}"),
    ('\u{F962}', "\u{7570}"),
    ('\u{F963}', "\u{5317}"),
    ('\u{F964}', "\u{78FB}"),
    ('\u{F965}', "\u{4FBF}"),
    ('\u{F966}', "\u{5FA9}"),
    ('\u{F967}', "\u{4E0D}"),
    ('\u{F968}', "\u{6CCC}"),
    ('\u{F969}', "\u{6578}"),
    ('\u{F96A}', "\u{7D22}"),
    ('\u{F96B}', "\u{53C3}"),
    ('\u{F96C}', "\u{585E}"),
    ('\u{F96D}', "\u{7701}"),
    ('\u{F96E}', "\u{8449}"),
    ('\u{F96F}', "\u{8AAA}"),
    ('\u{F970}', "\u{6BBA}"),
    ('\u{F971}', "\u{8FB0}"),
    ('\u{F972}', "\u{6C88}"),
    ('\u{F973}', "\u{62FE}"),
    ('\u{F974}', "\u{82E5}"),
    ('\u{F975}', "\u{63A0}"),
    ('\u{F976}', "\u{7565}"),
    ('\u{F977}', "\u{4EAE}"),
    ('\u{F978}', "\u{5169}"),
    ('\u{F979}', "\u{51C9}"),
    ('\u{F97A}', "\u{6881}"),
    ('\u{F97B}', "\u{7CE7}"),
    ('\u{F97C}', "\u{826F}"),
    ('\u{F97D}', "\u{8AD2}"),
    ('\u{F97E}', "\u{91CF}"),
    ('\u{F97F}', "\u{52F5}"),
    ('\u{F980}', "\u{5442}"),
    ('\u{F981}', "\u{5973}"),
    ('\u{F982}', "\u{5EEC}"),
    ('\u{F983}', "\u{65C5}"),
    ('\u{F984}', "\u{6FFE}"),
    ('\u{F985}', "\u{792A}"),
    ('\u{F986}', "\u{95AD}"),
    ('\u{F987}', "\u{9A6A}"),
    ('\u{F988}', "\u{9E97}"),
    ('\u{F989}', "\u{9ECE}"),
    ('\u{F98A}', "\u{529B}"),
    ('\u{F98B}', "\u{66C6}"),
    ('\u{F98C}', "\u{6B77}"),
    ('\u{F98D}', "\u{8F62}"),
    ('\u{F98E}', "\u{5E74}"),
    ('\u{F98F}', "\u{6190}"),
    ('\u{F990}', "\u{6200}"),
    ('\u{F991}', "\u{649A}"),
    ('\u{F992}', "\u{6F23}"),
    ('\u{F993}', "\u{7149}"),
    ('\u{F994}', "\u{7489}"),
    ('\u{F995}', "\u{79CA}"),
    ('\u{F996}', "\u{7DF4}"),
    ('\u{F997}', "\u{806F}"),
    ('\u{F998}', "\u{8F26}"),
    ('\u{F999}', "\u{84EE}"),
    ('\u{F99A}', "\u{9023}"),
    ('\u{F99B}', "\u{934A}"),
    ('\u{F99C}', "\u{5217}"),
    ('\u{F99D}', "\u{52A3}"),
    ('\u{F99E}', "\u{54BD}"),
    ('\u{F99F}', "\u{70C8}"),
    ('\u{F9A0}', "\u{88C2}"),
    ('\u{F9A1}', "\u{8AAA}"),
    ('\u{F9A2}', "\u{5EC9}"),
    ('\u{F9A3}', "\u{5FF5}"),
    ('\u{F9A4}', "\u{637B}"),
    ('\u{F9A5}', "\u{6BAE}"),
    ('\u{F9A6}', "\u{7C3E}"),
    ('\u{F9A7}', "\u{7375}"),
    ('\u{F9A8}', "\u{4EE4}"),
    ('\u{F9A9}', "\u{56F9}"),
    ('\u{F9AA}', "\u{5BE7}"),
    ('\u{F9AB}', "\u{5DBA}"),
    ('\u{F9AC}', "\u{601C}"),
    ('\u{F9AD}', "\u{73B2}"),
    ('\u{F9AE}', "\u{7469}"),
    ('\u{F9AF}', "\u{7F9A}"),
    ('\u{F9B0}', "\u{8046}"),
    ('\u{F9B1}', "\u{9234}"),
    ('\u{F9B2}', "\u{96F6}"),
    ('\u{F9B3}', "\u{9748}"),
    ('\u{F9B4}', "\u{9818}"),
    ('\u{F9B5}', "\u{4F8B}"),
    ('\u{F9B6}', "\u{79AE}"),
    ('\u{F9B7}', "\u{91B4}"),
    ('\u{F9B8}', "\u{96B8}"),
    ('\u{F9B9}', "\u{60E1}"),
    ('\u{F9BA}', "\u{4E86}"),
    ('\u{F9BB}', "\u{50DA}"),
    ('\u{F9BC}', "\u{5BEE}"),
    ('\u{F9BD}', "\u{5C3F}"),
    ('\u{F9BE}', "\u{6599}"),
    ('\u{F9BF}', "\u{6A02}"),
    ('\u{F9C0}', "\u{71CE}"),
    ('\u{F9C1}', "\u{7642}"),
    ('\u{F9C2}', "\u{84FC}"),
    ('\u{F9C3}', "\u{907C}"),
    ('\u{F9C4}', "\u{9F8D}"),
    ('\u{F9C5}', "\u{6688}"),
    ('\u{F9C6}', "\u{962E}"),
    ('\u{F9C7}', "\u{5289}"),
    ('\u{F9C8}', "\u{677B}"),
    ('\u{F9C9}', "\u{67F3}"),
    ('\u{F9CA}', "\u{6D41}"),
    ('\u{F9CB}', "\u{6E9C}"),
    ('\u{F9CC}', "\u{7409}"),
    ('\u{F9CD}', "\u{7559}"),
    ('\u{F9CE}', "\u{786B}"),
    ('\u{F9CF}', "\u{7D10}"),
    ('\u{F9D0}', "\u{985E}"),
    ('\u{F9D1}', "\u{516D}"),
    ('\u{F9D2}', "\u{622E}"),
    ('\u{F9D3}', "\u{9678}"),
    ('\u{F9D4}', "\u{502B}"),
    ('\u{F9D5}', "\u{5D19}"),
    ('\u{F9D6}', "\u{6DEA}"),
    ('\u{F9D7}', "\u{8F2A}"),
    ('\u{F9D8}', "\u{5F8B}"),
    ('\u{F9D9}', "\u{6144}"),
    ('\u{F9DA}', "\u{6817}"),
    ('\u{F9DB}', "\u{7387}"),
    ('\u{F9DC}', "\u{9686}"),
    ('\u{F9DD}', "\u{5229}"),
    ('\u{F9DE}', "\u{540F}"),
    ('\u{F9DF}', "\u{5C65}"),
    ('\u{F9E0}', "\u{6613}"),
    ('\u{F9E1}', "\u{674E}"),
    ('\u{F9E2}', "\u{68A8}"),
    ('\u{F9E3}', "\u{6CE5}"),
    ('\u{F9E4}', "\u{7406}"),
    ('\u{F9E5}', "\u{75E2}"),
    ('\u{F9E6}', "\u{7F79}"),
    ('\u{F9E7}', "\u{88CF}"),
    ('\u{F9E8}', "\u{88E1}"),
    ('\u{F9E9}', "\u{91CC}"),
    ('\u{F9EA}', "\u{96E2}"),
    ('\u{F9EB}', "\u{533F}"),
    ('\u{F9EC}', "\u{6EBA}"),
    ('\u{F9ED}', "\u{541D}"),
    ('\u{F9EE}', "\u{71D0}"),
    ('\u{F9EF}', "\u{7498}"),
    ('\u{F9F0}', "\u{85FA}"),
    ('\u{F9F1}', "\u{96A3}"),
    ('\u{F9F2}', "\u{9C57}"),
    ('\u{F9F3}', "\u{9E9F}"),
    ('\u{F9F4}', "\u{6797}"),
    ('\u{F9F5}', "\u{6DCB}"),
    ('\u{F9F6}', "\u{81E8}"),
    ('\u{F9F7}', "\u{7ACB}"),
    ('\u{F9F8}', "\u{7B20}"),
    ('\u{F9F9}', "\u{7C92}"),
    ('\u{F9FA}', "\u{72C0}"),
    ('\u{F9FB}', "\u{7099}"),
    ('\u{F9FC}', "\u{8B58}"),
    ('\u{F9FD}', "\u{4EC0}"),
    ('\u{F9FE}', "\u{8336}"),
    ('\u{F9FF}', "\u{523A}"),
    ('\u{FA00}', "\u{5207}"),
    ('\u{FA01}', "\u{5EA6}"),
    ('\u{FA02}', "\u{62D3}"),
    ('\u{FA03}', "\u{7CD6}"),
    ('\u{FA04}', "\u{5B85}"),
    ('\u{FA05}', "\u{6D1E}"),
    ('\u{FA06}', "\u{66B4}"),
    ('\u{FA07}', "\u{8F3B}"),
    ('\u{FA08}', "\u{884C}"),
    ('\u{FA09}', "\u{964D}"),
    ('\u{FA0A}', "\u{898B}"),
    ('\u{FA0B}', "\u{5ED3}"),
    ('\u{FA0C}', "\u{5140}"),
    ('\u{FA0D}', "\u{55C0}"),
    ('\u{FA10}', "\u{585A}"),
    ('\u{FA12}', "\u{6674}"),
    ('\u{FA15}', "\u{51DE}"),
    ('\u{FA16}', "\u{732A}"),
    ('\u{FA17}', "\u{76CA}"),
    ('\u{FA18}', "\u{793C}"),
    ('\u{FA19}', "\u{795E}"),
    ('\u{FA1A}', "\u{7965}"),
    ('\u{FA1B}', "\u{798F}"),
    ('\u{FA1C}', "\u{9756}"),
    ('\u{FA1D}', "\u{7CBE}"),
    ('\u{FA1E}', "\u{7FBD}"),
    ('\u{FA20}', "\u{8612}"),
    ('\u{FA22}', "\u{8AF8}"),
    ('\u{FA25}', "\u{9038}"),
    ('\u{FA26}', "\u{90FD}"),
    ('\u{FA2A}', "\u{98EF}"),
    ('\u{FA2B}', "\u{98FC}"),
    ('\u{FA2C}', "\u{9928}"),
    ('\u{FA2D}', "\u{9DB4}"),
    ('\u{FA2E}', "\u{90DE}"),
    ('\u{FA2F}', "\u{96B7}"),
    ('\u{FA30}', "\u{4FAE}"),
    ('\u{FA31}', "\u{50E7}"),
    ('\u{FA32}', "\u{514D}"),
    ('\u{FA33}', "\u{52C9}"),
    ('\u{FA34}', "\u{52E4}"),
    ('\u{FA35}', "\u{5351}"),
    ('\u{FA36}', "\u{559D}"),
    ('\u{FA37}', "\u{5606}"),
    ('\u{FA38}', "\u{5668}"),
    ('\u{FA39}', "\u{5840}"),
    ('\u{FA3A}', "\u{58A8}"),
    ('\u{FA3B}', "\u{5C64}"),
    ('\u{FA3C}', "\u{5C6E}"),
    ('\u{FA3D}', "\u{6094}"),
    ('\u{FA3E}', "\u{6168}"),
    ('\u{FA3F}', "\u{618E}"),
    ('\u{FA40}', "\u{61F2}"),
    ('\u{FA41}', "\u{654F}"),
    ('\u{FA42}', "\u{65E2}"),
    ('\u{FA43}', "\u{6691}"),
    ('\u{FA44}', "\u{6885}"),
    ('\u{FA45}', "\u{6D77}"),
    ('\u{FA46}', "\u{6E1A}"),
    ('\u{FA47}', "\u{6F22}"),
    ('\u{FA48}', "\u{716E}"),
    ('\u{FA49}', "\u{722B}"),
    ('\u{FA4A}', "\u{7422}"),
    ('\u{FA4B}', "\u{7891}"),
    ('\u{FA4C}', "\u{793E}"),
    ('\u{FA4D}', "\u{7949}"),
    ('\u{FA4E}', "\u{7948}"),
    ('\u{FA4F}', "\u{7950}"),
    ('\u{FA50}', "\u{7956}"),
    ('\u{FA51}', "\u{795D}"),
    ('\u{FA52}', "\u{798D}"),
    ('\u{FA53}', "\u{798E}"),
    ('\u{FA54}', "\u{7A40}"),
    ('\u{FA55}', "\u{7A81}"),
    ('\u{FA56}', "\u{7BC0}"),
    ('\u{FA57}', "\u{7DF4}"),
    ('\u{FA58}', "\u{7E09}"),
    ('\u{FA59}', "\u{7E41}"),
    ('\u{FA5A}', "\u{7F72}"),
    ('\u{FA5B}', "\u{8005}"),
    ('\u{FA5C}', "\u{81ED}"),
    ('\u{FA5D}', "\u{8279}"),
    ('\u{FA5E}', "\u{8279}"),
    ('\u{FA5F}', "\u{8457}"),
    ('\u{FA60}', "\u{8910}"),
    ('\u{FA61}', "\u{8996}"),
    ('\u{FA62}', "\u{8B01}"),
    ('\u{FA63}', "\u{8B39}"),
    ('\u{FA64}', "\u{8CD3}"),
    ('\u{FA65}', "\u{8D08}"),
    ('\u{FA66}', "\u{8FB6}"),
    ('\u{FA67}', "\u{9038}"),
    ('\u{FA68}', "\u{96E3}"),
    ('\u{FA69}', "\u{97FF}"),
    ('\u{FA6A}', "\u{983B}"),
    ('\u{FA6B}', "\u{6075}"),
    ('\u{FA6C}', "\u{242EE}"),
    ('\u{FA6D}', "\u{8218}"),
    ('\u{FA70}', "\u{4E26}"),
    ('\u{FA71}', "\u{51B5}"),
    ('\u{FA72}', "\u{5168}"),
    ('\u{FA73}', "\u{4F80}"),
    ('\u{FA74}', "\u{5145}"),
    ('\u{FA75}', "\u{5180}"),
    ('\u{FA76}', "\u{52C7}"),
    ('\u{FA77}', "\u{52FA}"),
    ('\u{FA78}', "\u{559D}"),
    ('\u{FA79}', "\u{5555}"),
    ('\u{FA7A}', "\u{5599}"),
    ('\u{FA7B}', "\u{55E2}"),
    ('\u{FA7C}', "\u{585A}"),
    ('\u{FA7D}', "\u{58B3}"),
    ('\u{FA7E}', "\u{5944}"),
    ('\u{FA7F}', "\u{5954}"),
    ('\u{FA80}', "\u{5A62}"),
    ('\u{FA81}', "\u{5B28}"),
    ('\u{FA82}', "\u{5ED2}"),
    ('\u{FA83}', "\u{5ED9}"),
    ('\u{FA84}', "\u{5F69}"),
    ('\u{FA85}', "\u{5FAD}"),
    ('\u{FA86}', "\u{60D8}"),
    ('\u{FA87}', "\u{614E}"),
    ('\u{FA88}', "\u{6108}"),
    ('\u{FA89}', "\u{618E}"),
    ('\u{FA8A}', "\u{6160}"),
    ('\u{FA8B}', "\u{61F2}"),
    ('\u{FA8C}', "\u{6234}"),
    ('\u{FA8D}', "\u{63C4}"),
    ('\u{FA8E}', "\u{641C}"),
    ('\u{FA8F}', "\u{6452}"),
    ('\u{FA90}', "\u{6556}"),
    ('\u{FA91}', "\u{6674}"),
    ('\u{FA92}', "\u{6717}"),
    ('\u{FA93}', "\u{671B}"),
    ('\u{FA94}', "\u{6756}"),
    ('\u{FA95}', "\u{6B79}"),
    ('\u{FA96}', "\u{6BBA}"),
    ('\u{FA97}', "\u{6D41}"),
    ('\u{FA98}', "\u{6EDB}"),
    ('\u{FA99}', "\u{6ECB}"),
    ('\u{FA9A}', "\u{6F22}"),
    ('\u{FA9B}', "\u{701E}"),
    ('\u{FA9C}', "\u{716E}"),
    ('\u{FA9D}', "\u{77A7}"),
    ('\u{FA9E}', "\u{7235}"),
    ('\u{FA9F}', "\u{72AF}"),
    ('\u{FAA0}', "\u{732A}"),
    ('\u{FAA1}', "\u{7471}"),
    ('\u{FAA2}', "\u{7506}"),
    ('\u{FAA3}', "\u{753B}"),
    ('\u{FAA4}', "\u{761D}"),
    ('\u{FAA5}', "\u{761F}"),
    ('\u{FAA6}', "\u{76CA}"),
    ('\u{FAA7}', "\u{76DB}"),
    ('\u{FAA8}', "\u{76F4}"),
    ('\u{FAA9}', "\u{774A}"),
    ('\u{FAAA}', "\u{7740}"),
    ('\u{FAAB}', "\u{78CC}"),
    ('\u{FAAC}', "\u{7AB1}"),
    ('\u{FAAD}', "\u{7BC0}"),
    ('\u{FAAE}', "\u{7C7B}"),
    ('\u{FAAF}', "\u{7D5B}"),
    ('\u{FAB0}', "\u{7DF4}"),
    ('\u{FAB1}', "\u{7F3E}"),
    ('\u{FAB2}', "\u{8005}"),
    ('\u{FAB3}', "\u{8352}"),
    ('\u{FAB4}', "\u{83EF}"),
    ('\u{FAB5}', "\u{8779}"),
    ('\u{FAB6}', "\u{8941}"),
    ('\u{FAB7}', "\u{8986}"),
    ('\u{FAB8}', "\u{8996}"),
    ('\u{FAB9}', "\u{8ABF}"),
    ('\u{FABA}', "\u{8AF8}"),
    ('\u{FABB}', "\u{8ACB}"),
    ('\u{FABC}', "\u{8B01}"),
    ('\u{FABD}', "\u{8AFE}"),
    ('\u{FABE}', "\u{8AED}"),
    ('\u{FABF}', "\u{8B39}"),
    ('\u{FAC0}', "\u{8B8A}"),
    ('\u{FAC1}', "\u{8D08}"),
    ('\u{FAC2}', "\u{8F38}"),
    ('\u{FAC3}', "\u{9072}"),
    ('\u{FAC4}', "\u{9199}"),
    ('\u{FAC5}', "\u{9276}"),
    ('\u{FAC6}', "\u{967C}"),
    ('\u{FAC7}', "\u{96E3}"),
    ('\u{FAC8}', "\u{9756}"),
    ('\u{FAC9}', "\u{97DB}"),
    ('\u{FACA}', "\u{97FF}"),
    ('\u{FACB}', "\u{980B}"),
    ('\u{FACC}', "\u{983B}"),
    ('\u{FACD}', "\u{9B12}"),
    ('\u{FACE}', "\u{9F9C}"),
    ('\u{FACF}', "\u{2284A}"),
    ('\u{FAD0}', "\u{22844}"),
    ('\u{FAD1}', "\u{233D5}"),
    ('\u{FAD2}', "\u{3B9D}"),
    ('\u{FAD3}', "\u{4018}"),
    ('\u{FAD4}', "\u{4039}"),
    ('\u{FAD5}', "\u{25249}"),
    ('\u{FAD6}', "\u{25CD0}"),
    ('\u{FAD7}', "\u{27ED3}"),
    ('\u{FAD8}', "\u{9F43}"),
    ('\u{FAD9}', "\u{9F8E}"),
    ('\u{FB00}', "ff"),
    ('\u{FB01}', "fi"),
    ('\u{FB02}', "fl"),
    ('\u{FB03}', "ffi"),
    ('\u{FB04}', "ffl"),
    ('\u{FB05}', "st"),
    ('\u{FB06}', "st"),
];

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_cross_line_phrase_and_maps_back() {
        let raw = "Hello neural\nnetwork world";
        let norm = normalize_pdf_search_text(raw);
        assert_eq!(norm.text, "Hello neural network world");
        let start = norm.text.find("neural network").unwrap();
        let (os, oe) = norm
            .map_range(start, start + "neural network".len())
            .unwrap();
        assert_eq!(&raw[os..oe], "neural\nnetwork");
    }

    #[test]
    fn removes_line_ending_hyphen_and_maps_back() {
        let raw = "The algo-\nrithm works";
        let norm = normalize_pdf_search_text(raw);
        assert_eq!(norm.text, "The algorithm works");
        let start = norm.text.find("algorithm").unwrap();
        let (os, oe) = norm.map_range(start, start + "algorithm".len()).unwrap();
        assert_eq!(&raw[os..oe], "algo-\nrithm");
    }

    #[test]
    fn joins_cjk_across_newlines_without_space_and_maps_back() {
        let raw = "深度\n神经\n网络测试";
        let norm = normalize_pdf_search_text(raw);
        assert_eq!(norm.text, "深度神经网络测试");
        let start = norm.text.find("神经网络").unwrap();
        let (os, oe) = norm.map_range(start, start + "神经网络".len()).unwrap();
        assert_eq!(&raw[os..oe], "神经\n网络");
    }

    #[test]
    fn selective_nfkc_normalizes_radicals_and_ligatures_preserving_cjk_punctuation() {
        let raw = "使\u{2F64} \u{FB01}le，测试（全文）";
        let norm = normalize_pdf_search_text(raw);
        assert_eq!(norm.text, "使用 file，测试（全文）");
        let s1 = norm.text.find("使用").unwrap();
        let (os1, oe1) = norm.map_range(s1, s1 + "使用".len()).unwrap();
        assert_eq!(&raw[os1..oe1], "使\u{2F64}");
        let s2 = norm.text.find("file").unwrap();
        let (os2, oe2) = norm.map_range(s2, s2 + "file".len()).unwrap();
        assert_eq!(&raw[os2..oe2], "\u{FB01}le");
    }
}
