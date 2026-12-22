// Swap animation "前台调度式" (§9.1) on snapshot layers (§9.2 principle 1:
// real cards hidden during the transition; only transform/opacity animate;
// interruptible).

export interface SwapAnimInput {
  container: HTMLElement
  /** Where the incoming card lands (the focused card's frame rect). */
  stageRect: DOMRect
  /** The clicked thumbnail slot rect. */
  thumbRect: DOMRect
  inUrl: string
  outUrl: string
  durationScale: number
  /** §9.1 variant; 'none' resolves immediately. */
  variant: 'morph' | 'stage' | 'flip' | 'fade' | 'none'
}

const EASE = 'cubic-bezier(0.2, 0.8, 0.2, 1)'
let running: { cancel: () => void } | null = null

function tokenValue(name: string, fallback: string): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return value || fallback
}

/** Computes `num / den` safely, falling back to `1` on zero/non-finite rects
 * so degenerate stage measurements never emit `NaN` or `Infinity` transforms. */
function safeScale(num: number, den: number): number {
  if (!Number.isFinite(num) || !Number.isFinite(den) || den <= 0) return 1
  const ratio = num / den
  return Number.isFinite(ratio) && ratio > 0 ? ratio : 1
}

export function cancelSwapAnimation(): void {
  running?.cancel()
  running = null
}

function layer(
  url: string,
  rect: { left: number; top: number; width: number; height: number },
): HTMLImageElement {
  const img = document.createElement('img')
  img.className = 'wb-swaplayer'
  img.src = url
  img.draggable = false
  Object.assign(img.style, {
    position: 'fixed',
    left: `${rect.left}px`,
    top: `${rect.top}px`,
    width: `${rect.width}px`,
    height: `${rect.height}px`,
    objectFit: 'cover',
    objectPosition: 'top left',
    borderRadius: 'var(--radius-card)',
    zIndex: '80',
    pointerEvents: 'none',
    boxShadow: 'var(--shadow-md)',
    transformOrigin: 'top left',
  } satisfies Partial<CSSStyleDeclaration>)
  return img
}

function track(anim: { cancel: () => void }): void {
  running = anim
}

/** Fade & scale (§9.1): out fades and shrinks to 97% over 180ms; the
 * incoming card fades in from 96.5% after an 80ms delay over 240ms. */
function runFade(input: SwapAnimInput): Promise<void> {
  const scale = input.durationScale
  const inEl = layer(input.inUrl, input.stageRect)
  const outEl = layer(input.outUrl, input.stageRect)
  input.container.appendChild(outEl)
  input.container.appendChild(inEl)
  const outAnim = outEl.animate(
    [
      { opacity: 1, transform: 'scale(1)' },
      { opacity: 0, transform: 'scale(0.97)' },
    ],
    { duration: 180 * scale, easing: EASE, fill: 'forwards' },
  )
  const inAnim = inEl.animate(
    [
      { opacity: 0, transform: 'scale(0.965)' },
      { opacity: 1, transform: 'scale(1)' },
    ],
    { duration: 240 * scale, delay: 80 * scale, easing: EASE, fill: 'backwards' },
  )
  const cancel = () => {
    inAnim.cancel()
    outAnim.cancel()
    inEl.remove()
    outEl.remove()
  }
  track({ cancel })
  return Promise.allSettled([inAnim.finished, outAnim.finished]).then(() => {
    if (running?.cancel === cancel) running = null
    inEl.remove()
    outEl.remove()
  })
}

/** Flip (§9.1): the outgoing card rotates 0°→90° over 240ms; after it is
 * gone the incoming card rotates -90°→0° over 280ms. */
function runFlip(input: SwapAnimInput): Promise<void> {
  const scale = input.durationScale
  const inEl = layer(input.inUrl, input.stageRect)
  const outEl = layer(input.outUrl, input.stageRect)
  inEl.style.opacity = '0'
  input.container.appendChild(outEl)
  input.container.appendChild(inEl)
  const perspective = 'perspective(1400px) '
  const outAnim = outEl.animate(
    [
      { transform: `${perspective}rotateY(0deg)`, opacity: 1 },
      { transform: `${perspective}rotateY(90deg)`, opacity: 0.4 },
    ],
    { duration: 240 * scale, easing: EASE, fill: 'forwards' },
  )
  const inAnim = inEl.animate(
    [
      { transform: `${perspective}rotateY(-90deg)`, opacity: 0.4 },
      { transform: `${perspective}rotateY(0deg)`, opacity: 1 },
    ],
    { duration: 280 * scale, delay: 240 * scale, easing: EASE, fill: 'backwards' },
  )
  const cancel = () => {
    inAnim.cancel()
    outAnim.cancel()
    inEl.remove()
    outEl.remove()
  }
  track({ cancel })
  return Promise.allSettled([inAnim.finished, outAnim.finished]).then(() => {
    if (running?.cancel === cancel) running = null
    inEl.remove()
    outEl.remove()
  })
}

