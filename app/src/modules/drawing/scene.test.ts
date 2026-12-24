// Unit tests for `.excalidraw` JSON scene parsing, validation, serialization,
// dirty-signature hashing, and offline EXCALIDRAW_ASSET_PATH setup (Issue #207).
import { describe, it, expect } from 'vitest'
import {
  EXCALIDRAW_ASSET_PATH,
  computeSceneSignature,
  createEmptyExcalidrawScene,
  ensureExcalidrawAssetPath,
  extractSceneFrames,
  parseExcalidrawScene,
  serializeExcalidrawScene,
} from './scene'

describe('drawing/scene', () => {
  it('configures EXCALIDRAW_ASSET_PATH to local offline relative path with zero CDN URLs', () => {
    const mockWin: { EXCALIDRAW_ASSET_PATH?: string } = {}
    const path = ensureExcalidrawAssetPath(mockWin)
    expect(path).toBe('./excalidraw/')
    expect(EXCALIDRAW_ASSET_PATH).toBe('./excalidraw/')
    expect(mockWin.EXCALIDRAW_ASSET_PATH).toBe('./excalidraw/')
    expect(path).not.toMatch(/^https?:\/\//i)
  })

  it('parses empty input as a valid empty scene and round-trips standard v2 JSON', () => {
    const emptyRes = parseExcalidrawScene('   \n')
    expect(emptyRes.ok).toBe(true)
    if (!emptyRes.ok) return
    expect(emptyRes.scene.elements).toEqual([])
    expect(emptyRes.scene.type).toBe('excalidraw')
    expect(emptyRes.scene.version).toBe(2)

    const sample = JSON.stringify({
      type: 'excalidraw',
      version: 2,
      source: 'excalidraw',
      elements: [
        { id: 'rect-1', type: 'rectangle', version: 3, versionNonce: 42, isDeleted: false },
      ],
      appState: {
        viewBackgroundColor: '#fafaf9',
        gridSize: 20,
        scrollX: 120,
        scrollY: -40,
        zoom: { value: 1.25 },
        collaborators: { bad: true },
        editingElement: { id: 'transient' },
      },
      files: { f1: { id: 'f1', mimeType: 'image/png', dataURL: 'data:image/png;base64,AA==' } },
    })

    const parsed = parseExcalidrawScene(sample)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.scene.elements).toHaveLength(1)
    expect(parsed.scene.appState.viewBackgroundColor).toBe('#fafaf9')
    expect(parsed.scene.appState.scrollX).toBe(120)
    expect('collaborators' in parsed.scene.appState).toBe(false)
    expect('editingElement' in parsed.scene.appState).toBe(false)

    const serialized = serializeExcalidrawScene(parsed.scene)
    const reparsed = parseExcalidrawScene(serialized)
    expect(reparsed.ok).toBe(true)
    if (!reparsed.ok) return
    expect(reparsed.scene.elements).toEqual(parsed.scene.elements)
    expect(reparsed.scene.files).toEqual(parsed.scene.files)
    expect(reparsed.scene.appState.viewBackgroundColor).toBe('#fafaf9')
    expect('scrollX' in reparsed.scene.appState).toBe(false)
  })

  it('rejects malformed JSON and incompatible schemas without throwing', () => {
    expect(parseExcalidrawScene('{bad json')).toMatchObject({ ok: false })
    expect(parseExcalidrawScene('[]')).toMatchObject({ ok: false })
    expect(parseExcalidrawScene(JSON.stringify({ type: 'other', elements: [] }))).toMatchObject({
      ok: false,
    })
    expect(
      parseExcalidrawScene(JSON.stringify({ type: 'excalidraw', elements: 'nope' })),
    ).toMatchObject({ ok: false })
    expect(
      parseExcalidrawScene(JSON.stringify({ type: 'excalidraw', elements: [123] })),
    ).toMatchObject({ ok: false })
    expect(
      parseExcalidrawScene(JSON.stringify({ type: 'excalidraw', elements: [], appState: [] })),
    ).toMatchObject({ ok: false })
    expect(
      parseExcalidrawScene(JSON.stringify({ type: 'excalidraw', elements: [], files: 'bad' })),
    ).toMatchObject({ ok: false })
  })

  it('computes dirty signatures that ignore pan/zoom and deleted elements but detect edits', () => {
    const base = createEmptyExcalidrawScene()
    const sig0 = computeSceneSignature(base.elements, { ...base.appState, scrollX: 0 }, base.files)
    const sigPanned = computeSceneSignature(
      base.elements,
      { ...base.appState, scrollX: 400, scrollY: -200, zoom: { value: 2 } },
      base.files,
    )
    expect(sigPanned).toBe(sig0)

    const sigEdited = computeSceneSignature(
      [{ id: 'r1', type: 'rectangle', version: 1, versionNonce: 11, isDeleted: false }],
      base.appState,
      base.files,
    )
    expect(sigEdited).not.toBe(sig0)
  })

  it('extracts non-deleted frames for sidebar Outline navigation', () => {
    const frames = extractSceneFrames([
      { id: 'f1', type: 'frame', name: 'Architecture', isDeleted: false },
      { id: 'r1', type: 'rectangle', isDeleted: false },
      { id: 'f2', type: 'frame', name: '', isDeleted: false },
      { id: 'f3', type: 'frame', name: 'Deleted', isDeleted: true },
    ])
    expect(frames).toEqual([
      { id: 'f1', title: 'Architecture' },
      { id: 'f2', title: 'Frame 1' },
    ])
  })
})
