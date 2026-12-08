#!/usr/bin/env python3
"""
Quote Machine helper: a tiny local "Invidious" for your own computer.

Run it on a machine with a normal home internet connection:

    python3 qm_helper.py            # listens on http://localhost:8765

The Quote Machine site (https) probes http://localhost:8765/health. If this is
running it plays the video from here, so the screenshot frame-grab is clean.

Endpoints (same JSON shape the site already reads from Invidious):
    GET /health                   -> {"ok": true, ...}
    GET /api/v1/videos/ID         -> adaptiveFormats / formatStreams, urls point back to /stream
    GET /api/v1/captions/ID       -> {"captions": [{label, languageCode, url}]}
    GET /api/v1/captions/ID/vtt?lang=en&auto=1  -> WebVTT
    GET /stream?id=ID&itag=N      -> bytes relayed from YouTube, Range / 206 supported

Needs: Python 3.8+ and yt-dlp (`pip install -U "yt-dlp[default]"` or `brew install yt-dlp deno`).
Everything else is the standard library. Only listens on 127.0.0.1.
"""
import argparse
import json
import re
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

VERSION = '1.0'
ID_RE = re.compile(r'^[\w-]{11}$')
CACHE_TTL = 3600            # seconds an extraction is reused (URLs are IP-locked to this machine)
DEFAULT_CHUNK = 10 * 1024 * 1024   # YouTube throttles huge open ranges; fetch upstream in <=10 MB pieces
UA = ('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 '
      '(KHTML, like Gecko) Chrome/124.0 Safari/537.36')

CONFIG = {'cookies_from_browser': None, 'chunk': DEFAULT_CHUNK, 'verbose': False}
_cache = {}                 # id -> (time, info)
_locks = {}
_locks_guard = threading.Lock()


def log(*a):
    print(time.strftime('%H:%M:%S'), *a, flush=True)


# ---------------------------------------------------------------- extraction
def extract(video_id):
    """Run yt-dlp (Python API) and return its info dict. Replaced in tests."""
    try:
        import yt_dlp
    except ImportError:
        raise RuntimeError('yt-dlp is not installed. Run: pip install -U "yt-dlp[default]"   (or: brew install yt-dlp deno)')
    opts = {'quiet': True, 'no_warnings': not CONFIG['verbose'], 'skip_download': True,
            'noplaylist': True, 'socket_timeout': 20}
    if CONFIG['cookies_from_browser']:
        opts['cookiesfrombrowser'] = (CONFIG['cookies_from_browser'],)
    with yt_dlp.YoutubeDL(opts) as ydl:
        return ydl.extract_info('https://www.youtube.com/watch?v=' + video_id, download=False)


def get_info(video_id, force=False, newer_than=None):
    """One yt-dlp extraction per video at a time (lock) and cached for CACHE_TTL.
    force=True re-extracts, unless another thread already refreshed the entry after `newer_than`."""
    with _locks_guard:
        lock = _locks.setdefault(video_id, threading.Lock())
    with lock:
        hit = _cache.get(video_id)
        if hit and time.time() - hit[0] < CACHE_TTL:
            if not force:
                return hit[1]
            if newer_than is not None and hit[0] > newer_than:
                return hit[1]                   # someone else just refreshed it
        log('extracting', video_id, '…')
        t0 = time.time()
        info = extract(video_id)
        _cache[video_id] = (time.time(), info)
        log('extracted', video_id, 'in %.1fs' % (time.time() - t0))
        return info


# ------------------------------------------------------------ format mapping
def _usable(f):
    return bool(f.get('url')) and f.get('protocol', 'https') in ('https', 'http') and f.get('format_id') is not None


def _has(c):
    return bool(c) and c != 'none'


def _mime(f, kind):
    ext = f.get('ext') or ''
    if kind == 'video':
        cont = 'webm' if ext == 'webm' else 'mp4'
        return 'video/%s; codecs="%s"' % (cont, f.get('vcodec'))
    cont = 'webm' if ext in ('webm', 'opus') else 'mp4'
    return 'audio/%s; codecs="%s"' % (cont, f.get('acodec'))


