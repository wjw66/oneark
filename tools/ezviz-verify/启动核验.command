#!/bin/zsh -l
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null || ! node -e 'process.exit(parseInt(process.versions.node) >= 20 ? 0 : 1)'; then
  echo '请先安装 Node.js 20 或更高版本，再重新打开。'
  exit 1
fi
exec node server.mjs --open
