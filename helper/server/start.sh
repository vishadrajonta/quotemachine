#!/bin/bash
# Runs the helper for launchd (com.quoteunquote.helper). Logs: ~/quotemachine/helper.log
cd "$(dirname "$0")/../.." || exit 1
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
[ -f helper/server/public_url ] && PUB="$(tr -d '[:space:]' < helper/server/public_url)"
exec .venv/bin/python -u helper/qm_helper.py --port 8765 --secret-file "$PWD/.qm_secret" ${PUB:+--public-url "$PUB"}
