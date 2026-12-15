#!/bin/bash
# Tailscale daemon without root (userspace networking) for com.quoteunquote.tailscaled. Funnel works in this mode.
D="$HOME/Library/Application Support/qm-tailscale"; mkdir -p "$D"
exec /opt/homebrew/bin/tailscaled --tun=userspace-networking --statedir="$D" --socket="$D/tailscaled.sock" --port=41641
