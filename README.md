# Quote Machine

Send a podcast. Get the quote.

Browser-only static site (vanilla HTML/CSS/JS, canvas). No server, no AI, nothing uploaded.

1. paste a YouTube link (optional start time)
2. paste the YouTube transcript, hit "Find me quotes"
3. pick up to 3 lines, add up to 3 screenshots
4. tweak the caption style, download the PNGs

Rename: edit the `<h1 id="name">` and `<title>` in `index.html`.

## Auto transcript
On Load it asks public Invidious instances (CORS-enabled) for the English captions, so it depends on those instances being up.
Falls back to manual paste. YouTube auto-captions bleep profanity as `****`.

## Screenshot frame
Uses tab capture (getDisplayMedia), desktop browsers only.
