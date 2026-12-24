// Offline Excalidraw React view component (ADR 0020, Issue #207).
// Kept in a component-only file for clean React Fast Refresh compliance.
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentType,
  type ReactNode,
} from 'react'
import {
  loadExcalidrawOffline,
  type ExcalidrawApiLike,
  type ExcalidrawSurfaceProps,
} from './surface'

type LoadedExcalidrawModule = Awaited<ReturnType<typeof loadExcalidrawOffline>>

export function ExcalidrawCanvasView(props: ExcalidrawSurfaceProps) {
  const [mod, setMod] = useState<LoadedExcalidrawModule | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const onApiReadyRef = useRef(props.onApiReady)

  useLayoutEffect(() => {
    onApiReadyRef.current = props.onApiReady
  }, [props.onApiReady])

  useEffect(() => {
    let alive = true
    void loadExcalidrawOffline()
      .then((loaded) => {
        if (alive) setMod(loaded)
      })
      .catch((err) => {
        if (alive) {
          setLoadError(err instanceof Error ? err.message : String(err))
        }
      })
    return () => {
      alive = false
      onApiReadyRef.current(null)
    }
  }, [])

  if (loadError) {
    return (
      <div className="wb-drawing-status wb-drawing-error" role="alert">
        <div className="wb-drawing-error-desc">{loadError}</div>
      </div>
    )
  }

  if (!mod) {
    return <div className="wb-drawing-status" aria-busy="true" />
  }

  const ExcalidrawComp = mod.Excalidraw as unknown as ComponentType<Record<string, unknown>>
  const MainMenuComp = mod.MainMenu as unknown as ComponentType<{ children?: ReactNode }> & {
    DefaultItems: {
      ClearCanvas: ComponentType
      ChangeCanvasBackground: ComponentType
    }
  }

  return (
    <div className="wb-drawing-canvas-host">
      <ExcalidrawComp
        theme={props.theme}
        langCode={props.langCode}
        handleKeyboardGlobally={false}
        aiEnabled={false}
        initialData={{
          elements: props.initialScene.elements,
          appState: {
            ...props.initialScene.appState,
            theme: props.theme,
          },
          files: props.initialScene.files,
        }}
        UIOptions={{
          canvasActions: {
            loadScene: false,
            saveToActiveFile: false,
            saveAsImage: false,
            export: false,
            toggleTheme: false,
            changeViewBackgroundColor: true,
            clearCanvas: true,
          },
        }}
        renderTopRightUI={() => null}
        excalidrawAPI={(api: ExcalidrawApiLike) => props.onApiReady(api)}
        onChange={(
          elements: readonly Record<string, unknown>[],
          appState: Record<string, unknown>,
          files: Record<string, unknown>,
        ) => {
          props.onSceneChange(elements, appState, files)
        }}
      >
        <MainMenuComp>
          <MainMenuComp.DefaultItems.ClearCanvas />
          <MainMenuComp.DefaultItems.ChangeCanvasBackground />
        </MainMenuComp>
      </ExcalidrawComp>
    </div>
  )
}
