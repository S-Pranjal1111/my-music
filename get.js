'use strict';
/* Get Music: searches the Internet Archive's netlabel collection, limited to albums
   whose artists released them under a Creative Commons licence, and saves songs to a playlist. */
const IA = 'https://archive.org';
const GENRES = [['Popular', ''], ['Chill', 'chillout OR ambient OR downtempo'], ['Electronic', 'electronic'], ['Hip hop', '"hip hop" OR "hip-hop" OR hiphop'],
  ['Rock', 'rock'], ['Piano', 'piano'], ['Jazz', 'jazz'], ['Dance', 'house OR techno OR dance']];
const SITES = [
  ['Incompetech', 'Kevin MacLeod’s instrumental music', 'https://incompetech.com/music/royalty-free/music.html'],
  ['Scott Buckley', 'Cinematic and calm instrumentals', 'https://www.scottbuckley.com.au/library/'],
  ['Free Music Archive', 'Biggest choice. Needs a free account', 'https://freemusicarchive.org/music/charts/this-week'],
];
const get = { text: '', genre: 0, page: 0, albums: [], more: false, state: 'new', album: null, target: null, token: 0 };
const downloads = new Map();   // address -> percent
const one = v => Array.isArray(v) ? v.join(', ') : v || '';

async function getJson(u) {
  const c = new AbortController(), t = setTimeout(() => c.abort(), 25000);
  try {
    const r = await fetch(u, { signal: c.signal });
    if (!r.ok) throw new Error(r.status);
    return await r.json();
  } finally { clearTimeout(t); }
}
async function findAlbums(nextPage) {
  const mine = ++get.token;
  if (!nextPage) { get.albums = []; get.page = 0; }
  get.state = 'loading'; paintGet();
  const words = get.text.replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(w => w && !/^(and|or|not|to)$/i.test(w));
  let query = 'collection:netlabels AND mediatype:audio AND format:MP3 AND licenseurl:*creativecommons* AND NOT access-restricted-item:true';
  if (words.length) query += ` AND (${words.join(' AND ')})`;
  else if (GENRES[get.genre]?.[1]) query += ` AND subject:(${GENRES[get.genre][1]})`;
  const u = new URL(IA + '/advancedsearch.php');
  for (const [k, v] of [['q', query], ['fl[]', 'identifier'], ['fl[]', 'title'], ['fl[]', 'creator'], ['sort[]', 'downloads desc'], ['rows', 20], ['page', get.page + 1], ['output', 'json']]) u.searchParams.append(k, v);
  try {
    const r = (await getJson(u)).response;
    if (mine !== get.token) return;
    get.page++; get.albums.push(...r.docs); get.more = get.albums.length < r.numFound; get.state = 'done';
  } catch { if (mine !== get.token) return; get.state = 'error'; }
  paintGet();
}
async function openAlbum(a) {
  if (!get.album) get.scroll = scrollY;
  const mine = get.album = { id: a.identifier, title: one(a.title), artist: one(a.creator), tracks: null, error: false };
  render(true); scrollTo(0, 0);
  try {
    const m = await getJson(`${IA}/metadata/${encodeURIComponent(a.identifier)}`);
    const best = new Map();   // the same song often comes in several sizes: keep the best one
    for (const f of m.files || []) {
      if (!/\.mp3$/i.test(f.name) || f.private === 'true') continue;
      const key = f.name.replace(/(_64kb|_128kb|_vbr)?\.mp3$/i, '');
      if (!best.has(key) || +f.size > +best.get(key).size) best.set(key, f);
    }
    mine.tracks = [...best].sort((x, y) => byName.compare(x[0], y[0])).map(([key, f]) => ({
      name: one(f.title) || key.split('/').pop().replace(/_/g, ' '),
      artist: one(f.artist) || one(f.creator) || mine.artist,
      size: +f.size || 0, seconds: seconds(f.length), licence: one(m.metadata?.licenseurl),
      src: `${IA}/download/${encodeURIComponent(a.identifier)}/${f.name.split('/').map(encodeURIComponent).join('/')}`,
    }));
  } catch { mine.error = true; }
  if (get.album === mine) paintGet();
}
const seconds = l => l ? String(l).split(':').reduce((t, n) => t * 60 + (+n || 0), 0) : 0;
function paintGet() {
  if (tab !== 'get') return;
  const box = $('getBox');
  if (!box || get.album) return render(true);
  // Only the results change, so the keyboard, the styles row and the scroll position stay put.
  if (document.activeElement !== box) box.value = get.text;
  $('getResults').replaceChildren(...resultRows());
  document.querySelectorAll('.chips button').forEach((b, i) => b.setAttribute('aria-pressed', get.genre === i));
}