def to_invidious(info, base):
    """Map a yt-dlp info dict to the subset of Invidious's /api/v1/videos JSON the site reads."""
    vid = info.get('id')
    adaptive, combined = [], []
    for f in info.get('formats') or []:
        if not _usable(f):
            continue
        v, a = _has(f.get('vcodec')), _has(f.get('acodec'))
        itag = str(f['format_id'])
        url = '%s/stream?id=%s&itag=%s' % (base, vid, urllib.parse.quote(itag, safe=''))
        w, h = f.get('width'), f.get('height')
        if v and a:
            ctype = 'video/%s; codecs="%s, %s"' % ('webm' if f.get('ext') == 'webm' else 'mp4', f.get('vcodec'), f.get('acodec'))
            combined.append({'url': url, 'itag': itag, 'type': ctype,
                             'container': f.get('ext'), 'size': '%sx%s' % (w or 0, h or 0),
                             'qualityLabel': '%sp' % h if h else '', 'bitrate': str(int((f.get('tbr') or 0) * 1000)),
                             '_pref': f.get('language_preference') or 0})
        elif v:
            adaptive.append({'url': url, 'itag': itag, 'type': _mime(f, 'video'), 'container': f.get('ext'),
                             'size': '%sx%s' % (w or 0, h or 0), 'qualityLabel': '%sp' % h if h else '',
                             'fps': f.get('fps'), 'bitrate': str(int((f.get('tbr') or 0) * 1000))})
        elif a:
            adaptive.append({'url': url, 'itag': itag, 'type': _mime(f, 'audio'), 'container': f.get('ext'),
                             'bitrate': str(int((f.get('abr') or f.get('tbr') or 0) * 1000)),
                             'original': (f.get('language_preference') or 0) > 0 or f.get('language') is None,
                             'language': f.get('language')})
    # dubbed combined streams (e.g. itag 18 in Arabic): keep the original language if any stream is marked original
    if any(c['_pref'] > 0 for c in combined):
        combined = [c for c in combined if c['_pref'] > 0]
    for c in combined:
        del c['_pref']
    return {'videoId': vid, 'title': info.get('title') or '', 'lengthSeconds': int(info.get('duration') or 0),
            'author': info.get('uploader') or info.get('channel') or '',
            'adaptiveFormats': adaptive, 'formatStreams': combined, 'source': 'qm_helper'}


def find_format(info, itag):
    for f in info.get('formats') or []:
        if str(f.get('format_id')) == str(itag) and _usable(f):
            return f
    return None


# ------------------------------------------------------------------ captions
def original_lang(info):
    """Language of the original audio track (yt-dlp marks it language_preference 10). info['language'] can be a dub."""
    best = None
    for f in info.get('formats') or []:
        if f.get('language') and (f.get('language_preference') or 0) > 0 and _has(f.get('acodec')):
            if best is None or f['language_preference'] > best[0]:
                best = (f['language_preference'], f['language'])
    return (best[1] if best else (info.get('language') or '')).split('-')[0]


def caption_tracks(info):
    """[(label, lang, auto, entry)] for English plus the video's original language only (the full auto list is huge)."""
    out = []
    own = original_lang(info)
    def want(lang):
        base = lang.split('-')[0]
        return base == 'en' or (bool(own) and base == own)
    for auto, key in ((False, 'subtitles'), (True, 'automatic_captions')):
        for lang, entries in (info.get(key) or {}).items():
            if not want(lang):
                continue
            vtts = [e for e in entries if e.get('ext') == 'vtt' and e.get('url')]
            # yt-dlp lists auto-TRANSLATIONS (tlang=...) under the same language key; those get 429. Prefer the untranslated track.
            vtts.sort(key=lambda e: 'tlang=' in e['url'])
            if vtts:
                out.append(('%s%s' % (lang, ' (auto-generated)' if auto else ''), lang, auto, vtts))
    out.sort(key=lambda t: (t[2], not t[1].startswith('en')))   # manual first, English first
    return out


_CAP_CACHE = {}


