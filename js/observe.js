// Add observation: camera photo, species, which part, GPS and a short note.
// Everything is stored on the phone (IndexedDB): the photo file in "photos",
// the record in "observations".
import { getAll, get, put, del } from './db.js';
import { esc, toast } from './ui.js';

const PARTS = [['leaf', 'Leaf'], ['bark', 'Bark'], ['form', 'Whole tree'], ['flower', 'Flower'], ['fruit', 'Fruit / cone']];
const MAX_SIDE = 1600;   // saved photo size (long side, px)
const THUMB_SIDE = 360;

// ---------- your photos, shared with the quiz and species pages ----------
let ownCache = null;
export async function ownPhotos() {
  if (ownCache) return ownCache;
  const [obs, files] = await Promise.all([getAll('observations'), getAll('photos')]);
  const byId = new Map(files.map((f) => [f.id, f]));
  const map = {};
  for (const o of obs.sort((a, b) => b.createdAt.localeCompare(a.createdAt))) {
    const f = o.photoId && byId.get(o.photoId);
    if (!o.speciesId || !f) continue;
    (map[o.speciesId] ||= []).push({
      file: URL.createObjectURL(f.blob), key: `own:${o.photoId}`, role: o.role || 'form', own: true,
      credit: `Your photo, ${new Date(o.createdAt).toLocaleDateString('en-CA', { month: 'short', day: 'numeric', year: 'numeric' })}`,
      source: 'Your observation', link: null,
    });
  }
  ownCache = map;
  return map;
}
export function resetOwnPhotos() { resetOwnCache(); }
function resetOwnCache() {
  if (ownCache) for (const list of Object.values(ownCache)) for (const p of list) URL.revokeObjectURL(p.file);
  ownCache = null;
}

// ---------- image helpers ----------
async function shrink(file, side, quality) {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => null);
  let w, h, src;
  if (bmp) { w = bmp.width; h = bmp.height; src = bmp; } else {
    src = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = URL.createObjectURL(file); });
    w = src.naturalWidth; h = src.naturalHeight;
  }
  const k = Math.min(1, side / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.round(w * k); c.height = Math.round(h * k);
  c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
  return new Promise((res) => c.toBlob(res, 'image/jpeg', quality));
}

const uid = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);

