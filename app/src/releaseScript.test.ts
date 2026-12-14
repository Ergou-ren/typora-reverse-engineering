import { describe, it, expect } from 'vitest'
import {
  parseCargoPackageVersion,
  verifyReleaseVersions,
  buildLatestJson,
} from '../scripts/release.mjs'

describe('release script helpers (ADR 0014)', () => {
  it('parses [package] version from Cargo.toml without confusing dependency versions', () => {
    const toml = `
[package]
name = "workbench"
version = "0.5.0-alpha.1"
edition = "2021"

[dependencies]
serde = { version = "=1.0.229" }
`
    expect(parseCargoPackageVersion(toml)).toBe('0.5.0-alpha.1')
    expect(parseCargoPackageVersion('[dependencies]\nversion = "1.0.0"\n')).toBeNull()
  })

  it('verifies tag and all three manifest versions match', () => {
    expect(
      verifyReleaseVersions({
        tag: 'v0.5.0',
        packageVersion: '0.5.0',
        tauriVersion: '0.5.0',
        cargoVersion: '0.5.0',
      }),
    ).toBe('0.5.0')

    expect(
      verifyReleaseVersions({
        tag: 'v0.5.0-alpha.2',
        packageVersion: '0.5.0-alpha.2',
        tauriVersion: '0.5.0-alpha.2',
        cargoVersion: '0.5.0-alpha.2',
      }),
    ).toBe('0.5.0-alpha.2')

    expect(() =>
      verifyReleaseVersions({
        tag: '0.5.0',
        packageVersion: '0.5.0',
        tauriVersion: '0.5.0',
        cargoVersion: '0.5.0',
      }),
    ).toThrow(/Invalid release tag/)

    expect(() =>
      verifyReleaseVersions({
        tag: 'v0.5.0',
        packageVersion: '0.5.0',
        tauriVersion: '0.4.9',
        cargoVersion: '0.1.0',
      }),
    ).toThrow(/tauri\.conf\.json.*Cargo\.toml/)
  })

  it('builds a valid darwin-aarch64 latest.json manifest and rejects invalid inputs', () => {
    const manifest = buildLatestJson({
      version: '0.5.0',
      notes: '  Workbench v0.5.0  ',
      pubDate: '2026-12-14T08:00:00Z',
      archiveUrl:
        'https://github.com/Ergou-ren/typora-reverse-engineering/releases/download/v0.5.0/Workbench_0.5.0_aarch64.app.tar.gz',
      signature: '  dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZQ==\n',
    })
    expect(manifest).toEqual({
      version: '0.5.0',
      notes: 'Workbench v0.5.0',
      pub_date: '2026-12-14T08:00:00Z',
      platforms: {
        'darwin-aarch64': {
          signature: 'dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZQ==',
          url: 'https://github.com/Ergou-ren/typora-reverse-engineering/releases/download/v0.5.0/Workbench_0.5.0_aarch64.app.tar.gz',
        },
      },
    })

    expect(() =>
      buildLatestJson({
        version: '0.5.0',
        archiveUrl: 'http://insecure.example/app.tar.gz',
        signature: 'sig',
      }),
    ).toThrow(/https:\/\//)

    expect(() =>
      buildLatestJson({
        version: '0.5.0',
        archiveUrl: 'https://example.com/app.tar.gz',
        signature: '   ',
      }),
    ).toThrow(/signature/)
  })
})
