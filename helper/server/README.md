# Always-on server mode (Mac + Tailscale Funnel)

Public address: https://black.tail89eeaf.ts.net  (Tailscale Funnel -> 127.0.0.1:8765). The site (app.js, PUBLIC_HELPER) tries it first
(3.5 s /health), then a helper on the same computer, then the YouTube player.

Install / refresh LaunchAgents (no sudo): `bash helper/server/install.sh`
Services: com.quoteunquote.helper (KeepAlive, helper.log), .ytdlp-update (daily 04:30: pip -U yt-dlp + git pull, restart if changed),
.tailscaled (userspace, no root), .caffeinate (keep awake). Restart helper: `launchctl kickstart -k gui/$(id -u)/com.quoteunquote.helper`
Tailscale CLI: `helper/server/ts status`, `helper/server/ts funnel status`. Funnel config persists in tailscaled state.
Public url for signed links: `helper/server/public_url` (git-ignored). Signing key: `~/quotemachine/.qm_secret`.
Also needed once: `sudo pmset -a sleep 0 disksleep 0 womp 1 disablesleep 1`.

Security: CORS only for https://vishadrajonta.github.io (+ localhost); /api needs that Origin/Referer; /stream and caption urls need a
6 h HMAC token; per-IP and global rate limits; 8/32 concurrent streams; 64 MB per response; no live / >6 h videos.
