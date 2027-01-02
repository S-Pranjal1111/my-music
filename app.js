'use strict';
const $ = id => document.getElementById(id);
const audio = $('audio');

/* ---------- storage: everything lives on the phone ---------- */
let dbReady = null;
const openDb = () => new Promise((ok, no) => {
  const r = indexedDB.open('my-music', 1);
  r.onupgradeneeded = () => {
    r.result.createObjectStore('playlists', { keyPath: 'id' });
    r.result.createObjectStore('songs', { keyPath: 'id' });   // name, size, duration
    r.result.createObjectStore('data', { keyPath: 'id' });    // the audio itself
  };
  r.onsuccess = () => { r.result.onclose = () => { dbReady = null; }; ok(r.result); };
  r.onerror = () => no(r.error);
});
async function tx(...job) {
  try { return await runTx(...job); }
  catch (e) {   // iPhone can drop the storage connection while the app is in the background: connect again once
    if (/quota/i.test(e?.name + e?.message)) throw e;
    dbReady = null;
    return runTx(...job);
  }
}
async function runTx(stores, mode, fn) {
  const db = await (dbReady ||= openDb());
  return new Promise((ok, no) => {
    const t = db.transaction(stores, mode);
    const req = fn(t);
    t.oncomplete = () => ok(req && req.result);
    t.onerror = t.onabort = () => no(t.error || new Error('Storage failed'));
  });
}
const getAll = s => tx([s], 'readonly', t => t.objectStore(s).getAll());
const savePlaylist = p => tx(['playlists'], 'readwrite', t => { t.objectStore('playlists').put(p); });
const saveSong = s => tx(['songs'], 'readwrite', t => { t.objectStore('songs').put(s); });

let playlists = [], songs = new Map(), openId = null;
const plById = id => playlists.find(p => p.id === id);
const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base', ignorePunctuation: true });
function sortSongs(p) {   // A to Z, and keep an unshuffled queue in the same order
  p.songIds.sort((a, b) => byName.compare(songs.get(a)?.name || '', songs.get(b)?.name || ''));
  if (q.listId !== p.id || shuffle) return;
  const id = currentId();
  q.order = [...p.songIds]; q.pos = q.order.indexOf(id);
  prepareNext();
}
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

/* ---------- small helpers ---------- */
const fmt = s => {
  if (!isFinite(s) || s < 0) return '0:00';
  s = Math.floor(s);
  const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
};
const count = n => `${n} ${n === 1 ? 'song' : 'songs'}`;
const COLORS = ['#ff9f6e', '#7fd1ae', '#8fb8ff', '#ffd166', '#e59be0', '#9bd65c', '#6fd3e3', '#ff8fa3'];
const colorOf = p => COLORS[[...p.id].reduce((a, c) => a + c.charCodeAt(0), 0) % COLORS.length];
function el(tag, cls, ...kids) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  e.append(...kids);
  return e;
}
function button(cls, onclick, ...kids) {
  const b = el('button', cls, ...kids);
  b.type = 'button'; b.onclick = onclick;
  return b;
}
function icon(name) {
  const t = document.createElement('template');
  t.innerHTML = `<svg aria-hidden="true"><use href="#i-${name}"/></svg>`;
  return t.content.firstChild;
}
function iconButton(name, label, onclick, cls = '') {
  const b = button('icon ' + cls, onclick, icon(name));
  b.setAttribute('aria-label', label);
  return b;
}
function paintCover(e, p) {
  e.style.setProperty('--c', colorOf(p));
  e.textContent = [...p.name.trim()][0]?.toUpperCase() || '♪';
}
let toastTimer;
function toast(msg, stay) {
  $('toast').textContent = msg; $('toast').hidden = false;
  clearTimeout(toastTimer);
  if (!stay) toastTimer = setTimeout(() => { $('toast').hidden = true; }, 3500);
}

