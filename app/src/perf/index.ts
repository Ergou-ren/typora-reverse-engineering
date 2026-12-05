export function now(): number {
  return performance.now()
}

export function logPerf(label: string, ...parts: (string | number)[]): void {
  console.info(`[perf] ${label}`, ...parts)
}

/** Resolves on the next painted frame. */
export function nextPaint(): Promise<number> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => resolve(performance.now()))
  })
}
