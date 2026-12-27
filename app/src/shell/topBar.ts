// Pure top-bar helpers (Issue #276): concise workspace label resolution and
// dynamic ADR 0002 shortcut formatting across platforms.
import { formatKey, type BindingTable } from '../commands'
import type { PlatformOS } from '../platform/types'

export function resolveTopbarWorkspaceTitle(opts: {
  workspaceRoot: string | null
  focusedTitle: string | null
  appName: string
}): string {
  if (opts.workspaceRoot) {
    const trimmed = opts.workspaceRoot.replace(/[/\\]+$/, '')
    const parts = trimmed.split(/[/\\]/).filter(Boolean)
    const leaf = parts[parts.length - 1]
    if (leaf) return leaf
  }
  const cardTitle = opts.focusedTitle?.trim()
  if (cardTitle) return cardTitle
  return opts.appName
}

export function resolveTopbarShortcut(
  table: BindingTable,
  commandId: string,
  os: PlatformOS,
): string | null {
  const entry = table.find((e) => e.command === commandId)
  return entry ? formatKey(entry.key, os) : null
}

export function formatTopbarTooltip(label: string, shortcut: string | null): string {
  return shortcut ? `${label} (${shortcut})` : label
}