def fetch_text(url, tries=5):
    hit = _CAP_CACHE.get(url)
    if hit and time.time() - hit[0] < CACHE_TTL:
        return hit[1]
    last = None
    for n in range(tries):
        try:
            req = urllib.request.Request(url, headers={'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9'})
            with urllib.request.urlopen(req, timeout=25) as r:
                text = r.read().decode('utf-8', 'replace')
                _CAP_CACHE[url] = (time.time(), text)
                return text
        except urllib.error.HTTPError as e:
            last = e
            if e.code == 429:
                ra = e.headers.get('Retry-After') if e.headers else None
                time.sleep(min(float(ra), 8) if ra and ra.replace('.', '').isdigit() else 2.0 * (n + 1))
            else:
                break
        except Exception as e:      # noqa
            last = e
    raise last


# -------------------------------------------------------------------- server
def upstream_open(url, headers, start, end):
    h = dict(headers)
    h['Range'] = 'bytes=%d-%d' % (start, end)
    h.setdefault('User-Agent', UA)
    return urllib.request.urlopen(urllib.request.Request(url, headers=h), timeout=25)


def parse_range(hdr):
    """'bytes=a-b' -> ('r', start, end_or_None) | ('s', suffix_len) | None (absent/unparseable)."""
    if not hdr:
        return None
    m = re.match(r'^\s*bytes\s*=\s*(\d*)\s*-\s*(\d*)\s*(,.*)?$', hdr)
    if not m or (m.group(1) == '' and m.group(2) == ''):
        return None
    if m.group(1) == '':
        return ('s', int(m.group(2)))
    return ('r', int(m.group(1)), int(m.group(2)) if m.group(2) != '' else None)


class Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'
    server_version = 'qm_helper/' + VERSION

    def log_message(self, fmt, *args):
        pass

    def log_request(self, code='-', size='-'):
        if self.path.startswith('/stream') and not CONFIG['verbose']:
            return                                  # streams are chatty; log them only with --verbose
        try:
            dt = time.time() - self._t0
        except AttributeError:
            dt = 0
        log('%s -> %s (%.1fs)' % (self.path[:120], code, dt))

    def handle_one_request(self):
        self._t0 = time.time()
        super().handle_one_request()

    # -- helpers
    def cors(self):
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Private-Network', 'true')
        self.send_header('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', self.headers.get('Access-Control-Request-Headers') or 'Range, Content-Type')
        self.send_header('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges, Content-Type')
        self.send_header('Access-Control-Max-Age', '86400')
        self.send_header('Vary', 'Origin')

    def send_body(self, code, body, ctype='application/json; charset=utf-8'):
        if isinstance(body, (dict, list)):
            body = json.dumps(body).encode()
        elif isinstance(body, str):
            body = body.encode()
        self.send_response(code)
        self.cors()
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        if self.command != 'HEAD':
            self.wfile.write(body)

    def err(self, code, msg):
        self.send_body(code, {'error': msg})

    def base(self):
        return 'http://' + (self.headers.get('Host') or 'localhost:%d' % self.server.server_port)

    # -- verbs
    def do_OPTIONS(self):
        self.send_response(204)
        self.cors()
        self.send_header('Content-Length', '0')
        self.end_headers()

    def do_GET(self):
        u = urllib.parse.urlparse(self.path)
        q = urllib.parse.parse_qs(u.query)
        try:
            if u.path in ('/', '/health'):
                return self.send_body(200, {'ok': True, 'name': 'qm_helper', 'version': VERSION, 'ytdlp': _ytdlp_version()})
            m = re.match(r'^/api/v1/videos/([\w-]{11})/?$', u.path)
            if m:
                return self.videos(m.group(1))
            m = re.match(r'^/api/v1/captions/([\w-]{11})(/vtt)?/?$', u.path)
            if m:
                return self.captions(m.group(1), q) if not m.group(2) else self.caption_vtt(m.group(1), q)
            if u.path == '/stream':
                return self.stream(q)
            self.err(404, 'not found')
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as e:      # noqa
            log('ERROR', self.path, repr(e))
            try:
                self.err(502, str(e)[:500])
            except Exception:
                pass

    # -- routes
    def videos(self, vid):
        info = get_info(vid)
        self.send_body(200, to_invidious(info, self.base()))

    def captions(self, vid, q):
        info = get_info(vid)
        tracks = caption_tracks(info)
        caps = [{'label': lab, 'languageCode': lang,
                 'url': '%s/api/v1/captions/%s/vtt?lang=%s&auto=%d' % (self.base(), vid, urllib.parse.quote(lang), 1 if auto else 0)}
                for lab, lang, auto, _ in tracks]
        self.send_body(200, {'captions': caps})

    def caption_vtt(self, vid, q):
        info = get_info(vid)
        lang = (q.get('lang') or ['en'])[0]
        auto = (q.get('auto') or ['0'])[0] == '1'
        for lab, l, a, entries in caption_tracks(info):
            if l == lang and a == auto:
                last = None
                for entry in entries[:3]:            # untranslated first, then fallbacks
                    try:
                        return self.send_body(200, fetch_text(entry['url']), 'text/vtt; charset=utf-8')
                    except Exception as e:           # noqa  (429 etc.)
                        last = e
                return self.err(502, 'captions unavailable: %s' % last)
        self.err(404, 'no such caption track')

    def reply_416(self, total):
        self.send_response(416); self.cors()
        self.send_header('Content-Range', 'bytes */%d' % total); self.send_header('Content-Length', '0'); self.end_headers()

    def open_up(self, vid, itag, start, end, state):
        """Open an upstream byte range.
        YouTube sometimes answers 403 for a while on a perfectly valid URL, so first retry the same URL a few times
        with a short pause. Only then re-extract (once), and only if no other request refreshed it in the meantime."""
        last = None
        for attempt in range(4):
            t_before = time.time()
            try:
                return upstream_open(state['fmt']['url'], state['hdrs'], start, end)
            except urllib.error.HTTPError as e:
                last = e
                if e.code not in (403, 404, 410, 429, 500, 502, 503):
                    raise
                if attempt < 2:
                    log('upstream', e.code, 'for', vid, itag, '- retrying same url')
                    time.sleep(0.4 * (attempt + 1))
                    continue
                if attempt == 2:
                    log('upstream', e.code, 'for', vid, itag, '- refreshing')
                    info = get_info(vid, force=True, newer_than=t_before)
                    f = find_format(info, itag)
                    if not f:
                        raise
                    state['fmt'] = f
                    state['hdrs'] = dict(f.get('http_headers') or {})
                    state['hdrs'].setdefault('User-Agent', UA)
                    continue
        raise last

    def stream(self, q):
        vid = (q.get('id') or [''])[0]
        itag = (q.get('itag') or [''])[0]
        if not ID_RE.match(vid) or not itag:
            return self.err(400, 'bad id/itag')
        info = get_info(vid)
        fmt = find_format(info, itag)
        if not fmt:
            return self.err(404, 'no such format')
        chunk = int(((fmt.get('downloader_options') or {}).get('http_chunk_size')) or CONFIG['chunk'])
        chunk = max(64 * 1024, min(chunk, CONFIG['chunk']))
        st = {'fmt': fmt, 'hdrs': dict(fmt.get('http_headers') or {})}
        st['hdrs'].setdefault('User-Agent', UA)
        rng_hdr = self.headers.get('Range')
        want = parse_range(rng_hdr)

        try:
            if want and want[0] == 's':         # "last N bytes": need the total size first (1-byte probe)
                p = self.open_up(vid, itag, 0, 0, st)
                m = re.match(r'bytes\s+\d+-\d+/(\d+)', p.headers.get('Content-Range') or '')
                p.close()
                total0 = int(m.group(1)) if m else 0
                s0 = max(0, total0 - want[1])
                want = ('r', s0, None)
            start = want[1] if want else 0
            req_end = want[2] if want else None
            first_end = start + chunk - 1 if req_end is None else min(req_end, start + chunk - 1)
            resp = self.open_up(vid, itag, start, first_end, st)
        except urllib.error.HTTPError as e:
            return self.err(502, 'upstream HTTP %d' % e.code)

        m = re.match(r'bytes\s+\d+-\d+/(\d+)', resp.headers.get('Content-Range') or '')
        if m:
            total = int(m.group(1))
        else:                                   # upstream ignored Range (sent 200): size = body length
            total = int(resp.headers.get('Content-Length') or 0)
            if resp.status == 200 and start:
                resp.read(start)                # skip ahead (rare)
        if total and start >= total:
            resp.close()
            return self.reply_416(total)
        end = (total - 1) if total else (first_end if req_end is None else req_end)
        if req_end is not None:
            end = min(end, req_end)
        length = end - start + 1
        vcodec_ok = _has(st['fmt'].get('vcodec'))
        web = st['fmt'].get('ext') == 'webm'
        ctype = ('video/' if vcodec_ok else 'audio/') + ('webm' if web else 'mp4')
        self.send_response(206 if rng_hdr else 200)
        self.cors()
        self.send_header('Content-Type', ctype)
        self.send_header('Accept-Ranges', 'bytes')
        self.send_header('Content-Length', str(length))
        if rng_hdr:
            self.send_header('Content-Range', 'bytes %d-%d/%d' % (start, end, total))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        if self.command == 'HEAD':
            resp.close()
            return

        pos = start
        try:
            while pos <= end:
                piece_end = min(end, pos + chunk - 1)
                if resp is None:
                    resp = self.open_up(vid, itag, pos, piece_end, st)
                want_n = piece_end - pos + 1
                got = 0
                while got < want_n:
                    data = resp.read(min(64 * 1024, want_n - got))
                    if not data:
                        break
                    self.wfile.write(data)
                    got += len(data)
                resp.close(); resp = None
                if got == 0:
                    break
                pos += got
            if pos <= end:                      # upstream ended early: close so the browser retries
                self.close_connection = True
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            self.close_connection = True        # browser seeked / paused: normal
        except Exception as e:                  # noqa
            log('relay error', vid, itag, repr(e))
            self.close_connection = True
        finally:
            if resp is not None:
                try: resp.close()
                except Exception: pass


