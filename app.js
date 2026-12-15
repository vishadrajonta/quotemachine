(() => {
'use strict';
const $ = (s, r = document) => r.querySelector(s);
const el = (tag, props = {}, ...kids) => { const e = document.createElement(tag); Object.assign(e, props); kids.forEach(k => e.append(k)); return e; };
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ---------- state ---------- */
const state = {
  vid: null, url: '', title: '', startSec: null, mode: null, // mode: 'native' (own <video>) | 'yt' (YouTube player)
  slots: [0, 1, 2].map(() => ({ text: '', ts: null, img: null, frameT: null })),
  canvases: [null, null, null], trLines: [],
};

/* ---------- time + names ---------- */
function parseTime(s) {
  if (s == null) return null;
  s = String(s).trim();
  if (!s) return null;
  let m;
  if ((m = s.match(/^(?:(\d+):)?(\d{1,2}):(\d{2})$/))) return (+(m[1] || 0)) * 3600 + (+m[2]) * 60 + (+m[3]);
  if (/^\d+$/.test(s)) return +s;
  if ((m = s.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/i))) return (+(m[1] || 0)) * 3600 + (+(m[2] || 0)) * 60 + (+(m[3] || 0));
  return null;
}
function fmt(sec) {
  if (sec == null || !isFinite(sec)) return '';
  sec = Math.floor(sec);
  const h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60), s = sec % 60;
  return h ? h + ':' + String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0') : m + ':' + String(s).padStart(2, '0');
}
function parseYT(input) {
  input = (input || '').trim();
  if (!input) return null;
  let u;
  try { u = new URL(/^https?:\/\//i.test(input) ? input : 'https://' + input); } catch { return null; }
  const host = u.hostname.replace(/^(www|m|music)\./, '');
  let id = null;
  if (host === 'youtu.be') id = u.pathname.slice(1).split('/')[0];
  else if (host.endsWith('youtube.com') || host.endsWith('youtube-nocookie.com')) {
    if (u.pathname === '/watch') id = u.searchParams.get('v');
    else { const m = u.pathname.match(/^\/(embed|shorts|live|v)\/([\w-]{11})/); if (m) id = m[2]; }
  }
  if (!id || !/^[\w-]{11}$/.test(id)) return null;
  const t = u.searchParams.get('t') || u.searchParams.get('start') || (u.hash.match(/t=([^&]+)/) || [])[1];
  return { id, t: parseTime(t) };
}
// "Zohran Mamdani | This Past Weekend w/ Theo Von #687" -> "zohran-mamdani-this-past-weekend-w-theo-von-687"
function slugify(s, max = 60) {
  const words = String(s || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/&/g, ' and ').replace(/['\u2019\u2018]/g, '').replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
  let out = '';
  for (const w of words) { const next = out ? out + '-' + w : w; if (next.length > max) break; out = next; }
  return out || words.join('-').slice(0, max);
}
function stamp(t) { // 398 -> "06m38s", 4000 -> "1h06m40s"
  t = Math.max(0, Math.floor(t)); const h = Math.floor(t / 3600), m = Math.floor(t % 3600 / 60), s = t % 60;
  return (h ? h + 'h' : '') + String(m).padStart(2, '0') + 'm' + String(s).padStart(2, '0') + 's';
}
function baseName() { return slugify(state.title) || state.vid || 'quote'; }
function fileNames() { // one name per slot with an image, unique
  const seen = {}, out = [];
  state.slots.forEach((s, i) => {
    if (!s.img) { out.push(null); return; }
    const t = s.frameT != null ? s.frameT : s.ts;
    let n = baseName() + '_' + (t != null ? stamp(t) : String(i + 1));
    if (seen[n]) n += '-' + (++seen[n]); else seen[n] = 1;
    out.push(n + '.png');
  });
  return out;
}

/* ---------- fetch helper ---------- */
async function fetchT(url, ms, asJson, opts) {
  const c = new AbortController(), t = setTimeout(() => c.abort(), ms);
  try {
    const r = await fetch(url, Object.assign({ signal: c.signal }, opts || {}));
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return asJson ? await r.json() : await r.text();
  } finally { clearTimeout(t); }
}

/* ---------- video title (for file names + credit) ---------- */
async function getTitle(id) {
  const watch = encodeURIComponent('https://www.youtube.com/watch?v=' + id);
  for (const u of ['https://www.youtube.com/oembed?format=json&url=' + watch, 'https://noembed.com/embed?url=' + watch]) {
    try { const j = await fetchT(u, 6000, true); if (j && j.title) return j.title; } catch (e) { /* next */ }
  }
  return '';
}
function setTitle(t, id) { if (t && state.vid === id) { state.title = t; updateCredit(); renderMeta(); } }

/* ---------- where the video comes from (silent, in order) ----------
   1. helper on this computer (helper/qm_helper.py) -> own <video>, clean full-res frames
   2. YouTube player (IFrame API)                     -> frames via one-time "share this tab"
   None of this is shown to the user. */
const PUBLIC_HELPER = 'https://black.tail89eeaf.ts.net';   // always-on Mac behind Tailscale Funnel: works in any browser, no prompts
const HELPERS = ['http://127.0.0.1:8765', 'http://localhost:8765'];   // dev / a helper on this very computer
const INSTANCES = ['https://yt.chocolatemoo53.com'];
const PIPED = ['https://api.piped.private.coffee', 'https://pipedapi.kavin.rocks'];
let helperBase = null;
// Chrome shows an "access other apps on this device" prompt the first time a site talks to localhost.
// Never trigger that on a computer that never ran the helper: only probe when permission is already granted
// (or the browser has no such permission), unless asked (footer "helper" link or ?helper in the URL).
async function lnaState() {
  for (const name of ['loopback-network', 'local-network-access', 'local-network']) {
    try { return (await navigator.permissions.query({ name })).state; } catch (e) { /* unknown name */ }
  }
  return 'none';
}
async function probeHelper(force) {
  // 1. the public server: no permission prompt anywhere, so always try it first, and give up fast when it is off
  try {
    const j = await fetchT(PUBLIC_HELPER + '/health', 3500, true);
    if (j && j.ok) { helperBase = PUBLIC_HELPER; return PUBLIC_HELPER; }
  } catch (e) { /* server off or unreachable: fall through */ }
  // 2. a helper on this computer
  const st = await lnaState();
  if (st === 'denied' && !force) return null;
  if (st === 'prompt' && !force && localStorage.getItem('qm-helper') !== '1') return null;
  const wait = st === 'prompt' ? 30000 : 1500;
  for (const b of HELPERS) {
    try {
      const j = await fetchT(b + '/health', wait, true, { targetAddressSpace: 'loopback' });
      if (j && j.ok) { helperBase = b; localStorage.setItem('qm-helper', '1'); return b; }
    } catch (e) { /* not running */ }
  }
  helperBase = null;
  return null;
}

let tok = 0; // bumps on every new load; stale async work checks it
function setMsg(t, err) { const m = $('#msg'); m.textContent = t || ''; m.className = 'msg' + (err ? ' err' : ''); }
function setGrabMsg(t, err) { const m = $('#grabmsg'); m.textContent = t || ''; m.className = 'msg' + (err ? ' err' : ''); }

function loadVideo() {
  const p = parseYT($('#url').value);
  if (!p) { setMsg('That does not look like a YouTube link.', true); return; }
  if (p.id === state.vid && state.mode) { if (p.t != null) P.seek(p.t); return; }
  const my = ++tok;
  state.vid = p.id; state.title = ''; state.startSec = p.t;
  state.url = 'https://youtu.be/' + p.id + (p.t ? '?t=' + p.t : '');
  $('#videowrap').hidden = false; $('#s2').hidden = false;
  setMsg('Loading…'); setGrabMsg('');
  updateCredit();
  getTitle(p.id).then(t => setTitle(t, p.id));
  const helperP = probeHelper(new URLSearchParams(location.search).has('helper'));
  autoTranscript(p.id, helperP);
  startPlayer(p.id, p.t, helperP, my);
}
async function startPlayer(id, start, helperP, my) {
  stopNative(); hideYT();
  const hb = await helperP;
  if (my !== tok) return;
  if (hb) {
    const pub = hb === PUBLIC_HELPER;
    for (let k = 0; k < 2; k++) {
      try { const j = await fetchT(hb + '/api/v1/videos/' + id + '?local=true', pub ? 30000 : 45000, true); if (my !== tok) return; if (j.title) setTitle(j.title, id); await playNative(j, start, my, pub ? 2 : 4, pub ? 15000 : 0); return; }
      catch (e) { if (my !== tok) return; if (/HTTP (4\d\d)/.test(String(e.message))) break; }   // refused (busy / not allowed): do not hammer, go to YouTube
    }
  }
  // (public Invidious is used for transcripts only: its video streams load the first frame, then get refused mid-play)
  await useYT(id, start, my);
}

/* ---- own <video> ---- */
function pickStream(j) {
  const v = document.createElement('video'), a = document.createElement('audio');
  const can = t => { try { return v.canPlayType(t) !== ''; } catch (e) { return false; } };
  const ad = (j.adaptiveFormats || []).filter(f => /^video\//.test(f.type) && !/av01|av1/i.test(f.type) && can(f.type) && f.url)
    .map(f => ({ f, h: parseInt((f.size || '0x0').split('x')[1]) || 0, mp4: /mp4/.test(f.type) ? 1 : 0 }))
    .filter(x => x.h && x.h <= 1080).sort((p, q) => q.h - p.h || q.mp4 - p.mp4);
  const au = (j.adaptiveFormats || []).filter(f => /^audio\//.test(f.type) && f.url && !/drc/.test(String(f.itag)) && (a.canPlayType(f.type) !== ''))
    .sort((p, q) => (q.original ? 1 : 0) - (p.original ? 1 : 0) || (/mp4/.test(q.type) ? 1 : 0) - (/mp4/.test(p.type) ? 1 : 0) || (+q.bitrate || 0) - (+p.bitrate || 0));
  const comb = (j.formatStreams || []).filter(f => f.url && can(f.type)).sort((p, q) => (parseInt((q.size || '0x0').split('x')[1]) || 0) - (parseInt((p.size || '0x0').split('x')[1]) || 0));
  if (ad.length && (ad[0].h >= 720 || !comb.length)) return { url: ad[0].f.url, audio: au[0] ? au[0].url : null };
  if (comb.length) return { url: comb[0].url, audio: null };
  throw new Error('no playable stream');
}
let audioBound = false;
function bindAudioSync() {
  if (audioBound) return; audioBound = true;
  const v = $('#vid'), a = $('#aud');
  const on = (ev, fn) => v.addEventListener(ev, () => { if (a.getAttribute('src')) fn(); });
  on('play', () => { a.currentTime = v.currentTime; a.play().catch(() => {}); });
  on('playing', () => { a.play().catch(() => {}); });
  on('pause', () => a.pause());
  on('waiting', () => a.pause());
  on('seeked', () => { a.currentTime = v.currentTime; });
  on('timeupdate', () => { if (!v.paused && Math.abs(a.currentTime - v.currentTime) > 0.4) a.currentTime = v.currentTime; });
}
function stopNative() {
  const v = $('#vid'), a = $('#aud');
  try { v.pause(); a.pause(); } catch (e) {}
  v.removeAttribute('src'); a.removeAttribute('src'); v.load(); a.load();
  v.hidden = true;
}
function waitMeta(v, ms) {
  return new Promise((res, rej) => {
    const to = setTimeout(() => rej(new Error('timeout')), ms);
    v.addEventListener('loadedmetadata', () => { clearTimeout(to); res(); }, { once: true });
    v.addEventListener('error', () => { clearTimeout(to); rej(new Error('video error')); }, { once: true });
  });
}
function waitData(v, ms) {
  if (v.readyState >= 2 && !v.seeking) return Promise.resolve();
  return new Promise((res, rej) => {
    const done = f => { clearTimeout(to); v.removeEventListener('loadeddata', ok); v.removeEventListener('seeked', ok); v.removeEventListener('error', bad); f(); };
    const ok = () => { if (v.readyState >= 2 && !v.seeking) done(res); };
    const bad = () => done(() => rej(new Error('video error')));
    const to = setTimeout(() => done(() => rej(new Error('timeout'))), ms);
    v.addEventListener('loadeddata', ok); v.addEventListener('seeked', ok); v.addEventListener('error', bad);
  });
}
// own <video> broke mid-way (stream refused): carry on in the YouTube player at the same spot
async function fallbackToYT(resume) {
  if (state.mode !== 'native' || !state.vid) return;
  const t = $('#vid').currentTime || state.startSec || 0;
  stopNative(); state.mode = null;
  await useYT(state.vid, Math.floor(t), tok);
  if (ytReady) await Promise.race([ytReady, sleep(8000)]);
  if (resume) { try { P.play(); } catch (e) {} checkPlaying(); }
}
// own <video> watchdog: playing but the picture or the sound is stuck for 5s -> YouTube player, keep playing
let wd = { t: -1, a: -1, since: 0 };
function watchdog() {
  const v = $('#vid'), a = $('#aud');
  if (state.mode !== 'native' || v.paused || v.ended) { wd.since = 0; return; }
  const now = performance.now(), hasA = !!a.getAttribute('src');
  const moved = v.currentTime !== wd.t && (!hasA || a.currentTime !== wd.a);
  wd.t = v.currentTime; wd.a = a.currentTime;
  if (moved) { wd.since = now; return; }
  if (!wd.since) { wd.since = now; return; }
  if (now - wd.since > 5000) { wd.since = 0; fallbackToYT(true); }
}
async function playNative(j, start, my, tries, metaMs) {
  const v = $('#vid'), a = $('#aud');
  const st = pickStream(j);
  bindAudioSync(); stopNative(); hideYT();
  for (let n = 0; ; n++) {
    v.src = st.url + (n ? (st.url.includes('?') ? '&' : '?') + 'r=' + n : ''); if (st.audio) a.src = st.audio;
    try { await waitMeta(v, metaMs || 25000); if (start) v.currentTime = start; await waitData(v, metaMs || 25000); break; }
    catch (e) { if (n + 1 >= tries || my !== tok) { stopNative(); throw e; } await sleep(1500); }
  }
  if (my !== tok) return;
  v.hidden = false; state.mode = 'native'; setVideoClass();
  setMsg('');
  syncBar();
}

/* ---- YouTube player ---- */
let ytApiP = null, ytp = null, ytReady = null;
function ytApi() {
  if (!ytApiP) ytApiP = new Promise((res, rej) => {
    if (window.YT && window.YT.Player) return res(window.YT);
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => { if (prev) prev(); res(window.YT); };
    const s = el('script', { src: 'https://www.youtube.com/iframe_api', async: true });
    s.onerror = () => { ytApiP = null; rej(new Error('api')); };
    document.head.append(s);
    setTimeout(() => rej(new Error('api timeout')), 15000);
  });
  return ytApiP;
}
// the YouTube box is a black layer that sits over the <video> in the page, so it must be hidden whenever the own player is showing
function setVideoClass() { $('.video').classList.toggle('yt', state.mode === 'yt'); const yb = $('#yt') || $('#ytbox'); if (yb) yb.hidden = state.mode !== 'yt'; }
// the YouTube player may refuse to start from our button (browser autoplay rules): say so; a click on the video always works
async function checkPlaying() {
  const going = () => { let st = -1; try { st = ytp.getPlayerState(); } catch (e) {} return st === 1 || st === 0; };
  for (let k = 0; k < 2; k++) {
    await sleep(3000);
    if (state.mode !== 'yt' || !state.wantPlay || going()) return;
    // not started yet: nudge it once (seek to where we are + play again), then tell the user
    if (k === 0) { try { ytp.seekTo(P.time(), true); ytp.playVideo(); } catch (e) {} }
  }
  // still refused: let clicks through to YouTube's own player (a direct click is always allowed to play)
  if (state.mode === 'yt' && state.wantPlay && !going()) { $('.video').classList.add('direct'); setMsg('Click the video to play.'); }
}
function hideYT() { const f = $('#yt') || $('#ytbox'); if (f) f.hidden = true; if (ytp && ytp.pauseVideo) try { ytp.pauseVideo(); } catch (e) {} }
async function useYT(id, start, my) {
  let YT;
  try { YT = await ytApi(); } catch (e) { if (my === tok) setMsg('Could not reach YouTube. Check the connection and hit Load again.', true); return; }
  if (my !== tok) return;
  state.mode = 'yt'; setVideoClass();
  if (ytp) {
    $('#yt').hidden = false;
    ytp.cueVideoById({ videoId: id, startSeconds: start || 0 });
    setMsg(''); syncBar(); return;
  }
  ytReady = new Promise(res => {
    ytp = new YT.Player('ytbox', {
      host: 'https://www.youtube-nocookie.com', videoId: id,
      playerVars: { controls: 0, cc_load_policy: 0, rel: 0, modestbranding: 1, iv_load_policy: 3, fs: 0, disablekb: 0, playsinline: 1, start: start || 0, origin: location.origin },
      events: {
        onReady: () => { res(); if (state.mode === 'yt') setMsg(''); syncBar(); },
        onStateChange: e => { if (e && e.data === 1) { noYTCaptions(); $('.video').classList.remove('direct'); if ($('#msg').textContent === 'Click the video to play.') setMsg(''); } syncBar(); },
        onError: e => { if (state.mode !== 'yt') return; const c = e && e.data; setMsg(c === 101 || c === 150 ? 'This video does not allow playing on other sites. Try another link.' : c === 100 ? 'Video not found.' : 'YouTube could not play this video.', true); },
      },
    });
  });
  $('#ytbox') && ($('#ytbox').id = 'yt');
  const f = document.querySelector('.video iframe'); if (f) f.id = 'yt';
}

// YouTube's own captions would end up in the grabbed frame; we draw our own
function noYTCaptions() { try { ytp.unloadModule('captions'); ytp.unloadModule('cc'); } catch (e) {} }

/* ---- one set of controls for both ---- */
const P = {
  ok() { return state.mode === 'native' ? $('#vid').readyState > 0 : !!(ytp && ytp.getCurrentTime); },
  time() { if (state.mode === 'native') return $('#vid').currentTime || 0; try { return ytp.getCurrentTime() || 0; } catch (e) { return 0; } },
  dur() { if (state.mode === 'native') return $('#vid').duration || 0; try { return ytp.getDuration() || 0; } catch (e) { return 0; } },
  paused() { if (state.mode === 'native') return $('#vid').paused; try { return ytp.getPlayerState() !== 1 && ytp.getPlayerState() !== 3; } catch (e) { return true; } },
  play() { if (state.mode === 'native') $('#vid').play().catch(() => {}); else if (ytp && ytp.playVideo) ytp.playVideo(); },
  pause() { if (state.mode === 'native') $('#vid').pause(); else if (ytp && ytp.pauseVideo) ytp.pauseVideo(); },
  seek(t) { if (state.mode === 'native') $('#vid').currentTime = t; else if (ytp && ytp.seekTo) ytp.seekTo(t, true); },
};
let scrubbing = false;
function syncBar() {
  if (!state.mode) return;
  const d = P.dur(), t = P.time();
  const sc = $('#scrub');
  if (d) sc.max = d;
  if (!scrubbing) sc.value = t;
  $('#tm').textContent = fmt(t) + (d ? ' / ' + fmt(d) : '');
  const paused = P.paused();
  $('#pp').innerHTML = paused ? '&#9654;' : '&#10074;&#10074;';
  $('#pp').setAttribute('aria-label', paused ? 'Play' : 'Pause');
  followTranscript(t);
}
function togglePlay() {
  if (!state.mode) return;
  if (P.paused()) { state.wantPlay = true; P.play(); checkPlaying(); } else { state.wantPlay = false; P.pause(); }
  setTimeout(syncBar, 120);
}
function seek(t) {
  if (!state.vid) { setMsg('Paste a link first.', true); return; }
  if (state.mode === 'native') P.seek(t);
  else if (ytp && ytp.seekTo) { P.seek(t); P.play(); }
  else state.startSec = t;
  syncBar();
}

/* ---------- grabbing a frame ---------- */
function canvasToImage(cv) {
  return new Promise((res, rej) => {
    let url;
    try { url = cv.toDataURL('image/png'); } catch (e) { rej(e); return; }
    const img = new Image(); img.onload = () => res(img); img.onerror = rej; img.src = url;
  });
}
async function frameNative() {
  const v = $('#vid');
  await waitData(v, 6000);
  if (v.requestVideoFrameCallback && !v.paused) await new Promise(r => { v.requestVideoFrameCallback(() => r()); setTimeout(r, 400); });
  const cv = el('canvas', { width: v.videoWidth, height: v.videoHeight });
  cv.getContext('2d').drawImage(v, 0, 0);
  return canvasToImage(cv);
}
// YouTube player: the page cannot read pixels from YouTube's iframe, so it asks once to "share this tab"
// and crops the shared tab to the video box. The stream stays open so later grabs are instant.
const canShare = !!(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia);
let cap = null; // { stream, video, cropped }
async function shareTab() {
  if (cap && cap.stream.getVideoTracks().some(t => t.readyState === 'live')) return cap;
  const s = await navigator.mediaDevices.getDisplayMedia({
    video: { displaySurface: 'browser', width: { ideal: 3840 }, height: { ideal: 2160 }, frameRate: { ideal: 30 } }, audio: false,
    preferCurrentTab: true, selfBrowserSurface: 'include', surfaceSwitching: 'exclude', monitorTypeSurfaces: 'exclude',
  });
  const track = s.getVideoTracks()[0];
  const surf = (track.getSettings() || {}).displaySurface;
  if (surf && surf !== 'browser') { s.getTracks().forEach(t => t.stop()); throw Object.assign(new Error('Pick this tab, not a window or screen.'), { name: 'WrongSurface' }); }
  let cropped = false;
  if (window.CropTarget && track.cropTo) { try { await track.cropTo(await CropTarget.fromElement($('#shield'))); cropped = true; } catch (e) { /* manual crop */ } }
  const v = el('video', { muted: true, playsInline: true }); v.srcObject = s;
  v.style.cssText = 'position:fixed;left:-9999px;top:0;width:2px;height:2px;opacity:0';
  document.body.append(v); await v.play();
  cap = { stream: s, video: v, cropped };
  track.addEventListener('ended', () => { if (cap && cap.stream === s) { v.remove(); cap = null; } });
  return cap;
}
async function nextFrame(v, n) { for (let k = 0; k < n; k++) await new Promise(r => (v.requestVideoFrameCallback ? v.requestVideoFrameCallback(() => r()) : setTimeout(r, 60))); }
async function frameTab() {
  const c = await shareTab();
  const box = $('#shield');
  const rc0 = box.getBoundingClientRect(), y0 = scrollY;
  const moved = rc0.top < 0 || rc0.bottom > innerHeight;
  if (moved) { box.scrollIntoView({ block: 'center' }); await sleep(250); }
  try { return await frameTabNow(c, box); } finally { if (moved) scrollTo(0, y0); }
}
async function frameTabNow(c, box) {
  await nextFrame(c.video, 2);
  const v = c.video;
  let sx = 0, sy = 0, sw = v.videoWidth, sh = v.videoHeight;
  if (!c.cropped) {
    const rc = box.getBoundingClientRect(), kx = v.videoWidth / innerWidth, ky = v.videoHeight / innerHeight;
    sx = Math.max(0, rc.left) * kx; sy = Math.max(0, rc.top) * ky; sw = (Math.min(rc.right, innerWidth) - Math.max(0, rc.left)) * kx; sh = (Math.min(rc.bottom, innerHeight) - Math.max(0, rc.top)) * ky;
  }
  if (sw < 20 || sh < 20) throw new Error('Video is off screen.');
  const cv = el('canvas', { width: Math.round(sw), height: Math.round(sh) });
  cv.getContext('2d').drawImage(v, sx, sy, sw, sh, 0, 0, cv.width, cv.height);
  return canvasToImage(cv);
}
function thumbImage(id) {
  const load = q => new Promise((res, rej) => { const i = new Image(); i.crossOrigin = 'anonymous'; i.onload = () => (i.naturalWidth > 200 ? res(i) : rej()); i.onerror = rej; i.src = 'https://i.ytimg.com/vi/' + id + '/' + q + '.jpg'; });
  return load('maxresdefault').catch(() => load('hqdefault'));
}
// YouTube player: play from just before t and grab the moment it reaches t. A playing embed with no mouse over it
// (the #shield covers it) shows no title, pause screen or buttons, so the frame comes out clean.
async function ytPlayTo(t) {
  P.seek(Math.max(0, t - 0.6)); P.play();
  const t0 = performance.now();
  while (performance.now() - t0 < 10000) {
    let st = -1; try { st = ytp.getPlayerState(); } catch (e) {}
    if (st === 1 && P.time() >= t - 0.05) { await sleep(60); return true; }
    await sleep(40);
  }
  return false;
}
let grabbing = false;
// t: seek here first (auto-grab). line: caption to use (else the line spoken at that moment, if the caption is empty)
async function grab(t, line) {
  if (grabbing) return; grabbing = true;
  const btn = $('#grab'); btn.disabled = true;
  try {
    if (!state.mode || !P.ok()) { setGrabMsg('Video is not ready yet.', true); return; }
    let i = state.slots.findIndex(s => !s.img && !s.text.trim());
    if (i < 0) i = state.slots.findIndex(s => !s.img);
    if (i < 0) { setGrabMsg('All 3 are full. Clear one below.', true); return; }
    let img = null, note = '', grabAt = null;
    if (state.mode === 'native') {
      if (t != null) { P.pause(); P.seek(t); }
      try { img = await frameNative(); } catch (e) { await fallbackToYT(); }
    }
    if (!img && state.mode === 'yt') {
      const wasPlaying = !P.paused(), at0 = t != null ? t : P.time(); grabAt = at0;
      const needPlay = !(wasPlaying && t == null);
      const noPlay = () => Object.assign(new Error('Video did not start. Press play once, then grab again.'), { name: 'NoPlay' });
      if (canShare && cap && needPlay && !(await ytPlayTo(at0))) { setGrabMsg(noPlay().message, true); return; } // first time: share prompt first, then play
      if (canShare) {
        if (!cap) setGrabMsg('Click "Share" (this tab). Only asked once.');
        try { if (!cap) { await shareTab(); if (needPlay && !(await ytPlayTo(at0))) throw noPlay(); } img = await frameTab(); }
        catch (e) {
          if (e && (e.name === 'NotAllowedError' || e.name === 'AbortError')) { setGrabMsg('Not shared, so no frame. Click Grab frame and pick Share. Or drop your own image on a card.', true); return; }
          if (e && (e.name === 'WrongSurface' || e.name === 'NoPlay')) { setGrabMsg(e.message, true); return; }
          note = 'fallback';
        }
      } else note = 'fallback';
      if (!wasPlaying) { P.pause(); P.seek(at0); }
    }
    const at = t != null ? t : grabAt != null ? grabAt : P.time();
    if (!img) {
      try { img = await thumbImage(state.vid); } catch (e) { setGrabMsg('Could not grab a frame here. Drop your own screenshot on a card.', true); return; }
      note = 'This browser can\'t grab frames, so this is the video thumbnail. Drop your own screenshot on the card to swap it.';
    }
    const s = state.slots[i];
    s.img = img; s.frameT = at;
    if (line) { s.text = line.text; s.ts = line.t; }
    else if (!s.text.trim()) { const l = lineAt(at); if (l) { s.text = l.text; s.ts = l.t; } }
    syncCards(); render(); updateCredit(); flashCard(i);
    setGrabMsg(note || 'Added to quote ' + (i + 1) + '.', !!note);
  } finally { grabbing = false; btn.disabled = false; }
}
function flashCard(i) {
  const c = $('#cards').children[i]; if (!c) return;
  c.classList.add('fresh'); setTimeout(() => c.classList.remove('fresh'), 900);
}

/* ---------- transcript ---------- */
const TS_RE = /^[\[(]?((?:\d{1,2}:)?\d{1,2}:\d{2})[\])]?\s*(.*)$/;
const NOISE = /^(transcript|search in video|in this video|chapters?|english.*|follow along using the transcript\.?|show transcript|sync to video time|\d+ (hours?|minutes?|seconds?)(,? ?(and )?\d+ (minutes?|seconds?))*)$/i;
function cleanText(t) {
  return t.replace(/\[[^\]]*\]/g, ' ').replace(/[\u266a\u266b]/g, ' ').replace(/^\s*>>\s*/, '').replace(/\s+>>\s+/g, ' ').replace(/\s+/g, ' ').trim();
}
function parseTranscript(raw) {
  const lines = raw.replace(/\r/g, '').split('\n').map(l => l.trim()).filter(l => l && !NOISE.test(l));
  const segs = []; let pending = null, hasTs = false;
  for (const line of lines) {
    const m = line.match(TS_RE);
    if (m) {
      hasTs = true;
      const t = parseTime(m[1]), rest = cleanText(m[2]);
      if (rest) { segs.push({ t, text: rest }); pending = null; } else pending = t;
    } else {
      const txt = cleanText(line);
      if (!txt) continue;
      if (pending != null) { segs.push({ t: pending, text: txt }); pending = null; }
      else if (segs.length && hasTs) segs[segs.length - 1].text += ' ' + txt;
      else segs.push({ t: null, text: txt });
    }
  }
  return segs;
}
function decodeEnt(t) { return t.replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'"); }
function vttTime(x) { const m = x.trim().match(/^(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})/); return m ? (+(m[1] || 0)) * 3600 + (+m[2]) * 60 + (+m[3]) + (+m[4].padEnd(3, '0')) / 1000 : null; }
function vttToTranscript(vtt) {
  const blocks = vtt.replace(/\r/g, '').split(/\n\n+/);
  const out = []; let prevLast = '', lastEmit = '';
  for (const b of blocks) {
    const lines = b.split('\n'); const i = lines.findIndex(l => l.includes('-->'));
    if (i < 0) continue;
    const [a, z] = lines[i].split('-->'); const t0 = vttTime(a), t1 = vttTime(z.trim().split(/\s/)[0]);
    if (t0 == null) continue;
    const tx = lines.slice(i + 1).map(l => decodeEnt(l.replace(/<[^>]+>/g, '')).replace(/\[\s*_+\s*\]/g, '****').replace(/\s+/g, ' ').trim()).filter(Boolean);
    if (!tx.length) continue;
    if (t1 != null && t1 - t0 < 0.05) { prevLast = tx[tx.length - 1]; continue; }
    let pick = tx;
    if (tx.length > 1 && tx[0] === prevLast) pick = [tx[tx.length - 1]];
    const text = pick.join(' ');
    prevLast = tx[tx.length - 1];
    if (!text || text === lastEmit) continue;
    lastEmit = text; out.push({ t: t0, text });
  }
  return out;
}
function pickTrack(tracks) {
  const en = tracks.filter(c => /^en/i.test(c.languageCode || c.code || ''));
  const manual = en.find(c => !/auto/i.test(c.label || '') && !c.autoGenerated);
  return manual || en[0] || tracks[0] || null;
}
async function viaInvidious(base, id) {
  const j = await fetchT(base + '/api/v1/captions/' + id, base === helperBase ? 60000 : 12000, true);
  const tr = pickTrack(j.captions || []);
  if (!tr) throw new Error('no tracks');
  return vttToTranscript(await fetchT(tr.url.startsWith('http') ? tr.url : base + tr.url, 30000, false));
}
async function viaPiped(base, id) {
  const j = await fetchT(base + '/streams/' + id, 10000, true);
  const tr = pickTrack((j.subtitles || []).map(x => ({ languageCode: x.code, label: x.name, autoGenerated: x.autoGenerated, url: x.url })));
  if (!tr) throw new Error('no tracks');
  return vttToTranscript(await fetchT(tr.url, 20000, false));
}
async function discoverInstances() {
  try {
    const d = await fetchT('https://api.invidious.io/instances.json', 6000, true);
    return d.map(x => x[1]).filter(i => i && i.type === 'https' && i.api === true && i.cors === true).map(i => i.uri.replace(/\/$/, ''));
  } catch { return []; }
}
function toText(segs) { return segs.map(x => fmt(x.t) + '\n' + x.text).join('\n'); }
let trToken = 0, autoFilled = false;
async function autoTranscript(id, helperP) {
  const my = ++trToken, ta = $('#transcript');
  const msg = t => { $('#trmsg').textContent = t; };
  $('#nudge').hidden = true;
  if (ta.value.trim() && !autoFilled) { msg('Using your pasted transcript.'); return; }
  ta.value = ''; renderTranscriptView();
  msg('Finding transcript…');
  const disc = discoverInstances();
  const hb = await helperP;
  if (my !== trToken) return;
  const jobs = [];
  if (hb) jobs.push(['inv', hb]);
  for (const b of INSTANCES) jobs.push(['inv', b], ['inv', b]);
  let result = null;
  const run = async list => {
    for (const [kind, base] of list) {
      if (my !== trToken || result) return;
      try { const segs = await (kind === 'inv' ? viaInvidious : viaPiped)(base, id); if (segs.length > 5) result = segs; } catch (e) { /* next */ }
    }
  };
  await run(jobs);
  if (!result && my === trToken) {
    await run((await disc).filter(u => !INSTANCES.includes(u)).map(u => ['inv', u]));
    if (!result) await run(PIPED.map(u => ['pip', u]));
  }
  if (my !== trToken) return;
  if (!result) { msg(''); $('#nudge').hidden = false; $('#tredit').open = true; return; }
  ta.value = toText(result); autoFilled = true;
  renderTranscriptView(); $('#tredit').open = false;
  msg(result.length + ' lines');
  followTranscript(P.time());
}
let trNowIdx = -1, trViewTimer = 0;
function renderTranscriptView() {
  const view = $('#trview');
  const segs = parseTranscript($('#transcript').value);
  state.trLines = segs; trNowIdx = -1;
  view.textContent = '';
  view.hidden = !segs.length;
  const frag = document.createDocumentFragment();
  segs.forEach(sg => {
    const li = el('li');
    const ts = el('span', { className: 'tts', textContent: sg.t != null ? fmt(sg.t) : '–' });
    const add = el('button', { type: 'button', className: 'add', textContent: '+ caption', title: 'Put this line in the next empty caption' });
    add.onclick = e => { e.stopPropagation(); addCaption(sg); };
    li.onclick = () => lineClick(sg, li);
    li.append(ts, el('span', { textContent: sg.text }), add); frag.append(li);
  });
  view.append(frag);
}
function lineClick(sg, li) {
  if ($('#autograb').checked) {
    if (sg.t == null) { addCaption(sg); return; }
    li.classList.add('flash'); setTimeout(() => li.classList.remove('flash'), 700);
    grab(sg.t, sg);
  } else if (sg.t != null) seek(sg.t);
}
function addCaption(sg) {
  let i = state.slots.findIndex(s => !s.text.trim());
  if (i < 0) { $('#trmsg').textContent = 'All 3 captions are full.'; return; }
  state.slots[i].text = sg.text; state.slots[i].ts = sg.t;
  syncCards(); render(); updateCredit(); flashCard(i);
}
function lineAt(t) {
  let best = null;
  for (const l of state.trLines) { if (l.t == null) continue; if (l.t <= t + 0.3) best = l; else break; }
  return best;
}
function followTranscript(t) {
  if (!state.trLines.length) return;
  let idx = -1;
  for (let i = 0; i < state.trLines.length; i++) { const lt = state.trLines[i].t; if (lt != null && lt <= t + 0.2) idx = i; else if (lt != null && lt > t) break; }
  if (idx === trNowIdx) return;
  const view = $('#trview');
  if (trNowIdx >= 0 && view.children[trNowIdx]) view.children[trNowIdx].classList.remove('now');
  trNowIdx = idx;
  const li = idx >= 0 ? view.children[idx] : null;
  if (!li) return;
  li.classList.add('now');
  const vr = view.getBoundingClientRect();
  if (vr.bottom > 0 && vr.top < innerHeight) {
    const top = li.getBoundingClientRect().top - vr.top + view.scrollTop;
    if (top < view.scrollTop || top + li.offsetHeight > view.scrollTop + view.clientHeight) view.scrollTop = top - view.clientHeight / 2;
  }
}

/* ---------- quote cards ---------- */
function buildCards() {
  const wrap = $('#cards'); wrap.textContent = '';
  state.slots.forEach((s, i) => {
    const card = el('div', { className: 'card' });
    const cv = el('div', { className: 'cv', title: 'Click or drop an image' });
    const hint = el('div', { className: 'hint', textContent: 'Grab a frame, or click / drop an image' });
    const g = mkGuide(); g.hidden = true;
    const input = el('input', { type: 'file', accept: 'image/*', hidden: true });
    cv.onclick = () => input.click();
    input.onchange = () => { if (input.files[0]) setImage(i, input.files[0]); input.value = ''; };
    const ta = el('textarea', { rows: 2, placeholder: 'caption ' + (i + 1) });
    ta.oninput = () => { s.text = ta.value; if (!ta.value.trim()) s.ts = null; render(); updateCredit(); };
    const info = el('span');
    const dl = el('button', { type: 'button', className: 'ghost', textContent: 'Download', onclick: () => downloadOne(i) });
    const clr = el('button', { type: 'button', className: 'ghost', textContent: 'Clear', onclick: () => { Object.assign(s, { text: '', ts: null, img: null, frameT: null }); syncCards(); render(); updateCredit(); } });
    const btns = el('span', {}, dl, ' ', clr);
    const bar = el('div', { className: 'cbar' }, info, btns);
    card.append(cv, input, ta, bar);
    cv.append(hint, g);
    Object.assign(card, { _cv: cv, _hint: hint, _g: g, _ta: ta, _info: info, _dl: dl });
    ['dragenter', 'dragover'].forEach(ev => card.addEventListener(ev, e => { e.preventDefault(); card.classList.add('over'); }));
    card.addEventListener('dragleave', e => { if (!card.contains(e.relatedTarget)) card.classList.remove('over'); });
    card.addEventListener('drop', e => { e.preventDefault(); card.classList.remove('over'); const f = [...e.dataTransfer.files].find(f => f.type.startsWith('image/')); if (f) setImage(i, f); });
    wrap.append(card);
  });
}
function syncCards() {
  $('#cards').childNodes.forEach((card, i) => { const s = state.slots[i]; if (card._ta.value !== s.text) card._ta.value = s.text; });
}
function setImage(i, file) {
  const img = new Image();
  img.onload = () => { const s = state.slots[i]; s.img = img; s.frameT = null; syncCards(); render(); };
  img.src = URL.createObjectURL(file);
}

/* ---------- look + drawing ---------- */
const FONTS = {
  inter: '"Inter","Helvetica Neue",Arial,sans-serif',
  arial: 'Arial,Helvetica,"Liberation Sans",sans-serif',
  condensed: '"Anton",Impact,"Arial Narrow",sans-serif',
  mono: '"Courier New",Courier,"Liberation Mono",monospace',
};
const DEFAULTS = { font: 'inter', case: 'sentence', size: 2.4, width: 50, pos: 84, color: '#ffffff', box: '#000000', op: 100, bold: true, italic: true, nobox: false, shrink: true, guide: false };
const LOOKS = {
  box: { font: 'inter', case: 'sentence', bold: true, italic: true, nobox: false, color: '#ffffff', box: '#000000', op: 100 },
  clean: { font: 'inter', case: 'sentence', bold: true, italic: false, nobox: true, color: '#ffffff' },
  caps: { font: 'condensed', case: 'upper', bold: false, italic: false, nobox: false, color: '#ffffff', box: '#000000', op: 100 },
};
function readStyle() {
  return {
    font: $('#c-font').value, case: $('#c-case').value, size: +$('#c-size').value, width: +$('#c-width').value, pos: +$('#c-pos').value,
    color: $('#c-color').value, box: $('#c-box').value, op: +$('#c-op').value, bold: $('#c-bold').checked, italic: $('#c-italic').checked,
    nobox: $('#c-nobox').checked, shrink: $('#c-shrink').checked, guide: $('#c-guide').checked,
  };
}
function writeStyle(st) {
  const set = (id, k, v) => { if (v !== undefined) $(id)[k] = v; };
  set('#c-font', 'value', st.font); set('#c-case', 'value', st.case); set('#c-size', 'value', st.size); set('#c-width', 'value', st.width); set('#c-pos', 'value', st.pos);
  set('#c-color', 'value', st.color); set('#c-box', 'value', st.box); set('#c-op', 'value', st.op); set('#c-bold', 'checked', st.bold); set('#c-italic', 'checked', st.italic);
  set('#c-nobox', 'checked', st.nobox); set('#c-shrink', 'checked', st.shrink); set('#c-guide', 'checked', st.guide);
}
function markLook() {
  const st = readStyle();
  document.querySelectorAll('.seg button').forEach(b => { const L = LOOKS[b.dataset.look]; b.classList.toggle('on', Object.keys(L).every(k => st[k] === L[k])); });
}
function applyCase(text, mode) {
  if (mode === 'upper') return text.toUpperCase();
  if (mode === 'lower') return text.toLowerCase();
  let t = text.replace(/\s+/g, ' ').trim();
  if (t && t === t.toUpperCase()) t = t.toLowerCase();
  t = t.replace(/\bi\b/g, 'I');
  t = t.replace(/(^|[.!?]\s+)([a-z])/g, (m, a, b) => a + b.toUpperCase());
  return t.replace(/^([^A-Za-z]*)([a-z])/, (m, a, b) => a + b.toUpperCase());
}
function wrapLines(ctx, text, maxW) {
  const words = text.split(/\s+/).filter(Boolean);
  const greedy = w => { const L = []; let cur = ''; for (const x of words) { const t = cur ? cur + ' ' + x : x; if (!cur || ctx.measureText(t).width <= w) cur = t; else { L.push(cur); cur = x; } } if (cur) L.push(cur); return L; };
  let lines = greedy(maxW); const n = lines.length;
  if (n > 1) { let lo = maxW * 0.35, hi = maxW; for (let k = 0; k < 14; k++) { const mid = (lo + hi) / 2; if (greedy(mid).length <= n) hi = mid; else lo = mid; } lines = greedy(hi); }
  return lines;
}
function hexToRgba(hex, a) { const n = parseInt(hex.slice(1), 16); return 'rgba(' + (n >> 16 & 255) + ',' + (n >> 8 & 255) + ',' + (n & 255) + ',' + a + ')'; }
function drawCaption(ctx, W, H, rawText, st) {
  const text = applyCase(rawText, st.case);
  if (!text) return null;
  const fam = FONTS[st.font];
  const fontStr = px => (st.italic ? 'italic ' : '') + (st.bold ? '700' : '400') + ' ' + px + 'px ' + fam;
  const maxBlock = W * st.width / 100;
  let size = W * st.size / 100, lines, padX, padY, gap;
  const layout = () => { ctx.font = fontStr(size); padX = size * 0.45; padY = size * 0.12; gap = size * 0.08; lines = wrapLines(ctx, text, Math.max(size, maxBlock - 2 * padX)); };
  layout();
  if (st.shrink) { let guard = 0; while (lines.length > 3 && size > W * st.size / 100 * 0.55 && guard++ < 40) { size *= 0.95; layout(); } }
  const lh = size * 1.18, boxH = lh + 2 * padY;
  const widths = lines.map(l => ctx.measureText(l).width + 2 * padX);
  const blockH = lines.length * boxH + (lines.length - 1) * gap;
  const blockW = Math.max(...widths);
  const y0 = Math.max(0, H * st.pos / 100 - blockH);
  const cx = W / 2;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  lines.forEach((l, i) => {
    const y = y0 + i * (boxH + gap), bw = widths[i];
    if (!st.nobox && st.op > 0) { ctx.fillStyle = hexToRgba(st.box, st.op / 100); ctx.fillRect(Math.round(cx - bw / 2), Math.round(y), Math.round(bw), Math.round(boxH)); }
    ctx.save();
    if (st.nobox || st.op < 30) { ctx.shadowColor = 'rgba(0,0,0,.85)'; ctx.shadowBlur = size * 0.2; ctx.shadowOffsetY = size * 0.03; }
    ctx.fillStyle = st.color;
    ctx.fillText(l, cx, y + boxH / 2 + size * 0.04);
    ctx.restore();
  });
  return { x0: cx - blockW / 2, x1: cx + blockW / 2, y0, y1: y0 + blockH };
}
// X crops multi-image posts to the center square / 16:9 and covers the bottom 15%
function cropCheck(r, W, H) {
  if (!r) return [];
  const why = [], e = 1;
  const side = Math.min(W, H), sx = (W - side) / 2, sy = (H - side) / 2;
  if (r.x0 < sx - e || r.x1 > sx + side + e || r.y0 < sy - e || r.y1 > sy + side + e) why.push('square');
  let cw, ch; if (W / H > 16 / 9) { ch = H; cw = H * 16 / 9; } else { cw = W; ch = W * 9 / 16; }
  const cx0 = (W - cw) / 2, cy0 = (H - ch) / 2;
  if (r.x0 < cx0 - e || r.x1 > cx0 + cw + e || r.y0 < cy0 - e || r.y1 > cy0 + ch + e) why.push('16:9');
  if (r.y1 > H * 0.85 + e) why.push('bottom');
  return why;
}
function mkGuide() { const g = el('div', { className: 'guide' }); g.append(el('i', { className: 'sq' }), el('i', { className: 'w169' }), el('i', { className: 'bot' })); return g; }
function placeGuide(g, W, H) {
  const side = Math.min(W, H), sq = g.querySelector('.sq'), w = g.querySelector('.w169'), b = g.querySelector('.bot');
  Object.assign(sq.style, { left: ((W - side) / 2 / W * 100) + '%', top: ((H - side) / 2 / H * 100) + '%', width: (side / W * 100) + '%', height: (side / H * 100) + '%' });
  let cw, ch; if (W / H > 16 / 9) { ch = H; cw = H * 16 / 9; } else { cw = W; ch = W * 9 / 16; }
  Object.assign(w.style, { left: ((W - cw) / 2 / W * 100) + '%', top: ((H - ch) / 2 / H * 100) + '%', width: (cw / W * 100) + '%', height: (ch / H * 100) + '%' });
  Object.assign(b.style, { left: 0, width: '100%', top: '85%', height: '15%' });
}
let rafId = 0;
function render() { cancelAnimationFrame(rafId); rafId = requestAnimationFrame(doRender); }
async function doRender() {
  const st = readStyle();
  $('#c-box').disabled = st.nobox; $('#c-op').disabled = st.nobox;
  markLook();
  try { await Promise.race([document.fonts.load((st.italic ? 'italic ' : '') + (st.bold ? '700' : '400') + ' 40px ' + FONTS[st.font]), sleep(1500)]); } catch (e) {}
  let n = 0;
  $('#cards').childNodes.forEach((card, i) => {
    const s = state.slots[i];
    let cv = state.canvases[i];
    if (!cv) cv = state.canvases[i] = el('canvas');
    const W = s.img ? s.img.naturalWidth : 1280, H = s.img ? s.img.naturalHeight : 720;
    cv.width = W; cv.height = H;
    const ctx = cv.getContext('2d');
    if (s.img) ctx.drawImage(s.img, 0, 0, W, H);
    else { const g = ctx.createLinearGradient(0, 0, W, H); g.addColorStop(0, '#e6e6e6'); g.addColorStop(1, '#9a9a9a'); ctx.fillStyle = g; ctx.fillRect(0, 0, W, H); }
    const r = s.text.trim() ? drawCaption(ctx, W, H, s.text, st) : null;
    if (cv.parentNode !== card._cv) card._cv.prepend(cv);
    card._hint.hidden = !!s.img || !!s.text.trim();
    card._g.hidden = !st.guide; if (st.guide) placeGuide(card._g, W, H);
    card._dl.disabled = !s.img;
    if (s.img) n++;
    const why = s.img ? cropCheck(r, W, H) : [];
    card._why = why;
  });
  $('#dlall').disabled = n === 0;
  $('#dlall').textContent = n > 1 ? 'Download ' + n + ' (zip)' : 'Download';
  renderMeta();
}
function renderMeta() {
  const names = fileNames();
  $('#cards').childNodes.forEach((card, i) => {
    const s = state.slots[i], info = card._info; info.textContent = '';
    if (!s.img) { info.textContent = s.ts != null ? 'from ' + fmt(s.ts) : ''; return; }
    const t = s.frameT != null ? s.frameT : s.ts;
    info.append((t != null ? fmt(t) + ' ' : '') );
    if (card._why && card._why.length) info.append(el('span', { className: 'warn', textContent: 'cut off by X crop (' + card._why.join(', ') + ')' }));
    card._dl.title = names[i] || '';
  });
  const k = names.filter(Boolean).length;
  $('#outmsg').textContent = k > 1 ? baseName() + '.zip' : k === 1 ? names.find(Boolean) : '';
}

/* ---------- downloads ---------- */
function blobOf(i) { return new Promise(res => state.canvases[i].toBlob(res, 'image/png')); }
function save(blob, name) {
  const a = el('a', { href: URL.createObjectURL(blob), download: name });
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
async function downloadOne(i) { if (!state.slots[i].img) return; save(await blobOf(i), fileNames()[i]); }
let zipP = null;
function loadZip() {
  if (window.JSZip) return Promise.resolve(window.JSZip);
  if (!zipP) zipP = new Promise((res, rej) => {
    const s = el('script', { src: 'https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js' });
    s.onload = () => res(window.JSZip); s.onerror = () => { zipP = null; rej(new Error('zip')); };
    document.head.append(s);
  });
  return zipP;
}
async function downloadAll() {
  const names = fileNames(), idx = names.map((n, i) => n ? i : -1).filter(i => i >= 0);
  if (!idx.length) return;
  if (idx.length === 1) { await downloadOne(idx[0]); return; }
  const btn = $('#dlall'); btn.disabled = true;
  try {
    const JSZip = await loadZip(), base = baseName(), zip = new JSZip(), dir = zip.folder(base);
    for (const i of idx) dir.file(names[i], await blobOf(i));
    save(await zip.generateAsync({ type: 'blob' }), base + '.zip');
  } catch (e) { // no zip library: one file at a time
    for (const i of idx) { await downloadOne(i); await sleep(400); }
  } finally { btn.disabled = false; }
}

/* ---------- footer ---------- */
function updateCredit() {
  const c = $('#credit'); c.textContent = '';
  if (!state.vid) { c.textContent = 'Source: none yet'; return; }
  const link = 'https://www.youtube.com/watch?v=' + state.vid + (state.startSec ? '&t=' + state.startSec + 's' : '');
  c.append('Source: ', el('a', { href: link, target: '_blank', rel: 'noopener', textContent: state.title || link }));
  const ts = state.slots.filter(s => s.img || s.text.trim()).map(s => s.frameT != null ? s.frameT : s.ts).filter(t => t != null).map(fmt);
  if (ts.length) c.append(' · at ' + ts.join(', '));
}

/* ---------- wire up ---------- */
function init() {
  buildCards(); writeStyle(DEFAULTS);
  $('#load').onclick = loadVideo;
  $('#url').addEventListener('keydown', e => { if (e.key === 'Enter') loadVideo(); });
  $('#url').addEventListener('paste', () => setTimeout(() => { if (parseYT($('#url').value)) loadVideo(); }, 0));
  $('#shield').onclick = togglePlay;
  $('#pp').onclick = togglePlay;
  const sc = $('#scrub');
  sc.addEventListener('input', () => { scrubbing = true; $('#tm').textContent = fmt(+sc.value) + ' / ' + fmt(P.dur()); });
  sc.addEventListener('change', () => { scrubbing = false; if (state.mode) P.seek(+sc.value); syncBar(); });
  setInterval(() => { syncBar(); watchdog(); }, 250);
  // spacebar = play / pause (not while typing; inside the YouTube player YouTube handles it)
  document.addEventListener('keydown', e => {
    if (e.code !== 'Space' && e.key !== ' ') return;
    const tg = e.target, tag = tg && tg.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON' || (tg && tg.isContentEditable)) return;
    if (!state.mode) return;
    e.preventDefault(); togglePlay();
  });
  ['play', 'pause', 'seeked', 'loadedmetadata'].forEach(ev => $('#vid').addEventListener(ev, syncBar));
  $('#vid').addEventListener('play', () => { state.wantPlay = true; });
  $('#vid').addEventListener('error', () => { if (state.mode === 'native' && $('#vid').getAttribute('src')) fallbackToYT(state.wantPlay); });
  $('#aud').addEventListener('error', () => { if (state.mode === 'native' && $('#aud').getAttribute('src')) fallbackToYT(state.wantPlay); });
  $('#grab').onclick = () => grab(null, null);
  const ag = $('#autograb'); ag.checked = localStorage.getItem('qm-autograb') === '1';
  ag.onchange = () => localStorage.setItem('qm-autograb', ag.checked ? '1' : '0');
  $('#transcript').addEventListener('input', () => { autoFilled = false; clearTimeout(trViewTimer); trViewTimer = setTimeout(renderTranscriptView, 250); });
  document.querySelectorAll('.ctl').forEach(c => c.addEventListener('input', render));
  document.querySelectorAll('.seg button').forEach(b => b.onclick = () => { writeStyle(LOOKS[b.dataset.look]); render(); });
  $('#reset').onclick = () => { writeStyle(DEFAULTS); render(); };
  $('#dlall').onclick = downloadAll;
  window.addEventListener('dragover', e => e.preventDefault());
  window.addEventListener('drop', e => e.preventDefault());
  $('#helperlink').onclick = async e => {
    e.preventDefault(); const m = $('#helpermsg'); m.textContent = 'checking…';
    const hb = await probeHelper(true);
    m.textContent = hb ? (hb === PUBLIC_HELPER ? 'server connected' : 'connected') : 'server not reachable (using YouTube player)';
    if (hb && state.vid && state.mode === 'yt') { const my = ++tok; startPlayer(state.vid, Math.floor(P.time()) || state.startSec, Promise.resolve(hb), my); }
  };
  render(); updateCredit();
  window.__qm = { yt: () => ytp, state, P, grab, slugify, stamp, fileNames, parseYT, vttToTranscript, parseTranscript, probeHelper, lineAt };
}
init();
})();
