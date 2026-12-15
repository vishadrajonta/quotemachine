#!/usr/bin/env python3
"""Offline tests for qm_helper.py: mock yt-dlp extraction, real HTTP relay.
Usage: python3 test_helper.py VIDEO.mp4 AUDIO.m4a   (any two media files)"""
import hashlib, http.client, json, os, re, socketserver, sys, threading, time, urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import qm_helper as H

VID, AUD = sys.argv[1], sys.argv[2]
FILES = {'/v.mp4': open(VID, 'rb').read(), '/a.m4a': open(AUD, 'rb').read()}
UP_REQS = []          # (path, range) seen by the fake "googlevideo"
FAIL_ONCE = {'v': 0}

class Up(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'
    def log_message(self, *a): pass
    def do_GET(self):
        path = self.path.split('?')[0]
        data = FILES.get(path)
        if data is None: self.send_response(404); self.send_header('Content-Length', '0'); self.end_headers(); return
        if FAIL_ONCE['v'] > 0 and path == '/v.mp4':
            FAIL_ONCE['v'] -= 1
            self.send_response(403); self.send_header('Content-Length', '0'); self.end_headers(); return
        r = self.headers.get('Range'); UP_REQS.append((path, r))
        m = re.match(r'bytes=(\d+)-(\d*)', r or '')
        if not m: self.send_response(200); self.send_header('Content-Length', str(len(data))); self.end_headers(); self.wfile.write(data); return
        s = int(m.group(1)); e = min(int(m.group(2)) if m.group(2) else len(data) - 1, len(data) - 1)
        body = data[s:e + 1]
        self.send_response(206); self.send_header('Content-Range', 'bytes %d-%d/%d' % (s, e, len(data)))
        self.send_header('Content-Length', str(len(body))); self.end_headers(); self.wfile.write(body)

ThreadingHTTPServer.daemon_threads = True
up = ThreadingHTTPServer(('127.0.0.1', 0), Up); threading.Thread(target=up.serve_forever, daemon=True).start()
UPB = 'http://127.0.0.1:%d' % up.server_port

VTT = 'WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nhello world\n\n00:00:03.000 --> 00:00:05.000\nsecond line\n'
FILES['/en.vtt'] = VTT.encode()
INFO = {'id': 'abcdefghijk', 'title': 'Mock', 'duration': 20, 'language': 'en', 'formats': [
    {'format_id': '137', 'url': UPB + '/v.mp4', 'protocol': 'https', 'ext': 'mp4', 'vcodec': 'avc1.640028', 'acodec': 'none', 'width': 1280, 'height': 720, 'tbr': 1000, 'filesize': len(FILES['/v.mp4'])},
    {'format_id': '140', 'url': UPB + '/a.m4a', 'protocol': 'https', 'ext': 'm4a', 'vcodec': 'none', 'acodec': 'mp4a.40.2', 'abr': 128, 'filesize': len(FILES['/a.m4a'])},
    {'format_id': '18', 'url': UPB + '/v.mp4', 'protocol': 'https', 'ext': 'mp4', 'vcodec': 'avc1.42001E', 'acodec': 'mp4a.40.2', 'width': 640, 'height': 360, 'tbr': 500},
    {'format_id': 'sb0', 'url': UPB + '/x', 'protocol': 'mhtml', 'ext': 'mhtml', 'vcodec': 'none', 'acodec': 'none'},
    {'format_id': '95', 'url': UPB + '/x', 'protocol': 'm3u8_native', 'ext': 'mp4', 'vcodec': 'avc1', 'acodec': 'mp4a'}],
    'subtitles': {}, 'automatic_captions': {'en': [{'ext': 'vtt', 'url': UPB + '/en.vtt'}, {'ext': 'json3', 'url': UPB + '/x'}], 'fr': [{'ext': 'vtt', 'url': UPB + '/x'}]}}
CALLS = []
def fake_extract(vid):
    CALLS.append(vid)
    if vid != 'abcdefghijk': raise RuntimeError('Sign in to confirm you are not a bot')
    return INFO
H.extract = fake_extract
H.CONFIG['chunk'] = 256 * 1024     # small chunk so a 1.xMB file needs several upstream requests

srv = H.make_server(0); PORT = srv.server_port
threading.Thread(target=srv.serve_forever, daemon=True).start()
B = 'http://localhost:%d' % PORT
ok = fail = 0
def check(name, cond, extra=''):
    global ok, fail
    if cond: ok += 1; print('PASS', name)
    else: fail += 1; print('FAIL', name, extra)
def req(method, path, headers=None):
    c = http.client.HTTPConnection('127.0.0.1', PORT, timeout=20); c.request(method, path, headers=headers or {})
    r = c.getresponse(); body = r.read(); h = {k.lower(): v for k, v in r.getheaders()}; c.close(); return r.status, h, body

v = FILES['/v.mp4']; n = len(v)
print('video bytes', n, 'chunk', H.CONFIG['chunk'])

s, h, b = req('GET', '/health'); check('health 200 json', s == 200 and json.loads(b)['ok'] is True)
check('CORS on health', h.get('access-control-allow-origin') == '*' and h.get('access-control-allow-private-network') == 'true')
s, h, b = req('OPTIONS', '/stream?id=abcdefghijk&itag=137', {'Origin': 'https://vishadrajonta.github.io', 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'range', 'Access-Control-Request-Private-Network': 'true'})
check('OPTIONS preflight 204 + headers', s == 204 and h.get('access-control-allow-origin') == '*' and h.get('access-control-allow-private-network') == 'true' and 'range' in h.get('access-control-allow-headers', '').lower(), (s, h))

s, h, b = req('GET', '/api/v1/videos/abcdefghijk?local=true'); j = json.loads(b)
check('videos 200', s == 200 and j['videoId'] == 'abcdefghijk')
af, fs = j['adaptiveFormats'], j['formatStreams']
check('adaptive has video+audio only (no storyboards/m3u8)', sorted(f['itag'] for f in af) == ['137', '140'], af)
check('video entry shape', af[0]['type'] == 'video/mp4; codecs="avc1.640028"' and af[0]['size'] == '1280x720' and af[0]['url'].startswith('http://127.0.0.1:%d/stream?id=abcdefghijk&itag=137' % PORT), af[0])
check('audio entry type', next(f for f in af if f['itag'] == '140')['type'].startswith('audio/mp4'))
check('formatStreams itag 18', [f['itag'] for f in fs] == ['18'] and 'mp4a' in fs[0]['type'])
s, h, b = req('GET', '/api/v1/videos/abcdefghijk'); check('cached: one extraction', CALLS.count('abcdefghijk') == 1, CALLS)

# Range tests
def rget(rng, itag='137'):
    return req('GET', '/stream?id=abcdefghijk&itag=' + itag, {'Range': rng} if rng else {})
UP_REQS.clear()
s, h, b = rget('bytes=0-')
check('open-ended range -> 206 full', s == 206 and b == v and h['content-range'] == 'bytes 0-%d/%d' % (n - 1, n) and h['accept-ranges'] == 'bytes' and h['content-length'] == str(n), (s, h.get('content-range'), len(b)))
sizes = [re.match(r'bytes=(\d+)-(\d+)', r).groups() for p, r in UP_REQS]
check('relayed in <=chunk upstream pieces (not one big request)', len(UP_REQS) >= n // H.CONFIG['chunk'] and all(int(e) - int(s_) + 1 <= H.CONFIG['chunk'] for s_, e in sizes), UP_REQS)
s, h, b = rget('bytes=1000-1999'); check('small range', s == 206 and b == v[1000:2000] and h['content-range'] == 'bytes 1000-1999/%d' % n)
mid = n // 2
s, h, b = rget('bytes=%d-' % mid); check('seek mid open-ended', s == 206 and b == v[mid:] and h['content-range'] == 'bytes %d-%d/%d' % (mid, n - 1, n))
s, h, b = rget('bytes=-5000'); check('suffix range', s == 206 and b == v[-5000:] and h['content-range'] == 'bytes %d-%d/%d' % (n - 5000, n - 1, n), (s, h.get('content-range'), len(b)))
s, h, b = rget('bytes=%d-%d' % (n - 10, n + 5000)); check('end beyond EOF clamped', s == 206 and b == v[-10:])
s, h, b = rget('bytes=%d-' % (n + 10)); check('start past EOF -> 416', s == 416 and h.get('content-range') == 'bytes */%d' % n, (s, h))
s, h, b = rget(None); check('no Range header -> 200 full', s == 200 and b == v)
s, h, b = rget('bytes=0-99', '140'); check('audio itag works', s == 206 and b == FILES['/a.m4a'][:100])
s, h, b = req('HEAD', '/stream?id=abcdefghijk&itag=137', {'Range': 'bytes=0-9'}); check('HEAD no body', s == 206 and b == b'' and h['content-length'] == '10')
s, h, b = rget('bytes=0-9', 'nope'); check('unknown itag 404', s == 404)
s, h, b = req('GET', '/stream?id=bad&itag=1'); check('bad id 400', s == 400)
s, h, b = req('GET', '/api/v1/videos/zzzzzzzzzzz'); check('extraction failure -> 502 json w/ CORS', s == 502 and 'error' in json.loads(b) and h.get('access-control-allow-origin') == '*', (s, b))

# streaming starts before the whole file is relayed: abort mid-body, helper stays healthy
c = http.client.HTTPConnection('127.0.0.1', PORT, timeout=10); c.request('GET', '/stream?id=abcdefghijk&itag=137', headers={'Range': 'bytes=0-'})
r = c.getresponse(); first = r.read(1000); c.close()
check('client abort mid-stream ok', len(first) == 1000 and req('GET', '/health')[0] == 200)

# expired upstream URL -> re-extract once and retry
# transient 403: same URL is retried, no re-extraction
FAIL_ONCE['v'] = 1; before = len(CALLS)
s, h, b = rget('bytes=0-99'); check('transient 403 -> retry same url, no re-extract', s == 206 and b == v[:100] and len(CALLS) == before, (s, CALLS))
# persistent 403 (3 failures): re-extract once, then succeed
FAIL_ONCE['v'] = 3; before = len(CALLS)
s, h, b = rget('bytes=0-99'); check('persistent 403 -> one re-extract + retry', s == 206 and b == v[:100] and len(CALLS) == before + 1, (s, CALLS))

# captions
s, h, b = req('GET', '/api/v1/captions/abcdefghijk'); j = json.loads(b)
check('captions list (en auto only)', s == 200 and len(j['captions']) == 1 and j['captions'][0]['languageCode'] == 'en' and 'auto' in j['captions'][0]['label'].lower(), j)
u = j['captions'][0]['url']; s, h, b = req('GET', u.replace('http://127.0.0.1:%d' % PORT, '').replace('http://localhost:%d' % PORT, ''))
check('caption vtt', s == 200 and b.decode() == VTT and h['content-type'].startswith('text/vtt'), (s, b[:50]))

# concurrency: parallel range readers
res = []
def worker(i):
    s_, h_, b_ = rget('bytes=%d-%d' % (i * 1000, i * 1000 + 99999)); res.append(b_ == v[i * 1000:i * 1000 + 100000])
ts = [threading.Thread(target=worker, args=(i,)) for i in range(8)]; [t.start() for t in ts]; [t.join() for t in ts]
check('8 parallel ranges intact', all(res) and len(res) == 8)


# ---- public mode (request arrives through Tailscale Funnel: X-Forwarded-* headers) ----
SITE = 'https://vishadrajonta.github.io'
PUB = {'X-Forwarded-For': '203.0.113.9', 'X-Forwarded-Host': 'black.example.ts.net', 'X-Forwarded-Proto': 'https'}
def preq(method, path, extra=None):
    h = dict(PUB); h.update(extra or {}); return req(method, path, h)
s, h, b = preq('GET', '/health'); check('public health ok, no CORS without origin', s == 200 and 'access-control-allow-origin' not in h)
s, h, b = preq('GET', '/api/v1/videos/abcdefghijk'); check('public api without Origin -> 403', s == 403)
s, h, b = preq('GET', '/api/v1/videos/abcdefghijk', {'Origin': 'https://evil.example'}); check('public api other origin -> 403, no CORS', s == 403 and 'access-control-allow-origin' not in h)
s, h, b = preq('GET', '/api/v1/videos/abcdefghijk', {'Origin': SITE}); j = json.loads(b)
check('public api from site -> 200, echo origin', s == 200 and h.get('access-control-allow-origin') == SITE and 'access-control-allow-private-network' not in h)
pu = j['adaptiveFormats'][0]['url']
check('public urls use https forwarded host + token', pu.startswith('https://black.example.ts.net/stream?id=abcdefghijk&itag=137&t='), pu)
path = pu.replace('https://black.example.ts.net', '')
s, h, b = preq('GET', path, {'Range': 'bytes=0-99'}); check('public stream with token, no Origin -> 206', s == 206 and b == v[:100])
s, h, b = preq('GET', path, {'Range': 'bytes=0-99', 'Origin': SITE}); check('public stream from site -> CORS echo', s == 206 and h.get('access-control-allow-origin') == SITE)
s, h, b = preq('GET', '/stream?id=abcdefghijk&itag=137', {'Range': 'bytes=0-99'}); check('public stream without token -> 403', s == 403)
s, h, b = preq('GET', path.replace('itag=137', 'itag=140'), {'Range': 'bytes=0-99'}); check('token bound to itag', s == 403)
s, h, b = preq('GET', '/stream?id=abcdefghijk&itag=137&t=1.abc', {'Range': 'bytes=0-99'}); check('expired/forged token -> 403', s == 403)
s, h, b = preq('GET', path, {'Range': 'bytes=0-99', 'Referer': 'https://evil.example/x'}); check('public stream bad referer -> 403', s == 403)
old = H.CONFIG['max_response']; H.CONFIG['max_response'] = 1000
s, h, b = preq('GET', path, {'Range': 'bytes=0-'}); check('public open range capped', s == 206 and b == v[:1000] and h['content-range'] == 'bytes 0-999/%d' % n, (s, h.get('content-range')))
H.CONFIG['max_response'] = old
s, h, b = preq('GET', '/api/v1/captions/abcdefghijk', {'Origin': SITE}); cu = json.loads(b)['captions'][0]['url']
s, h, b = preq('GET', cu.replace('https://black.example.ts.net', '')); check('public signed caption vtt', s == 200 and b.decode() == VTT)
s, h, b = preq('GET', '/api/v1/captions/abcdefghijk/vtt?lang=en&auto=1'); check('public caption without token -> 403', s == 403)
INFO['duration'] = 99999; H._cache.clear()
s, h, b = preq('GET', '/api/v1/videos/abcdefghijk', {'Origin': SITE}); check('public: too-long video -> 422', s == 422)
s, h, b = req('GET', '/api/v1/videos/abcdefghijk'); check('local: long video still fine', s == 200)
INFO['duration'] = 20
H.CONFIG['api_rate'] = (3, 60); H._limits.clear()
codes = [preq('GET', '/api/v1/videos/abcdefghijk', {'Origin': SITE, 'X-Forwarded-For': '198.51.100.7'})[0] for _ in range(5)]
check('public api rate limit per IP', codes[:3] == [200] * 3 and codes[3:] == [429, 429], codes)
s, h, b = preq('GET', '/api/v1/videos/abcdefghijk', {'Origin': SITE, 'X-Forwarded-For': '198.51.100.8'}); check('other IP unaffected', s == 200)
s, h, b = preq('OPTIONS', '/api/v1/videos/abcdefghijk', {'Origin': SITE, 'Access-Control-Request-Method': 'GET'}); check('public preflight echoes site', s == 204 and h.get('access-control-allow-origin') == SITE)
s, h, b = preq('GET', '/nope', {'Origin': SITE}); check('public unknown path 404', s == 404)

print('\n%d passed, %d failed' % (ok, fail)); sys.exit(1 if fail else 0)
