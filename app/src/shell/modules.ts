// Module registry (ADR 0004 §2.1–2.2). Modules are feature bundles; the
// registry stores a small descriptor per module and the module code itself
// is either statically present (markdown — needed at startup) or lazily
// loaded on first use. Third-party plugins are out of scope for v0.3.
import type { Command, Binding } from '../commands/types'
import type { CardInstance, CardContext, CardInput } from './types'

export interface CardKindDefinition {
  kind: string // 'markdown', 'terminal'…
  category: 'text' | 'canvas' | 'table' | 'reader' | 'session' | 'tool'
  fileExtensions?: string[]
  singleton?: boolean
  create(ctx: CardContext, input: CardInput): Promise<CardInstance>
}

export interface ModuleDefinition {
  id: string // stable once published
  cardKinds?: CardKindDefinition[]
  commands?: Command[]
  bindings?: Binding[]
  sidebarWidgets?: unknown[] // v0.3 step 1: shape not yet defined
}

export interface ModuleDescriptor {
  id: string
  /** Extensions this module's cards can open — known before loading so
   * cardKindForPath never has to load a module just to reject it. */
  fileExtensions?: string[]
  /** Statically registered module (markdown at startup). */
  definition?: ModuleDefinition
  /** Lazy form: the module code loads on first use. */
  load?: () => Promise<ModuleDefinition>
}

const modules = new Map<string, ModuleDescriptor>()

export function registerModule(descriptor: ModuleDescriptor): void {
  modules.set(descriptor.id, descriptor)
}

/** All registered card kinds from already-loaded module definitions. */
function* loadedKinds(): Generator<CardKindDefinition> {
  for (const m of modules.values()) {
    if (m.definition?.cardKinds) yield* m.definition.cardKinds
  }
}

/** Card kind for a file path, by extension. Only already-loaded modules are
 * consulted — lazy modules must be resolved through loadModuleForPath. */
export function cardKindForPath(path: string): CardKindDefinition | null {
  const base = path.split('/').pop() ?? path
  const dot = base.lastIndexOf('.')
  if (dot <= 0) return null
  const ext = base.slice(dot + 1).toLowerCase()
  for (const kind of loadedKinds()) {
    if (kind.fileExtensions?.includes(ext)) return kind
  }
  return null
}

/** Loads the module that claims `path`'s extension (if it is lazy) and
 * returns the card kind. Static modules resolve synchronously. */
export async function loadModuleForPath(path: string): Promise<CardKindDefinition | null> {
  const direct = cardKindForPath(path)
  if (direct) return direct
  const base = path.split('/').pop() ?? path
  const dot = base.lastIndexOf('.')
  if (dot <= 0) return null
  const ext = base.slice(dot + 1).toLowerCase()
  for (const m of modules.values()) {
    if (!m.load || !m.fileExtensions?.includes(ext)) continue
    m.definition = await m.load()
    m.load = undefined // load once
    return cardKindForPath(path)
  }
  return null
}

/** All file extensions any registered module can open (for list_dir). */
export function listSupportedExtensions(): string[] {
  const out = new Set<string>()
  for (const m of modules.values()) {
    for (const ext of m.fileExtensions ?? []) out.add(ext)
  }
  return Array.from(out)
}

/** Test hook: drop all registrations. */
export function resetModulesForTests(): void {
  modules.clear()
}
