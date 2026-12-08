(() => {
'use strict';
const $ = (s, r = document) => r.querySelector(s);
const el = (tag, props = {}, ...kids) => { const e = document.createElement(tag); Object.assign(e, props); kids.forEach(k => e.append(k)); return e; };

/* ---------- state ---------- */
const state = {
  vid: null, startSec: null, url: '',
  slots: [0, 1, 2].map(() => ({ text: '', ts: null, img: null, name: '' })),
  cands: [], useCursor: 0, canvases: [null, null, null],
};

/* ---------- time helpers ---------- */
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
  if (sec == null) return '';
  sec = Math.round(sec);
  const h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60), s = sec % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}
function parseYT(input) {
  input = (input || '').trim();
  if (!input) return null;
  let u;
  try { u = new URL(/^https?:\/\//i.test(input) ? input : 'https://' + input); } catch { return null; }
  const host = u.hostname.replace(/^(www|m)\./, '');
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

/* ---------- step 1: video ---------- */
function embed(sec, autoplay) {
  state.lastSeek = sec || 0;
  const q = [];
  if (sec) q.push('start=' + sec);
  if (autoplay) q.push('autoplay=1');
  if ($('#hidectl').checked) q.push('controls=0', 'modestbranding=1', 'iv_load_policy=3', 'fs=0', 'disablekb=1');
  q.push('rel=0');
  $('#player').src = `https://www.youtube-nocookie.com/embed/${state.vid}?${q.join('&')}`;
}
let plToken = 0;
function setMode(mode, note) {
  state.mode = mode;
  const native = mode === 'native';
  $('#vid').hidden = !native; $('#player').hidden = native; $('#hidectlwrap').hidden = native;
  $('#shot').textContent = native ? 'Screenshot frame' : 'Screenshot frame (tab capture, backup)';
  $('#modeBtn').hidden = !state.vid;
  $('#modeBtn').textContent = native ? 'Use YouTube player instead' : 'Try clean player again';
  $('#shot').disabled = !native && !canCapture;
  $('#shothint').textContent = native ? 'Pause on the moment, then hit Screenshot. You get a clean full-res frame of just the video. Click any timestamp below to jump here.'
    : 'YouTube player (backup). Pause on the moment, move the mouse off the video, then hit Screenshot (asks to share this tab). Or upload your own screenshots.';
  $('#shotmsg').className = 'msg';
  $('#shotmsg').textContent = !native && !canCapture ? 'Desktop only, or upload your own screenshots.' : (note || '');
}
function switchToIframe(reason) {
  plToken++;
  const v = $('#vid'), a = $('#aud'); const t = v.currentTime || state.lastSeek || state.startSec || 0;
  resetMedia();
  setMode('iframe', reason);
  embed(Math.floor(t) || state.startSec, false);
}
function pickStream(j) {
  const v = document.createElement('video'), a = document.createElement('audio');
  const can = t => { try { return v.canPlayType(t) !== ''; } catch (e) { return false; } };
  const ad = (j.adaptiveFormats || []).filter(f => /^video\//.test(f.type) && !/av01|av1/i.test(f.type) && can(f.type) && f.url)
    .map(f => ({ f, h: parseInt((f.size || '0x0').split('x')[1]) || 0, mp4: /mp4/.test(f.type) ? 1 : 0 }))
    .filter(x => x.h && x.h <= 1080).sort((p, q) => q.h - p.h || q.mp4 - p.mp4);
  const au = (j.adaptiveFormats || []).filter(f => /^audio\//.test(f.type) && f.url && (a.canPlayType(f.type) !== ''))
    .sort((p, q) => (q.original ? 1 : 0) - (p.original ? 1 : 0) || (/mp4/.test(q.type) ? 1 : 0) - (/mp4/.test(p.type) ? 1 : 0) || (+q.bitrate || 0) - (+p.bitrate || 0));
  const comb = (j.formatStreams || []).filter(f => f.url && can(f.type)).sort((p, q) => (parseInt(q.itag) === 22) - (parseInt(p.itag) === 22) || (parseInt((q.size || '0x0').split('x')[1]) || 0) - (parseInt((p.size || '0x0').split('x')[1]) || 0));
  if (ad.length && (ad[0].h >= 720 || !comb.length)) {
    const best = ad[0], aud = au[0] ? au[0].url : null;
    return { url: best.f.url, audio: aud, w: +best.f.size.split('x')[0], h: best.h, label: best.h + 'p video + audio', itag: best.f.itag };
  }
  if (comb.length) { const c = comb[0]; return { url: c.url, audio: null, h: parseInt((c.size || '0x0').split('x')[1]) || 0, label: (c.qualityLabel || 'combined') + ' (itag ' + c.itag + ')', itag: c.itag }; }
  throw new Error('no playable stream');
}
function bindAudioSync() {
  if (state.audioBound) return; state.audioBound = true;
  const v = $('#vid'), a = $('#aud');
  const on = (ev, fn) => v.addEventListener(ev, () => { if (a.src) fn(); });
  on('play', () => { a.currentTime = v.currentTime; a.play().catch(() => {}); });
  on('playing', () => { a.play().catch(() => {}); });
  on('pause', () => a.pause());
  on('waiting', () => a.pause());
  on('seeked', () => { a.currentTime = v.currentTime; });
  on('ratechange', () => { a.playbackRate = v.playbackRate; });
  on('timeupdate', () => { if (!v.paused && Math.abs(a.currentTime - v.currentTime) > 0.4) a.currentTime = v.currentTime; });
}
// Where the clean player can get a stream, in order: helper on this computer -> public Invidious -> YouTube iframe.
const HELPERS = ['http://localhost:8765', 'http://127.0.0.1:8765'];
let helperBase = null;
let helperKnown = false;          // helper answered /health at least once this session
async function probeHelper(allowPromptWait) {
  helperBase = null;
  // Chrome asks "access other apps on this device" the first time a public site talks to localhost, and the request
  // just hangs until the person answers. Wait for that answer only when asked to (the Load click); background checks are quick.
  let wait = helperKnown ? 1500 : 2500, st = 'unknown';
  try { st = (await navigator.permissions.query({ name: 'loopback-network' })).state; } catch (e) { /* older browser */ }
  if (st === 'denied') return null;
  if (st === 'prompt' && allowPromptWait) wait = 30000;
  for (const b of HELPERS) {
    try { const j = await fetchT(b + '/health', wait, true, { targetAddressSpace: 'loopback' }); if (j && j.ok) { helperBase = b; helperKnown = true; break; } } catch (e) { /* not running / blocked */ }
  }
  return helperBase;
}
// While the YouTube iframe is showing, keep checking for the helper in the background (quick probes). When it answers,
// switch to the clean player automatically, so nobody has to click "Try clean player again".
let helperWatch = 0;
function watchForHelper() {
  clearInterval(helperWatch);
  let n = 0;
  helperWatch = setInterval(async () => {
    if (++n > 40 || state.mode !== 'iframe' || !state.vid || state.local) { clearInterval(helperWatch); return; }
    const hb = await probeHelper(false);
    if (!hb || state.mode !== 'iframe' || !state.vid) return;
    clearInterval(helperWatch);
    const my = ++plToken, msg = $('#urlmsg');
    msg.textContent = 'Mac helper found. Getting video from your Mac…';
    const r = await helperRound(hb, state.vid, Math.floor(state.lastSeek || state.startSec || 0) || null, my, msg, null, false);
    if (r === 'retry' && my === plToken) msg.textContent = 'Clean player not available, using the YouTube player.';
  }, 3000);
}
function resetMedia() {
  const v = $('#vid'), a = $('#aud');
  try { v.pause(); a.pause(); } catch (e) {}
  v.removeAttribute('src'); a.removeAttribute('src'); v.load(); a.load();
  if (state.blobUrl) { URL.revokeObjectURL(state.blobUrl); state.blobUrl = null; }
}
function waitMeta(v, ms) {
  return new Promise((res, rej) => {
    const to = setTimeout(() => rej(new Error('timeout')), ms);
    v.addEventListener('loadedmetadata', () => { clearTimeout(to); res(); }, { once: true });
    v.addEventListener('error', () => { clearTimeout(to); rej(new Error('video error')); }, { once: true });
  });
}
async function startPlayer(id, start) {
  const my = ++plToken, msg = $('#urlmsg'), t0 = performance.now();
  const secs = () => ((performance.now() - t0) / 1000).toFixed(1);
  state.local = false;
  setMode('native');
  msg.className = 'msg'; msg.textContent = 'Loading player…';
  const v = $('#vid'), a = $('#aud');

  // 1) the helper on this computer. Once /health answers we commit to it (no Invidious timeout in between).
  const hb = await probeHelper(true);
  if (my !== plToken) return;
  if (hb) {
    msg.textContent = 'Getting video from your Mac…';
    const ok = await helperRound(hb, id, start, my, msg, secs, true);
    if (ok !== 'retry') return;
    // helper was up but failed twice: fall through to the other sources
  }
  if (my !== plToken) return;

  // 2) public Invidious (one short try each), 3) YouTube iframe
  let lastErr = null;
  for (const base of INSTANCES) {
    try {
      msg.textContent = 'Loading player…';
      const j = await fetchT(`${base}/api/v1/videos/${id}?local=true`, 8000, true);
      if (my !== plToken) return;
      await playStreams(j, 'Invidious', id, start, my, msg, secs);
      return;
    } catch (e) { lastErr = e; if (my !== plToken) return; }
  }
  if (my !== plToken) return;
  msg.textContent = 'Clean player not available, using the YouTube player.';
  state.source = 'YouTube player';
  switchToIframe('Clean player failed (' + ((lastErr && lastErr.message) || 'no source') + '). Using the YouTube player and tab capture instead. Tip: run the Mac helper, or use "Load video file".');
  watchForHelper();
}
// Ask the helper for the stream list and play it. Returns 'ok', 'stale' (a newer load started) or 'retry' (give up on helper).
async function helperRound(hb, id, start, my, msg, secs, allowRetry) {
  for (let attempt = 0; attempt < (allowRetry ? 2 : 1); attempt++) {
    try {
      const j = await fetchT(`${hb}/api/v1/videos/${id}?local=true`, 45000, true);
      if (my !== plToken) return 'stale';
      await playStreams(j, 'Mac helper', id, start, my, msg, secs);
      return 'ok';
    } catch (e) {
      if (my !== plToken) return 'stale';
      if (attempt === 0 && allowRetry) { msg.textContent = 'Getting video from your Mac… (retrying)'; continue; }
    }
  }
  return 'retry';
}
async function playStreams(j, label, id, start, my, msg, secs) {
  const v = $('#vid'), a = $('#aud');
  const st = pickStream(j); st.source = label; state.streamInfo = st;
  bindAudioSync();
  resetMedia();
  setMode('native');
  v.crossOrigin = 'anonymous'; a.crossOrigin = 'anonymous';
  // YouTube sometimes refuses the stream for a few seconds (403). The helper retries upstream; give the <video> a few tries too.
  const tries = label === 'Mac helper' ? 4 : 1;
  for (let n = 0; ; n++) {
    v.src = st.url + (n ? (st.url.includes('?') ? '&' : '?') + 'r=' + n : ''); if (st.audio) a.src = st.audio;
    try { await waitMeta(v, 25000); break; }
    catch (e) {
      if (n + 1 >= tries || my !== plToken) throw e;
      msg.textContent = `Getting video from your Mac… (stream not ready, retry ${n + 1})`;
      await new Promise(r => setTimeout(r, 1500));
    }
  }
  if (my !== plToken) return;
  if (start) v.currentTime = start;
  state.lastSeek = start || 0;
  state.source = label;
  msg.textContent = (start ? `Loaded. Starts at ${fmt(start)}. ` : 'Loaded. ') + `Player: ${label} (${v.videoWidth}×${v.videoHeight}${secs ? ', ' + secs() + 's' : ''}).`;
}
function hasVideo() { return !!(state.vid || state.local); }
async function loadFile(file) {
  const msg = $('#urlmsg'); msg.className = 'msg';
  if (!file || !/^video\//.test(file.type || '') && !/\.(mp4|m4v|mov|webm|mkv)$/i.test(file.name || '')) { msg.textContent = 'That does not look like a video file (try .mp4).'; msg.className = 'msg err'; return; }
  const my = ++plToken, v = $('#vid');
  resetMedia();
  state.local = true; state.demo = false; state.fileName = file.name;
  $('#videowrap').hidden = false;
  setMode('native');
  state.blobUrl = URL.createObjectURL(file);
  v.removeAttribute('crossorigin'); $('#aud').removeAttribute('src');
  v.src = state.blobUrl;
  msg.textContent = 'Loading file…';
  try {
    await waitMeta(v, 20000);
    if (my !== plToken) return;
    const t = state.startSec || 0; if (t && t < v.duration) v.currentTime = t;
    state.lastSeek = t; state.source = 'your video file';
    msg.textContent = `Loaded. Player: your video file (${v.videoWidth}×${v.videoHeight}). Paste the transcript below if you have one.`;
  } catch (e) {
    if (my !== plToken) return;
    msg.textContent = 'This browser cannot play that file. Try an H.264 .mp4.'; msg.className = 'msg err';
  }
  updateCredit();
}
/* ---------- built-in demo clip (no helper, works on any computer) ---------- */
const DEMO = { video: 'demo/clip.mp4', vtt: 'demo/clip.vtt', name: 'demo clip', title: 'Zohran Mamdani | This Past Weekend w/ Theo Von #687', id: 'nJ5V3pk6PEA', from: 398 };
async function loadDemo() {
  const msg = $('#urlmsg'), v = $('#vid'), tmsg = $('#trmsg'), ta = $('#transcript');
  msg.className = 'msg';
  const my = ++plToken, tmy = ++trToken;
  clearInterval(helperWatch);
  resetMedia();
  state.vid = null; state.local = true; state.demo = true; state.fileName = DEMO.name; state.startSec = 0; state.lastSeek = 0;
  $('#videowrap').hidden = false;
  setMode('native');
  v.removeAttribute('crossorigin'); $('#aud').removeAttribute('src');
  v.src = DEMO.video;
  msg.textContent = 'Loading demo…';
  tmsg.className = 'msg'; tmsg.textContent = 'Loading demo transcript…';
  updateCredit();
  const vp = waitMeta(v, 30000).then(() => {
    if (my !== plToken) return;
    state.source = 'demo clip';
    msg.textContent = `Loaded demo clip (${v.videoWidth}×${v.videoHeight}, ${fmt(v.duration)}). Pause on a moment, then hit Screenshot frame.`;
  }).catch(() => { if (my !== plToken) return; msg.textContent = 'Could not load the demo clip. Check your connection and try again.'; msg.className = 'msg err'; });
  const tp = fetchT(DEMO.vtt, 20000, false).then(vtt => {
    if (tmy !== trToken) return;
    const segs = vttToTranscript(vtt);
    ta.value = toText(segs); autoFilled = true;
    renderTranscriptView(); $('#tredit').open = false;
    tmsg.textContent = `Transcript loaded (${segs.length} lines)`;
  }).catch(() => { if (tmy !== trToken) return; tmsg.textContent = 'Could not load the demo transcript.'; tmsg.className = 'msg err'; });
  await Promise.all([vp, tp]);
}
function loadVideo() {
  const msg = $('#urlmsg');
  msg.className = 'msg';
  const p = parseYT($('#url').value);
  if (!p) { msg.textContent = 'That does not look like a YouTube link.'; msg.className = 'msg err'; return; }
  const typed = parseTime($('#start').value);
  if ($('#start').value.trim() && typed == null) { msg.textContent = 'Could not read that start time. Try 12:34 or 1:02:03.'; msg.className = 'msg err'; return; }
  state.vid = p.id; state.local = false; state.demo = false;
  state.startSec = typed != null ? typed : p.t;
  state.url = `https://youtu.be/${p.id}` + (state.startSec ? `?t=${state.startSec}` : '');
  $('#videowrap').hidden = false;
  startPlayer(p.id, state.startSec);
  updateCredit();
  autoTranscript(p.id);
}
function seek(sec) {
  if (!hasVideo()) { $('#urlmsg').textContent = 'Load a video in step 1 first.'; $('#urlmsg').className = 'msg err'; $('#s1').scrollIntoView({ behavior: 'smooth' }); return; }
  state.lastSeek = sec;
  if (state.mode === 'native' && $('#vid').readyState > 0) {
    const v = $('#vid'); v.currentTime = sec; v.play().catch(() => {});
  } else if (state.mode === 'native') { state.startSec = sec; const v = $('#vid'); v.addEventListener('loadedmetadata', () => { v.currentTime = sec; }, { once: true }); }
  else embed(sec, true);
  $('#videowrap').scrollIntoView({ behavior: 'smooth', block: 'center' });
}

/* ---------- step 2: transcript parsing ---------- */
const TS_RE = /^[\[(]?((?:\d{1,2}:)?\d{1,2}:\d{2})[\])]?\s*(.*)$/;
const NOISE = /^(transcript|search in video|in this video|chapters?|english.*|follow along using the transcript\.?|show transcript|sync to video time|\d+ (hours?|minutes?|seconds?)(,? ?(and )?\d+ (minutes?|seconds?))*)$/i;
function cleanText(t) {
  return t.replace(/\[[^\]]*\]/g, ' ').replace(/[♪♫]/g, ' ').replace(/^\s*>>\s*/, '').replace(/\s+>>\s+/g, ' ').replace(/\s+/g, ' ').trim();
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
function splitLong(text, t, out) {
  const words = text.split(/\s+/); let cur = [];
  for (const w of words) {
    cur.push(w);
    if (cur.join(' ').length >= 100) { out.push({ t, text: cur.join(' ') }); cur = []; }
  }
  if (cur.length) { if (out.length && cur.join(' ').length < 25 && out[out.length - 1].t === t) out[out.length - 1].text += ' ' + cur.join(' '); else out.push({ t, text: cur.join(' ') }); }
}
function buildChunks(segs) {
  const out = []; let cur = null;
  const flush = () => { if (cur && cur.text.trim()) { if (cur.text.length > 150) splitLong(cur.text, cur.t, out); else out.push(cur); } cur = null; };
  for (const s of segs) {
    if (s.t == null) {
      flush();
      const parts = s.text.match(/[^.!?]+[.!?]*["')\]]*\s*/g) || [s.text];
      for (let p of parts) { p = p.trim(); if (!p) continue; if (p.length > 150) splitLong(p, null, out); else out.push({ t: null, text: p }); }
      continue;
    }
    if (!cur) cur = { t: s.t, text: s.text }; else cur.text += ' ' + s.text;
    if (/[.!?]["')\]]*$/.test(cur.text) || cur.text.length >= 38) flush();
  }
  flush();
  return out;
}

/* ---------- step 2: scoring ---------- */
const PROFANE = /\b(fuck\w*|shit\w*|bullshit|goddamn\w*|damn\w*|ass(?:hole|es)?|bitch\w*|crap\w*|bastard\w*|piss\w*|dick\w*|motherfuck\w*|hell|wtf)\b/gi;
const STRONG = /\b(never|always|nothing|nobody|everybody|everything|hate|love|crazy|insane|stupid|idiot|worst|best|kill|die|dead|god|swear|honest|literally|actually|no idea|midget)\b/gi;
const STOP = new Set('i you he she it we they the a an and or but so to of in on at is are was were be been do does did dont don\'t not no that this just like yeah um uh oh know my your me what with for if'.split(' '));
function scoreChunk(c, startSec) {
  const text = c.text, words = text.toLowerCase().replace(/[^\w'\s]/g, '').split(/\s+/).filter(Boolean);
  const n = words.length; let score = 0; const why = [];
  if (n >= 4 && n <= 16) score += 2; else if (n <= 3) score -= 2; else if (n > 25) score -= 2;
  if (n >= 4 && n <= 10) { score += 1; why.push('short'); }
  const prof = (text.match(PROFANE) || []).length;
  if (prof) { score += Math.min(6, prof * 3); why.push('strong language'); }
  const strong = (text.match(STRONG) || []).length;
  if (strong) { score += Math.min(3, strong); why.push('strong words'); }
  // repetition: repeated trigram / bigram (not all filler) / content word x3
  let rep = 0;
  for (const k of [3, 2]) {
    const seen = new Map();
    for (let i = 0; i + k <= n; i++) {
      const g = words.slice(i, i + k);
      if (k === 2 && g.every(w => STOP.has(w))) continue;
      const key = g.join(' ');
      seen.set(key, (seen.get(key) || 0) + 1);
    }
    for (const v of seen.values()) if (v >= 2) rep = Math.max(rep, k === 3 ? 3 : 2);
    if (rep) break;
  }
  const cnt = {};
  words.forEach(w => { if (!STOP.has(w) && w.length > 2) cnt[w] = (cnt[w] || 0) + 1; });
  if (Object.values(cnt).some(v => v >= 3)) rep = Math.max(rep, 2);
  if (rep) { score += rep; why.push('repetition'); }
  if (/\?/.test(text)) { score += 2; why.push('question'); }
  else if (/^(what|why|how|who|where|do you|did you|are you|is it|can you|would you)\b/i.test(text)) { score += 1; why.push('question'); }
  if (/!/.test(text)) { score += 2; why.push('exclamation'); }
  if (startSec != null && c.t != null) {
    const d = Math.abs(c.t - startSec);
    if (d <= 30) { score += 4; why.push('at your timestamp'); }
    else if (d <= 90) { score += 2.5; why.push('near your timestamp'); }
    else if (d <= 240) { score += 1; why.push('near your timestamp'); }
  }
  return { score, why };
}
function findQuotes() {
  const raw = $('#transcript').value;
  const msg = $('#findmsg'); msg.className = 'msg';
  if (!raw.trim()) { msg.textContent = 'Paste a transcript first.'; msg.className = 'msg err'; return; }
  const chunks = buildChunks(parseTranscript(raw));
  state.chunks = chunks;
  const scored = chunks.map((c, i) => {
    const r = scoreChunk(c, state.startSec);
    return { ...c, i, score: r.score, why: r.why, prev: chunks[i - 1] ? chunks[i - 1].text : '', next: chunks[i + 1] ? chunks[i + 1].text : '' };
  }).filter(c => c.text.length >= 12 && c.text.length <= 160);
  scored.sort((a, b) => b.score - a.score);
  const picked = [];
  for (const c of scored) {
    if (picked.length >= 12) break;
    if (picked.some(p => p.i === c.i)) continue;
    if (c.score <= 0 && picked.length >= 8) break;
    picked.push(c);
  }
  state.cands = picked;
  renderCands();
  msg.textContent = picked.length ? `${picked.length} candidates. Click a timestamp to jump there.` : 'Nothing usable found. Type your own lines in step 3.';
}
function ellipsis(s, n) { return s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s; }
function renderCands() {
  const ol = $('#cands'); ol.textContent = '';
  state.cands.forEach(c => {
    const li = el('li');
    li.append(c.t != null ? el('button', { className: 'ts', type: 'button', textContent: fmt(c.t), title: 'Jump to this moment', onclick: () => seek(c.t) }) : el('span', { className: 'small', textContent: '--' }));
    li.append(el('span', { className: 'q', textContent: c.text }));
    const act = el('div', { className: 'act' });
    act.append(el('button', { className: 'use ghost', type: 'button', textContent: 'Use', onclick: () => useQuote(c) }));
    act.append(el('button', { className: 'more ghost', type: 'button', textContent: '+ line', title: 'Add the next line to this quote', onclick: () => { const nx = state.chunks[c.i + (c.ext || 0) + 1]; if (!nx) return; c.ext = (c.ext || 0) + 1; c.text += ' ' + nx.text; c.next = (state.chunks[c.i + c.ext + 1] || {}).text || ''; renderCands(); } }));
    li.append(act);
    li.append(el('span', { className: 'why', textContent: c.why.length ? c.why.join(' · ') : 'plain' }));
    const ctx = [c.prev && ellipsis(c.prev, 60), c.next && ellipsis(c.next, 60)].filter(Boolean);
    if (ctx.length) li.append(el('span', { className: 'ctx', textContent: (c.prev ? '… ' + ellipsis(c.prev, 60) : '') + '  [quote]  ' + (c.next ? ellipsis(c.next, 60) + ' …' : '') }));
    ol.append(li);
  });
}
function useQuote(c) {
  let i = state.slots.findIndex(s => !s.text.trim());
  if (i < 0) { i = state.useCursor % 3; state.useCursor++; }
  state.slots[i].text = c.text; state.slots[i].ts = c.t;
  syncSlots(); render(); updateCredit();
  $('#slots').scrollIntoView({ behavior: 'smooth', block: 'center' });
}

/* ---------- step 2c: readable transcript view (click a line to jump, → caption) ---------- */
let trViewTimer = 0, trNowIdx = -1;
function renderTranscriptView() {
  clearTimeout(trViewTimer);
  const view = $('#trview'), note = $('#trviewmsg');
  const segs = parseTranscript($('#transcript').value);
  state.trLines = segs; trNowIdx = -1;
  view.textContent = '';
  view.hidden = !segs.length; note.hidden = true;
  const frag = document.createDocumentFragment();
  segs.forEach((sg, i) => {
    const li = el('li'); li.dataset.i = i;
    const ts = el('button', { type: 'button', className: 'tts', textContent: sg.t != null ? fmt(sg.t) : '–', title: sg.t != null ? 'Jump to this moment' : 'No timestamp' });
    if (sg.t == null) ts.disabled = true;
    const tx = el('span', { className: 'ttxt', textContent: sg.text });
    const add = el('button', { type: 'button', className: 'tocap', textContent: '-> caption', title: 'Put this line in the next empty caption box' });
    add.onclick = e => { e.stopPropagation(); addLineToCaption(sg.text, sg.t); };
    li.onclick = () => { if (sg.t != null) jumpTo(sg.t); };
    li.append(ts, tx, add); frag.append(li);
  });
  view.append(frag);
}
function scheduleTranscriptView() { clearTimeout(trViewTimer); trViewTimer = setTimeout(renderTranscriptView, 250); }
function jumpTo(sec) {
  if (!hasVideo()) { $('#trmsg').textContent = 'Load a video in step 1 first.'; $('#trmsg').className = 'msg err'; return; }
  seek(sec);
}
function addLineToCaption(text, t) {
  let i = state.slots.findIndex(s => !s.text.trim());
  const note = $('#trviewmsg'); note.hidden = false;
  if (i < 0) { note.textContent = 'All 3 caption boxes are full. Clear one to add this line.'; return; }
  state.slots[i].text = text; state.slots[i].ts = t != null ? t : null;
  syncSlots(); render(); updateCredit();
  note.textContent = `Added to caption ${i + 1}.`;
}
function followTranscript() {
  const v = $('#vid');
  if (state.mode !== 'native' || !state.trLines || !state.trLines.length) return;
  const t = v.currentTime; let idx = -1;
  for (let i = 0; i < state.trLines.length; i++) { const lt = state.trLines[i].t; if (lt != null && lt <= t + 0.2) idx = i; else if (lt != null && lt > t) break; }
  if (idx === trNowIdx) return;
  const view = $('#trview');
  if (trNowIdx >= 0 && view.children[trNowIdx]) view.children[trNowIdx].classList.remove('now');
  trNowIdx = idx;
  const li = idx >= 0 ? view.children[idx] : null;
  if (!li) return;
  li.classList.add('now');
  // keep the current line in view inside the list (only if the list itself is on screen)
  const vr = view.getBoundingClientRect();
  if (vr.bottom > 0 && vr.top < window.innerHeight) {
    const top = li.getBoundingClientRect().top - vr.top + view.scrollTop;
    if (top < view.scrollTop || top + li.offsetHeight > view.scrollTop + view.clientHeight) view.scrollTop = top - view.clientHeight / 2;
  }
}

/* ---------- step 2b: auto transcript (public Invidious instances, CORS) ---------- */
// YouTube itself blocks browser fetches (CORS + PO token), so we ask public Invidious
// instances that send CORS headers. They come and go; the list is discovered at runtime too.
const INSTANCES = ['https://yt.chocolatemoo53.com'];
const PIPED = ['https://api.piped.private.coffee', 'https://pipedapi.kavin.rocks'];
let trToken = 0, autoFilled = false;

async function fetchT(url, ms, asJson, opts) {
  const c = new AbortController(), t = setTimeout(() => c.abort(), ms);
  try {
    const r = await fetch(url, Object.assign({ signal: c.signal }, opts || {}));
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return asJson ? await r.json() : await r.text();
  } finally { clearTimeout(t); }
}
function decodeEnt(t) { return t.replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'"); }
function vttTime(x) { const m = x.trim().match(/^(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})/); return m ? (+(m[1] || 0)) * 3600 + (+m[2]) * 60 + (+m[3]) + (+m[4].padEnd(3, '0')) / 1000 : null; }
// WebVTT (incl. YouTube's rolling auto-captions) -> "m:ss\ntext" lines
function vttToTranscript(vtt) {
  const blocks = vtt.replace(/\r/g, '').split(/\n\n+/);
  const out = []; let prevLast = '', lastEmit = '';
  for (const b of blocks) {
    const lines = b.split('\n'); const i = lines.findIndex(l => l.includes('-->'));
    if (i < 0) continue;
    const [a, z] = lines[i].split('-->'); const t0 = vttTime(a), t1 = vttTime(z.trim().split(/\s/)[0]);
    if (t0 == null) continue;
    let tx = lines.slice(i + 1).map(l => decodeEnt(l.replace(/<[^>]+>/g, '')).replace(/\[\s*_+\s*\]/g, '****').replace(/\s+/g, ' ').trim()).filter(Boolean);
    if (!tx.length) continue;
    if (t1 != null && t1 - t0 < 0.05) { prevLast = tx[tx.length - 1]; continue; } // rolling-caption flash frames
    let pick = tx;
    if (tx.length > 1 && tx[0] === prevLast) pick = [tx[tx.length - 1]]; // rolling: only the new line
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
  const j = await fetchT(`${base}/api/v1/captions/${id}`, base === helperBase ? 60000 : 12000, true);
  const tr = pickTrack(j.captions || []);
  if (!tr) throw new Error('no tracks');
  const vtt = await fetchT(tr.url.startsWith('http') ? tr.url : base + tr.url, 30000, false);
  return vttToTranscript(vtt);
}
async function viaPiped(base, id) {
  const j = await fetchT(`${base}/streams/${id}`, 10000, true);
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
function toText(segs) { return segs.map(x => `${fmt(x.t)}\n${x.text}`).join('\n'); }
async function autoTranscript(id) {
  const my = ++trToken, msg = $('#trmsg'), ta = $('#transcript');
  msg.className = 'msg';
  if (ta.value.trim() && !autoFilled) { msg.textContent = 'Keeping the transcript you pasted. Clear the box and hit Load to auto-load.'; return; }
  msg.textContent = 'Looking for transcript…';
  const disc = discoverInstances();
  const jobs = [];
  const hb = await probeHelper();
  if (my !== trToken) return;
  if (hb) jobs.push(['inv', hb]);
  for (const b of INSTANCES) jobs.push(['inv', b], ['inv', b]); // flaky instances: retry once
  let tried = 0, result = null, discDone = false;
  const run = async list => {
    for (const [kind, base] of list) {
      if (my !== trToken) return;
      tried++; msg.textContent = `Looking for transcript… (try ${tried})`;
      try { const segs = await (kind === 'inv' ? viaInvidious : viaPiped)(base, id); if (segs.length > 5) { result = segs; return; } } catch (e) { /* next */ }
    }
  };
  await run(jobs);
  if (!result && my === trToken) {
    const extra = (await disc).filter(u => !INSTANCES.includes(u));
    discDone = true;
    await run(extra.map(u => ['inv', u]));
    if (!result) await run(PIPED.map(u => ['pip', u]));
  }
  if (my !== trToken) return;
  if (!result) { msg.textContent = 'No transcript found automatically, paste it below.'; msg.className = 'msg err'; return; }
  ta.value = toText(result); autoFilled = true;
  renderTranscriptView(); $('#tredit').open = false;
  msg.textContent = `Transcript loaded (${result.length} lines)`;
  // findQuotes(); // Find me quotes: disabled for now
}
$('#transcript').addEventListener('input', () => { autoFilled = false; });

/* ---------- screenshot of the embedded video (tab capture) ---------- */
const canCapture = !!(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia) && !/Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
async function ensureStream() {
  if (state.stream && state.stream.getVideoTracks().some(t => t.readyState === 'live')) return state.stream;
  const s = await navigator.mediaDevices.getDisplayMedia({ video: { displaySurface: 'browser' }, audio: false, preferCurrentTab: true, selfBrowserSurface: 'include', surfaceSwitching: 'exclude', monitorTypeSurfaces: 'exclude' });
  state.stream = s;
  const v = document.createElement('video'); v.muted = true; v.playsInline = true; v.srcObject = s;
  v.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0'; document.body.append(v);
  await v.play();
  state.capVideo = v;
  s.getVideoTracks()[0].addEventListener('ended', () => { state.stream = null; if (state.capVideo) { state.capVideo.remove(); state.capVideo = null; } });
  return s;
}
function saveShot(blob, w, h) {
  const msg = $('#shotmsg');
  const t = state.mode === 'native' ? $('#vid').currentTime : (state.lastSeek || 0);
  const stamp = fmt(t).replace(/:/g, '-');
  const a = el('a', { href: URL.createObjectURL(blob), download: `frame-${stamp}-${Date.now() % 100000}.png` });
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  const i = state.slots.findIndex(sl => !sl.img);
  const img = new Image(); const url = URL.createObjectURL(blob);
  img.onload = () => { if (i >= 0) { state.slots[i].img = img; state.slots[i].name = 'frame.png'; syncSlots(); render(); } };
  img.src = url;
  msg.textContent = i >= 0 ? `Saved ${w}×${h} and added to image ${i + 1}.` : `Saved ${w}×${h}. All 3 image slots are full, so clear one to add it.`;
}
async function grabNative() {
  const msg = $('#shotmsg'), v = $('#vid');
  if (!v.videoWidth) { msg.textContent = 'Video is not ready yet.'; msg.className = 'msg err'; return; }
  if (v.seeking) await new Promise(r => v.addEventListener('seeked', r, { once: true }));
  if (!v.paused && v.requestVideoFrameCallback) await new Promise(r => { v.requestVideoFrameCallback(() => r()); setTimeout(r, 400); });
  const cv = document.createElement('canvas'); cv.width = v.videoWidth; cv.height = v.videoHeight;
  const ctx = cv.getContext('2d'); ctx.drawImage(v, 0, 0);
  let blob;
  try { blob = await new Promise((res, rej) => { try { cv.toBlob(b => (b ? res(b) : rej(new Error('empty'))), 'image/png'); } catch (e) { rej(e); } }); }
  catch (e) {
    if (e && e.name === 'SecurityError') { switchToIframe('The clean player was blocked by the browser (canvas tainted). Switched to the YouTube player. Use tab capture or upload.'); $('#shotmsg').className = 'msg err'; return; }
    throw e;
  }
  saveShot(blob, cv.width, cv.height);
}
async function screenshotFrame() {
  const msg = $('#shotmsg'); msg.className = 'msg';
  if (state.mode === 'native') { try { await grabNative(); } catch (e) { msg.textContent = e.message || 'Could not capture.'; msg.className = 'msg err'; } return; }
  if (!state.vid) { msg.textContent = 'Load a video first.'; msg.className = 'msg err'; return; }
  try {
    const s = await ensureStream();
    const surf = (s.getVideoTracks()[0].getSettings() || {}).displaySurface;
    if (surf && surf !== 'browser') { msg.textContent = 'Please share this browser tab, not a window or screen.'; msg.className = 'msg err'; s.getTracks().forEach(t => t.stop()); state.stream = null; return; }
    const fr = $('#player'); fr.scrollIntoView({ block: 'center' });
    await new Promise(r => setTimeout(r, 350)); // let scroll settle, then read the rect
    const v = state.capVideo;
    await new Promise(r => (v.requestVideoFrameCallback ? v.requestVideoFrameCallback(() => r()) : setTimeout(r, 150)));
    const rc = fr.getBoundingClientRect();
    const sx = v.videoWidth / window.innerWidth, sy = v.videoHeight / window.innerHeight;
    const x = Math.max(0, rc.left), y = Math.max(0, rc.top), w = Math.min(rc.right, window.innerWidth) - x, h = Math.min(rc.bottom, window.innerHeight) - y;
    if (w < 20 || h < 20) throw new Error('Video is off screen. Scroll it into view.');
    const cv = document.createElement('canvas'); cv.width = Math.round(w * sx); cv.height = Math.round(h * sy);
    cv.getContext('2d').drawImage(v, x * sx, y * sy, w * sx, h * sy, 0, 0, cv.width, cv.height);
    const blob = await new Promise(r => cv.toBlob(r, 'image/png'));
    saveShot(blob, cv.width, cv.height);
  } catch (e) {
    const denied = e && (e.name === 'NotAllowedError' || e.name === 'AbortError');
    msg.textContent = denied ? 'Screen capture was cancelled. Click again and choose "Allow".' : (e.message || 'Could not capture.'); msg.className = 'msg err';
  }
}

/* ---------- step 3: slots ---------- */
function buildSlots() {
  const wrap = $('#slots'); wrap.textContent = '';
  state.slots.forEach((s, i) => {
    const box = el('div', { className: 'slot' });
    box.dataset.i = i;
    const thumb = el('div', { className: 'thumb', textContent: 'image ' + (i + 1) + '\n(click or drop)' });
    thumb.style.whiteSpace = 'pre-line';
    const input = el('input', { type: 'file', accept: 'image/*', hidden: true });
    thumb.onclick = () => input.click();
    input.onchange = () => { if (input.files[0]) setImage(i, input.files[0]); input.value = ''; };
    const ta = el('textarea', { rows: 3, placeholder: 'caption ' + (i + 1) + ' (type or paste from the transcript)' });
    ta.oninput = () => { s.text = ta.value; if (!ta.value.trim()) s.ts = null; render(); updateCredit(); metaUpdate(); };
    const meta = el('div', { className: 'meta' });
    const clear = el('button', { type: 'button', className: 'ghost', textContent: 'clear', onclick: () => { s.text = ''; s.ts = null; s.img = null; s.name = ''; syncSlots(); render(); updateCredit(); } });
    box.append(el('h3', { textContent: 'Image ' + (i + 1) }), thumb, input, ta, meta);
    meta.append(el('span', { className: 'tsinfo' }), clear);
    box._thumb = thumb; box._ta = ta; box._ts = meta.firstChild;
    wrap.append(box);
  });
}
function metaUpdate() { $('#slots').childNodes.forEach((box, i) => { const s = state.slots[i]; box._ts.textContent = s.ts != null ? 'from ' + fmt(s.ts) : (s.text ? 'typed' : ''); }); }
function syncSlots() {
  $('#slots').childNodes.forEach((box, i) => {
    const s = state.slots[i];
    if (box._ta.value !== s.text) box._ta.value = s.text;
    if (s.img) { box._thumb.style.backgroundImage = `url("${s.img.src}")`; box._thumb.textContent = ''; }
    else { box._thumb.style.backgroundImage = ''; box._thumb.textContent = 'image ' + (i + 1) + '\n(click or drop)'; }
  });
  metaUpdate();
}
function setImage(i, file) {
  if (!file || !file.type.startsWith('image/')) return;
  const img = new Image();
  img.onload = () => { state.slots[i].img = img; state.slots[i].name = file.name; syncSlots(); render(); };
  img.src = URL.createObjectURL(file);
}
function addFiles(files, startAt) {
  files = [...files].filter(f => f.type.startsWith('image/'));
  let k = 0;
  const order = startAt != null ? [startAt, 0, 1, 2] : [0, 1, 2];
  const used = new Set();
  for (const f of files) {
    let target = order.find(i => !used.has(i) && (startAt != null && k === 0 ? true : !state.slots[i].img));
    if (target == null) target = order.find(i => !used.has(i));
    if (target == null) break;
    used.add(target); setImage(target, f); k++;
  }
}

/* ---------- step 4: style + drawing ---------- */
const FONTS = {
  inter: '"Inter","Helvetica Neue",Arial,sans-serif',
  arial: 'Arial,Helvetica,"Liberation Sans",sans-serif',
  condensed: '"Anton",Impact,"Arial Narrow",sans-serif',
  mono: '"Courier New",Courier,"Liberation Mono",monospace',
};
const DEFAULTS = { font: 'inter', case: 'sentence', size: 2.4, width: 50, pos: 84, color: '#ffffff', box: '#000000', op: 100, bold: true, italic: true, nobox: false, shrink: true, guide: false };
function readStyle() {
  return {
    font: $('#c-font').value, case: $('#c-case').value, size: +$('#c-size').value, width: +$('#c-width').value, pos: +$('#c-pos').value,
    color: $('#c-color').value, box: $('#c-box').value, op: +$('#c-op').value, bold: $('#c-bold').checked, italic: $('#c-italic').checked,
    nobox: $('#c-nobox').checked, shrink: $('#c-shrink').checked, guide: $('#c-guide').checked,
  };
}
function writeStyle(st) {
  $('#c-font').value = st.font; $('#c-case').value = st.case; $('#c-size').value = st.size; $('#c-width').value = st.width; $('#c-pos').value = st.pos;
  $('#c-color').value = st.color; $('#c-box').value = st.box; $('#c-op').value = st.op; $('#c-bold').checked = st.bold; $('#c-italic').checked = st.italic;
  $('#c-nobox').checked = st.nobox; $('#c-shrink').checked = st.shrink; $('#c-guide').checked = st.guide;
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
  if (n > 1) { // balance: narrowest width that keeps the same line count
    let lo = maxW * 0.35, hi = maxW;
    for (let k = 0; k < 14; k++) { const mid = (lo + hi) / 2; if (greedy(mid).length <= n) hi = mid; else lo = mid; }
    lines = greedy(hi);
  }
  return lines;
}
function hexToRgba(hex, a) { const n = parseInt(hex.slice(1), 16); return `rgba(${n >> 16 & 255},${n >> 8 & 255},${n & 255},${a})`; }
function drawCaption(ctx, W, H, rawText, st) {
  const text = applyCase(rawText, st.case);
  if (!text) return null;
  const fam = FONTS[st.font];
  const fontStr = px => `${st.italic ? 'italic ' : ''}${st.bold ? '700' : '400'} ${px}px ${fam}`;
  const maxBlock = W * st.width / 100;
  let size = W * st.size / 100, lines, padX, padY, gap;
  const layout = () => {
    ctx.font = fontStr(size);
    padX = size * 0.45; padY = size * 0.12; gap = size * 0.08;
    lines = wrapLines(ctx, text, Math.max(size, maxBlock - 2 * padX));
  };
  layout();
  if (st.shrink) { let guard = 0; while (lines.length > 3 && size > W * st.size / 100 * 0.55 && guard++ < 40) { size *= 0.95; layout(); } }
  const lh = size * 1.18, boxH = lh + 2 * padY;
  const widths = lines.map(l => ctx.measureText(l).width + 2 * padX);
  const blockH = lines.length * boxH + (lines.length - 1) * gap;
  const blockW = Math.max(...widths);
  let y0 = H * st.pos / 100 - blockH; y0 = Math.max(0, y0);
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
  return { x0: cx - blockW / 2, x1: cx + blockW / 2, y0, y1: y0 + blockH, lines: lines.length, size };
}
function cropCheck(r, W, H) {
  if (!r) return { ok: true, why: [] };
  const why = [];
  const side = Math.min(W, H), sx = (W - side) / 2, sy = (H - side) / 2, e = 1;
  if (r.x0 < sx - e || r.x1 > sx + side + e || r.y0 < sy - e || r.y1 > sy + side + e) why.push('square');
  let cw, ch;
  if (W / H > 16 / 9) { ch = H; cw = H * 16 / 9; } else { cw = W; ch = W * 9 / 16; }
  const cx0 = (W - cw) / 2, cy0 = (H - ch) / 2;
  if (r.x0 < cx0 - e || r.x1 > cx0 + cw + e || r.y0 < cy0 - e || r.y1 > cy0 + ch + e) why.push('16:9');
  if (r.y1 > H * 0.85 + e) why.push('bottom 15%');
  return { ok: !why.length, why };
}

/* ---------- step 5: render ---------- */
function buildOuts() {
  const wrap = $('#outs'); wrap.textContent = '';
  for (let i = 0; i < 3; i++) {
    const f = el('div', { className: 'out' }); f.hidden = true;
    const cv = el('div', { className: 'cv' });
    const g = mkGuide(); g.hidden = true;
    const bar = el('div', { className: 'bar' });
    const info = el('span');
    const dl = el('button', { type: 'button', textContent: 'Download', onclick: () => download(i) });
    bar.append(info, dl);
    f.append(cv, bar); f._cv = cv; f._g = g; f._info = info;
    wrap.append(f);
  }
}
let fontsReady = Promise.resolve(), rafId = 0;
function render() { cancelAnimationFrame(rafId); rafId = requestAnimationFrame(doRender); }
async function doRender() {
  const st = readStyle();
  $('#o-size').textContent = st.size.toFixed(1) + '% of width';
  $('#o-width').textContent = st.width + '%';
  $('#o-pos').textContent = 'bottom at ' + st.pos + '%' + (st.pos <= 85 ? '' : ' (not crop-safe)');
  $('#o-op').textContent = st.op + '%';
  $('#c-box').disabled = st.nobox; $('#c-op').disabled = st.nobox;
  try { await Promise.race([document.fonts.load(`${st.italic ? 'italic ' : ''}${st.bold ? '700' : '400'} 40px ${FONTS[st.font]}`), new Promise(r => setTimeout(r, 1500))]); } catch (e) {}
  const outs = $('#outs').childNodes; let n = 0, warnNoImg = 0;
  state.slots.forEach((s, i) => {
    const o = outs[i];
    if (!s.img) { o.hidden = true; state.canvases[i] = null; if (s.text.trim()) warnNoImg++; return; }
    n++;
    const W = s.img.naturalWidth, H = s.img.naturalHeight;
    let cv = state.canvases[i];
    if (!cv) cv = state.canvases[i] = document.createElement('canvas');
    cv.width = W; cv.height = H;
    const ctx = cv.getContext('2d');
    ctx.drawImage(s.img, 0, 0, W, H);
    const r = s.text.trim() ? drawCaption(ctx, W, H, s.text, st) : null;
    const chk = cropCheck(r, W, H);
    o.hidden = false;
    if (cv.parentNode !== o._cv) { o._cv.textContent = ''; o._cv.append(cv, o._g); }
    o._g.hidden = !st.guide;
    if (st.guide) placeGuide(o._g, W, H);
    o._info.textContent = '';
    o._info.append(`${i + 1}. ${W}×${H} `);
    if (r) o._info.append(el('span', { className: chk.ok ? 'ok' : 'bad', textContent: chk.ok ? 'crop-safe ✓' : 'cut by crop: ' + chk.why.join(', ') }));
    else o._info.append('no caption');
  });
  drawPreview(st);
  $('#dlall').disabled = n === 0;
  $('#outmsg').textContent = n ? (warnNoImg ? 'A caption has no image yet.' : 'Guide on = cyan square crop, yellow 16:9 crop, red bottom 15%.') : 'Add an image to see it here.';
}
function mkGuide() { const g = el('div', { className: 'guide' }); g.append(el('i', { className: 'sq' }), el('i', { className: 'w169' }), el('i', { className: 'bot' })); return g; }
function placeGuide(g, W, H) {
  const side = Math.min(W, H), sq = g.querySelector('.sq'), w = g.querySelector('.w169'), b = g.querySelector('.bot');
  Object.assign(sq.style, { left: ((W - side) / 2 / W * 100) + '%', top: ((H - side) / 2 / H * 100) + '%', width: (side / W * 100) + '%', height: (side / H * 100) + '%' });
  let cw, ch; if (W / H > 16 / 9) { ch = H; cw = H * 16 / 9; } else { cw = W; ch = W * 9 / 16; }
  Object.assign(w.style, { left: ((W - cw) / 2 / W * 100) + '%', top: ((H - ch) / 2 / H * 100) + '%', width: (cw / W * 100) + '%', height: (ch / H * 100) + '%' });
  Object.assign(b.style, { left: 0, width: '100%', top: '85%', height: '15%' });
}
function drawPreview(st) {
  const cv = $('#pv'), first = state.slots.find(x => x.img);
  const cap = (state.slots.find(x => x.text.trim()) || {}).text || 'This is how your caption will look';
  let W = 960, H = 540;
  if (first) { const sc = Math.min(1, 960 / first.img.naturalWidth); W = Math.round(first.img.naturalWidth * sc); H = Math.round(first.img.naturalHeight * sc); }
  cv.width = W; cv.height = H;
  const ctx = cv.getContext('2d');
  if (first) ctx.drawImage(first.img, 0, 0, W, H);
  else { const g = ctx.createLinearGradient(0, 0, W, H); g.addColorStop(0, '#d9d9d9'); g.addColorStop(1, '#7d7d7d'); ctx.fillStyle = g; ctx.fillRect(0, 0, W, H); }
  const r = drawCaption(ctx, W, H, cap, st), chk = cropCheck(r, W, H);
  const g = $('#pvg'); g.hidden = !st.guide; if (st.guide) placeGuide(g, W, H);
  $('#pvinfo').textContent = (first ? 'Preview: your first image. ' : 'Preview: sample frame. ') + (r ? (chk.ok ? 'Crop-safe ✓' : 'Cut by crop: ' + chk.why.join(', ')) : '');
}
function blobOf(i) { return new Promise(res => state.canvases[i].toBlob(res, 'image/png')); }
async function download(i) {
  if (!state.canvases[i]) return;
  const b = await blobOf(i), a = el('a', { href: URL.createObjectURL(b), download: `quote-${i + 1}.png` });
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
async function downloadAll() {
  for (let i = 0; i < 3; i++) if (state.canvases[i] && state.slots[i].img) { await download(i); await new Promise(r => setTimeout(r, 400)); }
}

/* ---------- footer ---------- */
function updateCredit() {
  const c = $('#credit'); c.textContent = '';
  if (state.demo) {
    const link = `https://www.youtube.com/watch?v=${DEMO.id}&t=${DEMO.from}s`;
    c.append('Source: demo clip from ', el('a', { href: link, target: '_blank', rel: 'noopener', textContent: DEMO.title }), ' (starts at ' + fmt(DEMO.from) + ', timestamps below are clip time)');
    return;
  }
  if (!state.vid) { c.textContent = state.local ? 'Source: ' + (state.fileName || 'local video file') : 'Source: none yet'; return; }
  const link = `https://www.youtube.com/watch?v=${state.vid}` + (state.startSec ? `&t=${state.startSec}s` : '');
  c.append('Source: ', el('a', { href: link, target: '_blank', rel: 'noopener', textContent: link }));
  if (state.startSec) c.append(' · start ' + fmt(state.startSec));
  const ts = state.slots.filter(s => s.ts != null && s.text.trim()).map(s => fmt(s.ts));
  if (ts.length) c.append(' · quotes at ' + ts.join(', '));
}

/* ---------- wire up ---------- */
function init() {
  const nm = $('#name').textContent; document.title = nm;
  buildSlots(); buildOuts(); writeStyle(DEFAULTS);
  $('#load').onclick = loadVideo;
  $('#demo').onclick = loadDemo;
  $('#vfile').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) loadFile(f); };
  const s1 = $('#s1');
  ['dragenter', 'dragover'].forEach(ev => s1.addEventListener(ev, e => { e.preventDefault(); s1.classList.add('over'); }));
  s1.addEventListener('dragleave', e => { if (!s1.contains(e.relatedTarget)) s1.classList.remove('over'); });
  s1.addEventListener('drop', e => { e.preventDefault(); s1.classList.remove('over'); const f = e.dataTransfer.files[0]; if (f) loadFile(f); });
  $('#vid').addEventListener('timeupdate', followTranscript);
  $('#vid').addEventListener('seeked', followTranscript);
  $('#transcript').addEventListener('input', scheduleTranscriptView);
  renderTranscriptView();
  $('#url').addEventListener('keydown', e => { if (e.key === 'Enter') loadVideo(); });
  $('#start').addEventListener('keydown', e => { if (e.key === 'Enter') loadVideo(); });
  // $('#find').onclick = findQuotes; // Find me quotes: disabled for now
  $('#files').onchange = e => { addFiles(e.target.files); e.target.value = ''; };
  document.querySelectorAll('.ctl').forEach(c => c.addEventListener('input', render));
  $('#safe').onclick = () => { $('#c-pos').value = DEFAULTS.pos; $('#c-width').value = DEFAULTS.width; render(); };
  $('#reset').onclick = () => { writeStyle(DEFAULTS); render(); };
  $('#dlall').onclick = downloadAll;
  const s3 = $('#s3');
  ['dragenter', 'dragover'].forEach(ev => s3.addEventListener(ev, e => { e.preventDefault(); const sl = e.target.closest && e.target.closest('.slot'); document.querySelectorAll('.slot').forEach(x => x.classList.toggle('over', x === sl)); }));
  s3.addEventListener('dragleave', e => { if (!s3.contains(e.relatedTarget)) document.querySelectorAll('.slot').forEach(x => x.classList.remove('over')); });
  s3.addEventListener('drop', e => {
    e.preventDefault(); document.querySelectorAll('.slot').forEach(x => x.classList.remove('over'));
    const sl = e.target.closest && e.target.closest('.slot');
    addFiles(e.dataTransfer.files, sl ? +sl.dataset.i : null);
  });
  window.addEventListener('dragover', e => e.preventDefault());
  window.addEventListener('drop', e => e.preventDefault());
  $('.pvbox .cv').append((() => { const g = mkGuide(); g.id = 'pvg'; g.hidden = true; return g; })());
  $('#hidectl').addEventListener('change', () => { if (state.vid) embed(state.lastSeek || 0, false); });
  $('#shot').onclick = screenshotFrame;
  $('#modeBtn').onclick = () => { if (!state.vid) return; if (state.mode === 'native') switchToIframe('YouTube player (your choice).'); else startPlayer(state.vid, Math.floor(state.lastSeek || state.startSec || 0) || null); };
  setMode('native');
  render(); updateCredit();
  window.__qm = { loadDemo, probeHelper, loadFile, pickStream, switchToIframe, vttToTranscript, toText, parseTranscript, buildChunks, parseYT, parseTime, applyCase, state };
}
init();
})();