/* ---------- download into a playlist ---------- */
const savedIn = (p, src) => !!p && p.songIds.some(id => songs.get(id)?.src === src);
function paintDownload(b) {
  const src = b.dataset.src, pct = downloads.get(src), saved = savedIn(plById(get.target), src);
  b.textContent = pct !== undefined ? (pct < 0 ? 'Saving…' : pct + '%') : saved ? 'Saved' : 'Download';
  b.disabled = pct !== undefined || saved;
  b.classList.toggle('saved', saved && pct === undefined);
}
const paintDownloads = () => document.querySelectorAll('.dl').forEach(paintDownload);

async function download(t) {
  let p = plById(get.target);
  if (!p) { p = await newPlaylist(true); if (!p) return; get.target = p.id; paintGet(); }
  if (downloads.has(t.src) || savedIn(p, t.src)) return;
  const have = [...songs.values()].find(s => s.src === t.src);
  if (have) {   // already on the phone for another playlist
    p.songIds.push(have.id); enqueue(p, have.id); sortSongs(p); await savePlaylist(p); paintDownloads(); return toast(`Added to ${p.name}`);
  }
  downloads.set(t.src, 0); paintDownloads();
  try {
    const r = await fetch(t.src);
    if (!r.ok) throw new Error(r.status);
    const total = +r.headers.get('content-length') || t.size, parts = [], reader = r.body.getReader();
    for (let got = 0; ;) {
      const { done, value } = await reader.read();
      if (done) { if (total && got < total) throw new Error('cut off'); break; }
      parts.push(value); got += value.length;
      downloads.set(t.src, total ? Math.min(99, Math.floor(got / total * 100)) : 0); paintDownloads();
    }
    downloads.set(t.src, -1); paintDownloads();
    if (!plById(p.id)) return;
    const ok = await addFiles(p, [new File(parts, t.name.replace(/[/\\]/g, '-') + '.mp3', { type: 'audio/mpeg' })], { artist: t.artist, src: t.src, licence: t.licence, length: t.seconds });
    if (ok) toast(`Saved to ${p.name}`);
  } catch { toast(`“${t.name}” didn’t download. Check your internet and try again.`); }
  finally { downloads.delete(t.src); paintDownloads(); }
}

/* Runs `then` inside the tap itself: iPhone only opens Files from a direct tap. */
function addFromPhone() {
  if (!playlists.length) return newPlaylist();
  if (playlists.length === 1) return pickSongs(playlists[0]);
  ask((f, close) => f.append(el('h2', '', 'Add to which playlist?'), el('div', 'dlg-menu',
    ...playlists.map(p => button('btn', () => { close(null); pickSongs(p); }, p.name)), button('btn', () => close(null), 'Cancel'))));
}

