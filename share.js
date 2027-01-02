'use strict';
/* Sharing: pick songs (or all of them) and hand the files to iPhone's share sheet,
   which offers LocalSend, AirDrop, WhatsApp, Gmail, Files and the rest. */
// iPhone copies everything being shared into memory first, and closes the app if that is too much.
// So a big selection goes in parts of about this size. LocalSend takes at most 999 files at once.
const PART_BYTES = 200 * 1048576, PART_SONGS = 500;
let pick = null;   // the screen for choosing songs: { listId (null: every song), ids }

const size = bytes => bytes >= 1e9 ? (bytes / 1e9).toFixed(1) + ' GB' : Math.max(1, Math.round(bytes / 1e6)) + ' MB';
const bytesOf = list => list.reduce((t, s) => t + (s.size || 0), 0);
function pickable() {
  const p = plById(pick.listId);
  const list = p ? p.songIds.map(id => songs.get(id)).filter(Boolean) : [...songs.values()];
  return list.sort((a, b) => byName.compare(a.name, b.name));
}
const shareButton = () => iconButton('share', 'Share songs', () => openPick(null));
function openPick(listId) { pick = { listId, ids: new Set() }; render(true); scrollTo(0, 0); }
function closePick() { pick = null; render(true); scrollTo(0, 0); }

function pickView() {
  const list = pickable(), chosen = () => list.filter(s => pick.ids.has(s.id));
  const title = el('span', 'name'), sub = el('span', 'sub');
  const all = button('btn', () => {
    const every = chosen().length === list.length;
    pick.ids = new Set(every ? [] : list.map(s => s.id)); paint();
  });
  const send = button('btn primary', async () => { if (await shareSongs(chosen()) && pick) closePick(); }, icon('share'), 'Share');
  const rows = list.map(s => {
    const b = button('main', () => { if (!pick.ids.delete(s.id)) pick.ids.add(s.id); paint(); },
      el('span', 'tick', icon('check')),
      el('span', 'txt', el('span', 'name', s.name), el('span', 'sub', [s.artist, size(s.size || 0)].filter(Boolean).join(' · '))));
    b.setAttribute('role', 'checkbox');
    return [s, b];
  });
  function paint() {
    const now = chosen();
    title.textContent = now.length ? `${count(now.length)} selected` : 'Select songs';
    sub.textContent = now.length ? size(bytesOf(now)) : plById(pick.listId)?.name || 'All your music';
    all.textContent = now.length === list.length && list.length ? 'Select none' : 'Select all';
    all.disabled = !list.length; send.disabled = !now.length;
    for (const [s, b] of rows) b.setAttribute('aria-checked', pick.ids.has(s.id));
  }
  paint();
  const head = el('div', 'find pick-head', el('div', 'pick-top', iconButton('back', 'Stop selecting', closePick), el('div', 'txt', title, sub)),
    el('div', 'actions', all, send));
  if (!list.length) return [head, el('div', 'empty', el('strong', '', 'No songs yet'), 'Add songs first, then you can share them.')];
  return [head, ...rows.map(([, b]) => el('div', 'row song', b))];
}