Handler.do_HEAD = Handler.do_GET


def _ytdlp_version():
    try:
        import yt_dlp
        return yt_dlp.version.__version__
    except Exception:
        return None


class QuietServer(ThreadingHTTPServer):
    daemon_threads = True
    request_queue_size = 64
    allow_reuse_address = True

    def handle_error(self, request, client_address):
        # Browsers drop connections all the time (seeks, tab closes); that's not an error.
        exc = sys.exc_info()[1]
        if isinstance(exc, (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, TimeoutError)):
            return
        super().handle_error(request, client_address)


def make_server(port, host='127.0.0.1'):
    return QuietServer((host, port), Handler)


def main(argv=None):
    ap = argparse.ArgumentParser(description='Quote Machine local helper')
    ap.add_argument('--port', type=int, default=8765)
    ap.add_argument('--cookies-from-browser', metavar='BROWSER', help='e.g. chrome, safari, firefox (only if YouTube asks to sign in)')
    ap.add_argument('--verbose', action='store_true')
    a = ap.parse_args(argv)
    CONFIG['cookies_from_browser'] = a.cookies_from_browser
    CONFIG['verbose'] = a.verbose
    if _ytdlp_version() is None:
        print('yt-dlp is not installed. Run: pip install -U "yt-dlp[default]"   (or: brew install yt-dlp deno)', file=sys.stderr)
        sys.exit(1)
    try:
        srv = make_server(a.port)
    except OSError as e:
        print('Cannot listen on port %d: %s (is the helper already running?)' % (a.port, e), file=sys.stderr)
        sys.exit(1)
    log('Quote Machine helper %s, yt-dlp %s' % (VERSION, _ytdlp_version()))
    log('listening on http://localhost:%d  (leave this window open, Ctrl+C to stop)' % a.port)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print()


if __name__ == '__main__':
    main()
