// ADR 0013 §2.1 HTML allowlist constants. Kept in a dependency-free module so
// both the lightweight hybrid matcher (startup bundle) and DOMPurify sanitizer
// (lazy chunk) share the exact same tag and attribute lists.

/** Inline HTML tags rendered in the editor (ADR 0013 §2.1). */
export const EDITOR_INLINE_HTML_TAGS = new Set<string>([
  'br',
  'kbd',
  'sub',
  'sup',
  'mark',
  'span',
  'b',
  'strong',
  'i',
  'em',
  'u',
  's',
  'del',
  'ins',
  'small',
  'abbr',
  'code',
  'q',
  'cite',
  'var',
  'samp',
  'wbr',
  'a',
  'img',
])

/** Void (self-contained) inline HTML tags — no closing tag expected. */
export const EDITOR_INLINE_VOID_TAGS = new Set<string>(['br', 'wbr', 'img'])

/** Block HTML tags allowed by ADR 0013 §2.1 (used by sanitizer & Issue #57). */
export const EDITOR_BLOCK_HTML_TAGS = new Set<string>([
  'details',
  'summary',
  'div',
  'p',
  'center',
  'figure',
  'figcaption',
  'blockquote',
  'pre',
  'hr',
  'ul',
  'ol',
  'li',
  'dl',
  'dt',
  'dd',
  'table',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'th',
  'td',
  'caption',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'img',
])

/** Combined editor HTML allowlist (inline + block). */
export const EDITOR_ALL_HTML_TAGS: readonly string[] = Array.from(
  new Set([...EDITOR_INLINE_HTML_TAGS, ...EDITOR_BLOCK_HTML_TAGS]),
)

export const EDITOR_INLINE_HTML_TAG_LIST: readonly string[] = Array.from(EDITOR_INLINE_HTML_TAGS)

/** Allowed attributes on editor-rendered HTML (ADR 0013 §2.1). */
export const EDITOR_HTML_ALLOWED_ATTR: readonly string[] = [
  'href',
  'src',
  'alt',
  'title',
  'width',
  'height',
  'align',
  'colspan',
  'rowspan',
  'open',
  'style',
]

/** Allowed CSS properties inside `style="..."` (ADR 0013 §2.1). */
export const EDITOR_ALLOWED_STYLE_PROPS = new Set<string>([
  'color',
  'background-color',
  'font-weight',
  'font-style',
  'text-decoration',
  'text-align',
  'vertical-align',
  'width',
  'height',
  'max-width',
])
