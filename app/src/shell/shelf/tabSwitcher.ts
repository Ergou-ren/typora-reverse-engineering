// ⌃Tab switcher state machine (§5.5) as a pure reducer. Holding ⌃ and
// pressing Tab cycles forward, ⇧Tab backward; releasing ⌃ commits the swap;
// Esc or window blur cancels. The reducer is UI-free and fully testable.

export interface SwitcherState {
  active: boolean
  /** Index into the shelf order at activation time. */
  selected: number
}

export type SwitcherEvent =
  | { type: 'start'; shelfCount: number; backwards: boolean }
  | { type: 'tab'; backwards: boolean; shelfCount: number }
  | { type: 'release' }
  | { type: 'escape' }
  | { type: 'blur' }

export type SwitcherResult =
  | { kind: 'inactive' }
  | { kind: 'active'; selected: number }
  | { kind: 'commit'; selected: number }
  | { kind: 'cancel' }

export function reducer(
  state: SwitcherState,
  ev: SwitcherEvent,
): { state: SwitcherState; result: SwitcherResult } {
  switch (ev.type) {
    case 'start': {
      if (ev.shelfCount === 0) return { state, result: { kind: 'inactive' } }
      const selected = ev.backwards ? ev.shelfCount - 1 : 0
      return { state: { active: true, selected }, result: { kind: 'active', selected } }
    }
    case 'tab': {
      if (!state.active || ev.shelfCount === 0) return { state, result: { kind: 'inactive' } }
      const delta = ev.backwards ? -1 : 1
      const selected = (state.selected + delta + ev.shelfCount) % ev.shelfCount
      return { state: { active: true, selected }, result: { kind: 'active', selected } }
    }
    case 'release': {
      if (!state.active) return { state, result: { kind: 'inactive' } }
      return {
        state: { active: false, selected: 0 },
        result: { kind: 'commit', selected: state.selected },
      }
    }
    case 'escape':
    case 'blur': {
      if (!state.active) return { state, result: { kind: 'inactive' } }
      return { state: { active: false, selected: 0 }, result: { kind: 'cancel' } }
    }
  }
}

export const initialSwitcher: SwitcherState = { active: false, selected: 0 }
