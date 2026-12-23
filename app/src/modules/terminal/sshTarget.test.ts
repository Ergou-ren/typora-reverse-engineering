import { describe, it, expect } from 'vitest'
import {
  formatSshCardTitle,
  formatSshSessionTarget,
  formatSshTargetSubtitle,
  parseSshQuickTarget,
  validateSshAliasInput,
  validateSshHostInput,
  validateSshLabelInput,
  validateSshPortInput,
  validateSshUserInput,
} from './sshTarget'

describe('SSH target parser, validators & formatters (ADR 0018, Issue #195)', () => {
  it('parses host, user@host, host:port, user@host:port, and IPv6 targets', () => {
    expect(parseSshQuickTarget('example.com')).toEqual({
      ok: true,
      target: { host: 'example.com' },
    })
    expect(parseSshQuickTarget('alice@10.0.0.5')).toEqual({
      ok: true,
      target: { host: '10.0.0.5', user: 'alice' },
    })
    expect(parseSshQuickTarget('example.com:2222')).toEqual({
      ok: true,
      target: { host: 'example.com', port: 2222 },
    })
    expect(parseSshQuickTarget('deploy@10.0.0.5:2222')).toEqual({
      ok: true,
      target: { host: '10.0.0.5', user: 'deploy', port: 2222 },
    })
    expect(parseSshQuickTarget('ops@[2001:db8::1]:2200')).toEqual({
      ok: true,
      target: { host: '2001:db8::1', user: 'ops', port: 2200 },
    })
    expect(parseSshQuickTarget('2001:db8::1')).toEqual({
      ok: true,
      target: { host: '2001:db8::1' },
    })
  })

  it('rejects option injection (leading -), whitespace, control chars, shell metachars, and invalid ports', () => {
    expect(parseSshQuickTarget('')).toEqual({ ok: false, field: 'host', error: 'empty' })
    expect(parseSshQuickTarget('-oProxyCommand=id')).toEqual({
      ok: false,
      field: 'host',
      error: 'leadingDash',
    })
    expect(parseSshQuickTarget('--help')).toEqual({
      ok: false,
      field: 'host',
      error: 'leadingDash',
    })
    expect(parseSshQuickTarget('alice@-oProxyCommand=id')).toEqual({
      ok: false,
      field: 'host',
      error: 'leadingDash',
    })
    expect(parseSshQuickTarget('host with space')).toEqual({
      ok: false,
      field: 'host',
      error: 'invalidChars',
    })
    expect(parseSshQuickTarget('host;id')).toEqual({
      ok: false,
      field: 'host',
      error: 'invalidChars',
    })
    expect(parseSshQuickTarget('host\nline')).toEqual({
      ok: false,
      field: 'host',
      error: 'invalidChars',
    })
    expect(parseSshQuickTarget('a@b@c')).toEqual({
      ok: false,
      field: 'host',
      error: 'invalidChars',
    })
    expect(parseSshQuickTarget('example.com:0')).toEqual({
      ok: false,
      field: 'port',
      error: 'invalidPort',
    })
    expect(parseSshQuickTarget('example.com:65536')).toEqual({
      ok: false,
      field: 'port',
      error: 'invalidPort',
    })
    expect(parseSshQuickTarget('example.com:abc')).toEqual({
      ok: false,
      field: 'port',
      error: 'invalidPort',
    })
  })

  it('validates individual alias, host, user, port, and label inputs', () => {
    expect(validateSshAliasInput('prod-web')).toEqual({ ok: true, value: 'prod-web' })
    expect(validateSshAliasInput('-bad')).toEqual({ ok: false, error: 'leadingDash' })

    expect(validateSshHostInput('10.0.0.5')).toEqual({ ok: true, value: '10.0.0.5' })
    expect(validateSshHostInput('alice@10.0.0.5')).toEqual({ ok: false, error: 'invalidChars' })

    expect(validateSshUserInput('')).toEqual({ ok: true, value: undefined })
    expect(validateSshUserInput('deploy')).toEqual({ ok: true, value: 'deploy' })
    expect(validateSshUserInput('-root')).toEqual({ ok: false, error: 'leadingDash' })
    expect(validateSshUserInput('user:22')).toEqual({ ok: false, error: 'invalidChars' })

    expect(validateSshPortInput('')).toEqual({ ok: true, value: undefined })
    expect(validateSshPortInput('2222')).toEqual({ ok: true, value: 2222 })
    expect(validateSshPortInput(0)).toEqual({ ok: false, error: 'invalidPort' })
    expect(validateSshPortInput('70000')).toEqual({ ok: false, error: 'invalidPort' })

    expect(validateSshLabelInput('  Prod Web  ')).toEqual({ ok: true, value: 'Prod Web' })
    expect(validateSshLabelInput('a'.repeat(129))).toEqual({ ok: false, error: 'tooLong' })
  })

  it('formats session target labels, subtitles, and card titles cleanly', () => {
    expect(formatSshSessionTarget({ kind: 'alias', alias: 'prod-web' })).toBe('prod-web')
    expect(
      formatSshSessionTarget({ kind: 'direct', host: '10.0.0.5', user: 'deploy', port: 2222 }),
    ).toBe('deploy@10.0.0.5:2222')
    expect(formatSshSessionTarget({ kind: 'direct', host: 'example.com' })).toBe('example.com')

    expect(formatSshTargetSubtitle({ hostName: '10.0.0.5', user: 'deploy', port: 22 })).toBe(
      'deploy@10.0.0.5',
    )
    expect(formatSshTargetSubtitle({ host: '10.0.0.5', user: 'deploy', port: 2222 })).toBe(
      'deploy@10.0.0.5:2222',
    )

    expect(formatSshCardTitle({ kind: 'alias', alias: 'prod-web' })).toBe('prod-web')
    expect(
      formatSshCardTitle({
        kind: 'direct',
        host: '10.0.0.5',
        user: 'deploy',
        port: 2222,
        label: 'Prod Web',
      }),
    ).toBe('Prod Web')
    expect(formatSshCardTitle({ kind: 'direct', host: '10.0.0.5', user: 'deploy' })).toBe(
      'deploy@10.0.0.5',
    )
  })
})