/* ---------- handing the files over ---------- */
const EXT = { 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/aac': 'aac', 'audio/wav': 'wav', 'audio/flac': 'flac' };
function fileName(s, used) {   // the name shown in the app, with the real file ending
  const ext = (s.file?.match(AUDIO_EXT) || [])[1]?.toLowerCase() || EXT[s.type] || 'mp3';
  const base = s.name.replace(/[/\\:*?"<>|\x00-\x1f]/g, '-').replace(/^[.\s]+/, '').slice(0, 120).trim() || 'Song';
  let name = `${base}.${ext}`;
  for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base} (${n}).${ext}`;
  used.add(name.toLowerCase());
  return name;
}
function inParts(list) {
  const parts = [];
  let bytes = 0;
  for (const s of list) {
    const last = parts[parts.length - 1];
    if (!last || bytes + s.size > PART_BYTES || last.length >= PART_SONGS) { parts.push([s]); bytes = s.size || 0; }
    else { last.push(s); bytes += s.size || 0; }
  }
  return parts;
}
function canShareFiles() {
  try { return !!navigator.share && !!navigator.canShare?.({ files: [new File(['x'], 'x.mp3', { type: 'audio/mpeg' })] }); } catch { return false; }
}
async function shareSongs(list) {   // true once everything has been handed over
  if (!list.length) return false;
  if (!canShareFiles()) { toast('This browser can’t share songs. On iPhone, update to the newest iOS.'); return false; }
  const parts = inParts(list), many = parts.length > 1, used = new Set();
  return await ask((f, close) => {
    const dlg = $('dlg');
    let at = 0, files = null, mine = 0, over = false;
    dlg.addEventListener('close', () => { over = true; files = null; }, { once: true });
    let viaFiles = false;
    const info = el('p'), choices = el('div', 'dlg-menu');
    const go = button('btn primary', send), skip = button('btn', () => step(at + 1));
    const cancel = button('btn', () => close(false), 'Cancel');
    /* LocalSend hides itself when songs come straight from a web app: it only accepts real files, and
       iPhone hands web songs over as plain data (localsend/localsend issue 2470). It does show up in
       the Files app, so the LocalSend way saves the songs there first. */
    function choose() {
      info.textContent = `${count(list.length)}, ${size(bytesOf(list))}. How do you want to send ${list.length === 1 ? 'it' : 'them'}?`;
      choices.replaceChildren(button('btn primary', () => begin(true), 'LocalSend'),
        button('btn', () => begin(false), 'AirDrop, WhatsApp, more'), cancel);
    }
    function begin(way) { viaFiles = way; choices.replaceChildren(go, skip, cancel); step(0); }
    function step(n) {
      if (n >= parts.length) return viaFiles ? finish() : close(true);
      at = n; files = null; prepare();
    }
    function finish() {   // the songs are in Files: LocalSend can take them all at once from there
      mine++; files = null;
      const open = el('a', 'btn primary', 'Open Files');
      open.href = 'shareddocuments://';
      info.textContent = 'Now open the Files app and go to the folder you saved to. Tap ⋯, Select, then pick the songs. Tap Share and choose LocalSend.';
      choices.replaceChildren(open, button('btn', () => close(true), 'Done'));
    }
    function paint(ready) {
      const part = parts[at], n = many ? ` part ${at + 1} of ${parts.length}` : '';
      const text = (viaFiles ? 'Save' : 'Share') + (n || (viaFiles ? ' songs' : ''));
      go.disabled = !ready; if (ready) go.textContent = text;
      info.textContent = (viaFiles ? 'LocalSend needs the songs in the Files app first. Tap the button, choose Save to Files and pick a folder.' : 'Tap Share, then pick where to send.')
        + (many ? ` Your iPhone can’t take them all in one go. This part: ${count(part.length)}, ${size(bytesOf(part))}. ${viaFiles ? 'Save every part to the same folder.' : 'Pick the same app each time.'}` : '');
      skip.hidden = !many; skip.textContent = at + 1 < parts.length ? 'Go to next part' : viaFiles ? 'Go on' : 'Done';
    }
    async function prepare() {
      const job = ++mine, part = parts[at], got = [];
      const gone = () => over || !dlg.open || job !== mine;
      paint(false);
      for (const [i, s] of part.entries()) {
        go.textContent = `Getting ready… ${i + 1} of ${part.length}`;
        try {
          const d = await tx(['data'], 'readonly', t => t.objectStore('data').get(s.id));
          if (gone()) return;
          if (d) got.push(new File([d.buf], fileName(s, used), { type: s.type || 'audio/mpeg' }));
        } catch { if (gone()) return; }
      }
      if (got.length < part.length) toast(`${count(part.length - got.length)} couldn’t be opened and won’t be sent.`);
      if (!got.length) { go.textContent = 'Nothing to share'; return; }
      files = got; paint(true);
    }
    async function send() {
      if (!files || over || !dlg.open) return;
      const job = mine;
      go.disabled = true; go.textContent = 'Opening…';
      // iPhone sometimes never reports back, so the button must not stay stuck.
      const timer = setTimeout(() => { if (!over && job === mine && files) paint(true); }, 6000);
      try {
        await navigator.share({ files });   // files only: a title would be sent as an extra text
        if (!over && job === mine) step(at + 1);
      } catch (e) {
        if (over || job !== mine) return;
        paint(true);
        if (e.name === 'AbortError') return;   // closed the share sheet
        toast(e.name === 'InvalidStateError' ? 'iPhone is still busy with the last share. Close My Music fully and open it again.' : 'iPhone couldn’t share these. Try fewer songs.');
      } finally { clearTimeout(timer); }
    }
    f.append(el('h2', '', `Share ${list.length === 1 ? `“${list[0].name}”` : count(list.length)}`), info, choices);
    choose();
  }) === true;
}
