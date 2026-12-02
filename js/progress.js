// Progress: three views behind a segmented control:
//   Species (mastery level + verification count), Map, My photos.
import { checkItems, verifiedMap, isVerified } from './content.js';
import { getAll } from './db.js';
import { masteryLevel, cardsBySpecies, LEVELS } from './scheduler.js';
import { esc, firstPhoto } from './ui.js';
import { APP_VERSION } from './ui.js';
import { mapView } from './map.js';
import { backupBlock, bindBackup } from './backup.js';

function subtabs(active) {
  const t = [['', 'Species'], ['map', 'Map'], ['photos', 'My photos']];
  return `<nav class="subtabs" aria-label="Progress views">${t.map(([k, l]) =>
    `<a href="#/progress${k ? `/${k}` : ''}" ${k === active ? 'aria-current="page"' : ''}>${l}</a>`).join('')}</nav>`;
}

async function photosView(root, content) {
  const [obs, files] = await Promise.all([getAll('observations'), getAll('photos')]);
  const byId = new Map(files.map((f) => [f.id, f]));
  const withPhoto = obs.filter((o) => o.photoId && byId.has(o.photoId)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  if (!withPhoto.length) {
    root.insertAdjacentHTML('beforeend', '<div class="placeholder"><p>No photos yet. Photos you take in <b>Add</b> show up here, on species pages and in the quiz.</p><a class="cta secondary" href="#/add">Add an observation</a></div>');
    return;
  }
  const covered = new Set(withPhoto.map((o) => o.speciesId).filter(Boolean));
  root.insertAdjacentHTML('beforeend', `<p class="sub">${withPhoto.length} ${withPhoto.length === 1 ? 'photo' : 'photos'} · ${covered.size} of ${content.species.length} species have one of yours</p>
    <ul class="photo-grid">${withPhoto.map((o) => {
      const f = byId.get(o.photoId); const s = o.speciesId ? content.byId.get(o.speciesId) : null;
      const url = URL.createObjectURL(f.thumb || f.blob);
      const inner = `<img src="${url}" alt="${s ? esc(s.common) : 'Unidentified tree'}"><span>${s ? esc(s.common) : 'Not set'}</span>`;
      return `<li>${s ? `<a href="#/species/${esc(s.id)}">${inner}</a>` : `<div>${inner}</div>`}</li>`;
    }).join('')}</ul>`);
}

export async function progressView(root, content, sub) {
  if (sub === 'map' || sub === 'photos') {
    root.innerHTML = `<header class="page-head"><h1>Progress</h1></header>${subtabs(sub)}`;
    return sub === 'map' ? mapView(root, content) : photosView(root, content);
  }
  const vmap = await verifiedMap();
  const bySp = cardsBySpecies(await getAll('cards'));
  const levelCount = { new: 0, learning: 0, familiar: 0, mastered: 0 };
  let done = 0, total = 0;
  const row = (s) => {
    const items = checkItems(s, content.locations);
    const v = items.filter((i) => isVerified(vmap, i)).length;
    done += v; total += items.length;
    const p = firstPhoto(content, s.id, 'leaf');
    const level = masteryLevel(bySp.get(s.id));
    levelCount[level]++;
    return `<li><a href="#/species/${esc(s.id)}">
      ${p ? `<img src="${esc(p.file)}" alt="" loading="lazy">` : '<span class="noimg"></span>'}
      <span class="names"><b>${esc(s.common)}</b><i>${esc(s.botanical)}</i></span>
      <span class="row-end">
        <span class="level lv-${level}">${esc(LEVELS[level])}</span>
        <span class="vcount ${v === items.length ? 'all' : ''}" title="Content items verified">${v === items.length ? '✓ ' : ''}${v}/${items.length}</span>
      </span>
    </a></li>`;
  };
  const natives = content.species.filter((s) => s.native.value);
  const others = content.species.filter((s) => !s.native.value);
  const lists = `
    <section class="block flush">
      <h2 class="group-h">Native <span>${natives.length}</span></h2>
      <ul class="splist">${natives.map(row).join('')}</ul>
    </section>
    <section class="block flush">
      <h2 class="group-h">Non-native <span>${others.length}</span></h2>
      <ul class="splist">${others.map(row).join('')}</ul>
    </section>`;

  let storage = 'unknown';
  try { storage = (await navigator.storage?.persisted?.()) ? 'kept on this phone' : 'may be cleared by iOS if space runs low'; } catch (e) { /* ignore */ }

  root.innerHTML = `
    <header class="page-head">
      <h1>Progress</h1>
      <p class="sub"><b>${levelCount.mastered}</b> mastered · <b>${levelCount.familiar}</b> familiar · <b>${levelCount.learning}</b> learning · ${levelCount.new} not started</p>
      <p class="sub">${done} of ${total} content items verified</p>
    </header>
    ${subtabs('')}
    ${lists}
    ${await backupBlock()}
    <section class="block about">
      <h2>About the levels</h2>
      <p>Mastered = both cards (photo and recall) spaced 3+ weeks apart. Familiar = 1+ week.</p>
      <p class="small">Version ${APP_VERSION} · Your data is ${esc(storage)}.</p>
      <p class="small">Seed photos: iNaturalist and Wikimedia Commons contributors (CC0, CC BY, public domain); credits on each photo. Tree locations: UBC campus tree inventory.</p>
    </section>
  `;
  bindBackup(root);
}