/* ---------- dialogs ---------- */
function ask(build) {
  return new Promise(done => {
    const d = $('dlg'), f = $('dlgForm');
    let result = null;
    const close = v => { result = v; d.close(); };
    f.replaceChildren(); f.onsubmit = e => e.preventDefault();
    build(f, close);
    d.onclick = e => { if (e.target === d) d.close(); };
    d.onclose = () => done(result);
    d.showModal();
  });
}
const askName = (title, value, okText) => ask((f, close) => {
  const i = el('input');
  i.value = value; i.maxLength = 200; i.setAttribute('aria-label', 'Name'); i.placeholder = 'Name'; i.autocomplete = 'off';
  const ok = el('button', 'btn primary', okText);
  f.onsubmit = e => { e.preventDefault(); if (i.value.trim()) close(i.value.trim()); };
  f.append(el('h2', '', title), i, el('div', 'dlg-actions', button('btn', () => close(null), 'Cancel'), ok));
  setTimeout(() => i.focus());
});
const confirmBox = (title, text, okText) => ask((f, close) => {
  f.append(el('h2', '', title), el('p', '', text),
    el('div', 'dlg-actions', button('btn', () => close(false), 'Cancel'), button('btn danger', () => close(true), okText)));
});
const menu = (title, items) => ask((f, close) => {
  f.append(el('h2', '', title), el('div', 'dlg-menu',
    ...items.map(([key, label, danger]) => button('btn' + (danger ? ' danger' : ''), () => close(key), label)),
    button('btn', () => close(null), 'Cancel')));
});

/* ---------- screens ---------- */
let tab = 'lists', drawn = null, find = null;   // find: the text being searched, or null when search is closed
function render(force) {
  for (const b of document.querySelectorAll('[data-tab]')) b.dataset.tab === tab ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current');
  if (tab === 'get') {   // don't redraw under someone typing just because a song changed
    if (force || drawn !== 'get') $('view').replaceChildren(...getView());
    drawn = 'get'; return;
  }
  if (pick) {
    if (force || drawn !== 'pick') $('view').replaceChildren(...pickView());
    drawn = 'pick'; return;
  }
  if (find !== null) {   // keep the box, and the keyboard, while results change
    if (force || drawn !== 'find') $('view').replaceChildren(...findView()); else paintFound();
    drawn = 'find'; return;
  }
  drawn = 'lists';
  const p = plById(openId);
  $('view').replaceChildren(...(p ? playlistView(p) : homeView()));
}
for (const b of document.querySelectorAll('[data-tab]')) b.onclick = () => {
  if (tab === b.dataset.tab) { if (tab === 'get') get.album = null; else openId = find = pick = null; }
  tab = b.dataset.tab; render(true); scrollTo(0, 0);
};
function go(id) { tab = 'lists'; openId = id; find = pick = null; render(); scrollTo(0, 0); }

