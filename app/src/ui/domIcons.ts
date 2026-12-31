// Lightweight vanilla-DOM SVG icon builder for CodeMirror 6 widgets and PDF
// chrome where React is not mounted (Issue #68). Geometry mirrors `lucide-react`
// 1.89.0 (ISC) on a 24x24 viewBox with unified 1.75 strokeWidth and currentColor.
const SVG_NS = 'http://www.w3.org/2000/svg'

type SvgChildSpec =
  | ['path', { d: string }]
  | ['line', { x1: string; y1: string; x2: string; y2: string }]
  | ['rect', { x: string; y: string; width: string; height: string; rx?: string; ry?: string }]
  | ['circle', { cx: string; cy: string; r: string }]

export type DomIconName =
  | 'arrow-up'
  | 'arrow-down'
  | 'arrow-up-right'
  | 'chevron-left'
  | 'chevron-right'
  | 'x'
  | 'chevron-down'
  | 'image-off'
  | 'check'
  | 'minus'
  | 'plus'
  | 'align-left'
  | 'align-center'
  | 'align-right'
  | 'rows-2-plus-bottom'
  | 'columns-2-plus-right'
  | 'panel-bottom-close'
  | 'panel-right-close'
  | 'table-properties'
  | 'copy'
  | 'trash'
  | 'rotate-ccw'
  | 'quote'
  | 'terminal'
  | 'sparkles'
  | 'clipboard-paste'

