export function parseCargoPackageVersion(cargoToml: string): string | null

export function verifyReleaseVersions(input: {
  tag: string | undefined
  packageVersion: string | null | undefined
  tauriVersion: string | null | undefined
  cargoVersion: string | null | undefined
}): string

export interface LatestJsonManifest {
  version: string
  notes: string
  pub_date: string
  platforms: Record<string, { signature: string; url: string }>
}

export function buildLatestJson(input: {
  version: string
  notes?: string
  pubDate?: string
  archiveUrl: string
  signature: string
  platform?: string
}): LatestJsonManifest
