// Lightweight vanilla-DOM SVG icon builder for CodeMirror 6 widgets and PDF
// chrome where React is not mounted (Issue #68). Geometry mirrors `lucide-react`
// 1.89.0 (ISC) on a 24x24 viewBox with unified 1.75 strokeWidth and currentColor.
const SVG_NS = 'http://www.w3.org/2000/svg'

type SvgChildSpec =
  ['path', { d: string }] | ['line', { x1: string; y1: string; x2: string; y2: string }]

export type DomIconName =
  'arrow-up' | 'arrow-down' | 'x' | 'chevron-down' | 'image-off' | 'check' | 'minus' | 'plus'

const DOM_ICON_NODES: Record<DomIconName, readonly SvgChildSpec[]> = {
  'arrow-up': [
    ['path', { d: 'm5 12 7-7 7 7' }],
    ['path', { d: 'M12 19V5' }],
  ],
  'arrow-down': [
    ['path', { d: 'M12 5v14' }],
    ['path', { d: 'm19 12-7 7-7-7' }],
  ],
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
