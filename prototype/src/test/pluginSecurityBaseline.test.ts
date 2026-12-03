import { describe, expect, it } from 'vitest'
import { parsePluginManifest, validatePluginManifest } from '../lib/pluginManifest'
import { createPluginHostRequest, createPluginHostResponse, validatePluginHostEnvelope } from '../lib/pluginBridge'
import { createPluginCapabilityGateway } from '../lib/pluginCapabilities'

const validManifest = {
  manifestVersion: 1,
  id: 'com.example.clock',
  name: 'Clock',
  version: '1.0.0',
  entry: 'dist/plugin.html',
  module: { title: 'Clock', description: 'Clock workspace module' },
  capabilities: ['storage.read', 'storage.write', 'commands.register'],
}

describe('plugin manifest schema', () => {
  it('accepts a valid v1 manifest', () => {
    expect(validatePluginManifest(validManifest)).toEqual([])
    expect(parsePluginManifest(JSON.stringify(validManifest))?.id).toBe('com.example.clock')
  })

  it('rejects unsafe entries and unknown capabilities', () => {
    expect(validatePluginManifest({ ...validManifest, entry: '../escape.html' }).some((error) => error.includes('plugin-relative'))).toBe(true)
    expect(validatePluginManifest({ ...validManifest, capabilities: ['files.read', 'kernel.root'] }).some((error) => error.includes('unknown capability'))).toBe(true)
  })
})

describe('plugin bridge envelopes', () => {
  it('validates request and response identity', () => {
    const request = createPluginHostRequest('com.example.clock', 'service.invoke', { service: 'storage' })
    expect(validatePluginHostEnvelope(request, 'com.example.clock')).toEqual([])
    const response = createPluginHostResponse(request, 'service.result', { ok: true })
    expect(validatePluginHostEnvelope(response, 'com.example.clock')).toEqual([])
    expect(response.requestId).toBe(request.requestId)
  })

  it('rejects forged plugin identity and unknown message types', () => {
    const request = createPluginHostRequest('com.example.clock', 'service.invoke')
    expect(validatePluginHostEnvelope(request, 'com.other.plugin').some((error) => error.includes('host-assigned'))).toBe(true)
    expect(validatePluginHostEnvelope({ ...request, type: 'root.shell' }).some((error) => error.includes('unknown bridge message type'))).toBe(true)
  })
})

describe('plugin capability gateway', () => {
  it('allows granted capabilities and rejects missing capabilities', () => {
    const gateway = createPluginCapabilityGateway({ pluginId: 'com.example.clock', capabilities: ['storage.read'] })
    expect(gateway.has('storage.read')).toBe(true)
    expect(() => gateway.assert('terminal.spawn')).toThrow('lacks capability')
  })
})
