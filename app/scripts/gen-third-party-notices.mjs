// Rebuild the offline notices from npm ci and the locally cached Apple Silicon crates.
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const app = new URL('../', import.meta.url)
const read = (path) => readFileSync(new URL(path, app), 'utf8')
const { packages } = JSON.parse(read('package-lock.json'))
const { version: elkVersion, resolved: elkArchive } = packages['node_modules/elkjs']
const mermaidVersion = packages['node_modules/mermaid'].version

// These packages supply license files but lack the singular npm license field.
const licenseFiles = {
  'fuzzy@0.1.3': 'MIT (LICENSE-MIT)',
  'khroma@2.1.0': 'MIT (license)',
}
const npm = []
for (const [path, pkg] of Object.entries(packages)) {
  if (!path || pkg.dev || pkg.devOptional) continue
  const id = `${pkg.name ?? path.split('node_modules/').at(-1)}@${pkg.version}`
  const license = pkg.license ?? licenseFiles[id]
  if (!license) throw new Error(`Review license for ${id}`)
  npm.push(`${id}  ${license}`)
}

const target = 'aarch64-apple-darwin'
const cargo = JSON.parse(
  execFileSync(
    'cargo',
    ['metadata', '--format-version=1', '--locked', '--offline', '--filter-platform', target],
    {
      cwd: fileURLToPath(new URL('src-tauri/', app)),
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
    },
  ),
)
const rust = cargo.packages
  .filter((pkg) => pkg.id !== cargo.resolve.root)
  .map((pkg) => {
    if (!pkg.license) throw new Error(`Review license for ${pkg.id}`)
    return `${pkg.name}@${pkg.version}  ${pkg.license}`
  })
const libgit2Sys = cargo.packages.find((pkg) => pkg.name === 'libgit2-sys')
const libgit2Notice = libgit2Sys
  ? `
libgit2 (bundled via libgit2-sys ${libgit2Sys.version})
Pica statically links libgit2 under GPL-2.0-only WITH GCC-exception-2.0 (the libgit2 linking exception, approved per ADR 0023).
Upstream source code: https://github.com/libgit2/libgit2
Rust bindings (git2 / libgit2-sys, MIT OR Apache-2.0): https://github.com/rust-lang/git2-rs
`
  : ''

const notices = `Pica — Third-party software notices

elkjs ${elkVersion}
Copyright (c) 2017 Kiel University and others.
Pica uses elkjs under the Eclipse Public License 2.0 (EPL-2.0).
Mermaid uses elkjs to calculate node and edge positions for ELK diagram layouts.

Source code for this version is available from the upstream repository.
Select tag ${elkVersion} at https://github.com/kieler/elkjs or download
https://github.com/kieler/elkjs/archive/refs/tags/${elkVersion}.tar.gz
The upstream README describes how to build it with Eclipse Layout Kernel.
Eclipse Layout Kernel source: https://github.com/eclipse/elk
npm distribution: ${elkArchive}

${read('node_modules/elkjs/LICENSE.md')}
Mermaid ${mermaidVersion}
https://github.com/mermaid-js/mermaid

${read('node_modules/mermaid/LICENSE')}
${read('node_modules/mermaid/THIRD_PARTY_NOTICES')}${libgit2Notice}
Dependency inventory
====================

The following lists record package versions and upstream license metadata.
They include optional and build-time packages. License expressions reproduce
the choices published by upstream projects.

npm — non-development entries in package-lock.json
--------------------------------------------------

${[...new Set(npm)].sort().join('\n')}

Rust — Cargo metadata for ${target}
-----------------------------------------------

${rust.sort().join('\n')}
`
writeFileSync(new URL('THIRD_PARTY_NOTICES.txt', app), notices)
