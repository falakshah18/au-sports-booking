#!/usr/bin/env bash
# Installs the deploy job's Firebase CLI from .github/deploy-tools exactly as locked, with every
# install script off, into $RUNNER_TEMP (outside the checkout), and puts it on PATH for the
# later steps. deploy.yml runs this before its Google Cloud sign-in step; deploy-tools.yml runs
# it on pull requests that change the lockfile. Tests: test-install-deploy-tools.sh.
#
# What this protects, and what it does not:
#   - npm ci installs only what package-lock.json lists, checks every tarball against its sha512,
#     and stops if package.json and the lockfile disagree. --ignore-scripts skips every
#     preinstall, install and postinstall script, so installing runs no package code. The CLI
#     does not need them: the only two in its tree are protobufjs (prints a version-scheme
#     warning) and re2, an optional native regex library that superstatic loads in a try/catch
#     and replaces with RegExp when it is missing.
#   - The version is checked from package.json metadata, so this step does not run the CLI.
#   - It is NOT isolation from the deploy credential. The deploy job has id-token: write, so any
#     code in any of its steps, this one included, could ask GitHub for an OIDC token that the
#     Workload Identity provider accepts. And deploy.sh later runs this same CLI (`firebase
#     deploy`) after the sign-in, with the credential file present. The protection is that the
#     code is pinned, lockfile-verified and reviewed (CODEOWNERS), not that it never meets a
#     credential.
# Docs: docs/07-operations/ci-cd.md#pinned-tools-and-images.
set -euo pipefail

src="$(cd "$(dirname "${BASH_SOURCE[0]}")/../deploy-tools" && pwd)"
dest="${RUNNER_TEMP:?}/deploy-tools"

rm -rf "$dest"
mkdir -p "$dest"
cp "$src/package.json" "$src/package-lock.json" "$src/.npmrc" "$dest/"
(cd "$dest" && npm ci --ignore-scripts --no-audit --no-fund)

# Plain JSON reads: neither runs code from the installed packages.
want="$(node -p 'require(process.argv[1]).dependencies["firebase-tools"]' "$src/package.json")"
got="$(node -p 'require(process.argv[1]).version' "$dest/node_modules/firebase-tools/package.json")"
if [ "$got" != "$want" ]; then
  echo "::error::npm installed firebase-tools '$got', but .github/deploy-tools/package.json pins $want."
  exit 1
fi
if [ ! -x "$dest/node_modules/.bin/firebase" ]; then
  echo "::error::npm installed firebase-tools $got, but no firebase command in node_modules/.bin."
  exit 1
fi

echo "$dest/node_modules/.bin" >> "${GITHUB_PATH:?}"
echo "Firebase CLI $got installed from the lockfile (install scripts off; not run here)."
