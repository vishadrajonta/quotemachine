# Quote Machine helper

A tiny local server that plays the same role as the public Invidious instance, but runs on your own computer
(home internet = YouTube trusts it). With it running, the site plays the video in its own `<video>` so
**Screenshot frame** gives a clean full-res frame, and the transcript loads from it too.

## Setup (3 lines, Mac, once)
```
brew install yt-dlp deno        # or: pip3 install -U "yt-dlp[default]"   (deno is needed for YouTube's JS challenge)
cd quotemachine/helper          # or wherever qm_helper.py is
python3 qm_helper.py            # leave this window open
```
Then open https://vishadrajonta.github.io/quotemachine/ in **Chrome / Dia** and paste a link.
The status line should say `Player: Mac helper (1920×1080)`.

First time only, Chrome asks to "access other apps and services on this device": click **Allow**
(if it was blocked: lock icon in the address bar > Site settings > Local network access / Loopback > Allow).

## Options
```
python3 qm_helper.py --port 8765                       # default port (the site looks for 8765)
python3 qm_helper.py --cookies-from-browser chrome     # only if YouTube says "Sign in to confirm you're not a bot"
python3 qm_helper.py --verbose
```
Update yt-dlp when something stops working: `brew upgrade yt-dlp` or `pip3 install -U "yt-dlp[default]"`.

## What it serves (http://localhost:8765)
| route | |
|---|---|
| `GET /health` | `{"ok": true, ...}`, how the site detects it |
| `GET /api/v1/videos/ID` | Invidious-shaped JSON (`adaptiveFormats`, `formatStreams`), stream urls point back to this helper |
| `GET /api/v1/captions/ID` | caption track list (English + the video's own language) |
| `GET /api/v1/captions/ID/vtt?lang=en&auto=1` | WebVTT |
| `GET /stream?id=ID&itag=N` | bytes relayed from YouTube. Range / `206` supported, fetched upstream in <=10 MB pieces, so start and seeking are instant (nothing is downloaded up front) |

CORS is open (`Access-Control-Allow-Origin: *`, `Access-Control-Allow-Private-Network: true`, OPTIONS handled).
It only listens on `127.0.0.1`, keeps extraction info in memory for 1 hour, and writes nothing to disk.

## Tests (no YouTube needed)
```
python3 test_helper.py some_video.mp4 some_audio.m4a
```
Mocks yt-dlp, serves the two files from a fake "YouTube", and checks Range/206, CORS preflight, JSON shape, captions and expired-URL retry.

Downloading from YouTube is against YouTube's Terms of Service; this is for personal use on a class project.