/** Smooth morph (§9.1): the incoming card expands from the thumbnail rect
 * to the stage rect while flattening tilt and easing the corner radius
 * 6→10px; the outgoing card shrinks into the slot at the same time. Both
 * 380ms. */
function runMorph(input: SwapAnimInput): Promise<void> {
  const scale = input.durationScale
  const dur = 380 * scale
  // Standard inverse FLIP (Issue #172): rasterize the incoming snapshot at full
  // stageRect resolution so WebKit never upscales a tiny thumbnail texture.
  const inEl = layer(input.inUrl, input.stageRect)
  const outEl = layer(input.outUrl, input.stageRect)
  input.container.appendChild(inEl)
  input.container.appendChild(outEl)
  const dx = input.thumbRect.left - input.stageRect.left
  const dy = input.thumbRect.top - input.stageRect.top
  const sx = safeScale(input.thumbRect.width, input.stageRect.width)
  const sy = safeScale(input.thumbRect.height, input.stageRect.height)
  const inAnim = inEl.animate(
    [
      {
        transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy}) rotateY(-24deg)`,
        borderRadius: '6px',
      },
      {
        transform: 'translate(0px, 0px) scale(1, 1) rotateY(0deg)',
        borderRadius: '10px',
      },
    ],
    { duration: dur, easing: EASE, fill: 'forwards' },
  )
  const outAnim = outEl.animate(
    [
      { transform: 'translate(0px, 0px) scale(1, 1) rotateY(0deg)' },
      {
        transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy}) rotateY(-24deg)`,
      },
    ],
    { duration: dur, easing: EASE, fill: 'forwards' },
  )
  const cancel = () => {
    inAnim.cancel()
    outAnim.cancel()
    inEl.remove()
    outEl.remove()
  }
  track({ cancel })
  return Promise.allSettled([inAnim.finished, outAnim.finished]).then(() => {
    if (running?.cancel === cancel) running = null
    inEl.remove()
    outEl.remove()
  })
}

export function runSwapAnimation(input: SwapAnimInput): Promise<void> {
  cancelSwapAnimation()
  if (input.variant === 'none') return Promise.resolve()
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
    return Promise.resolve()
  }
  if (input.variant === 'morph') return runMorph(input)
  if (input.variant === 'flip') return runFlip(input)
  if (input.variant === 'fade') return runFade(input)
  const scale = input.durationScale
  const durIn = 560 * scale
  const durOut = 460 * scale
  const delayOut = 110 * scale

  // Incoming (standard inverse FLIP, Issue #172): created at full stageRect
  // size for crisp Retina rasterization, starting scaled down at thumbRect,
  // lifting to 2.1x thumbnail size at 30%, then settling to scale(1, 1).
  const inEl = layer(input.inUrl, input.stageRect)
  // Outgoing: delayed 110ms, shrinks from the stage rect into the slot.
  const outEl = layer(input.outUrl, input.stageRect)

  input.container.appendChild(inEl)
  input.container.appendChild(outEl)

  const dx = input.thumbRect.left - input.stageRect.left
  const dy = input.thumbRect.top - input.stageRect.top
  const sx = safeScale(input.thumbRect.width, input.stageRect.width)
  const sy = safeScale(input.thumbRect.height, input.stageRect.height)
  const lift = 2.1
  const shadowBase = tokenValue('--shadow-md', 'var(--shadow-md)')
  const shadowLift = tokenValue('--shadow-lift', 'var(--shadow-lift)')
  const inAnim = inEl.animate(
    [
      { transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`, boxShadow: shadowBase },
      {
        transform: `translate(${dx}px, ${dy}px) scale(${sx * lift}, ${sy * lift})`,
        boxShadow: shadowLift,
        offset: 0.3,
      },
      {
        transform: 'translate(0px, 0px) scale(1, 1)',
        boxShadow: shadowBase,
      },
    ],
    { duration: durIn, easing: EASE, fill: 'forwards' },
  )

  const outAnim = outEl.animate(
    [
      { transform: 'translate(0px, 0px) scale(1, 1)' },
      {
        transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`,
      },
    ],
    {
      duration: durOut,
      delay: delayOut,
      easing: EASE,
      fill: 'backwards',
    },
  )

  const cancel = () => {
    inAnim.cancel()
    outAnim.cancel()
    inEl.remove()
    outEl.remove()
  }
  running = { cancel }

  return Promise.allSettled([inAnim.finished, outAnim.finished]).then(() => {
    if (running?.cancel === cancel) running = null
    inEl.remove()
    outEl.remove()
  })
}
