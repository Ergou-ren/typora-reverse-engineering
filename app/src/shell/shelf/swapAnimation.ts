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
}

const EASE = 'cubic-bezier(0.2, 0.8, 0.2, 1)'
let running: { cancel: () => void } | null = null

export function cancelSwapAnimation(): void {
  running?.cancel()
  running = null
}

function layer(
  url: string,
  rect: { left: number; top: number; width: number; height: number },
): HTMLImageElement {
  const img = document.createElement('img')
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
    borderRadius: '8px',
    zIndex: '80',
    pointerEvents: 'none',
    boxShadow: '0 4px 18px rgba(0,0,0,0.18)',
    transformOrigin: 'top left',
  } satisfies Partial<CSSStyleDeclaration>)
  return img
}

export function runSwapAnimation(input: SwapAnimInput): Promise<void> {
  cancelSwapAnimation()
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
    return Promise.resolve()
  }
  const scale = input.durationScale
  const durIn = 560 * scale
  const durOut = 460 * scale
  const delayOut = 110 * scale

  // incoming: first 30% lifts in place at the thumbnail (scale to 2.1x of
  // the thumbnail), then flies to the stage rect.
  const inEl = layer(input.inUrl, input.thumbRect)
  // outgoing: delayed 110ms, shrinks from the stage rect into the slot.
  const outEl = layer(input.outUrl, input.stageRect)

  input.container.appendChild(inEl)
  input.container.appendChild(outEl)

  const sxIn = input.stageRect.width / input.thumbRect.width
  const syIn = input.stageRect.height / input.thumbRect.height
  const lift = 2.1
  const inAnim = inEl.animate(
    [
      { transform: 'translate(0px, 0px) scale(1)', boxShadow: '0 4px 18px rgba(0,0,0,0.18)' },
      {
        transform: `translate(0px, 0px) scale(${lift})`,
        boxShadow: '0 12px 40px rgba(0,0,0,0.35)',
        offset: 0.3,
      },
      {
        transform: `translate(${input.stageRect.left - input.thumbRect.left}px, ${input.stageRect.top - input.thumbRect.top}px) scale(${sxIn}, ${syIn})`,
        boxShadow: '0 4px 18px rgba(0,0,0,0.18)',
      },
    ],
    { duration: durIn, easing: EASE, fill: 'forwards' },
  )

  const sxOut = input.thumbRect.width / input.stageRect.width
  const syOut = input.thumbRect.height / input.stageRect.height
  const outAnim = outEl.animate(
    [
      { transform: 'translate(0px, 0px) scale(1)' },
      {
        transform: `translate(${input.thumbRect.left - input.stageRect.left}px, ${input.thumbRect.top - input.stageRect.top}px) scale(${sxOut}, ${syOut})`,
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
