// @vitest-environment jsdom
// Unit tests for Shelf swapAnimation inverse-FLIP crispness fix (Issue #172):
// verifies all 4 animated variants rasterize `inEl` at full `stageRect` size
// (never upscaling a tiny thumbnail texture), preserve exact FLIP geometry,
// guard against zero-size rects, support interruption, and honor reduced motion.
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { cancelSwapAnimation, runSwapAnimation, type SwapAnimInput } from './swapAnimation'

interface RecordedAnimateCall {
  el: HTMLElement
  keyframes: Keyframe[]
  options: KeyframeAnimationOptions | number | undefined
  cancelled: boolean
  resolveFinished: () => void
}

function makeRect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    x: left,
    y: top,
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    toJSON: () => ({}),
  }
}

describe('swapAnimation inverse FLIP (Issue #172)', () => {
  let container: HTMLDivElement
  let calls: RecordedAnimateCall[]
  let reducedMotion: boolean

  beforeEach(() => {
    document.body.innerHTML = ''
    container = document.createElement('div')
    document.body.appendChild(container)
    calls = []
    reducedMotion = false

    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: vi.fn((query: string) => ({
        matches: query.includes('prefers-reduced-motion') ? reducedMotion : false,
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    })

    Element.prototype.animate = vi.fn(function (
      this: HTMLElement,
      keyframes: Keyframe[] | PropertyIndexedKeyframes | null,
      options?: number | KeyframeAnimationOptions,
    ) {
      let resolveFinished!: () => void
      const finished = new Promise<Animation>((resolve) => {
        resolveFinished = () => resolve({} as Animation)
      })
      const record: RecordedAnimateCall = {
        el: this,
        keyframes: Array.isArray(keyframes) ? keyframes : [],
        options,
        cancelled: false,
        resolveFinished,
      }
      calls.push(record)
      return {
        finished,
        cancel: () => {
          record.cancelled = true
          resolveFinished()
        },
      } as unknown as Animation
    })
  })

  afterEach(() => {
    cancelSwapAnimation()
    container.remove()
    vi.restoreAllMocks()
  })

  const stageRect = makeRect(300, 40, 800, 600)
  const thumbRect = makeRect(1020, 220, 64, 48)

  function baseInput(variant: SwapAnimInput['variant']): SwapAnimInput {
    return {
      container,
      stageRect,
      thumbRect,
      inUrl: 'blob:in-card',
      outUrl: 'blob:out-card',
      durationScale: 1,
      variant,
    }
  }

  it('stage variant creates inEl at full stageRect size and runs inverse FLIP with 2.1x lift', async () => {
    const promise = runSwapAnimation(baseInput('stage'))
    expect(calls).toHaveLength(2)

    const [inCall, outCall] = calls
    expect(inCall.el.getAttribute('src')).toBe('blob:in-card')
    expect(inCall.el.style.left).toBe('300px')
    expect(inCall.el.style.top).toBe('40px')
    expect(inCall.el.style.width).toBe('800px')
    expect(inCall.el.style.height).toBe('600px')
    expect(inCall.el.style.transformOrigin).toBe('top left')

    const dx = thumbRect.left - stageRect.left // 720
    const dy = thumbRect.top - stageRect.top // 180
    const sx = thumbRect.width / stageRect.width // 0.08
    const sy = thumbRect.height / stageRect.height // 0.08

    expect(inCall.keyframes).toHaveLength(3)
    expect(inCall.keyframes[0].transform).toBe(`translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`)
    expect(inCall.keyframes[1].offset).toBe(0.3)
    expect(inCall.keyframes[1].transform).toBe(
      `translate(${dx}px, ${dy}px) scale(${sx * 2.1}, ${sy * 2.1})`,
    )
    expect(inCall.keyframes[2].transform).toBe('translate(0px, 0px) scale(1, 1)')

    // Outgoing layer also stays full stageRect and shrinks cleanly into thumbRect
    expect(outCall.el.style.width).toBe('800px')
    expect(outCall.el.style.height).toBe('600px')
    expect(outCall.keyframes[1].transform).toBe(`translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`)

    calls.forEach((c) => c.resolveFinished())
    await promise
    expect(container.querySelectorAll('.wb-swaplayer')).toHaveLength(0)
  })

  it('morph variant creates inEl at full stageRect size and flattens rotateY(-24deg -> 0deg) to scale(1, 1)', async () => {
    const promise = runSwapAnimation(baseInput('morph'))
    expect(calls).toHaveLength(2)

    const [inCall] = calls
    expect(inCall.el.style.left).toBe('300px')
    expect(inCall.el.style.top).toBe('40px')
    expect(inCall.el.style.width).toBe('800px')
    expect(inCall.el.style.height).toBe('600px')

    const dx = thumbRect.left - stageRect.left
    const dy = thumbRect.top - stageRect.top
    const sx = thumbRect.width / stageRect.width
    const sy = thumbRect.height / stageRect.height

    expect(inCall.keyframes[0]).toMatchObject({
      transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy}) rotateY(-24deg)`,
      borderRadius: '6px',
    })
    expect(inCall.keyframes[1]).toMatchObject({
      transform: 'translate(0px, 0px) scale(1, 1) rotateY(0deg)',
      borderRadius: '10px',
    })

    calls.forEach((c) => c.resolveFinished())
    await promise
    expect(container.querySelectorAll('.wb-swaplayer')).toHaveLength(0)
  })

  it('flip and fade variants create inEl at full stageRect size without upscaling', async () => {
    for (const variant of ['flip', 'fade'] as const) {
      calls.length = 0
      const promise = runSwapAnimation(baseInput(variant))
      expect(calls).toHaveLength(2)
      const inCall = calls.find((c) => c.el.getAttribute('src') === 'blob:in-card')!
      expect(inCall.el.style.width).toBe('800px')
      expect(inCall.el.style.height).toBe('600px')
      expect(inCall.el.style.left).toBe('300px')
      expect(inCall.el.style.top).toBe('40px')
      for (const kf of inCall.keyframes) {
        expect(String(kf.transform ?? '')).not.toMatch(/scale\(\s*(?:[2-9]|\d{2,})/)
      }
      calls.forEach((c) => c.resolveFinished())
      await promise
    }
  })

  it('handles variant=none, prefers-reduced-motion, cancelSwapAnimation, and zero-size stageRect safely', async () => {
    // 1. variant === 'none'
    await runSwapAnimation(baseInput('none'))
    expect(calls).toHaveLength(0)
    expect(container.querySelectorAll('.wb-swaplayer')).toHaveLength(0)

    // 2. prefers-reduced-motion: reduce
    reducedMotion = true
    await runSwapAnimation(baseInput('stage'))
    expect(calls).toHaveLength(0)
    reducedMotion = false

    // 3. cancelSwapAnimation removes layers cleanly
    const active = runSwapAnimation(baseInput('stage'))
    expect(container.querySelectorAll('.wb-swaplayer')).toHaveLength(2)
    cancelSwapAnimation()
    await active
    expect(calls.every((c) => c.cancelled)).toBe(true)
    expect(container.querySelectorAll('.wb-swaplayer')).toHaveLength(0)

    // 4. zero-size stageRect never produces NaN or Infinity
    calls.length = 0
    const degenerate = runSwapAnimation({
      ...baseInput('stage'),
      stageRect: makeRect(0, 0, 0, 0),
    })
    for (const c of calls) {
      for (const kf of c.keyframes) {
        const tf = String(kf.transform ?? '')
        expect(tf).not.toContain('NaN')
        expect(tf).not.toContain('Infinity')
      }
    }
    calls.forEach((c) => c.resolveFinished())
    await degenerate
  })
})
