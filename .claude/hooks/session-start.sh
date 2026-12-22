#!/bin/bash
# Cloud sessions only: install what the typescript-lsp plugin in .claude/settings.json needs.
# Skips anything already installed, so later starts are quick.
set -euo pipefail
[ "${CLAUDE_CODE_REMOTE:-}" = "true" ] || exit 0
cd "${CLAUDE_PROJECT_DIR:-.}"

if ! command -v typescript-language-server >/dev/null; then
  echo "installing typescript-language-server" >&2
  npm install -g --silent --no-fund --no-audit typescript-language-server@6.1.0 >&2
fi

# The server uses the project's own TypeScript and type packages. npm ci leaves package-lock.json untouched.
hashes=node_modules/.session-start.sha256
if ! sha256sum --check --status "$hashes" 2>/dev/null; then
  rm -f "$hashes"
  echo "installing npm packages" >&2
  npm ci --no-fund --no-audit >&2
  sha256sum package.json package-lock.json > "$hashes"
fi
