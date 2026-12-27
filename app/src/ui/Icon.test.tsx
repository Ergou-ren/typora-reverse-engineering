// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

import { CardKindIcon, House, Icon, ICON_SIZE, ICON_STROKE_WIDTH, Search } from './Icon'

describe('React Icon wrapper (lucide-react, Issue #68)', () => {
  let root: Root | null = null
  let host: HTMLDivElement | null = null

  afterEach(() => {
    if (root) {
      act(() => root!.unmount())
      root = null
    }
    host?.remove()
    host = null
  })

  it('renders Lucide icons with unified 16px size, 1.75 strokeWidth, currentColor, and aria-hidden', () => {
    host = document.createElement('div')
    document.body.appendChild(host)
    act(() => {
      root = createRoot(host!)
      root.render(
        <div>
          <Icon icon={House} />
          <Icon icon={Search} size={14} className="custom-ic" />
        </div>,
      )
    })

    const svgs = host.querySelectorAll('svg')
    expect(svgs).toHaveLength(2)

    expect(svgs[0].getAttribute('width')).toBe(String(ICON_SIZE))
    expect(svgs[0].getAttribute('height')).toBe(String(ICON_SIZE))
    expect(svgs[0].getAttribute('stroke-width')).toBe(String(ICON_STROKE_WIDTH))
    expect(svgs[0].getAttribute('stroke')).toBe('currentColor')
    expect(svgs[0].getAttribute('aria-hidden')).toBe('true')
    expect(svgs[0].classList.contains('wb-icon')).toBe(true)

    expect(svgs[1].getAttribute('width')).toBe('14')
    expect(svgs[1].classList.contains('custom-ic')).toBe(true)
  })

  it('renders distinct icons for PDF and Markdown cards via CardKindIcon', () => {
    host = document.createElement('div')
    document.body.appendChild(host)
    act(() => {
      root = createRoot(host!)
      root.render(
        <div>
          <CardKindIcon kind="markdown" />
          <CardKindIcon kind="pdf" />
        </div>,
      )
    })

    const svgs = host.querySelectorAll('svg')
    expect(svgs).toHaveLength(2)
    expect(svgs[0].classList.contains('wb-md-badge-icon')).toBe(true)
    expect(svgs[0].innerHTML).not.toBe(svgs[1].innerHTML)
  })
})
