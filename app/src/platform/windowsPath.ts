/**
 * Converts Win32 verbatim file prefixes to their ordinary absolute form.
 * `\\?\C:\x` becomes `C:/x`; `\\?\UNC\server\share\x` becomes
 * `//server/share/x`. Non-drive device namespace paths are left unchanged.
 */
export function normalizeWindowsVerbatimPath(path: string): string {
  const slashNorm = path.replace(/\\/g, '/')
  const prefix = '//?/'
  if (!slashNorm.startsWith(prefix)) return path
  const rest = slashNorm.slice(prefix.length)
  if (/^[a-zA-Z]:(\/|$)/.test(rest)) return rest
  if (/^UNC(\/|$)/i.test(rest)) return `//${rest.slice(4)}`
  return path
}
