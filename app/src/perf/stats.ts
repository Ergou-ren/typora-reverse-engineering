// Dev instrumentation for the typing-performance investigation (v0.3 3b
// review). Counters are plain integer increments — negligible cost — and
// only surfaced when WORKBENCH_BENCH is set.
export const stats = {
  stageRenders: 0,
  frameRenders: 0,
  flipCount: 0,
  flipMs: 0,
  notifyCount: 0,
  notifyMs: 0,
  emitCount: 0,
  keystrokes: 0,
  shelfRenders: 0,
  reset(): void {
    this.stageRenders = 0
    this.frameRenders = 0
    this.flipCount = 0
    this.flipMs = 0
    this.notifyCount = 0
    this.notifyMs = 0
    this.emitCount = 0
    this.keystrokes = 0
    this.shelfRenders = 0
  },
  line(): string {
    return `stats: keys ${this.keystrokes} · stage ${this.stageRenders} · frames ${this.frameRenders} · shelf ${this.shelfRenders} · flips ${this.flipCount}/${this.flipMs.toFixed(0)}ms · notify ${this.notifyCount}/${this.notifyMs.toFixed(0)}ms · emits ${this.emitCount}`
  },
}
