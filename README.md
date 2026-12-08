# quote un-quote

Send a podcast. Get the quote.

Browser-only static site (vanilla HTML/CSS/JS, canvas). No server, no AI, nothing uploaded.

1. paste a YouTube link (optional start time)
2. paste the YouTube transcript (or let it auto-load)
   (Find me quotes is disabled for now)
3. write up to 3 captions (copy lines from the transcript), add up to 3 screenshots
4. tweak the caption style, download the PNGs

Rename: edit the `<h1 id="name">` and `<title>` in `index.html`.

## Where the clean player gets its video
In order: **Mac helper** (`helper/qm_helper.py`, runs on your own computer, see `helper/README.md`) -> public Invidious instance -> YouTube iframe (tab capture).
The status line under the link shows which one is playing. **Load video file** (or drop an .mp4 onto step 1) plays a downloaded file locally, clean screenshots always work.

## Auto transcript
On Load it asks public Invidious instances (CORS-enabled) for the English captions, so it depends on those instances being up.
Falls back to manual paste. YouTube auto-captions bleep profanity as `****`.

## Screenshot frame
Uses tab capture (getDisplayMedia), desktop browsers only.

## Clean screenshots (v3)
The player is now a plain `<video crossorigin="anonymous">` fed by a public Invidious instance (`/api/v1/videos/ID?local=true`, proxied streams with CORS). It picks the best H.264/VP9 video-only track up to 1080p and plays the audio track in a synced hidden `<audio>`. "Screenshot frame" draws the current frame to a canvas and saves a clean PNG at the video's native resolution (no overlays, no permission prompt, works on mobile). Transcript timestamps seek `video.currentTime` directly.
If the instance is down or the canvas is blocked, it falls back to the YouTube iframe with tab capture (desktop only), or upload your own screenshots.
