// Module registry (ADR 0004 §2.1–2.2). Modules are feature bundles; the
// registry stores a small descriptor per module and the module code itself
// is either statically present (markdown — needed at startup) or lazily
// loaded on first use. Third-party plugins are out of scope for v0.3.
import type { Command, Binding } from '../commands/types'
import { registerModule as registerCommandModule } from '../commands'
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
const inFlightLoads = new Map<string, Promise<ModuleDefinition>>()

export function registerModule(descriptor: ModuleDescriptor): void {
  modules.set(descriptor.id, descriptor)
}

/** All registered card kinds from already-loaded module definitions. */
function* loadedKinds(): Generator<CardKindDefinition> {
  for (const m of modules.values()) {
    if (m.definition?.cardKinds) yield* m.definition.cardKinds
  }
}

function extensionOf(path: string): string | null {
  const base = path.split('/').pop() ?? path
  const dot = base.lastIndexOf('.')
  if (dot <= 0) return null
  return base.slice(dot + 1).toLowerCase()
}

async function ensureLoaded(m: ModuleDescriptor): Promise<ModuleDefinition | undefined> {
  if (m.definition) return m.definition
  if (!m.load) return undefined
  let pending = inFlightLoads.get(m.id)
  if (!pending) {
    pending = m.load()
    inFlightLoads.set(m.id, pending)
  }
  try {
    const def = await pending
    m.definition = def
    m.load = undefined // load once
    if (def.commands?.length || def.bindings?.length) {
      registerCommandModule(def.commands ?? [], def.bindings ?? [])
    }
    return def
  } finally {
    inFlightLoads.delete(m.id)
  }
}

/** Looks up an already-loaded card kind by its kind name (e.g. 'markdown'). */
export function cardKindByName(kind: string): CardKindDefinition | null {
  for (const k of loadedKinds()) {
    if (k.kind === kind) return k
  }
  return null
}

/** Card kind for a file path, by extension. Only already-loaded modules are
 * consulted — lazy modules must be resolved through loadModuleForPath. */
export function cardKindForPath(path: string): CardKindDefinition | null {
  const ext = extensionOf(path)
  if (!ext) return null
  for (const kind of loadedKinds()) {
    if (kind.fileExtensions?.some((e) => e.toLowerCase() === ext)) return kind
  }
  return null
}

/** Loads the module that claims `path`'s extension (if it is lazy) and
 * returns the card kind. Static modules resolve synchronously. */
export async function loadModuleForPath(path: string): Promise<CardKindDefinition | null> {
  const direct = cardKindForPath(path)
  if (direct) return direct
  const ext = extensionOf(path)
  if (!ext) return null
  for (const m of modules.values()) {
    if (!m.load || !m.fileExtensions?.some((e) => e.toLowerCase() === ext)) continue
    await ensureLoaded(m)
    return cardKindForPath(path)
  }
  return null
}

/** Resolves a card kind by name, lazily loading the owning module (via its
 * file path or matching module id) if needed. */
export async function loadModuleForKind(
  kind: string,
  path?: string,
): Promise<CardKindDefinition | null> {
  const direct = cardKindByName(kind)
  if (direct) return direct
  if (path) {
    await loadModuleForPath(path)
    const afterPath = cardKindByName(kind)
    if (afterPath) return afterPath
  }
  const byId = modules.get(kind)
  if (byId?.load) {
    await ensureLoaded(byId)
    return cardKindByName(kind)
  }
  return null
}

/** All file extensions any registered module can open (for list_dir). */
export function listSupportedExtensions(): string[] {
  const out = new Set<string>()
  for (const m of modules.values()) {
    for (const ext of m.fileExtensions ?? []) out.add(ext.toLowerCase())
    for (const kind of m.definition?.cardKinds ?? []) {
      for (const ext of kind.fileExtensions ?? []) out.add(ext.toLowerCase())
    }
  }
  return Array.from(out)
}

/** Test hook: drop all registrations. */
export function resetModulesForTests(): void {
  modules.clear()
  inFlightLoads.clear()
}