// ---------- screen ----------
export async function observeView(root, content) {
  const sorted = [...content.species].sort((a, b) => a.common.localeCompare(b.common));
  const state = { file: null, previewUrl: null, pos: null, part: 'leaf' };

  root.innerHTML = `
    <header class="page-head"><h1>Add observation</h1></header>
    <form class="obs-form" autocomplete="off">
      <label class="photo-pick" for="obs-photo">
        <img class="obs-preview" alt="" hidden>
        <span class="photo-cta">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8.5A2.5 2.5 0 0 1 6.5 6h1.8l1.4-2h4.6l1.4 2h1.8A2.5 2.5 0 0 1 20 8.5V17a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 17z"/><circle cx="12" cy="12.5" r="3.5"/></svg>
          <b>Take photo</b>
        </span>
      </label>
      <input id="obs-photo" type="file" accept="image/*" capture="environment" hidden>

      <div class="field">
        <label for="obs-species">Species</label>
        <select id="obs-species">
          <option value="">Not sure yet</option>
          ${sorted.map((s) => `<option value="${esc(s.id)}">${esc(s.common)} (${esc(s.botanical)})</option>`).join('')}
        </select>
      </div>

      <fieldset class="field">
        <legend>What the photo shows</legend>
        <div class="seg">${PARTS.map(([v, l]) => `<button type="button" data-part="${v}" aria-pressed="${v === state.part}">${l}</button>`).join('')}</div>
      </fieldset>

      <div class="field">
        <span class="field-label">Location</span>
        <p class="gps" aria-live="polite">Finding your location…</p>
      </div>

      <div class="field">
        <label for="obs-note">Note</label>
        <textarea id="obs-note" rows="2" maxlength="280" placeholder="e.g. by the Koerner Library steps, fall colour starting"></textarea>
      </div>

      <div class="save-wrap"><button type="submit" class="cta">Save observation</button></div>
    </form>
    <section class="block obs-list" aria-label="Your recent observations"></section>
  `;

  const $ = (sel) => root.querySelector(sel);
  const photoInput = $('#obs-photo'), preview = $('.obs-preview'), gps = $('.gps');

  photoInput.addEventListener('change', () => {
    const f = photoInput.files && photoInput.files[0];
    if (!f) return;
    state.file = f;
    if (state.previewUrl) URL.revokeObjectURL(state.previewUrl);
    state.previewUrl = URL.createObjectURL(f);
    preview.src = state.previewUrl; preview.hidden = false;
    $('.photo-cta b').textContent = 'Retake photo';
    root.querySelector('.photo-pick').classList.add('has-photo');
  });

  root.querySelector('.seg').addEventListener('click', (e) => {
    const b = e.target.closest('[data-part]');
    if (!b) return;
    state.part = b.dataset.part;
    root.querySelectorAll('.seg button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  });

  const locate = () => {
    if (!navigator.geolocation) { gps.textContent = 'Location isn’t available on this device.'; return; }
    gps.textContent = 'Finding your location…';
    navigator.geolocation.getCurrentPosition((p) => {
      state.pos = { lat: p.coords.latitude, lon: p.coords.longitude, accuracy: Math.round(p.coords.accuracy) };
      gps.innerHTML = `<span class="ok-dot"></span> Within ${state.pos.accuracy} m <button type="button" class="linkish inline" data-act="relocate">Update</button>`;
    }, (err) => {
      state.pos = null;
      const msg = err.code === 1 ? 'Location is off for this app. You can still save; allow it in Settings › Privacy › Location Services › Safari Websites.' : 'Couldn’t get a fix.';
      gps.innerHTML = `${esc(msg)} <button type="button" class="linkish inline" data-act="relocate">Try again</button>`;
    }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 });
  };
  gps.addEventListener('click', (e) => { if (e.target.closest('[data-act="relocate"]')) locate(); });
  locate();

  $('.obs-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const speciesId = $('#obs-species').value || null;
    const note = $('#obs-note').value.trim();
    if (!state.file && !note) { toast('Add a photo or a note first'); return; }
    const btn = $('.save-wrap .cta'); btn.disabled = true; btn.textContent = 'Saving…';
    try {
      let photoId = null;
      if (state.file) {
        const [blob, thumb] = await Promise.all([shrink(state.file, MAX_SIDE, 0.82), shrink(state.file, THUMB_SIDE, 0.7)]);
        photoId = uid();
        await put('photos', { id: photoId, blob, thumb, type: 'image/jpeg', createdAt: new Date().toISOString() });
      }
      await put('observations', {
        id: uid(), speciesId, role: state.part, note, photoId,
        lat: state.pos?.lat ?? null, lon: state.pos?.lon ?? null, accuracy: state.pos?.accuracy ?? null,
        createdAt: new Date().toISOString(),
      });
      resetOwnCache();
      toast('Observation saved');
      // reset for the next tree, keep location
      state.file = null; photoInput.value = ''; preview.hidden = true;
      root.querySelector('.photo-pick').classList.remove('has-photo');
      $('.photo-cta b').textContent = 'Take photo';
      $('#obs-note').value = ''; $('#obs-species').value = '';
      await renderList();
    } catch (err) {
      console.error(err);
      toast(`Couldn’t save: ${err.message}`);
    } finally {
      btn.disabled = false; btn.textContent = 'Save observation';
    }
  });

  const list = $('.obs-list');
  const thumbUrls = [];
  async function renderList() {
    thumbUrls.splice(0).forEach((u) => URL.revokeObjectURL(u));
    const obs = (await getAll('observations')).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    if (!obs.length) { list.innerHTML = '<h2>Your observations</h2><p class="muted">None yet. Your first one will show here.</p>'; return; }
    const rows = await Promise.all(obs.slice(0, 15).map(async (o) => {
      const f = o.photoId ? await get('photos', o.photoId) : null;
      const url = f ? URL.createObjectURL(f.thumb || f.blob) : null;
      if (url) thumbUrls.push(url);
      const sp = o.speciesId ? content.byId.get(o.speciesId) : null;
      const when = new Date(o.createdAt).toLocaleString('en-CA', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
      return `<li data-id="${esc(o.id)}">
        ${url ? `<img src="${url}" alt="">` : '<span class="noimg"></span>'}
        <span class="names"><b>${sp ? esc(sp.common) : 'Species not set'}</b>
          <small>${esc(when)}${o.lat != null ? ` · ±${o.accuracy} m` : ' · no location'}</small>
          ${o.note ? `<small class="note">${esc(o.note)}</small>` : ''}</span>
        <button type="button" class="linkish del" data-act="delete">Delete</button>
      </li>`;
    }));
    list.innerHTML = `<h2>Your observations <span class="muted">${obs.length}</span></h2><ul class="obs-rows">${rows.join('')}</ul>`;
  }
  list.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const li = b.closest('li');
    if (b.dataset.act === 'delete') { b.textContent = 'Tap again to delete'; b.dataset.act = 'confirm'; return; }
    if (b.dataset.act === 'confirm') {
      const o = await get('observations', li.dataset.id);
      if (o?.photoId) await del('photos', o.photoId);
      await del('observations', li.dataset.id);
      resetOwnCache();
      toast('Observation deleted');
      renderList();
    }
  });
  await renderList();
}
