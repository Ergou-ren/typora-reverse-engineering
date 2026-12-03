import type { PluginCapabilityRequest } from './pluginManifest'

export interface PluginCapabilityGrants {
  pluginId: string
  capabilities: PluginCapabilityRequest[]
}

export function hasPluginCapability(grants: PluginCapabilityGrants, capability: PluginCapabilityRequest) {
  return grants.capabilities.includes(capability)
}

export function assertPluginCapability(grants: PluginCapabilityGrants, capability: PluginCapabilityRequest) {
  if (!hasPluginCapability(grants, capability)) {
    throw new Error(`plugin ${grants.pluginId} lacks capability ${capability}`)
  }
}

export function createPluginCapabilityGateway(grants: PluginCapabilityGrants) {
  return {
    pluginId: grants.pluginId,
    has: (capability: PluginCapabilityRequest) => hasPluginCapability(grants, capability),
    assert: (capability: PluginCapabilityRequest) => assertPluginCapability(grants, capability),
    filter: (capabilities: PluginCapabilityRequest[]) => capabilities.filter((capability) => hasPluginCapability(grants, capability)),
  }
}
