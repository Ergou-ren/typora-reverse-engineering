// Offline Excalidraw loader and surface mount harness (ADR 0020, Issue #207).
// Always sets `window.EXCALIDRAW_ASSET_PATH = './excalidraw/'` BEFORE any
// `@excalidraw/excalidraw` dynamic import so zero CDN requests are issued.
import { createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { ensureExcalidrawAssetPath, type ExcalidrawSceneData } from './scene'
import { canvasToPngBytes, serializeSvgElement } from './embed'
import { ExcalidrawCanvasView } from './ExcalidrawCanvasView'

export type ExcalidrawTheme = 'light' | 'dark'
export type ExcalidrawLangCode = 'zh-CN' | 'en'

export interface ExcalidrawApiLike {
  updateScene?: (sceneData: {
    elements?: readonly Record<string, unknown>[]
    appState?: Record<string, unknown>
  }) => void
  getSceneElements?: () => readonly Record<string, unknown>[]
  getAppState?: () => Record<string, unknown>
  getFiles?: () => Record<string, unknown>
  scrollToContent?: (target?: unknown, opts?: { fitToContent?: boolean; animate?: boolean }) => void
}

export interface ExcalidrawSurfaceProps {
  initialScene: ExcalidrawSceneData
  theme: ExcalidrawTheme
  langCode: ExcalidrawLangCode
  onSceneChange: (
    elements: readonly Record<string, unknown>[],
    appState: Record<string, unknown>,
    files: Record<string, unknown>,
  ) => void
  onApiReady: (api: ExcalidrawApiLike | null) => void
}

export interface MountedDrawingSurface {
  updateProps(props: Pick<ExcalidrawSurfaceProps, 'theme' | 'langCode'>): void
  exportBitmap(scene: ExcalidrawSceneData, theme: ExcalidrawTheme): Promise<ImageBitmap | null>
  exportSvg(scene: ExcalidrawSceneData, theme: ExcalidrawTheme): Promise<string | null>
  exportPng(scene: ExcalidrawSceneData, theme: ExcalidrawTheme): Promise<Uint8Array | null>
  unmount(): void
}

export type DrawingSurfaceFactory = (
  container: HTMLElement,
  props: ExcalidrawSurfaceProps,
) => MountedDrawingSurface

type LoadedExcalidrawModule = typeof import('@excalidraw/excalidraw')

let cachedExcalidrawPromise: Promise<LoadedExcalidrawModule> | null = null

export function loadExcalidrawOffline(): Promise<LoadedExcalidrawModule> {
  ensureExcalidrawAssetPath()
  if (!cachedExcalidrawPromise) {
    cachedExcalidrawPromise = Promise.all([
      import('@excalidraw/excalidraw/index.css'),
      import('@excalidraw/excalidraw'),
    ])
      .then(([, mod]) => mod)
      .catch((err) => {
        cachedExcalidrawPromise = null
        throw err
      })
  }
  return cachedExcalidrawPromise
}

/**
 * Mounts the offline Excalidraw React surface into `container`.
 */
export function mountDefaultDrawingSurface(
  container: HTMLElement,
  initialProps: ExcalidrawSurfaceProps,
): MountedDrawingSurface {
  const root: Root = createRoot(container)
  let currentProps: ExcalidrawSurfaceProps = { ...initialProps }

  const render = () => {
    root.render(createElement(ExcalidrawCanvasView, currentProps))
  }
  render()

  return {
    updateProps(next) {
      if (next.theme === currentProps.theme && next.langCode === currentProps.langCode) return
      currentProps = { ...currentProps, ...next }
      render()
    },
    async exportBitmap(
      scene: ExcalidrawSceneData,
      theme: ExcalidrawTheme,
    ): Promise<ImageBitmap | null> {
      if (typeof createImageBitmap !== 'function') return null
      try {
        const mod = await loadExcalidrawOffline()
        const nonDeleted = scene.elements.filter((el) => el.isDeleted !== true)
        if (nonDeleted.length === 0) return null
        const canvas = await mod.exportToCanvas({
          elements: nonDeleted as never,
          appState: {
            ...scene.appState,
            exportWithDarkMode: theme === 'dark',
            exportBackground: true,
          } as never,
          files: scene.files as never,
          maxWidthOrHeight: 640,
        })
        return await createImageBitmap(canvas)
      } catch {
        return null
      }
    },
    async exportSvg(scene: ExcalidrawSceneData, theme: ExcalidrawTheme): Promise<string | null> {
      const mod = await loadExcalidrawOffline()
      const nonDeleted = scene.elements.filter((el) => el.isDeleted !== true)
      if (nonDeleted.length === 0) return null
      const svgEl = await mod.exportToSvg({
        elements: nonDeleted as never,
        appState: {
          ...scene.appState,
          exportWithDarkMode: theme === 'dark',
          exportBackground: true,
        } as never,
        files: scene.files as never,
      })
      return serializeSvgElement(svgEl)
    },
    async exportPng(
      scene: ExcalidrawSceneData,
      theme: ExcalidrawTheme,
    ): Promise<Uint8Array | null> {
      const mod = await loadExcalidrawOffline()
      const nonDeleted = scene.elements.filter((el) => el.isDeleted !== true)
      if (nonDeleted.length === 0) return null
      const canvas = await mod.exportToCanvas({
        elements: nonDeleted as never,
        appState: {
          ...scene.appState,
          exportWithDarkMode: theme === 'dark',
          exportBackground: true,
        } as never,
        files: scene.files as never,
      })
      return await canvasToPngBytes(canvas)
    },
    unmount() {
      root.unmount()
    },
  }
}
