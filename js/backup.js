// Backup: export everything on the phone (quiz progress, review history,
// observations, verified marks, settings, your photos) as one .zip, and
// restore it from such a file. Format:
//   backup.json            records from every store, plus a photo index
//   photos/<id>.jpg        your full-size photos
//   thumbs/<id>.jpg        their thumbnails
import { openDB, getAll, setMeta, getMeta } from './db.js';
import { esc, toast, APP_VERSION } from './ui.js';
import { resetOwnPhotos } from './observe.js';

const RECORD_STORES = ['cards', 'reviews', 'observations', 'verify', 'meta'];
const FORMAT = 'ubc-forest-explorer-backup';
let zipPromise;

function loadJSZip() {
  if (window.JSZip) return Promise.resolve(window.JSZip);
  if (!zipPromise) {
    zipPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'vendor/jszip/jszip.min.js';
      s.onload = () => resolve(window.JSZip);
      s.onerror = () => { zipPromise = null; reject(new Error('the zip library didn’t load')); };
      document.head.appendChild(s);
    });
  }
  return zipPromise;
}

export async function buildBackup() {
  const JSZip = await loadJSZip();
  const zip = new JSZip();
  const stores = {};
  for (const name of RECORD_STORES) stores[name] = await getAll(name);
  const photos = await getAll('photos');
  const index = [];
  for (const p of photos) {
    const entry = { id: p.id, type: p.type || 'image/jpeg', createdAt: p.createdAt, file: `photos/${p.id}.jpg` };
    zip.file(entry.file, p.blob);
    if (p.thumb) { entry.thumb = `thumbs/${p.id}.jpg`; zip.file(entry.thumb, p.thumb); }
    index.push(entry);
  }
  const now = new Date();
  zip.file('backup.json', JSON.stringify({ format: FORMAT, formatVersion: 1, appVersion: APP_VERSION, exportedAt: now.toISOString(), stores, photos: index }, null, 1));
  const blob = await zip.generateAsync({ type: 'blob', compression: 'STORE' }); // photos are already compressed
  const stamp = now.toISOString().slice(0, 10);
  return { blob, name: `ubc-forest-backup-${stamp}.zip`, counts: summarize(stores, index) };
}

function summarize(stores, photos) {
  return {
    cards: stores.cards?.length || 0, reviews: stores.reviews?.length || 0,
    observations: stores.observations?.length || 0, verified: stores.verify?.length || 0, photos: photos?.length || 0,
  };
}

async function shareOrDownload(blob, name) {
  const file = new File([blob], name, { type: 'application/zip' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: name }); return 'shared'; } catch (e) {
      if (e.name === 'AbortError') return 'cancelled';
    }
  }
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
  return 'downloaded';
}

export async function readBackup(file) {
  const JSZip = await loadJSZip();
  let zip;
  try { zip = await JSZip.loadAsync(file); } catch (e) { throw new Error('That file isn’t a zip backup from this app.'); }
  const meta = zip.file('backup.json');
  if (!meta) throw new Error('No backup.json inside: that zip isn’t a backup from this app.');
  const data = JSON.parse(await meta.async('string'));
  if (data.format !== FORMAT) throw new Error('That zip isn’t a backup from this app.');
  return { zip, data, counts: summarize(data.stores, data.photos) };
}

export async function restoreBackup({ zip, data }) {
  // read every photo first, so a damaged zip fails before anything is replaced
  const photos = [];
  for (const p of data.photos || []) {
    const f = zip.file(p.file);
    if (!f) throw new Error(`Photo ${p.file} is missing from the zip.`);
    const blob = new Blob([await f.async('arraybuffer')], { type: p.type || 'image/jpeg' });
    const t = p.thumb && zip.file(p.thumb);
    const thumb = t ? new Blob([await t.async('arraybuffer')], { type: 'image/jpeg' }) : null;
    photos.push({ id: p.id, blob, thumb, type: p.type || 'image/jpeg', createdAt: p.createdAt });
  }
  const db = await openDB();
  const names = [...RECORD_STORES, 'photos'];
  await new Promise((resolve, reject) => {
    const t = db.transaction(names, 'readwrite');
    for (const n of names) t.objectStore(n).clear();
    for (const n of RECORD_STORES) for (const rec of data.stores[n] || []) t.objectStore(n).put(rec);
    for (const p of photos) t.objectStore('photos').put(p);
    t.oncomplete = resolve; t.onerror = () => reject(t.error); t.onabort = () => reject(t.error);
  });
  resetOwnPhotos();
}

