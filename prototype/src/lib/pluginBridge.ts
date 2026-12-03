export const PLUGIN_BRIDGE_PROTOCOL_VERSION = 1

export const pluginBridgeMessageTypes = [
  'handshake',
  'capability.request',
  'service.invoke',
  'service.result',
  'service.error',
  'event',
] as const

export type PluginBridgeMessageType = typeof pluginBridgeMessageTypes[number]

export interface PluginHostEnvelope {
  protocolVersion: 1
  pluginId: string
  requestId: string
  direction: 'plugin-to-host' | 'host-to-plugin'
  type: PluginBridgeMessageType
  payload?: unknown
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export function validatePluginHostEnvelope(value: unknown, expectedPluginId?: string): string[] {
  const errors: string[] = []
  if (!isRecord(value)) return ['bridge message must be an object']
  if (value.protocolVersion !== PLUGIN_BRIDGE_PROTOCOL_VERSION) errors.push('unsupported bridge protocol version')
  if (typeof value.pluginId !== 'string' || !value.pluginId) errors.push('pluginId is required')
  else if (expectedPluginId && value.pluginId !== expectedPluginId) errors.push('pluginId does not match host-assigned identity')
  if (typeof value.requestId !== 'string' || !value.requestId) errors.push('requestId is required')
  if (value.direction !== 'plugin-to-host' && value.direction !== 'host-to-plugin') errors.push('invalid bridge direction')
  if (!pluginBridgeMessageTypes.includes(value.type as PluginBridgeMessageType)) errors.push(`unknown bridge message type: ${String(value.type)}`)
  return errors
}

let requestCounter = 0

export function createPluginHostRequest(pluginId: string, type: PluginBridgeMessageType, payload?: unknown): PluginHostEnvelope {
  requestCounter += 1
  return {
    protocolVersion: PLUGIN_BRIDGE_PROTOCOL_VERSION,
    pluginId,
    requestId: `req-${Date.now()}-${requestCounter}`,
    direction: 'plugin-to-host',
    type,
    payload,
  }
}

export function createPluginHostResponse(request: PluginHostEnvelope, type: 'service.result' | 'service.error' | 'event', payload?: unknown): PluginHostEnvelope {
  return {
    protocolVersion: PLUGIN_BRIDGE_PROTOCOL_VERSION,
    pluginId: request.pluginId,
    requestId: request.requestId,
    direction: 'host-to-plugin',
    type,
    payload,
  }
}
