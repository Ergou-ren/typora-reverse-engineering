// @vitest-environment jsdom
// Unit & integration tests for Issue #207: DrawingCard lifecycle, `.excalidraw`
// read/write/save-as, corrupt JSON error state, 4-theme sync, bitmap snapshot
// + fallback, shelf suspend/resume preserving viewport & dirty state, lazy
// module registration (`listSupportedExtensions`), and `session.json` persistence.
import { describe, it, expect, afterEach, vi } from 'vitest'
import type { CardContext } from '../../shell/types'
import type { Platform } from '../../platform/types'
import { browserPlatform } from '../../platform/browser'
import {
  listSupportedExtensions,
  loadModuleForPath,
  registerModule,
  resetModulesForTests,
} from '../../shell/modules'
import { parseSession } from '../../shell/session/model'
import { DrawingCard } from './card'
import { drawingModuleDefinition } from './module'
import type {
  DrawingSurfaceFactory,
  ExcalidrawApiLike,
  ExcalidrawLangCode,
  ExcalidrawSurfaceProps,
  ExcalidrawTheme,
} from './surface'
import type { ExcalidrawSceneData } from './scene'

const activeCards: DrawingCard[] = []

afterEach(() => {
  while (activeCards.length > 0) {
    activeCards.pop()!.dispose()
  }
  resetModulesForTests()
  document.body.innerHTML = ''
  document.documentElement.removeAttribute('data-theme')
  document.documentElement.removeAttribute('data-palette')
  vi.restoreAllMocks()
})

interface FakeSurfaceHarness {
  factory: DrawingSurfaceFactory
  mounts: ExcalidrawSurfaceProps[]
  propUpdates: Array<{ theme: ExcalidrawTheme; langCode: ExcalidrawLangCode }>
  apiThemeUpdates: ExcalidrawTheme[]
  unmountCount: number
  emitChange: (
    elements: readonly Record<string, unknown>[],
    appState?: Record<string, unknown>,
    files?: Record<string, unknown>,
  ) => void
  setBitmapResult: (
    fn: (scene: ExcalidrawSceneData, theme: ExcalidrawTheme) => Promise<ImageBitmap | null>,
  ) => void
}

function createFakeSurface(): FakeSurfaceHarness {
  const mounts: ExcalidrawSurfaceProps[] = []
  const propUpdates: Array<{ theme: ExcalidrawTheme; langCode: ExcalidrawLangCode }> = []
  const apiThemeUpdates: ExcalidrawTheme[] = []
  let unmountCount = 0
  let latestProps: ExcalidrawSurfaceProps | null = null
  let bitmapFn: (
    scene: ExcalidrawSceneData,
    theme: ExcalidrawTheme,
  ) => Promise<ImageBitmap | null> = async () => null

  const factory: DrawingSurfaceFactory = (container, props) => {
    mounts.push(props)
    latestProps = props
    const canvasEl = document.createElement('div')
    canvasEl.className = 'excalidraw'
    canvasEl.tabIndex = 0
    container.replaceChildren(canvasEl)

    const api: ExcalidrawApiLike = {
      updateScene: ({ appState }) => {
        if (appState?.theme === 'light' || appState?.theme === 'dark') {
          apiThemeUpdates.push(appState.theme)
        }
      },
    }
    props.onApiReady(api)

    return {
      updateProps(next) {
        propUpdates.push(next)
      },
      exportBitmap(scene, theme) {
        return bitmapFn(scene, theme)
      },
      async exportSvg() {
        return '<svg xmlns="http://www.w3.org/2000/svg"></svg>\n'
      },
      async exportPng() {
        return new Uint8Array([0x89, 0x50, 0x4e, 0x47])
      },
      unmount() {
        unmountCount++
        latestProps = null
        container.replaceChildren()
      },
    }
  }

  return {
    factory,
    mounts,
    propUpdates,
    apiThemeUpdates,
    get unmountCount() {
      return unmountCount
    },
    emitChange(elements, appState = {}, files = {}) {
      latestProps?.onSceneChange(elements, appState, files)
    },
    setBitmapResult(fn) {
      bitmapFn = fn
    },
  }
}

function makeMockPlatform(overrides: Partial<Platform> = {}): {
  platform: Platform
  written: Array<{ path: string; text: string }>
} {
  const written: Array<{ path: string; text: string }> = []
  const platform: Platform = {
    ...browserPlatform,
    readTextFile: vi.fn(async () =>
      JSON.stringify({
        type: 'excalidraw',
        version: 2,
        source: 'pica',
        elements: [
          { id: 'box-1', type: 'rectangle', version: 1, versionNonce: 7, isDeleted: false },
        ],
        appState: { viewBackgroundColor: '#ffffff' },
        files: {},
      }),
    ),
    writeTextFile: vi.fn(async (path: string, text: string) => {
      written.push({ path, text })
    }),
    saveExportDialog: vi.fn(async () => '/ws/diagrams/arch.excalidraw'),
    ...overrides,
  }
  return { platform, written }
}

