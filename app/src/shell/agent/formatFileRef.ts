// Shared `@filename · Lstart-Lend` file reference formatter for Agent panels (Issue #358).

export function formatAgentFileRefLabel(
  path: string,
  startLine?: number | null,
  endLine?: number | null,
): string {
  const norm = path.replace(/\\/g, '/')
  const idx = norm.lastIndexOf('/')
  const base = idx >= 0 ? norm.slice(idx + 1) : norm
  if (startLine && endLine && endLine > startLine) {
    return `@${base} · L${startLine}-L${endLine}`
  }
  if (startLine) {
    return `@${base} · L${startLine}`
  }
  return `@${base}`
}
