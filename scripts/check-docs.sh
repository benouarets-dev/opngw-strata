#!/usr/bin/env bash
# Gate of the documentation in docs/ (strata.opngw.com is built from it by opngw-developers):
# Markdown lint, front matter, toc.yml files, relative links and images, every example in
# TypeScript and Go (language tabs), private hosts.
# Adapted from opngw-docs (scripts/check.sh); scripts/check.sh runs it. Secrets are scanned by
# scripts/check.sh as a whole.
set -euo pipefail
cd "$(dirname "$0")/.."

echo "==> markdownlint (docs/)"
npx -y markdownlint-cli2@0.18.1 "docs/**/*.md"

echo "==> front matter, toc.yml and links"
node scripts/check-docs-content.mjs

echo "==> examples in TypeScript and Go"
node scripts/check-docs-examples.mjs

echo "==> private hosts"
if grep -rInE 'benouarets\.cloud|manduo' --include='*.md' --include='*.yml' docs; then
  echo "private host or customer name found" >&2
  exit 1
fi

echo "docs ok"
