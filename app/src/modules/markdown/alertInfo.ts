// GFM alert-block detection helper, shared between hybrid.ts (editor) and
// renderHtml.ts (exporter) so recognition can never drift (ADR 0006 §2.1,
// ADR 0012 §2.3). No DOM, no CM6 — testable in Node.

export type AlertType = 'note' | 'tip' | 'important' | 'warning' | 'caution'

const ALERT_RE = /^\[!(note|tip|important|warning|caution)\]$/i

/**
 * Given the text of the first content line of a blockquote (after the
 * leading `>` and optional space have been stripped), returns the GFM alert
 * type, or null if the line is not a recognized alert marker.
 *
 * Rules (ADR 0012 §2.3):
 *   - Case-insensitive.
 *   - Only the five standard types: note | tip | important | warning | caution.
 *   - The line must contain ONLY the marker — no other text.
 *   - Only the outermost blockquote is ever an alert; callers are responsible
 *     for the nesting check.
 */
export function alertTypeFromLine(lineContent: string): AlertType | null {
  const m = ALERT_RE.exec(lineContent.trim())
  if (!m) return null
  return m[1].toLowerCase() as AlertType
}