describe('DrawingCard & lazy drawing module (Issue #207)', () => {
  it('opens an existing .excalidraw file, tracks dirty edits, saves atomically, and sets EXCALIDRAW_ASSET_PATH', async () => {
    const { platform, written } = makeMockPlatform()
    const surface = createFakeSurface()
    const mod = drawingModuleDefinition({ mountSurface: surface.factory })
    const kind = mod.cardKinds![0]
    const ctx: CardContext = { platform, notify: vi.fn() }

    const card = (await kind.create(ctx, { path: '/ws/flow.excalidraw' })) as DrawingCard
    activeCards.push(card)

    const host = document.createElement('div')
    document.body.appendChild(host)
    card.mount(host)

    expect((window as unknown as { EXCALIDRAW_ASSET_PATH?: string }).EXCALIDRAW_ASSET_PATH).toBe(
      './excalidraw/',
    )
    expect(card.title()).toBe('flow.excalidraw')
    expect(card.dirty()).toBe(false)
    expect(surface.mounts).toHaveLength(1)

    // Initial Excalidraw normalization callback with unchanged elements must NOT mark dirty.
    surface.emitChange(
      [{ id: 'box-1', type: 'rectangle', version: 1, versionNonce: 7, isDeleted: false }],
      { viewBackgroundColor: '#ffffff', scrollX: 10 },
    )
    expect(card.dirty()).toBe(false)

    // Drawing a new element marks dirty and emits 'dirty'.
    const events: string[] = []
    card.onChange((ev) => events.push(ev.type))
    surface.emitChange(
      [
        { id: 'box-1', type: 'rectangle', version: 1, versionNonce: 7, isDeleted: false },
        { id: 'arrow-1', type: 'arrow', version: 1, versionNonce: 99, isDeleted: false },
      ],
      { viewBackgroundColor: '#ffffff', scrollX: 45, scrollY: -20, zoom: { value: 1.5 } },
    )
    expect(card.dirty()).toBe(true)
    expect(events).toContain('dirty')

    // Save writes canonical JSON and clears dirty.
    const saved = await card.save()
    expect(saved).toBe(true)
    expect(card.dirty()).toBe(false)
    expect(written).toHaveLength(1)
    expect(written[0].path).toBe('/ws/flow.excalidraw')
    const parsedSaved = JSON.parse(written[0].text)
    expect(parsedSaved.type).toBe('excalidraw')
    expect(parsedSaved.elements).toHaveLength(2)
  })

  it('creates an untitled drawing, saves exact dialog-granted path without mutation, and handles saveExportDialog errors gracefully', async () => {
    const { platform, written } = makeMockPlatform({
      saveExportDialog: vi.fn(async () => '/outside-ws/new-diagram'),
    })
    const notify = vi.fn()
    const surface = createFakeSurface()
    const card = new DrawingCard(
      { platform, notify, lastMarkdownCardPath: () => '/ws/notes.md' },
      { path: null },
      { mountSurface: surface.factory },
    )
    activeCards.push(card)

    const host = document.createElement('div')
    document.body.appendChild(host)
    card.mount(host)

    expect(card.path()).toBeNull()
    expect(card.dirty()).toBe(false)

    surface.emitChange([
      { id: 'n1', type: 'ellipse', version: 1, versionNonce: 3, isDeleted: false },
    ])
    expect(card.dirty()).toBe(true)

    // Must write the exact dialog-granted path (never mutate/append suffix) so Rust PathGrant passes.
    const ok = await card.save()
    expect(ok).toBe(true)
    expect(card.path()).toBe('/outside-ws/new-diagram')
    expect(card.title()).toBe('new-diagram')
    expect(card.dirty()).toBe(false)
    expect(written[0].path).toBe('/outside-ws/new-diagram')

    // Dialog rejection must notify error and resolve false instead of throwing.
    vi.mocked(platform.saveExportDialog).mockRejectedValueOnce(new Error('dialog failed'))
    const failed = await card.saveAs()
    expect(failed).toBe(false)
    expect(notify).toHaveBeenCalledWith('error', expect.stringContaining('dialog failed'))
  })

  it('renders an explicit in-card error state for corrupt .excalidraw JSON and fails fast on missing restore', async () => {
    const surface = createFakeSurface()
    const { platform } = makeMockPlatform({
      readTextFile: vi.fn(async () => '{corrupt-json'),
    })
    const mod = drawingModuleDefinition({ mountSurface: surface.factory })
    const kind = mod.cardKinds![0]

    const corruptCard = (await kind.create(
      { platform, notify: vi.fn() },
      { path: '/ws/broken.excalidraw' },
    )) as DrawingCard
    activeCards.push(corruptCard)

    const host = document.createElement('div')
    document.body.appendChild(host)
    corruptCard.mount(host)

    expect(surface.mounts).toHaveLength(0)
    const errEl = host.querySelector<HTMLElement>('.wb-drawing-error')
    expect(errEl).not.toBeNull()
    expect(errEl?.hidden).toBe(false)
    expect(await corruptCard.save()).toBe(false)

    // restore: true with missing file throws so restoreSession drops stale cards cleanly.
    const { platform: missingPlat } = makeMockPlatform({
      readTextFile: vi.fn(async () => {
        throw new Error('not found: /ws/gone.excalidraw')
      }),
    })
    await expect(
      kind.create(
        { platform: missingPlat, notify: vi.fn() },
        { path: '/ws/gone.excalidraw', restore: true },
      ),
    ).rejects.toThrow(/not found/)
  })

  it('preserves elements, viewport, and unsaved dirty state across suspend() / resume(), syncs theme, and handles snapshot() fallback', async () => {
    const { platform } = makeMockPlatform()
    const surface = createFakeSurface()
    document.documentElement.setAttribute('data-theme', 'light')

    const card = new DrawingCard(
      { platform, notify: vi.fn() },
      { path: '/ws/arch.excalidraw' },
      {
        mountSurface: surface.factory,
      },
    )
    activeCards.push(card)

    const host = document.createElement('div')
    document.body.appendChild(host)
    card.mount(host)
    expect(card.getTheme()).toBe('light')

    // Theme switch light -> dark -> sepia(light) -> nord(dark) propagates cleanly.
    document.documentElement.setAttribute('data-theme', 'dark')
    await Promise.resolve()
    expect(card.getTheme()).toBe('dark')
    expect(surface.propUpdates.at(-1)?.theme).toBe('dark')
    expect(surface.apiThemeUpdates.at(-1)).toBe('dark')

    document.documentElement.setAttribute('data-theme', 'sepia')
    await Promise.resolve()
    expect(card.getTheme()).toBe('light')

    // Snapshot returns bitmap when available and safely falls back to null on error.
    const fakeBitmap = { width: 320, height: 180, close: vi.fn() } as unknown as ImageBitmap
    surface.setBitmapResult(async () => fakeBitmap)
    expect(await card.snapshot()).toBe(fakeBitmap)

    surface.setBitmapResult(async () => {
      throw new Error('canvas unavailable')
    })
    expect(await card.snapshot()).toBeNull()

    // Mutate scene + pan viewport + inject transient Excalidraw runtime appState keys,
    // then suspend and resume (mirroring CardManager mount -> resume).
    surface.emitChange(
      [{ id: 's1', type: 'rectangle', version: 2, versionNonce: 55, isDeleted: false }],
      {
        viewBackgroundColor: '#ffffff',
        scrollX: 180,
        scrollY: -95,
        zoom: { value: 1.4 },
        collaborators: new Map(),
        openMenu: 'canvas',
        editingTextElement: { id: 'tmp' },
        width: 1200,
        height: 800,
      },
    )
    expect(card.dirty()).toBe(true)

    const suspended = card.suspend()
    expect(card.isSurfaceMounted()).toBe(false)
    expect(surface.unmountCount).toBe(1)

    card.mount(host)
    card.resume(suspended)
    expect(card.isSurfaceMounted()).toBe(true)
    expect(card.dirty()).toBe(true)
    const restored = card.getScene()
    expect(restored.elements).toHaveLength(1)
    expect(restored.appState.viewBackgroundColor).toBe('#ffffff')
    expect(restored.appState.scrollX).toBe(180)
    expect(restored.appState.scrollY).toBe(-95)
    expect(restored.appState.zoom).toEqual({ value: 1.4 })
    // Transient runtime fields must be stripped across suspend/resume.
    const remountedInitialState = surface.mounts.at(-1)!.initialScene.appState
    expect('collaborators' in remountedInitialState).toBe(false)
    expect('openMenu' in remountedInitialState).toBe(false)
    expect('editingTextElement' in remountedInitialState).toBe(false)
    expect('width' in remountedInitialState).toBe(false)
    expect('height' in remountedInitialState).toBe(false)
  })

  it('registers excalidraw lazily in shell/modules and preserves drawing cards in session.json', async () => {
    let loaded = false
    registerModule({
      id: 'drawing',
      fileExtensions: ['excalidraw'],
      load: async () => {
        loaded = true
        return drawingModuleDefinition()
      },
    })

    expect(listSupportedExtensions()).toContain('excalidraw')
    expect(loaded).toBe(false)

    const kind = await loadModuleForPath('/workspace/diagrams/system.excalidraw')
    expect(loaded).toBe(true)
    expect(kind?.kind).toBe('drawing')
    expect(kind?.category).toBe('canvas')

    const parsedSession = parseSession(
      JSON.stringify({
        version: 1,
        workspaceRoot: '/workspace',
        sidebar: { open: true, panel: 'home', homeTab: 'files' },
        stage: { type: 'leaf', cardId: 'c1' },
        shelf: [],
        focused: 'c1',
        cards: {
          c1: { kind: 'drawing', path: '/workspace/diagrams/system.excalidraw' },
        },
      }),
    )
    expect(parsedSession?.cards.c1).toEqual({
      kind: 'drawing',
      path: '/workspace/diagrams/system.excalidraw',
    })
  })
})