/* ---------- screens ---------- */
function getView() {
  if (!plById(get.target)) get.target = playlists[0]?.id || null;
  return get.album ? albumView(get.album) : searchView();
}
function searchView() {
  if (get.state === 'new') setTimeout(findAlbums);
  const input = el('input');
  Object.assign(input, { id: 'getBox', type: 'search', value: get.text, placeholder: 'Artist, song or style', enterKeyHint: 'search', autocomplete: 'off' });
  input.setAttribute('aria-label', 'Search free music');
  input.oninput = () => { get.text = input.value; };
  const form = el('form', 'search', input, el('button', 'btn primary', 'Search'));
  form.onsubmit = e => { e.preventDefault(); input.blur(); get.genre = get.text.trim() ? -1 : 0; findAlbums(); };
  const chips = el('div', 'chips', ...GENRES.map(([name], i) => {
    const b = button('', () => { get.text = input.value = ''; get.genre = i; findAlbums(); }, name);
    b.setAttribute('aria-pressed', get.genre === i); return b;
  }));
  const out = [el('div', 'home-head', el('h1', '', 'Get Music')),
    el('p', 'lead', 'Free songs the artists allow you to download. No ads.'), form, chips];
  const results = el('div'); results.id = 'getResults'; results.append(...resultRows());
  out.push(results,
    el('h2', 'part', 'Already on your phone'), el('p', 'lead', 'Add songs from your Downloads.'),
    button('btn wide', addFromPhone, icon('plus'), 'Choose files'),
    el('h2', 'part', 'More free music sites'), el('p', 'lead', 'Download there, then tap Choose files here.'),
    ...SITES.map(([name, about, href]) => {
      const a = el('a', 'main', el('span', 'txt', el('span', 'name', name), el('span', 'sub', about)));
      a.href = href; a.target = '_blank'; a.rel = 'noopener';
      return el('div', 'row', a);
    }));
  return out;
}
function resultRows() {
  const out = [];
  for (const a of get.albums) out.push(el('div', 'row', button('main', () => openAlbum(a),
    el('span', 'txt', el('span', 'name', one(a.title) || a.identifier), el('span', 'sub', one(a.creator) || 'Unknown artist')))));
  if (get.state === 'loading' || get.state === 'new') out.push(el('p', 'empty', 'Looking for music…'));
  else if (get.state === 'error') out.push(el('div', 'empty', el('strong', '', 'Couldn’t reach the music library'),
    'Check your internet. Songs you’ve saved still play.', el('br'), button('btn', () => findAlbums(get.page > 0), 'Try again')));
  else if (!get.albums.length) out.push(el('div', 'empty', el('strong', '', 'Nothing found'), 'Try a style, like piano or rock. Chart hits aren’t in this library.'));
  else if (get.more) out.push(button('btn wide', () => findAlbums(true), 'Show more'));
  return out;
}
function albumView(a) {
  const out = [el('div', 'bar', iconButton('back', 'Back to search', () => { get.album = null; render(true); scrollTo(0, get.scroll || 0); })),
    el('div', 'pl-head', el('h1', '', a.title), el('span', 'sub', a.artist))];
  if (a.error) return [...out, el('div', 'empty', el('strong', '', 'Couldn’t open this album'), 'Check your internet and try again.', el('br'),
    button('btn', () => openAlbum({ identifier: a.id, title: a.title, creator: a.artist }), 'Try again'))];
  if (!a.tracks) return [...out, el('p', 'empty', 'Loading songs…')];
  if (!a.tracks.length) return [...out, el('p', 'empty', 'This album has no songs to download.')];
  const pick = el('select', 'field', ...playlists.map(p => new Option(p.name, p.id)), new Option('New playlist…', ''));
  pick.setAttribute('aria-label', 'Save to playlist'); pick.value = get.target || '';
  pick.onchange = async () => {
    if (!pick.value) { const p = await newPlaylist(true); if (p) get.target = p.id; } else get.target = pick.value;
    paintGet();
  };
  if (playlists.length) out.push(el('label', 'save', 'Save to', pick));
  for (const t of a.tracks) {
    const b = button('dl', () => download(t));
    b.dataset.src = t.src; paintDownload(b);
    const mb = t.size ? `${Math.max(1, Math.round(t.size / 1048576))} MB` : '';
    out.push(el('div', 'row song', el('div', 'main', el('span', 'txt', el('span', 'name', t.name),
      el('span', 'sub', [t.seconds ? fmt(t.seconds) : '', mb].filter(Boolean).join(' · ')))), b));
  }
  return out;
}
