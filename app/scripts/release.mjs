#!/usr/bin/env node
// Release helpers for `.github/workflows/release.yml` (ADR 0014):
// 1. Verify version consistency across tag, package.json, tauri.conf.json, and Cargo.toml.
// 2. Build Tauri v2 `latest.json` updater manifest for `darwin-aarch64`.

import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const SEMVER_TAG_RE = /^v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/

/**
 * Extracts `version = "..."` from the `[package]` section of Cargo.toml.
 */
export function parseCargoPackageVersion(cargoToml) {
  let inPackage = false
  for (const rawLine of cargoToml.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    if (line.startsWith('[')) {
      inPackage = line === '[package]'
      continue
    }
    if (!inPackage) continue
    const match = /^version\s*=\s*"([^"]+)"/.exec(line)
    if (match) return match[1]
  }
  return null
}

/**
 * Verifies that the Git tag (`vX.Y.Z`) matches package.json, tauri.conf.json,
 * and Cargo.toml exactly. Returns the bare version (`X.Y.Z`) on success.
 */
export function verifyReleaseVersions({ tag, packageVersion, tauriVersion, cargoVersion }) {
  const m = SEMVER_TAG_RE.exec(String(tag ?? '').trim())
  if (!m) {
    throw new Error(
      `Invalid release tag "${tag}": expected semver tag starting with "v" (e.g. v0.5.0)`,
    )
  }
  const expected = m[1]
  const mismatches = []
  if (packageVersion !== expected) {
    mismatches.push(`app/package.json (${packageVersion ?? 'missing'})`)
  }
  if (tauriVersion !== expected) {
    mismatches.push(`app/src-tauri/tauri.conf.json (${tauriVersion ?? 'missing'})`)
  }
  if (cargoVersion !== expected) {
    mismatches.push(`app/src-tauri/Cargo.toml (${cargoVersion ?? 'missing'})`)
  }
  if (mismatches.length > 0) {
    throw new Error(
      `Release version mismatch for tag ${tag} (expected ${expected}): ${mismatches.join(', ')}`,
    )
  }
  return expected
}

/**
 * Constructs a Tauri v2 `latest.json` payload for the updater endpoint.
 */
export function buildLatestJson({
  version,
  notes = '',
  pubDate = new Date().toISOString(),
  archiveUrl,
  signature,
  platform = 'darwin-aarch64',
}) {
  const cleanVersion = String(version ?? '').trim()
  if (!cleanVersion) throw new Error('latest.json requires a non-empty version')
  const cleanUrl = String(archiveUrl ?? '').trim()
  if (!cleanUrl.startsWith('https://')) {
    throw new Error(`latest.json archiveUrl must use https:// (got "${cleanUrl}")`)
  }
  const cleanSig = String(signature ?? '').trim()
  if (!cleanSig) throw new Error('latest.json requires a non-empty minisign signature')

  return {
    version: cleanVersion,
    notes: String(notes ?? '').trim(),
    pub_date: pubDate,
    platforms: {
      [platform]: {
        signature: cleanSig,
        url: cleanUrl,
      },
    },
  }
}

function readRepoVersions(repoRoot) {
  const pkg = JSON.parse(readFileSync(resolve(repoRoot, 'app/package.json'), 'utf8'))
  const tauri = JSON.parse(readFileSync(resolve(repoRoot, 'app/src-tauri/tauri.conf.json'), 'utf8'))
  const cargo = readFileSync(resolve(repoRoot, 'app/src-tauri/Cargo.toml'), 'utf8')
  return {
    packageVersion: pkg.version ?? null,
    tauriVersion: tauri.version ?? null,
    cargoVersion: parseCargoPackageVersion(cargo),
  }
}

function parseFlags(args) {
  const out = {}
  for (let i = 0; i < args.length; i++) {
    const k = args[i]
    if (!k.startsWith('--')) continue
    const val = args[i + 1]
    if (val === undefined) throw new Error(`Missing value for flag ${k}`)
    out[k.slice(2)] = val
    i++
  }
  return out
}

function main(argv) {
  const [cmd, ...rest] = argv
  const scriptDir = fileURLToPath(new URL('.', import.meta.url))
  const repoRoot = resolve(scriptDir, '../..')

  if (cmd === 'verify-version') {
    const tag = rest[0]
    const versions = readRepoVersions(repoRoot)
    const verified = verifyReleaseVersions({ tag, ...versions })
    console.log(verified)
    return
  }

  if (cmd === 'build-latest-json') {
    const flags = parseFlags(rest)
    const sig = readFileSync(flags['sig-file'], 'utf8')
    const manifest = buildLatestJson({
      version: flags.version,
      notes: flags.notes ?? '',
      archiveUrl: flags['archive-url'],
      signature: sig,
      platform: flags.platform ?? 'darwin-aarch64',
    })
    writeFileSync(flags.out, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
    return
  }

  throw new Error(
    `Unknown command "${cmd ?? ''}". Usage: release.mjs <verify-version <tag> | build-latest-json --version ... --archive-url ... --sig-file ... --out ...>`,
  )
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2))
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err))
    process.exit(1)
  }
}
