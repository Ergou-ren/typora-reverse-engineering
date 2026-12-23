// Pure SSH target parsing, client-side validation (mirroring Rust ADR 0018 §2.1),
// and display formatting helpers. Zero DOM / zero React — directly unit-tested.
import type { SshTargetInput } from '../../platform/types'

export const MAX_SSH_TOKEN_LEN = 255
export const MAX_SSH_LABEL_LEN = 128

const DISALLOWED_SHELL_CHARS_RE = /[\s\\;|&$`()<>"'!*?/]/

export type SshValidationErrorCode =
  'empty' | 'tooLong' | 'leadingDash' | 'invalidChars' | 'invalidPort'

export interface ParsedSshQuickTarget {
  host: string
  user?: string
  port?: number
}

function hasControlChar(raw: string): boolean {
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i)
    if (code < 0x20 || code === 0x7f) return true
  }
  return false
}

function validateCommonToken(
  raw: string,
  extraDisallow?: RegExp,
): { ok: true; value: string } | { ok: false; error: SshValidationErrorCode } {
  if (!raw) return { ok: false, error: 'empty' }
  if (raw.length > MAX_SSH_TOKEN_LEN) return { ok: false, error: 'tooLong' }
  if (raw.startsWith('-')) return { ok: false, error: 'leadingDash' }
  if (
    hasControlChar(raw) ||
    DISALLOWED_SHELL_CHARS_RE.test(raw) ||
    (extraDisallow && extraDisallow.test(raw))
  ) {
    return { ok: false, error: 'invalidChars' }
  }
  return { ok: true, value: raw }
}

export function validateSshAliasInput(
  raw: string,
): { ok: true; value: string } | { ok: false; error: SshValidationErrorCode } {
  return validateCommonToken(raw.trim())
}

export function validateSshHostInput(
  raw: string,
): { ok: true; value: string } | { ok: false; error: SshValidationErrorCode } {
  return validateCommonToken(raw.trim(), /@/)
}

export function validateSshUserInput(
  raw: string,
): { ok: true; value: string | undefined } | { ok: false; error: SshValidationErrorCode } {
  const trimmed = raw.trim()
  if (!trimmed) return { ok: true, value: undefined }
  return validateCommonToken(trimmed, /[@:]/)
}

export function validateSshPortInput(
  raw: string | number | null | undefined,
): { ok: true; value: number | undefined } | { ok: false; error: SshValidationErrorCode } {
  if (raw === null || raw === undefined) return { ok: true, value: undefined }
  if (typeof raw === 'number') {
    if (!Number.isInteger(raw) || raw < 1 || raw > 65535) {
      return { ok: false, error: 'invalidPort' }
    }
    return { ok: true, value: raw }
  }
  const trimmed = raw.trim()
  if (!trimmed) return { ok: true, value: undefined }
  if (!/^\d+$/.test(trimmed)) return { ok: false, error: 'invalidPort' }
  const num = Number(trimmed)
  if (!Number.isSafeInteger(num) || num < 1 || num > 65535) {
    return { ok: false, error: 'invalidPort' }
  }
  return { ok: true, value: num }
}

export function validateSshLabelInput(
  raw: string,
): { ok: true; value: string | undefined } | { ok: false; error: SshValidationErrorCode } {
  const trimmed = raw.trim()
  if (!trimmed) return { ok: true, value: undefined }
  if (trimmed.length > MAX_SSH_LABEL_LEN) return { ok: false, error: 'tooLong' }
  if (hasControlChar(trimmed)) return { ok: false, error: 'invalidChars' }
  return { ok: true, value: trimmed }
}

/**
 * Parses quick SSH target formats (`host`, `user@host`, `host:port`,
 * `user@host:port`, `[ipv6]:port`) and validates every extracted component.
 */
export function parseSshQuickTarget(raw: string):
  | { ok: true; target: ParsedSshQuickTarget }
  | {
      ok: false
      field: 'host' | 'user' | 'port'
      error: SshValidationErrorCode
    } {
  const trimmed = raw.trim()
  if (!trimmed) return { ok: false, field: 'host', error: 'empty' }
  if (trimmed.startsWith('-')) return { ok: false, field: 'host', error: 'leadingDash' }
  if (hasControlChar(trimmed) || DISALLOWED_SHELL_CHARS_RE.test(trimmed)) {
    return { ok: false, field: 'host', error: 'invalidChars' }
  }

  let user: string | undefined
  let hostPort = trimmed
  const atIdx = trimmed.indexOf('@')
  if (atIdx !== -1) {
    // Reject multiple `@` signs.
    if (trimmed.indexOf('@', atIdx + 1) !== -1) {
      return { ok: false, field: 'host', error: 'invalidChars' }
    }
    const rawUser = trimmed.slice(0, atIdx)
    const userRes = validateCommonToken(rawUser, /[@:]/)
    if (!userRes.ok) return { ok: false, field: 'user', error: userRes.error }
    user = userRes.value
    hostPort = trimmed.slice(atIdx + 1)
    if (!hostPort) return { ok: false, field: 'host', error: 'empty' }
  }

  let host = hostPort
  let port: number | undefined

  if (hostPort.startsWith('[')) {
    const closeIdx = hostPort.indexOf(']')
    if (closeIdx === -1) return { ok: false, field: 'host', error: 'invalidChars' }
    host = hostPort.slice(1, closeIdx)
    const rest = hostPort.slice(closeIdx + 1)
    if (rest) {
      if (!rest.startsWith(':')) return { ok: false, field: 'port', error: 'invalidPort' }
      const portRes = validateSshPortInput(rest.slice(1))
      if (!portRes.ok || portRes.value === undefined) {
        return { ok: false, field: 'port', error: 'invalidPort' }
      }
      port = portRes.value
    }
  } else {
    const firstColon = hostPort.indexOf(':')
    const lastColon = hostPort.lastIndexOf(':')
    // Only split `:port` when there is a single colon (leave bare IPv6 literals intact).
    if (firstColon !== -1 && firstColon === lastColon) {
      host = hostPort.slice(0, firstColon)
      const portStr = hostPort.slice(firstColon + 1)
      const portRes = validateSshPortInput(portStr)
      if (!portRes.ok || portRes.value === undefined) {
        return { ok: false, field: 'port', error: 'invalidPort' }
      }
      port = portRes.value
    }
  }

  const hostRes = validateSshHostInput(host)
  if (!hostRes.ok) return { ok: false, field: 'host', error: hostRes.error }

  return {
    ok: true,
    target: {
      host: hostRes.value,
      ...(user !== undefined ? { user } : {}),
      ...(port !== undefined ? { port } : {}),
    },
  }
}

/** Formats canonical remote target string (`alias` or `[user@]host[:port]`). */
export function formatSshSessionTarget(target: SshTargetInput): string {
  if (target.kind === 'alias') return target.alias
  const base = target.user ? `${target.user}@${target.host}` : target.host
  return target.port !== undefined && target.port !== null ? `${base}:${target.port}` : base
}

/** Formats concise subtitle for `~/.ssh/config` hosts or saved bookmarks. */
export function formatSshTargetSubtitle(info: {
  hostName?: string
  host?: string
  user?: string
  port?: number
}): string {
  const host = info.hostName ?? info.host
  if (!host) {
    if (info.user && info.port && info.port !== 22) return `${info.user} · :${info.port}`
    if (info.user) return info.user
    if (info.port && info.port !== 22) return `:${info.port}`
    return ''
  }
  const withUser = info.user ? `${info.user}@${host}` : host
  return info.port && info.port !== 22 ? `${withUser}:${info.port}` : withUser
}

/** Formats card title for an SSH session (paired with accented `SSH` badge in chrome). */
export function formatSshCardTitle(target: SshTargetInput): string {
  if (target.kind === 'alias') return target.alias
  const label = target.label?.trim()
  return label || formatSshSessionTarget(target)
}