const DOM_ICON_NODES: Record<DomIconName, readonly SvgChildSpec[]> = {
  'arrow-up': [
    ['path', { d: 'm5 12 7-7 7 7' }],
    ['path', { d: 'M12 19V5' }],
  ],
  'arrow-down': [
    ['path', { d: 'M12 5v14' }],
    ['path', { d: 'm19 12-7 7-7-7' }],
  ],
  'arrow-up-right': [
    ['path', { d: 'M7 7h10v10' }],
    ['path', { d: 'M7 17 17 7' }],
  ],
  'chevron-left': [['path', { d: 'm15 18-6-6 6-6' }]],
  'chevron-right': [['path', { d: 'm9 18 6-6-6-6' }]],
  x: [
    ['path', { d: 'M18 6 6 18' }],
    ['path', { d: 'm6 6 12 12' }],
  ],
  'chevron-down': [['path', { d: 'm6 9 6 6 6-6' }]],
  'image-off': [
    ['line', { x1: '2', y1: '2', x2: '22', y2: '22' }],
    ['path', { d: 'M10.41 10.41a2 2 0 1 1-2.83-2.83' }],
    ['line', { x1: '13.5', y1: '13.5', x2: '6', y2: '21' }],
    ['line', { x1: '18', y1: '12', x2: '21', y2: '15' }],
    ['path', { d: 'M3.59 3.59A2 2 0 0 0 3 5v14a2 2 0 0 0 2 2h14c.55 0 1.052-.22 1.41-.59' }],
    ['path', { d: 'M21 15V5a2 2 0 0 0-2-2H9' }],
  ],
  check: [['path', { d: 'M20 6 9 17l-5-5' }]],
  minus: [['path', { d: 'M5 12h14' }]],
  plus: [
    ['path', { d: 'M5 12h14' }],
    ['path', { d: 'M12 5v14' }],
  ],
  'align-left': [
    ['path', { d: 'M21 5H3' }],
    ['path', { d: 'M15 12H3' }],
    ['path', { d: 'M17 19H3' }],
  ],
  'align-center': [
    ['path', { d: 'M21 5H3' }],
    ['path', { d: 'M17 12H7' }],
    ['path', { d: 'M19 19H5' }],
  ],
  'align-right': [
    ['path', { d: 'M21 5H3' }],
    ['path', { d: 'M21 12H9' }],
    ['path', { d: 'M21 19H7' }],
  ],
  'rows-2-plus-bottom': [
    ['path', { d: 'M12 22v-6' }],
    [
      'path',
      {
        d: 'M18.464 21H19a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h.535',
      },
    ],
    ['path', { d: 'M21 12H3' }],
    ['path', { d: 'M9 19h6' }],
  ],
  'columns-2-plus-right': [
    ['path', { d: 'M12 3v18' }],
    ['path', { d: 'M16 12h6' }],
    ['path', { d: 'M19 15V9' }],
    [
      'path',
      {
        d: 'M21 5.536V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-.535',
      },
    ],
  ],
  'panel-bottom-close': [
    ['rect', { width: '18', height: '18', x: '3', y: '3', rx: '2' }],
    ['path', { d: 'M3 15h18' }],
    ['path', { d: 'm15 8-3 3-3-3' }],
  ],
  'panel-right-close': [
    ['rect', { width: '18', height: '18', x: '3', y: '3', rx: '2' }],
    ['path', { d: 'M15 3v18' }],
    ['path', { d: 'm8 9 3 3-3 3' }],
  ],
  'table-properties': [
    ['path', { d: 'M15 3v18' }],
    ['rect', { width: '18', height: '18', x: '3', y: '3', rx: '2' }],
    ['path', { d: 'M21 9H3' }],
    ['path', { d: 'M21 15H3' }],
  ],
  copy: [
    ['rect', { width: '14', height: '14', x: '8', y: '8', rx: '2', ry: '2' }],
    ['path', { d: 'M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2' }],
  ],
  trash: [
    ['path', { d: 'M10 11v6' }],
    ['path', { d: 'M14 11v6' }],
    ['path', { d: 'M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6' }],
    ['path', { d: 'M3 6h18' }],
    ['path', { d: 'M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2' }],
  ],
  'rotate-ccw': [
    ['path', { d: 'M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8' }],
    ['path', { d: 'M3 3v5h5' }],
  ],
  quote: [
    [
      'path',
      {
        d: 'M16 3a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2 1 1 0 0 1 1 1v1a2 2 0 0 1-2 2 1 1 0 0 0-1 1v2a1 1 0 0 0 1 1 6 6 0 0 0 6-6V5a2 2 0 0 0-2-2z',
      },
    ],
    [
      'path',
      {
        d: 'M5 3a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2 1 1 0 0 1 1 1v1a2 2 0 0 1-2 2 1 1 0 0 0-1 1v2a1 1 0 0 0 1 1 6 6 0 0 0 6-6V5a2 2 0 0 0-2-2z',
      },
    ],
  ],
  terminal: [
    ['path', { d: 'M12 19h8' }],
    ['path', { d: 'm4 17 6-6-6-6' }],
  ],
  sparkles: [
    [
      'path',
      {
        d: 'M11.017 2.814a1 1 0 0 1 1.966 0l1.051 5.558a2 2 0 0 0 1.594 1.594l5.558 1.051a1 1 0 0 1 0 1.966l-5.558 1.051a2 2 0 0 0-1.594 1.594l-1.051 5.558a1 1 0 0 1-1.966 0l-1.051-5.558a2 2 0 0 0-1.594-1.594l-5.558-1.051a1 1 0 0 1 0-1.966l5.558-1.051a2 2 0 0 0 1.594-1.594z',
      },
    ],
    ['path', { d: 'M20 2v4' }],
    ['path', { d: 'M22 4h-4' }],
    ['circle', { cx: '4', cy: '20', r: '2' }],
  ],
  'clipboard-paste': [
    ['path', { d: 'M12 14h8' }],
    ['path', { d: 'M16 4h2a2 2 0 0 1 2 2v2.37' }],
    ['path', { d: 'm17 17 3-3-3-3' }],
    ['path', { d: 'M8 4H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-.37' }],
    ['rect', { x: '8', y: '2', width: '8', height: '4', rx: '1' }],
  ],
}

export function createDomIcon(
  name: DomIconName,
  opts?: { size?: number; strokeWidth?: number; className?: string },
): SVGSVGElement {
  const size = opts?.size ?? 14
  const strokeWidth = opts?.strokeWidth ?? 1.75
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('width', String(size))
  svg.setAttribute('height', String(size))
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', String(strokeWidth))
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('data-icon', name)
  svg.setAttribute('class', opts?.className ? `wb-icon ${opts.className}` : 'wb-icon')

  for (const [tag, attrs] of DOM_ICON_NODES[name]) {
    const child = document.createElementNS(SVG_NS, tag)
    for (const [k, v] of Object.entries(attrs)) {
      child.setAttribute(k, v)
    }
    svg.appendChild(child)
  }
  return svg
}
