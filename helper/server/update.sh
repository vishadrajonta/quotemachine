#!/bin/bash
# Daily (com.quoteunquote.ytdlp-update): newest yt-dlp + repo, then restart the helper if anything changed.
cd "$(dirname "$0")/../.." || exit 1
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
echo "== $(date) update"
before="$(.venv/bin/python -c 'import yt_dlp;print(yt_dlp.version.__version__)' 2>/dev/null) $(git rev-parse HEAD)"
.venv/bin/pip install -q -U "yt-dlp[default]" imageio-ffmpeg certifi
git pull -q --ff-only || echo "git pull skipped"
after="$(.venv/bin/python -c 'import yt_dlp;print(yt_dlp.version.__version__)' 2>/dev/null) $(git rev-parse HEAD)"
echo "before: $before"; echo "after:  $after"
if [ "$before" != "$after" ]; then launchctl kickstart -k "gui/$(id -u)/com.quoteunquote.helper" && echo "helper restarted"; fi