/* ---------- search the songs on the phone ---------- */
const plain = s => (s || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const searchButton = () => iconButton('search', 'Search your music', openFind);
function openFind() { find = ''; render(true); scrollTo(0, 0); $('findBox').focus(); }
function findView() {
  const input = el('input');
  Object.assign(input, { id: 'findBox', type: 'search', value: find, placeholder: 'Song, artist or playlist', enterKeyHint: 'search', autocomplete: 'off', spellcheck: false });
  input.setAttribute('aria-label', 'Search your music');
  input.oninput = () => { find = input.value; paintFound(); };
  const form = el('form', 'search find', iconButton('back', 'Close search', () => { find = null; render(); scrollTo(0, 0); }), input);
  form.onsubmit = e => { e.preventDefault(); input.blur(); };
  const results = el('div'); results.id = 'found'; results.append(...foundRows());
  return [form, results];
}
function paintFound() { $('found').replaceChildren(...foundRows()); }
function foundRows() {
  const words = plain(find).split(/\s+/).filter(Boolean);
  const hit = text => words.every(w => plain(text).includes(w));
  const out = [], seen = new Set(), found = [];
  if (words.length) for (const p of playlists) if (hit(p.name)) {
    const c = el('div', 'cover'); paintCover(c, p);
    out.push(el('div', 'row', button('main', () => go(p.id), c,
      el('span', 'txt', el('span', 'name', p.name), el('span', 'sub', `Playlist · ${count(p.songIds.length)}`)))));
  }
  // A song in several playlists is listed once: from the playlist playing now, else the one open, else the first.
  const rank = p => p.id === q.listId ? 0 : p.id === openId ? 1 : 2;
  for (const p of [...playlists].sort((a, b) => rank(a) - rank(b))) for (const id of p.songIds) {
    const s = songs.get(id);
    if (!s || seen.has(id) || !hit(`${s.name} ${s.artist || ''}`)) continue;
    seen.add(id); found.push([p, s]);
  }
  found.sort((a, b) => byName.compare(a[1].name, b[1].name));
  for (const [p, s] of found) {
    const row = el('div', 'row song', button('main', () => playList(p, p.songIds.indexOf(s.id)),
      el('span', 'txt', el('span', 'name', s.name), el('span', 'sub', [s.artist, p.name].filter(Boolean).join(' · ')))),
      iconButton('more', `Options for ${s.name}`, () => songMenu(p, s)));
    if (q.listId === p.id && currentId() === s.id) row.classList.add('playing');
    out.push(row);
  }
  if (!out.length) out.push(el('div', 'empty', el('strong', '', words.length ? 'Not on your phone' : 'No songs yet'),
    words.length ? 'Check the spelling, or look for it in Get Music.' : 'Add songs to a playlist and they’ll show up here.'));
  if (words.length) out.push(button('btn wide', () => {
    get.text = find.trim(); get.genre = -1; get.album = null; tab = 'get'; findAlbums(); scrollTo(0, 0);
  }, icon('get'), 'Search Get Music'));
  return out;
}

function homeView() {
  const head = el('div', 'home-head', el('h1', '', 'My Music'),
    el('div', 'head-btns', searchButton(), ...(songs.size ? [shareButton()] : []), iconButton('plus', 'New playlist', newPlaylist, 'add')));
  if (!playlists.length) return [head, el('div', 'empty',
    el('strong', '', 'Make your first playlist'), 'Then pick the songs you want in it from your downloads.', el('br'),
    button('btn primary', newPlaylist, 'New playlist'))];
  return [head, ...playlists.map(p => {
    const c = el('div', 'cover'); paintCover(c, p);
    return el('div', 'row', button('main', () => go(p.id), c,
      el('span', 'txt', el('span', 'name', p.name), el('span', 'sub', count(p.songIds.length)))));
  })];
}

function playlistView(p) {
  const list = p.songIds.map(id => songs.get(id)).filter(Boolean);
  const total = list.reduce((a, s) => a + (s.duration || 0), 0);
  const out = [
    el('div', 'bar', iconButton('back', 'All playlists', () => go(null)),
      el('div', 'head-btns', searchButton(), iconButton('more', 'Playlist options', () => playlistMenu(p)))),
    el('div', 'home-head pl-head',
      el('div', 'txt', el('h1', '', p.name), el('span', 'sub', count(list.length) + (total ? ` · ${fmt(total)}` : ''))),
      iconButton('plus', 'Add songs', () => pickSongs(p), 'add')),
  ];
  if (!list.length) return [...out, el('div', 'empty', el('strong', '', 'No songs yet'),
    'Tap Add songs, open Downloads, then select only the songs you want here.', el('br'),
    button('btn primary', () => pickSongs(p), 'Add songs'))];
  out.push(el('div', 'actions',
    button('btn primary', () => { setShuffle(false); playList(p, 0); }, icon('play'), 'Play A to Z'),
    button('btn', () => { setShuffle(true); playList(p, Math.floor(Math.random() * list.length)); }, icon('shuffle'), 'Random')));
  for (const s of list) {
    const row = el('div', 'row song', button('main', () => playList(p, p.songIds.indexOf(s.id)),
      el('span', 'txt', el('span', 'name', s.name), el('span', 'sub', [s.artist, s.duration ? fmt(s.duration) : ''].filter(Boolean).join(' · ')))),
      iconButton('more', `Options for ${s.name}`, () => songMenu(p, s)));
    if (q.listId === p.id && currentId() === s.id) row.classList.add('playing');
    out.push(row);
  }
  return out;
}

async function newPlaylist(stay) {
  const name = await askName('New playlist', '', 'Create');
  if (!name) return;
  const p = { id: uid(), name, songIds: [], created: Date.now() };
  try { await savePlaylist(p); } catch { return toast('Couldn’t save the playlist. Your phone may be out of space.'); }
  playlists.push(p);
  if (stay === true) return p;
  go(p.id);
}
async function playlistMenu(p) {
  const a = await menu(p.name, [...(p.songIds.length ? [['share', 'Share songs']] : []), ['rename', 'Rename playlist'], ['delete', 'Delete playlist', true]]);
  if (a === 'share') openPick(p.id);
  else if (a === 'rename') {
    const n = await askName('Rename playlist', p.name, 'Save');
    if (n) { p.name = n; await savePlaylist(p); render(); paintPlayer(); }
  } else if (a === 'delete' && await confirmBox(`Delete “${p.name}”?`, 'Its songs leave this app. The files in your Downloads stay.', 'Delete')) {
    if (q.listId === p.id) stop();
    const ids = p.songIds;
    playlists = playlists.filter(x => x !== p);
    await tx(['playlists'], 'readwrite', t => { t.objectStore('playlists').delete(p.id); });
    await dropUnused(ids);
    go(null);
  }
}
async function songMenu(p, s) {
  const a = await menu(s.name, [['share', 'Share song'], ['rename', 'Rename song'], ['remove', 'Remove from playlist', true]]);
  if (a === 'share') shareSongs([s]);
  else if (a === 'rename') {
    const n = await askName('Rename song', s.name, 'Save');
    if (n) { s.name = n; await saveSong(s); playlists.forEach(sortSongs); render(); paintPlayer(); }
  } else if (a === 'remove') {
    p.songIds = p.songIds.filter(id => id !== s.id);
    await savePlaylist(p);
    if (q.listId === p.id) dequeue(s.id);
    await dropUnused([s.id]);
    render(); toast('Removed from playlist');
  }
}
async function dropUnused(ids) {
  const gone = ids.filter(id => !playlists.some(p => p.songIds.includes(id)));
  if (!gone.length) return;
  gone.forEach(id => songs.delete(id));
  await tx(['songs', 'data'], 'readwrite', t => gone.forEach(id => { t.objectStore('songs').delete(id); t.objectStore('data').delete(id); }));
}

/* ---------- adding songs ---------- */
let pickFor = null;
function pickSongs(p) { pickFor = p.id; $('picker').value = ''; $('picker').click(); }
$('picker').onchange = () => addFiles(plById(pickFor), [...$('picker').files]);

const AUDIO_EXT = /\.(mp3|m4a|aac|wav|flac|aiff?|caf|m4b)$/i;
const TYPES = { mp3: 'audio/mpeg', m4a: 'audio/mp4', m4b: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav', flac: 'audio/flac' };

function readDuration(blob) {
  return new Promise(done => {
    const a = new Audio(), url = URL.createObjectURL(blob);
    const end = d => { clearTimeout(t); a.onloadedmetadata = a.onerror = null; a.removeAttribute('src'); URL.revokeObjectURL(url); done(d); };
    const t = setTimeout(() => end(0), 4000);   // unknown: filled in on first play
    a.preload = 'metadata';
    a.onloadedmetadata = () => end(isFinite(a.duration) ? a.duration : 0);
    a.onerror = () => end(-1);
    a.src = url; a.load();
  });
}
async function addFiles(p, files, extra) {   // extra: artist and source of a song from Get Music
  if (!p || !files.length) return;
  navigator.storage?.persist?.().catch(() => {});
  let added = 0, dup = 0, bad = 0, full = false;
  for (const [i, f] of files.entries()) {
    toast(`Adding ${i + 1} of ${files.length}…`, true);
    if (!AUDIO_EXT.test(f.name) && !f.type.startsWith('audio/')) { bad++; continue; }
    const same = [...songs.values()].find(s => s.file === f.name && s.size === f.size);
    if (same && p.songIds.includes(same.id)) { dup++; continue; }
    try {
      let song = same;
      if (!song) {
        const ext = (f.name.match(/\.(\w+)$/) || [])[1]?.toLowerCase();
        const type = TYPES[ext] || f.type || 'audio/mpeg';
        const buf = await f.arrayBuffer();
        const duration = await readDuration(new Blob([buf], { type }));
        if (duration < 0) { bad++; continue; }
        song = { id: uid(), file: f.name, name: f.name.replace(AUDIO_EXT, '').replace(/_/g, ' ').trim() || f.name, size: f.size, type, ...extra, duration: duration || extra?.length || 0 };
        await tx(['songs', 'data'], 'readwrite', t => { t.objectStore('songs').put(song); t.objectStore('data').put({ id: song.id, buf }); });
        songs.set(song.id, song);
      }
      p.songIds.push(song.id);
      enqueue(p, song.id);
      sortSongs(p);
      await savePlaylist(p);
      added++;
      if (tab === 'lists' && openId === p.id) render();
    } catch (e) {
      if (/quota/i.test(e?.name + e?.message)) { full = true; break; }
      bad++;
    }
  }
  const parts = [added ? `Added ${count(added)}` : 'No songs added'];
  if (dup) parts.push(`${dup} already here`);
  if (bad) parts.push(`${bad} couldn’t be opened as audio`);
  if (full) parts.push('your phone is out of space');
  toast(parts.join(', '));
  return added + dup;
}

/* ---------- player ---------- */
const q = { listId: null, order: [], pos: -1 };
let shuffle = localStorage.shuffle === '1', repeat = localStorage.repeat || 'off';
let loadedId = null, url = null, ahead = null, token = 0, unlocked = false, seeking = false, lastTime = 0;
// Tells iOS this is a music app, so it keeps playing in the background.
try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch {}
const currentId = () => q.order[q.pos];

/* Calls, alarms, Siri and other apps pause the music without asking. wantPlay remembers that the
   listener still wants it, and cutOff when something else stopped it. The music then carries on if:
   - it was short, like a video opened by mistake (SHORT), or
   - it was a call or the like: iPhone itself says the music may resume, or this app was on
     screen when it began, which rules out a video opened in another app.
   After a longer video it stays paused. So does a pause the listener made, or headphones coming out. */
const SHORT = 5000;
let wantPlay = false, cutOff = 0, cutEnd = 0, likeCall = false, pausedAt = 0, hiddenAt = 0, ourPlay = false, retries = [];
const session = navigator.audioSession;
function play() {
  wantPlay = true;
  if (audio.paused) ourPlay = true;
  return audio.play().catch(e => {
    if (!wantPlay || e.name !== 'NotAllowedError') return;   // other errors reach audio.onerror
    if (!document.hidden) { if (!cutOff) toast('Tap play to start'); }
    else if (!cutOff) { cutBegan(); likeCall = true; }   // not allowed in the background: try again in the app
  });
}
function pause() { wantPlay = false; carriedOn(); audio.pause(); }
function carriedOn() { cutOff = cutEnd = 0; likeCall = false; retries.forEach(clearTimeout); retries = []; }
function cutBegan() {
  if (cutOff) return;
  cutOff = Date.now(); cutEnd = 0;
  likeCall = !document.hidden || cutOff - hiddenAt < 500;   // a call can cover the app as it starts
}
const mayCarryOn = () => !!cutOff && (likeCall || (cutEnd || Date.now()) - cutOff <= SHORT);
function carryOn() {
  if (!wantPlay || !audio.paused || !mayCarryOn()) return;
  if (loadedId) play(); else start(resumeAt);
}
function carryOnSoon() {   // iPhone may need a moment before it hands the sound back
  retries.forEach(clearTimeout);
  retries = [0, 250, 700, 1500, 3000, 5000].map(ms => setTimeout(carryOn, ms));
}
session?.addEventListener?.('statechange', () => {
  if (session.state === 'interrupted') {
    if (wantPlay && loadedId && (!audio.paused || Date.now() - pausedAt < 2000)) cutBegan();
    cutEnd = 0;
  } else if (cutOff) { cutEnd ||= Date.now(); if (mayCarryOn()) carryOnSoon(); }
});
function pausedBySystem() {
  if (!wantPlay || !loadedId || !audio.paused || audio.ended) return;
  pausedAt = Date.now();
  if (!session || session.state === 'interrupted') cutBegan();
}
function playBegan() {   // iPhone starts the song itself when it says the music may resume, as after a call
  const byPhone = !ourPlay;
  ourPlay = false;
  if (!byPhone || !loadedId) return;
  wantPlay = true;
  if (cutOff) { likeCall = true; cutEnd ||= Date.now(); carryOnSoon(); }   // in case its own try fails
}
function onReturn() {   // back in the app
  if (document.hidden) { hiddenAt = Date.now(); return savePlace(); }
  if (mayCarryOn() && Date.now() - (cutEnd || Date.now()) < 30 * 60000) carryOnSoon();
  // Sometimes iPhone says a song is playing when it is stuck: load it again at the same place.
  const id = loadedId, t = audio.currentTime;
  if (id && wantPlay && !audio.paused) setTimeout(() => {
    if (loadedId === id && wantPlay && !audio.paused && !audio.seeking && !document.hidden && audio.currentTime === t) start(t);
  }, 2500);
}
document.addEventListener('visibilitychange', onReturn);
addEventListener('pageshow', onReturn);
addEventListener('pagehide', savePlace);

/* ---------- remember the place, for when iPhone closes the app ---------- */
let resumeAt = 0, startAt = 0, savedAt = 0;
const position = () => loadedId ? startAt || audio.currentTime : resumeAt;
function savePlace() {
  savedAt = Date.now();
  try {
    if (currentId()) localStorage.place = JSON.stringify({ listId: q.listId, order: q.order, pos: q.pos, time: position() });
    else localStorage.removeItem('place');
  } catch {}
}
function restorePlace() {
  try {
    const s = JSON.parse(localStorage.place || 'null'), p = plById(s?.listId), id = s?.order[s.pos];
    if (!p || !p.songIds.includes(id)) return;
    q.listId = p.id;
    if (shuffle) { q.order = s.order.filter(x => p.songIds.includes(x)); q.pos = q.order.indexOf(id); } else setOrder(p, id);
    resumeAt = +s.time || 0;
    paintPlayer();
  } catch {}
}

const SILENCE = (() => {   // unlocks audio inside the tap, while the song is read from storage
  const n = 800, v = new DataView(new ArrayBuffer(44 + n));
  const s = (o, t) => [...t].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  s(0, 'RIFF'); v.setUint32(4, 36 + n, true); s(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, 8000, true); v.setUint32(28, 8000, true); v.setUint16(32, 1, true); v.setUint16(34, 8, true); s(36, 'data'); v.setUint32(40, n, true);
  for (let i = 0; i < n; i++) v.setUint8(44 + i, 128);
  return URL.createObjectURL(new Blob([v], { type: 'audio/wav' }));
})();

async function songUrl(id) {
  const d = await tx(['data'], 'readonly', t => t.objectStore('data').get(id));
  if (!d) throw new Error('missing');
  return URL.createObjectURL(new Blob([d.buf], { type: songs.get(id)?.type || 'audio/mpeg' }));
}
function shuffled(a) {
  a = [...a];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
function setOrder(p, id) {
  q.order = shuffle ? [id, ...shuffled(p.songIds.filter(x => x !== id))] : [...p.songIds];
  q.pos = q.order.indexOf(id);
}
function playList(p, index) {
  const id = p.songIds[index];
  q.listId = p.id; setOrder(p, id);
  start();
}
async function start(at = 0) {   // at: seconds into the song
  const id = currentId(), mine = ++token;
  if (!id) return stop();
  wantPlay = true; resumeAt = at;
  if (!unlocked) { unlocked = true; audio.src = SILENCE; audio.play().catch(() => {}); }
  loadedId = null; startAt = 0;
  // The next song is normally ready already, so it can start instantly with the screen locked.
  if (ahead?.id === id) { setSource(id, ahead.url, at); ahead = null; }
  else {
    audio.pause();
    paintPlayer(); render();
    try {
      const u = await songUrl(id);
      if (mine !== token) return URL.revokeObjectURL(u);
      setSource(id, u, at);
    } catch (e) {
      if (mine !== token) return;
      if (e.message === 'missing') return skipBad();
      wantPlay = false; paintState();
      return toast('Your songs couldn’t be opened. Close the app fully and open it again.');
    }
  }
  if (wantPlay) play();   // unless paused while it was loading
  paintPlayer(); render(); savePlace();
  prepareNext();
}
let bad = 0, reloaded = null;   // songs that failed in a row, and the one already tried twice
function skipBad() {
  const name = songs.get(currentId())?.name, n = nextPos();
  loadedId = null; resumeAt = 0; bad++;
  if (n < 0 || n === q.pos || bad >= q.order.length) { bad = 0; wantPlay = false; audio.pause(); paintState(); return toast(`“${name}” couldn’t be played. Remove it and add it again.`); }
  toast(`Skipped “${name}”. It couldn’t be played.`);
  q.pos = n; start();
}
function songFailed() {
  if (!loadedId) return;
  const t = position();
  if (!wantPlay) { loadedId = null; resumeAt = t; return paintState(); }   // loads fresh on the next play
  if (reloaded === loadedId) return skipBad();
  reloaded = loadedId; start(t);
}
function setSource(id, u, at) {
  const old = url;
  audio.pause();
  url = u; loadedId = id; lastTime = 0; startAt = at; audio.src = u;
  if (old) URL.revokeObjectURL(old);
}
function nextPos() {
  if (q.pos + 1 < q.order.length) return q.pos + 1;
  return repeat !== 'off' && q.order.length ? 0 : -1;
}
async function prepareNext() {
  // Random + loop: on the last song, mix a fresh order for the next round.
  if (shuffle && repeat !== 'off' && q.order.length > 1 && q.pos === q.order.length - 1) {
    const id = currentId();
    q.order = [id, ...shuffled(q.order.filter(x => x !== id))]; q.pos = 0;
  }
  setLoop();
  const id = q.order[nextPos()];
  if (ahead?.id === id) return;
  if (ahead) { URL.revokeObjectURL(ahead.url); ahead = null; }
  if (!id || id === loadedId) return;
  const mine = token;
  try {
    const u = await songUrl(id);
    if (mine !== token || ahead || q.order[nextPos()] !== id) return URL.revokeObjectURL(u);
    ahead = { id, url: u };
  } catch {}
}
/* When a song reaches its real end, iOS closes the app's sound and won't let a Home Screen app
   open it again in the background, so the next song would stay silent. So while another song is
   due, the current one is set to loop: it never ends, it jumps back to 0:00, and that jump is
   the signal to swap in the next song. */
function setLoop() { audio.loop = !!loadedId && (repeat === 'one' || nextPos() >= 0); }
function seekTo(t) {
  t = Math.max(0, t); startAt = 0;
  if (!loadedId) { resumeAt = t; return paintTime(); }
  const d = audio.duration;
  if (audio.loop && isFinite(d)) t = Math.min(t, Math.max(0, d - 0.3));
  lastTime = t; audio.currentTime = t;   // lastTime first, so our own jumps never look like a loop
}
function watchForLoop() {
  const from = lastTime, to = audio.currentTime;
  lastTime = to;
  if (!loadedId || !audio.loop || audio.paused || to > 5 || from - to < Math.min(1, audio.duration / 2 || 1)) return;
  if (repeat !== 'one' && q.order[nextPos()] !== loadedId) next();
}
function next() {
  const n = nextPos();
  if (n < 0) { pause(); seekTo(0); return; }
  if (q.order[n] === loadedId) { seekTo(0); play(); return; }
  q.pos = n; start();
}
function prev() {
  if (position() > 3 || q.pos <= 0) { seekTo(0); return; }
  q.pos--; start();
}
function toggle() {
  if (!loadedId) return start(resumeAt);
  if (audio.paused) play(); else pause();
}
function stop() {
  token++; pause(); resumeAt = startAt = 0; audio.removeAttribute('src'); audio.load();
  if (url) URL.revokeObjectURL(url);
  if (ahead) URL.revokeObjectURL(ahead.url);
  url = ahead = loadedId = null; q.listId = null; q.order = []; q.pos = -1;
  if ('mediaSession' in navigator) { navigator.mediaSession.metadata = null; navigator.mediaSession.playbackState = 'none'; }
  closeNow(); paintPlayer(); render(); savePlace();
}
function enqueue(p, id) {   // A to Z order is handled by sortSongs
  if (q.listId === p.id && shuffle && !q.order.includes(id)) { q.order.push(id); prepareNext(); }
}
function dequeue(id) {
  const i = q.order.indexOf(id);
  if (i < 0) return;
  const was = i === q.pos, playing = !audio.paused;
  q.order.splice(i, 1);
  if (i < q.pos) q.pos--;
  if (!was) return prepareNext();
  if (q.pos >= q.order.length && repeat !== 'off') q.pos = 0;
  if (q.pos >= q.order.length || !playing) return stop();
  start();
}
function setShuffle(on) {
  shuffle = on; localStorage.shuffle = on ? '1' : '0';
  const p = plById(q.listId), id = currentId();
  if (p && id) { setOrder(p, id); prepareNext(); }
  paintModes();
}
function setRepeat(mode) { repeat = mode; localStorage.repeat = mode; paintModes(); prepareNext(); }
function paintModes() {
  for (const b of document.querySelectorAll('[data-order]')) b.setAttribute('aria-pressed', (b.dataset.order === 'random') === shuffle);
  for (const b of document.querySelectorAll('[data-loop]')) b.setAttribute('aria-pressed', b.dataset.loop === repeat);
}
function paintPlayer() {
  const s = songs.get(currentId()), p = plById(q.listId);
  $('mini').hidden = !s;
  if (!s || !p) return;
  $('miniTitle').textContent = $('nowTitle').textContent = s.name;
  $('miniList').textContent = $('nowList').textContent = p.name;
  paintCover($('art'), p);
  if ('mediaSession' in navigator) navigator.mediaSession.metadata = new MediaMetadata({
    title: s.name, artist: s.artist || p.name, artwork: [{ src: new URL('icon-512.png', location).href, sizes: '512x512', type: 'image/png' }] });
  paintTime(); paintState();
}
function paintState() {
  const on = !audio.paused && !!loadedId;
  for (const b of [$('play'), $('miniPlay')]) {
    b.querySelector('use').setAttribute('href', on ? '#i-pause' : '#i-play');
    b.setAttribute('aria-label', on ? 'Pause' : 'Play');
  }
  if ('mediaSession' in navigator && loadedId) navigator.mediaSession.playbackState = on ? 'playing' : 'paused';
}
function paintTime() {
  const d = (loadedId && isFinite(audio.duration) && audio.duration) || songs.get(currentId())?.duration || 0;
  const t = seeking ? $('seek').value / 1000 * d : position();
  const f = d ? Math.min(1, t / d) : 0;
  if (!seeking) $('seek').value = f * 1000;
  $('seek').style.setProperty('--p', f * 100 + '%');
  $('seek').setAttribute('aria-valuetext', `${fmt(t)} of ${fmt(d)}`);
  $('miniBar').style.transform = `scaleX(${f})`;
  $('tCur').textContent = fmt(t); $('tDur').textContent = fmt(d);
}
function lockScreenTime() {
  if (!loadedId || !isFinite(audio.duration) || !audio.duration) return;
  try { navigator.mediaSession.setPositionState({ duration: audio.duration, position: Math.min(audio.currentTime, audio.duration), playbackRate: 1 }); } catch {}
}
function closeNow() { $('now').classList.remove('open'); $('now').inert = true; }

audio.onplay = () => { playBegan(); paintState(); lockScreenTime(); };
audio.onpause = () => { pausedBySystem(); paintState(); lockScreenTime(); if (loadedId) savePlace(); };
audio.onplaying = () => { if (loadedId && !audio.paused) carriedOn(); };
audio.onseeking = watchForLoop;
audio.ontimeupdate = () => { watchForLoop(); paintTime();
  if (loadedId && audio.currentTime > 1 && !startAt) bad = 0, reloaded = null;
  if (loadedId && Date.now() - savedAt > 4000) savePlace();
};
audio.onseeked = () => { paintTime(); lockScreenTime(); };
audio.onloadedmetadata = () => {
  if (loadedId && startAt) seekTo(startAt);
  const s = songs.get(loadedId);
  if (s && !s.duration && isFinite(audio.duration)) { s.duration = audio.duration; saveSong(s).catch(() => {}); render(); }
  paintTime(); lockScreenTime();
};
audio.onended = () => {
  if (!loadedId) return;   // the silent unlock clip
  if (repeat === 'one') { seekTo(0); play(); } else next();
};
audio.onerror = songFailed;

$('seek').oninput = () => { seeking = true; paintTime(); };
function seekDone() {   // a drag back to where it began sends no "change", so lifting the finger counts too
  if (!seeking) return;
  seeking = false;
  const d = loadedId ? audio.duration : songs.get(currentId())?.duration;
  if (d && isFinite(d)) seekTo($('seek').value / 1000 * d); else paintTime();
}
for (const e of ['change', 'pointerup', 'pointercancel', 'touchend']) $('seek').addEventListener(e, seekDone);
$('play').onclick = $('miniPlay').onclick = toggle;
$('next').onclick = $('miniNext').onclick = next;
$('prev').onclick = prev;
$('miniOpen').onclick = () => { $('now').inert = false; $('now').classList.add('open'); };
$('nowClose').onclick = closeNow;
$('nowShare').onclick = () => { const s = songs.get(currentId()); if (s) shareSongs([s]); };
for (const b of document.querySelectorAll('[data-order]')) b.onclick = () => setShuffle(b.dataset.order === 'random');
for (const b of document.querySelectorAll('[data-loop]')) b.onclick = () => setRepeat(b.dataset.loop);
if ('mediaSession' in navigator) {
  const on = (a, f) => { try { navigator.mediaSession.setActionHandler(a, f); } catch {} };
  const controls = () => {
    on('play', () => { if (audio.paused) toggle(); }); on('pause', pause);
    on('nexttrack', next); on('previoustrack', prev);
    on('seekbackward', null); on('seekforward', null);
    on('seekto', e => seekTo(e.seekTime));
  };
  controls();
  audio.addEventListener('playing', controls);   // iPhone can forget the next and previous buttons between songs
}

/* ---------- start ---------- */
(async () => {
  try {
    const [p, s] = await Promise.all([getAll('playlists'), getAll('songs')]);
    playlists = p.sort((a, b) => a.created - b.created);
    songs = new Map(s.map(x => [x.id, x]));
    playlists.forEach(sortSongs);
  } catch { toast('Storage is blocked. Turn off Private Browsing and open the app again.', true); }
  restorePlace(); paintModes(); render();
})();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
