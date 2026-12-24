#!/usr/bin/env bash
# Installs the deploy job's Firebase CLI from .github/deploy-tools exactly as locked, with every
# install script off, into $RUNNER_TEMP (outside the checkout), and puts it on PATH for the
# later steps. deploy.yml runs this BEFORE it signs in to Google Cloud, so no package code runs
# while a credential exists; deploy-tools.yml runs it on pull requests that change the lockfile.
#
# npm ci installs only what package-lock.json lists, checks every tarball against its sha512,
# and stops if package.json and the lockfile disagree. --ignore-scripts skips every preinstall,
# install and postinstall script. The CLI does not need them: the only two in its tree are
# protobufjs (prints a version-scheme warning) and re2, an optional native regex library that
# superstatic loads in a try/catch and replaces with RegExp when it is missing.
# Docs: docs/07-operations/ci-cd.md#pinned-tools-and-images.
set -euo pipefail

src="$(cd "$(dirname "${BASH_SOURCE[0]}")/../deploy-tools" && pwd)"
dest="${RUNNER_TEMP:?}/deploy-tools"

rm -rf "$dest"
mkdir -p "$dest"
cp "$src/package.json" "$src/package-lock.json" "$src/.npmrc" "$dest/"
(cd "$dest" && npm ci --ignore-scripts --no-audit --no-fund)

want="$(node -p 'require(process.argv[1]).dependencies["firebase-tools"]' "$src/package.json")"
got="$("$dest/node_modules/.bin/firebase" --version)"
if [ "$got" != "$want" ]; then
  echo "::error::The Firebase CLI says it is version '$got', but .github/deploy-tools/package.json pins $want."
  exit 1
fi

echo "$dest/node_modules/.bin" >> "${GITHUB_PATH:?}"
echo "Firebase CLI $got installed from the lockfile (install scripts off)."
