import type { Platform } from './types'
import { tauriPlatform } from './tauri'
import { browserPlatform } from './browser'

// In a Tauri WebView the runtime injects __TAURI_INTERNALS__; in a plain
// browser (vite dev, unit tests) we fall back to an in-memory no-op platform.
const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window

export const platform: Platform = isTauri ? tauriPlatform : browserPlatform

export type { Platform, MetadataDocumentRef, MetadataDocumentUpdatedEvent } from './types'
