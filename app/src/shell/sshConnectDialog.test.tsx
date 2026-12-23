// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { browserPlatform, clearBrowserMockSsh } from '../platform/browser'
import { SshConnectDialog } from './SshConnectDialog'
import { createSshDialogKeyInterceptor } from './sshConnectDialogKeys'
import { resetSshHostsStore } from './sshHostsStore'
import { closeSshDialog, getUi, openSshDialog } from './uiStore'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function setInputValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

describe('SshConnectDialog (ADR 0018, Issue #195)', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    document.body.innerHTML = ''
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    clearBrowserMockSsh()
    resetSshHostsStore()
    closeSshDialog()
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    closeSshDialog()
    clearBrowserMockSsh()
    resetSshHostsStore()
    host.remove()
  })

  it('rejects option injection and invalid ports inline without submitting', async () => {
    const onConnect = vi.fn()
    act(() => {
      openSshDialog({ mode: 'connect' })
      root.render(<SshConnectDialog platform={browserPlatform} onConnect={onConnect} />)
    })

    const hostInput = host.querySelector('input[name="host"]') as HTMLInputElement
    const portInput = host.querySelector('input[name="port"]') as HTMLInputElement
    const form = host.querySelector('form') as HTMLFormElement

    act(() => {
      setInputValue(hostInput, '-oProxyCommand=id')
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    expect(onConnect).not.toHaveBeenCalled()

    act(() => {
      setInputValue(hostInput, 'prod.example.com')
      setInputValue(portInput, '70000')
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    expect(onConnect).not.toHaveBeenCalled()
    expect(getUi().sshDialog).not.toBeNull()
  })

  it('parses quick user@host:port, saves password-free bookmark when checked, and connects', async () => {
    const onConnect = vi.fn()
    const onSaved = vi.fn()
    act(() => {
      openSshDialog({ mode: 'connect' })
      root.render(
        <SshConnectDialog platform={browserPlatform} onConnect={onConnect} onSaved={onSaved} />,
      )
    })

    const hostInput = host.querySelector('input[name="host"]') as HTMLInputElement
    const nameInput = host.querySelector('input[name="name"]') as HTMLInputElement
    const checkbox = host.querySelector('input[type="checkbox"]') as HTMLInputElement
    const form = host.querySelector('form') as HTMLFormElement

    act(() => {
      setInputValue(hostInput, 'deploy@10.0.0.5:2222')
      setInputValue(nameInput, 'Prod Web')
      checkbox.click()
    })

    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      await Promise.resolve()
    })

    expect(onConnect).toHaveBeenCalledWith({
      kind: 'direct',
      host: '10.0.0.5',
      user: 'deploy',
      port: 2222,
      label: 'Prod Web',
    })
    expect(onSaved).toHaveBeenCalledWith('Prod Web')
    expect(getUi().sshDialog).toBeNull()

    const saved = await browserPlatform.sshSavedHostsList()
    expect(saved).toHaveLength(1)
    expect(saved[0]).toMatchObject({
      name: 'Prod Web',
      host: '10.0.0.5',
      user: 'deploy',
      port: 2222,
    })
  })

  it('edits an existing bookmark in place and closes cleanly on Cancel or Escape interceptor', async () => {
    const existing = await browserPlatform.sshSavedHostUpsert({
      name: 'Staging',
      host: '10.0.0.8',
      user: 'ops',
      port: 22,
    })
    const onConnect = vi.fn()

    act(() => {
      openSshDialog({ mode: 'edit', bookmark: existing })
      root.render(<SshConnectDialog platform={browserPlatform} onConnect={onConnect} />)
    })

    const nameInput = host.querySelector('input[name="name"]') as HTMLInputElement
    const form = host.querySelector('form') as HTMLFormElement
    act(() => {
      setInputValue(nameInput, 'Staging Primary')
    })

    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      await Promise.resolve()
    })

    expect(onConnect).not.toHaveBeenCalled()
    expect(getUi().sshDialog).toBeNull()
    const list = await browserPlatform.sshSavedHostsList()
    expect(list[0]).toMatchObject({ id: existing.id, name: 'Staging Primary', host: '10.0.0.8' })

    // Re-open and close via ADR 0002 Escape interceptor.
    act(() => {
      openSshDialog({ mode: 'connect' })
    })
    expect(getUi().sshDialog).not.toBeNull()
    const interceptor = createSshDialogKeyInterceptor()
    act(() => {
      expect(interceptor(new KeyboardEvent('keydown', { key: 'Escape' }))).toBe(true)
    })
    expect(getUi().sshDialog).toBeNull()
    expect(interceptor(new KeyboardEvent('keydown', { key: 'Escape' }))).toBe(false)
  })
})
