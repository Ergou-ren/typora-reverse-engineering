#!/usr/bin/env bash
# Local Apple Silicon macOS release builder & publisher (Issue #297 / Scheme 5A).
# Produces artifacts, signatures, and latest.json 100% identical to
# `.github/workflows/release.yml` while reusing local incremental Cargo cache.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
APP_DIR="$REPO_ROOT/app"

TAG=""
DRAFT="false"
DRY_RUN="false"
WITH_TESTS="false"
ALLOW_DIRTY="false"

TMP_APPLE_KEY=""
TMP_STAGE_DIR=""

cleanup() {
  if [ -n "$TMP_APPLE_KEY" ] && [ -e "$TMP_APPLE_KEY" ]; then
    rm -f "$TMP_APPLE_KEY"
  fi
  if [ -n "$TMP_STAGE_DIR" ] && [ -d "$TMP_STAGE_DIR" ]; then
    rm -rf "$TMP_STAGE_DIR"
  fi
}
trap cleanup EXIT INT TERM

usage() {
  cat <<'EOF'
Usage: app/scripts/release-local.sh [options]

Build, sign, and optionally publish a macOS Apple Silicon release of Pica
using the local incremental Cargo/npm cache. Output filenames and latest.json
schema match `.github/workflows/release.yml` exactly:
  - Pica_<version>_aarch64.dmg
  - Pica_<version>_aarch64.app.tar.gz
  - Pica_<version>_aarch64.app.tar.gz.sig
  - latest.json

Options:
  --tag <vX.Y.Z>  Release tag to build/publish (default: exact tag on HEAD)
  --draft         Create the GitHub Release as a draft
  --dry-run       Build, sign, and stage artifacts + latest.json locally only
                  (skips publishing to GitHub Release)
  --with-tests    Run frontend lint, format:check, and vitest before building
                  (default: skipped)
  --allow-dirty   Allow running with uncommitted changes in the working tree
  -h, --help      Show this help message and exit

Signing environment (defaults to ~/.tauri/pica.key + macOS Keychain when unset):
  TAURI_SIGNING_PRIVATE_KEY       Minisign private key content
  TAURI_SIGNING_PRIVATE_KEY_FILE  Path to local private key file (default: ~/.tauri/pica.key)

Optional environment variables:
  TAURI_SIGNING_PRIVATE_KEY_PASSWORD  Password for encrypted Tauri signing key (auto-read from macOS Keychain if unset)
  TAURI_SIGNING_KEYCHAIN_SERVICE      macOS Keychain service name (default: pica-tauri-signing-password)
  RELEASE_REPO                        GitHub slug override (default: parsed from origin)
  APPLE_CERTIFICATE                   Base64-encoded Developer ID .p12 certificate
  APPLE_CERTIFICATE_PASSWORD          Password for APPLE_CERTIFICATE
  APPLE_SIGNING_IDENTITY              macOS codesign signing identity
  APPLE_API_KEY                       App Store Connect API Key ID
  APPLE_API_ISSUER                    App Store Connect API Issuer ID
  APPLE_API_KEY_PATH                  Path to App Store Connect .p8 key file
  APPLE_API_KEY_P8                    Inline .p8 key content (written to temp 0600 file
                                      and removed on exit if APPLE_API_KEY_PATH is unset)

Examples:
  # Dry-run build & sign locally using a key file outside the repo
  TAURI_SIGNING_PRIVATE_KEY_FILE=~/.tauri/pica.key \
    app/scripts/release-local.sh --tag v0.10.0-alpha.1 --dry-run

  # Build, sign, and publish GitHub Release for current HEAD tag
  TAURI_SIGNING_PRIVATE_KEY_FILE=~/.tauri/pica.key \
    app/scripts/release-local.sh
EOF
}

die() {
  echo "Error: $*" >&2
  exit 1
}

require_cmd() {
  command -v "$1" >/dev/null 2>&1 || die "Required command not found in PATH: $1"
}