const countText = (c) => `${c.observations} observations, ${c.photos} photos, ${c.cards} quiz cards, ${c.reviews} reviews, ${c.verified} verified items`;

// ---------- the Backup block on the Progress screen ----------
export async function backupBlock() {
  const last = await getMeta('lastBackup', null);
  const when = last ? new Date(last).toLocaleDateString('en-CA', { weekday: 'short', month: 'short', day: 'numeric' }) : null;
  const stale = !last || Date.now() - new Date(last).getTime() > 7 * 86400000;
  return `<section class="block backup" id="backup">
    <h2>Backup</h2>
    <p class="${stale ? 'warn-text' : 'muted'}">${when ? `Last backup: ${esc(when)}.` : 'No backup yet.'} Your progress, observations and photos live only on this phone.</p>
    <button type="button" class="cta" data-act="export">Export backup</button>
    <p class="small">Saves one .zip file. In the share sheet, choose <b>Save to Files</b> (iCloud Drive) or AirDrop it to your Mac.</p>
    <label class="cta secondary" for="restore-file">Restore from a backup…</label>
    <input id="restore-file" type="file" accept=".zip,application/zip" hidden>
    <div class="restore-confirm" hidden></div>
  </section>`;
}

export function bindBackup(root) {
  const block = root.querySelector('.backup');
  if (!block) return;
  const confirmBox = block.querySelector('.restore-confirm');
  let pending = null;

  block.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    if (b.dataset.act === 'export') {
      b.disabled = true; b.textContent = 'Preparing…';
      try {
        const { blob, name, counts } = await buildBackup();
        const how = await shareOrDownload(blob, name);
        if (how !== 'cancelled') {
          await setMeta('lastBackup', new Date().toISOString());
          block.querySelector('p').textContent = `Last backup: today (${countText(counts)}, ${(blob.size / 1e6).toFixed(1)} MB).`;
          block.querySelector('p').className = 'muted';
          toast('Backup ready');
        }
      } catch (err) { console.error(err); toast(`Export failed: ${err.message}`); }
      b.disabled = false; b.textContent = 'Export backup';
    }
    if (b.dataset.act === 'cancel-restore') { pending = null; confirmBox.hidden = true; block.querySelector('#restore-file').value = ''; }
    if (b.dataset.act === 'do-restore' && pending) {
      b.disabled = true; b.textContent = 'Restoring…';
      try {
        await restoreBackup(pending);
        toast('Backup restored');
        setTimeout(() => { location.hash = '#/today'; location.reload(); }, 600);
      } catch (err) { console.error(err); toast(`Restore failed, nothing was changed: ${err.message}`); b.disabled = false; b.textContent = 'Replace everything'; }
    }
  });

  block.querySelector('#restore-file').addEventListener('change', async (e) => {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    try {
      pending = await readBackup(f);
      const d = new Date(pending.data.exportedAt).toLocaleString('en-CA', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
      confirmBox.innerHTML = `<p><b>Backup from ${esc(d)}</b>: ${esc(countText(pending.counts))}.</p>
        <p class="warn-text">Restoring replaces everything currently on this phone with this backup.</p>
        <div class="confirm-row"><button type="button" class="cta danger" data-act="do-restore">Replace everything</button>
        <button type="button" class="linkish" data-act="cancel-restore">Cancel</button></div>`;
      confirmBox.hidden = false;
    } catch (err) { toast(err.message); e.target.value = ''; }
  });
}
