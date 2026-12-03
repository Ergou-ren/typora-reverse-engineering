export const PLUGIN_MANIFEST_VERSION = 1

export const pluginCapabilityRequests = [
  'storage.read',
  'storage.write',
  'commands.register',
  'commands.execute',
  'workspace.layout',
  'files.read',
  'files.write',
  'terminal.spawn',
  'network.connect',
  'credentials.use',
] as const

export type PluginCapabilityRequest = typeof pluginCapabilityRequests[number]

export interface PluginManifestV1 {
  manifestVersion: 1
  id: string
  name: string
  version: string
  entry: string
  description?: string
  module: {
    title: string
    description: string
  }
  capabilities: PluginCapabilityRequest[]
}

const pluginIdPattern = /^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)*$/
const versionPattern = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export function validatePluginManifest(value: unknown): string[] {
  const errors: string[] = []
  if (!isRecord(value)) return ['plugin manifest must be an object']

  if (value.manifestVersion !== PLUGIN_MANIFEST_VERSION) errors.push('manifestVersion must be 1')
  if (typeof value.id !== 'string' || !pluginIdPattern.test(value.id)) errors.push('id must be a reverse-domain lowercase identifier')
  if (typeof value.name !== 'string' || !value.name.trim()) errors.push('name is required')
  if (typeof value.version !== 'string' || !versionPattern.test(value.version)) errors.push('version must use semantic versioning')
  if (typeof value.entry !== 'string' || !value.entry.trim()) errors.push('entry is required')
  else if (value.entry.startsWith('/') || value.entry.includes('..') || /^[a-z]+:/i.test(value.entry)) errors.push('entry must be a plugin-relative path')

  if (!isRecord(value.module)) errors.push('module contribution is required')
  else {
    if (typeof value.module.title !== 'string' || !value.module.title.trim()) errors.push('module.title is required')
    if (typeof value.module.description !== 'string' || !value.module.description.trim()) errors.push('module.description is required')
  }

  if (!Array.isArray(value.capabilities)) errors.push('capabilities must be an array')
  else {
    const seen = new Set<string>()
    for (const capability of value.capabilities) {
      if (!pluginCapabilityRequests.includes(capability as PluginCapabilityRequest)) errors.push(`unknown capability request: ${String(capability)}`)
      if (seen.has(String(capability))) errors.push(`duplicate capability request: ${String(capability)}`)
      seen.add(String(capability))
    }
  }

  return errors
}

export function parsePluginManifest(serialized: string): PluginManifestV1 | null {
  try {
    const parsed = JSON.parse(serialized) as unknown
    return validatePluginManifest(parsed).length === 0 ? parsed as PluginManifestV1 : null
  } catch {
    return null
  }
}
