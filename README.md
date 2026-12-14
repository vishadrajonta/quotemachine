# quote un-quote

Paste a YouTube link, grab a frame, add the quote.

Browser-only static site (vanilla HTML/CSS/JS, canvas). No server, nothing uploaded.

1. **Video**: paste a YouTube link (it loads on paste; a `?t=` in the link sets the start).
2. **Transcript**: loads by itself when it can. Click a line to jump there. Tick **Auto-grab** and a click grabs that frame and puts the line on it as the caption. `+ caption` adds just the text.
3. **Quotes**: three cards that show the finished image. **Grab frame** fills the next card and uses the line being spoken as the caption. Pick a look (Box / Clean / Caps), size, position; the rest is under **More**. **Download** saves one PNG, or a zip with a folder when there are 2-3.

Files are named after the video: `<video-title-slug>_<06m38s>.png`, zip `<video-title-slug>.zip`.

Rename: edit the `<h1 id="name">` and `<title>` in `index.html`.

## Where the video comes from (silent, nothing shown to the user)
1. **helper** on this computer (`helper/qm_helper.py`, see `helper/README.md`): own `<video>`, clean full-res frames.
   Only probed when the browser already allows this site to reach localhost (so a computer without the helper never sees Chrome's "access other apps on this device" prompt). First time on a new browser: click **helper** in the footer, or open the site with `?helper`.
2. **public Invidious** (`yt.chocolatemoo53.com`, CORS): same clean player. Volunteer-run, comes and goes.
3. **YouTube player** (IFrame API, custom controls, a transparent shield so YouTube's overlays never show). The page can't read pixels from YouTube's iframe, so the first **Grab frame** asks once to share this tab and crops it to the video. Browsers with no tab sharing (phones) get the video thumbnail instead.

If the own player breaks mid-way (stream refused), it carries on in the YouTube player at the same spot.

## Transcript
helper -> public Invidious instances (CORS) -> Piped. Falls back to manual paste. YouTube auto-captions bleep profanity as `****`.
