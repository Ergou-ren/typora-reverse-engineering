import type { PlatformOS } from './types'

/**
 * Detects the host OS from a browser/WebView user-agent string (defaulting to
 * `navigator.userAgent` when available). Shared by `tauriPlatform` and
 * `browserPlatform` so platform-aware paths and shortcuts match the host OS.
 */
export function detectPlatformOS(
  ua: string = typeof navigator !== 'undefined' ? navigator.userAgent : '',
): PlatformOS {
  if (/mac|darwin/i.test(ua)) return 'mac'
  if (/win/i.test(ua)) return 'windows'
  return 'linux'
}
