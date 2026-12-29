import { describe, expect, it } from 'vitest'
import { prepareFallbackSvg, scopeMermaidSvg } from './mermaidSvg'

describe('mermaidSvg scoping & fallback intrinsic sizing (Issue #311)', () => {
  const sampleMermaid12Seq = [
    '<svg id="wbmm2" width="100%" xmlns="http://www.w3.org/2000/svg" class="sequenceDiagram" style="max-width: 450px; background-color: transparent;" viewBox="-50 -10 450 269">',
    '<style>#wbmm2{font-family:sans-serif;}#wbmm2 .actor{stroke:#333;}#arrowhead path{fill:#333;}</style>',
    '<defs>',
    '<marker id="wbmm2_pointEnd"><path d="M0,0 L10,5 L0,10 z"/></marker>',
    '<marker id="arrowhead"><path d="M0,0 L10,5 L0,10 z"/></marker>',
    '</defs>',
    '<line x1="0" y1="0" x2="100" y2="0" marker-end="url(#arrowhead)" />',
    '<path d="M0,10 L100,10" marker-end="url(#wbmm2_pointEnd)" />',
    '</svg>',
  ].join('')

  it('converts Mermaid 12 responsive width="100%" & max-width into explicit pixel dimensions with scoped IDs', () => {
    const prepared = prepareFallbackSvg(sampleMermaid12Seq, 'wbms_test_1')

    expect(prepared.width).toBe(450)
    expect(prepared.height).toBe(269)

    // Root <svg> has explicit pixel width/height, unique ID, no width="100%", no max-width cap
    const openTag = prepared.html.match(/<svg\b[^>]*>/)?.[0] ?? ''
    expect(openTag).toContain('id="wbms_test_1"')
    expect(openTag).toContain('width="450"')
    expect(openTag).toContain('height="269"')
    expect(openTag).not.toContain('width="100%"')
    expect(openTag).not.toContain('max-width')
    expect(openTag).toContain('background-color: transparent')

    // All internal CSS selectors, prefixed markers, and fixed sequenceDiagram markers are rewritten
    expect(prepared.html).toContain('#wbms_test_1{font-family:sans-serif;}')
    expect(prepared.html).toContain('#wbms_test_1 .actor')
    expect(prepared.html).toContain('id="wbms_test_1_pointEnd"')
    expect(prepared.html).toContain('url(#wbms_test_1_pointEnd)')
    expect(prepared.html).toContain('id="wbms_test_1_arrowhead"')
    expect(prepared.html).toContain('url(#wbms_test_1_arrowhead)')
    expect(prepared.html).toContain('#wbms_test_1_arrowhead path')
    expect(prepared.html).not.toContain('wbmm2')
  })

  it('generates distinct scoped IDs across repeated mounts of the same cached SVG', () => {
    const first = scopeMermaidSvg(sampleMermaid12Seq)
    const second = scopeMermaidSvg(sampleMermaid12Seq)

    const id1 = first.match(/<svg\b[^>]*\bid="([^"]+)"/)?.[1]
    const id2 = second.match(/<svg\b[^>]*\bid="([^"]+)"/)?.[1]
    expect(id1).toBeTruthy()
    expect(id2).toBeTruthy()
    expect(id1).not.toBe(id2)
    expect(first).not.toContain('wbmm2')
    expect(second).not.toContain('wbmm2')
  })

  it('falls back to max-width style or 640x360 when viewBox is absent', () => {
    const fromMaxW = prepareFallbackSvg(
      '<svg id="wbmm9" width="100%" style="max-width: 500px;"><rect /></svg>',
      'wbms_maxw',
    )
    expect(fromMaxW.width).toBe(500)
    expect(fromMaxW.height).toBe(300)
    expect(fromMaxW.html).toContain('width="500" height="300"')

    const minimal = prepareFallbackSvg('<svg><rect /></svg>', 'wbms_min')
    expect(minimal.width).toBe(640)
    expect(minimal.height).toBe(360)
    expect(minimal.html).toContain('id="wbms_min"')
    expect(minimal.html).toContain('width="640" height="360"')
  })
})
