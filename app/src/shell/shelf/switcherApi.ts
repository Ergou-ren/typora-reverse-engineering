/** Imperative bridge so the command table can drive the same reducer the
 * window listeners use. Set by the mounted Shelf. */
export const shelfSwitcherApi: {
  next: (backwards: boolean) => void
  isActive: () => boolean
} = {
  next: () => {},
  isActive: () => false,
}
