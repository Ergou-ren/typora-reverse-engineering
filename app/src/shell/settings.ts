// Motion/shelf preferences — spec defaults only; the preferences UI is
// step 7. Values mirror docs/workbench-ui-design.md §5.2/§5.6/§9.1.
export interface WorkbenchSettings {
  /** §5.2 shelf display mode. */
  shelfDisplay: 'auto-hide' | 'always' | 'always-dodge'
  /** §5.6 thumbnail hover effect. */
  shelfHoverEffect: 'dock-magnify' | 'fan' | 'pullout'
  /** §9.1 swap animation. */
  swapAnimation: 'smooth-morph' | 'stage-manager' | 'flip' | 'fade-scale' | 'none'
  /** §9 slow-motion multiplier (1 = normal, 3 = slow). */
  motionScale: 1 | 3
}

export function loadSettings(): WorkbenchSettings {
  return {
    shelfDisplay: 'auto-hide',
    shelfHoverEffect: 'dock-magnify',
    swapAnimation: 'stage-manager',
    motionScale: 1,
  }
}
