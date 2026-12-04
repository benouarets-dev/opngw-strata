#!/usr/bin/env bash
# All quality gates of Strata. Run before every commit and before tagging a release; the release
# workflow runs it too, there is no other CI.
#
# PostgreSQL tests (pgvector included) run when STRATA_TEST_PG_URL is set, or when
# ~/.config/opngw-dev-pg-url holds a connection URL (the shared dev server). Each test run creates
# its own schema and drops it afterwards, so runs do not collide. OPNGW_SKIP_PG=1 skips them.
#
# STRATA_SDK_PATH=../opngw-sdk/js/sdk (a built checkout of @opngw/sdk) adds the contract tests
# against the real SDK over its mock bindings server.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

step() { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }
require() {
  command -v "$1" >/dev/null 2>&1 || { echo "missing: $1 ($2)" >&2; exit 1; }
}
require node "brew install node"
require pnpm "brew install pnpm"

if [ "${OPNGW_SKIP_PG:-0}" = 1 ]; then
  unset STRATA_TEST_PG_URL
elif [ -z "${STRATA_TEST_PG_URL:-}" ] && [ -r "$HOME/.config/opngw-dev-pg-url" ]; then
  STRATA_TEST_PG_URL="$(cat "$HOME/.config/opngw-dev-pg-url")"
  export STRATA_TEST_PG_URL
fi
if [ -z "${STRATA_TEST_PG_URL:-}" ]; then
  echo "STRATA_TEST_PG_URL not set: PostgreSQL tests are skipped" >&2
fi

step "install"
pnpm install --frozen-lockfile

step "formatting"
pnpm format:check

step "lint"
pnpm lint

step "typecheck"
pnpm typecheck

step "tests"
pnpm test

step "build"
pnpm build

step "docs (docs/, strata.opngw.com)"
scripts/check-docs.sh

if command -v gitleaks >/dev/null 2>&1; then
  step "Secrets: gitleaks"
  # Committed history plus the working tree's sources (node_modules and builds left out).
  if git rev-parse --verify -q HEAD >/dev/null; then gitleaks git --no-banner --redact --log-level warn .; fi
  for d in README.md docs scripts src test .github; do
    [ -e "$d" ] && gitleaks dir --no-banner --redact --log-level warn "$d"
  done
else
  echo "gitleaks not installed: secret scan skipped (brew install gitleaks)" >&2
fi

step "All gates passed"