resolve_repo_slug() {
  if [ -n "${RELEASE_REPO:-}" ]; then
    printf '%s\n' "$RELEASE_REPO"
    return 0
  fi

  local remote_url=""
  remote_url="$(git -C "$REPO_ROOT" remote get-url origin 2>/dev/null || true)"
  local slug=""
  case "$remote_url" in
    https://github.com/*)
      slug="${remote_url#https://github.com/}"
      ;;
    git@github.com:*)
      slug="${remote_url#git@github.com:}"
      ;;
    ssh://git@github.com/*)
      slug="${remote_url#ssh://git@github.com/}"
      ;;
  esac
  slug="${slug%.git}"
  slug="${slug%/}"
  if [[ "$slug" == */* && "$slug" != */*/* ]]; then
    printf '%s\n' "$slug"
    return 0
  fi

  if command -v gh >/dev/null 2>&1; then
    local gh_slug=""
    gh_slug="$(gh repo view --json nameWithOwner -q .nameWithOwner 2>/dev/null || true)"
    if [ -n "$gh_slug" ]; then
      printf '%s\n' "$gh_slug"
      return 0
    fi
  fi

  die "Unable to determine GitHub repository slug from git origin. Set RELEASE_REPO=owner/repo."
}

verify_lockfile_versions() {
  local expected="$1"
  node - "$REPO_ROOT" "$expected" <<'EOF'
const fs = require('node:fs')
const path = require('node:path')

const [repoRoot, expected] = process.argv.slice(2)
const mismatches = []

const pkgLock = JSON.parse(fs.readFileSync(path.join(repoRoot, 'app/package-lock.json'), 'utf8'))
if (pkgLock.version !== expected) {
  mismatches.push(`app/package-lock.json root (${pkgLock.version ?? 'missing'})`)
}
const rootPkg = pkgLock.packages && pkgLock.packages['']
if (!rootPkg || rootPkg.version !== expected) {
  mismatches.push(`app/package-lock.json packages[""] (${rootPkg?.version ?? 'missing'})`)
}

const cargoLock = fs.readFileSync(path.join(repoRoot, 'app/src-tauri/Cargo.lock'), 'utf8')
const match = /\[\[package\]\]\r?\nname = "workbench"\r?\nversion = "([^"]+)"/.exec(cargoLock)
const cargoLockVer = match ? match[1] : null
if (cargoLockVer !== expected) {
  mismatches.push(`app/src-tauri/Cargo.lock (${cargoLockVer ?? 'missing'})`)
}

if (mismatches.length > 0) {
  console.error(`Lockfile version mismatch (expected ${expected}): ${mismatches.join(', ')}`)
  process.exit(1)
}
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --tag)
      [ "$#" -ge 2 ] || die "--tag requires a value (e.g. --tag v0.10.0-alpha.1)"
      TAG="$2"
      shift 2
      ;;
    --tag=*)
      TAG="${1#*=}"
      shift
      ;;
    --draft)
      DRAFT="true"
      shift
      ;;
    --dry-run)
      DRY_RUN="true"
      shift
      ;;
    --with-tests)
      WITH_TESTS="true"
      shift
      ;;
    --allow-dirty)
      ALLOW_DIRTY="true"
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      die "Unknown option: $1 (run with --help for usage)"
      ;;
  esac
done

# 1. Host platform & toolchain checks
[ "$(uname -s)" = "Darwin" ] || die "release-local.sh must be run on macOS (got: $(uname -s))"
[ "$(uname -m)" = "arm64" ] || die "release-local.sh requires Apple Silicon arm64 (got: $(uname -m))"

if [ -d "$HOME/.cargo/bin" ]; then
  case ":$PATH:" in
    *":$HOME/.cargo/bin:"*) ;;
    *) export PATH="$HOME/.cargo/bin:$PATH" ;;
  esac
fi

require_cmd git
require_cmd node
require_cmd npm
require_cmd cargo
if [ "$DRY_RUN" != "true" ]; then
  require_cmd gh
fi

# 2. Working tree cleanliness check
if [ "$ALLOW_DIRTY" != "true" ]; then
  if [ -n "$(git -C "$REPO_ROOT" status --porcelain)" ]; then
    die "Working tree has uncommitted changes. Commit/stash them or re-run with --allow-dirty."
  fi
fi

# 3. Resolve & verify release tag across all 5 version manifests
if [ -z "$TAG" ]; then
  TAG="$(git -C "$REPO_ROOT" describe --tags --exact-match HEAD 2>/dev/null || true)"
  [ -n "$TAG" ] || die "HEAD has no exact Git tag. Pass --tag <vX.Y.Z> or tag HEAD first."
fi
[[ "$TAG" == v* ]] || die "Release tag must start with 'v' (got: '$TAG')."

RELEASE_VERSION="$(node "$APP_DIR/scripts/release.mjs" verify-version "$TAG")"
verify_lockfile_versions "$RELEASE_VERSION"
REPO="$(resolve_repo_slug)"
echo "Verified tag $TAG (version $RELEASE_VERSION) for $REPO"

# 4. Resolve signing key safely (never echo or write into repository)
if [ -z "${TAURI_SIGNING_PRIVATE_KEY:-}" ]; then
  if [ -z "${TAURI_SIGNING_PRIVATE_KEY_FILE:-}" ] && [ -f "$HOME/.tauri/pica.key" ] && [ -r "$HOME/.tauri/pica.key" ]; then
    TAURI_SIGNING_PRIVATE_KEY_FILE="$HOME/.tauri/pica.key"
  fi
  if [ -n "${TAURI_SIGNING_PRIVATE_KEY_FILE:-}" ]; then
    key_file="${TAURI_SIGNING_PRIVATE_KEY_FILE/#\~/$HOME}"
    [ -f "$key_file" ] && [ -r "$key_file" ] || die "TAURI_SIGNING_PRIVATE_KEY_FILE is not readable: $key_file"
    TAURI_SIGNING_PRIVATE_KEY="$(cat "$key_file")"
    export TAURI_SIGNING_PRIVATE_KEY
  fi
fi
[ -n "${TAURI_SIGNING_PRIVATE_KEY:-}" ] || die "Set TAURI_SIGNING_PRIVATE_KEY or TAURI_SIGNING_PRIVATE_KEY_FILE to sign OTA artifacts."

# Auto-read signing key password from macOS Keychain when unset
if [ -z "${TAURI_SIGNING_PRIVATE_KEY_PASSWORD:-}" ] && command -v security >/dev/null 2>&1; then
  keychain_pass="$(security find-generic-password -a "${USER:-$(id -un)}" -s "${TAURI_SIGNING_KEYCHAIN_SERVICE:-pica-tauri-signing-password}" -w 2>/dev/null || true)"
  if [ -n "$keychain_pass" ]; then
    export TAURI_SIGNING_PRIVATE_KEY_PASSWORD="$keychain_pass"
  fi
  unset keychain_pass
fi

# Optional Apple Developer notarization key (ADR 0014 §2.2)
if [ -n "${APPLE_API_KEY_P8:-}" ] && [ -z "${APPLE_API_KEY_PATH:-}" ]; then
  TMP_APPLE_KEY="$(mktemp "${TMPDIR:-/tmp}/pica-apple-api-key.XXXXXX.p8")"
  chmod 600 "$TMP_APPLE_KEY"
  printf '%s' "$APPLE_API_KEY_P8" > "$TMP_APPLE_KEY"
  export APPLE_API_KEY_PATH="$TMP_APPLE_KEY"
fi

# Tauri CLI checks env var presence (`var_os().is_some()`), so unset empty
# optional vars to match `.github/workflows/release.yml`.
for var in \
  TAURI_SIGNING_PRIVATE_KEY_PASSWORD \
  APPLE_CERTIFICATE \
  APPLE_CERTIFICATE_PASSWORD \
  APPLE_SIGNING_IDENTITY \
  APPLE_API_KEY \
  APPLE_API_ISSUER \
  APPLE_API_KEY_PATH; do
  if [ -z "${!var:-}" ]; then
    unset "$var"
  fi
done

# 5. Frontend dependencies & optional tests
cd "$APP_DIR"
if [ ! -d node_modules ]; then
  echo "Installing frontend dependencies..."
  npm ci --prefer-offline --no-audit --no-fund
fi

if [ "$WITH_TESTS" = "true" ]; then
  echo "Running frontend checks (--with-tests)..."
  npm run lint
  npm run format:check
  npm test
fi

# 6. Build signed Apple Silicon DMG & OTA updater bundle (reusing incremental target/)
bundle_dir="$APP_DIR/src-tauri/target/aarch64-apple-darwin/release/bundle"
rm -rf "$bundle_dir/dmg" "$bundle_dir/macos"

echo "Building signed aarch64-apple-darwin release bundle..."
npm run tauri build -- --target aarch64-apple-darwin --config src-tauri/tauri.release.conf.json

# 7. Stage canonical artifacts & generate latest.json
dmg_src="$(find "$bundle_dir/dmg" -maxdepth 1 -name '*.dmg' | head -n 1)"
tar_src="$(find "$bundle_dir/macos" -maxdepth 1 -name '*.app.tar.gz' | head -n 1)"
sig_src="$(find "$bundle_dir/macos" -maxdepth 1 -name '*.app.tar.gz.sig' | head -n 1)"

if [ -z "$dmg_src" ] || [ -z "$tar_src" ] || [ -z "$sig_src" ]; then
  echo "Missing expected bundle artifacts in $bundle_dir" >&2
  ls -la "$bundle_dir/dmg" "$bundle_dir/macos" 2>/dev/null || true
  exit 1
fi

dmg_name="Pica_${RELEASE_VERSION}_aarch64.dmg"
tar_name="Pica_${RELEASE_VERSION}_aarch64.app.tar.gz"
sig_name="Pica_${RELEASE_VERSION}_aarch64.app.tar.gz.sig"

if [ "$DRY_RUN" = "true" ]; then
  stage_dir="$APP_DIR/src-tauri/target/aarch64-apple-darwin/release/local-release/${TAG}"
  rm -rf "$stage_dir"
  mkdir -p "$stage_dir"
else
  TMP_STAGE_DIR="$(mktemp -d "${TMPDIR:-/tmp}/pica-release-assets.XXXXXX")"
  stage_dir="$TMP_STAGE_DIR"
fi

cp "$dmg_src" "$stage_dir/$dmg_name"
cp "$tar_src" "$stage_dir/$tar_name"
cp "$sig_src" "$stage_dir/$sig_name"

archive_url="https://github.com/${REPO}/releases/download/${TAG}/${tar_name}"
node "$APP_DIR/scripts/release.mjs" build-latest-json \
  --version "$RELEASE_VERSION" \
  --archive-url "$archive_url" \
  --sig-file "$stage_dir/$sig_name" \
  --notes "Pica ${TAG}" \
  --out "$stage_dir/latest.json"

echo "Staged release artifacts:"
ls -lh "$stage_dir"

if [ "$DRY_RUN" = "true" ]; then
  echo "Dry-run complete. Artifacts preserved at: $stage_dir"
  exit 0
fi

# 8. Publish to GitHub Release (mirrors `.github/workflows/release.yml`)
echo "Publishing GitHub Release $TAG to $REPO..."
if gh release view "$TAG" --repo "$REPO" >/dev/null 2>&1; then
  gh release upload "$TAG" --repo "$REPO" "$stage_dir"/* --clobber
elif [ "$DRAFT" = "true" ]; then
  gh release create "$TAG" --repo "$REPO" "$stage_dir"/* \
    --verify-tag \
    --title "Pica ${TAG}" \
    --generate-notes \
    --draft
else
  gh release create "$TAG" --repo "$REPO" "$stage_dir"/* \
    --verify-tag \
    --title "Pica ${TAG}" \
    --generate-notes
fi

echo "Published GitHub Release $TAG successfully."
