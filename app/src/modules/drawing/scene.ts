// Pure `.excalidraw` JSON scene parser, validator, serializer, and offline asset
// path configuration (ADR 0020 §2.2–§2.3, Issue #207). Zero imports from
// `@excalidraw/excalidraw` so unit tests and lightweight checks stay fast.

export const EXCALIDRAW_ASSET_PATH = './excalidraw/'
export const EXCALIDRAW_SCHEMA_VERSION = 2
export const EXCALIDRAW_SOURCE_ID = 'pica'

export interface ExcalidrawSceneData {
  type: 'excalidraw'
  version: number
  source: string
  elements: Record<string, unknown>[]
  appState: Record<string, unknown>
  files: Record<string, unknown>
}

export type ParseExcalidrawResult =
  { ok: true; scene: ExcalidrawSceneData } | { ok: false; error: string }

// Persistent scene-level appState fields safe to keep in `.excalidraw` files.
// Transient runtime fields (e.g. `collaborators`, `editingElement`, `toast`)
// must never be written to disk or restored into a fresh Excalidraw instance.
const PERSISTED_APP_STATE_KEYS = [
  'viewBackgroundColor',
  'gridSize',
  'gridStep',
  'gridModeEnabled',
  'lockedMultiSelections',
] as const

const VIEWPORT_APP_STATE_KEYS = ['scrollX', 'scrollY', 'zoom'] as const

/**
 * Configures `window.EXCALIDRAW_ASSET_PATH` to the local offline bundle path
 * (`./excalidraw/`) before any `@excalidraw/excalidraw` code is imported so
 * fonts load 100% offline with zero CDN requests and zero CSP weakening.
 */
export function ensureExcalidrawAssetPath(
  target: { EXCALIDRAW_ASSET_PATH?: string } | undefined = typeof window !== 'undefined'
    ? (window as unknown as { EXCALIDRAW_ASSET_PATH?: string })
    : undefined,
): string {
  if (target) {
    target.EXCALIDRAW_ASSET_PATH = EXCALIDRAW_ASSET_PATH
  }
  return EXCALIDRAW_ASSET_PATH
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

export function sanitizeExcalidrawAppState(
  raw: Record<string, unknown>,
  includeViewport = false,
): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const key of PERSISTED_APP_STATE_KEYS) {
    if (key in raw && raw[key] !== undefined) {
      out[key] = raw[key]
    }
  }
  if (includeViewport) {
    for (const key of VIEWPORT_APP_STATE_KEYS) {
      if (key in raw && raw[key] !== undefined) {
        out[key] = raw[key]
      }
    }
  }
  return out
}

export function createEmptyExcalidrawScene(): ExcalidrawSceneData {
  return {
    type: 'excalidraw',
    version: EXCALIDRAW_SCHEMA_VERSION,
    source: EXCALIDRAW_SOURCE_ID,
    elements: [],
    appState: {
      viewBackgroundColor: '#ffffff',
    },
    files: {},
  }
}

/**
 * Parses and validates `.excalidraw` JSON text. Empty/whitespace input produces
 * a clean empty scene; malformed JSON or incompatible schemas return `{ ok: false }`.
 */
export function parseExcalidrawScene(raw: string): ParseExcalidrawResult {
  if (!raw.trim()) {
    return { ok: true, scene: createEmptyExcalidrawScene() }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Invalid JSON',
    }
  }
  if (!isPlainObject(parsed)) {
    return { ok: false, error: 'Excalidraw file root must be a JSON object' }
  }
  if (parsed.type !== undefined && parsed.type !== 'excalidraw') {
    return { ok: false, error: `Unexpected Excalidraw type: ${String(parsed.type)}` }
  }
  if (!Array.isArray(parsed.elements)) {
    return { ok: false, error: 'Missing or invalid "elements" array' }
  }
  for (let i = 0; i < parsed.elements.length; i++) {
    if (!isPlainObject(parsed.elements[i])) {
      return { ok: false, error: `Invalid element at index ${i}` }
    }
  }
  if (parsed.appState !== undefined && !isPlainObject(parsed.appState)) {
    return { ok: false, error: 'Invalid "appState" object' }
  }
  if (parsed.files !== undefined && !isPlainObject(parsed.files)) {
    return { ok: false, error: 'Invalid "files" object' }
  }
  const version =
    typeof parsed.version === 'number' && Number.isFinite(parsed.version) && parsed.version >= 1
      ? parsed.version
      : EXCALIDRAW_SCHEMA_VERSION
  const source =
    typeof parsed.source === 'string' && parsed.source.length > 0
      ? parsed.source
      : EXCALIDRAW_SOURCE_ID
  const appState = isPlainObject(parsed.appState)
    ? sanitizeExcalidrawAppState(parsed.appState, true)
    : {}
  const files = isPlainObject(parsed.files) ? { ...parsed.files } : {}

  return {
    ok: true,
    scene: {
      type: 'excalidraw',
      version,
      source,
      elements: parsed.elements.map((el) => ({ ...(el as Record<string, unknown>) })),
      appState,
      files,
    },
  }
}

/**
 * Serializes scene data to standard `.excalidraw` JSON (schema v2) suitable for
 * atomic disk writes and full interoperability with standard Excalidraw tools.
 */
export function serializeExcalidrawScene(scene: ExcalidrawSceneData): string {
  const payload: ExcalidrawSceneData = {
    type: 'excalidraw',
    version: scene.version || EXCALIDRAW_SCHEMA_VERSION,
    source: scene.source || EXCALIDRAW_SOURCE_ID,
    elements: scene.elements,
    appState: sanitizeExcalidrawAppState(scene.appState, false),
    files: scene.files,
  }
  return `${JSON.stringify(payload, null, 2)}\n`
}

/**
 * Computes a cheap deterministic signature over persisted scene contents
 * (elements, background/grid settings, embedded files) so viewport pan/zoom or
 * initial Excalidraw mount callbacks never spuriously flip `dirty()`.
 */
export function computeSceneSignature(
  elements: readonly Record<string, unknown>[],
  appState: Record<string, unknown>,
  files: Record<string, unknown>,
): string {
  const elParts: string[] = []
  for (let i = 0; i < elements.length; i++) {
    const el = elements[i]
    if (el.isDeleted === true) continue
    elParts.push(`${String(el.id ?? i)}:${String(el.version ?? 0)}:${String(el.versionNonce ?? 0)}`)
  }
  const persistedState = sanitizeExcalidrawAppState(appState, false)
  const fileKeys = Object.keys(files).sort()
  return JSON.stringify({
    e: elParts,
    s: persistedState,
    f: fileKeys,
  })
}

export interface DrawingFrameNode {
  id: string
  title: string
}

/** Extracts non-deleted Excalidraw frame elements for the sidebar Outline panel. */
export function extractSceneFrames(
  elements: readonly Record<string, unknown>[],
): DrawingFrameNode[] {
  const frames: DrawingFrameNode[] = []
  let unnamed = 0
  for (const el of elements) {
    if (el.isDeleted === true || el.type !== 'frame') continue
    const id = typeof el.id === 'string' ? el.id : ''
    if (!id) continue
    const rawName = typeof el.name === 'string' ? el.name.trim() : ''
    frames.push({
      id,
      title: rawName || `Frame ${++unnamed}`,
    })
  }
  return frames
}
