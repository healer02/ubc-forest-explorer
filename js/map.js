// Campus map: inventory trees coloured by your mastery level, plus your own
// observations. Leaflet is bundled in vendor/ (works offline); the background
// map tiles come from OpenStreetMap and need a connection.
import { getAll, get } from './db.js';
import { masteryLevel, cardsBySpecies, LEVELS } from './scheduler.js';
import { esc } from './ui.js';

const CAMPUS = [49.2635, -123.2460];
let leafletPromise, treesPromise;

function loadLeaflet() {
  if (window.L) return Promise.resolve(window.L);
  if (!leafletPromise) {
    const css = document.createElement('link');
    css.rel = 'stylesheet'; css.href = 'vendor/leaflet/leaflet.css';
    document.head.appendChild(css);
    leafletPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'vendor/leaflet/leaflet.js';
      s.onload = () => resolve(window.L);
      s.onerror = () => { leafletPromise = null; reject(new Error('the map library didn’t load')); };
      document.head.appendChild(s);
    });
  }
  return leafletPromise;
}

function loadTrees() {
  if (!treesPromise) {
    treesPromise = fetch('data/trees.json').then((r) => r.json()).then((d) =>
      d.rows.map((r) => Object.fromEntries(d.columns.map((c, i) => [c, r[i]]))));
  }
  return treesPromise;
}

function levelColors() {
  const css = getComputedStyle(document.documentElement);
  const v = (n, f) => css.getPropertyValue(n).trim() || f;
  return {
    new: '#8d9a91', learning: v('--easy', '#285a8c'), familiar: '#4f9e6d', mastered: v('--good', '#1f5c3c'),
    obs: v('--hard', '#7a4c00'),
  };
}

export async function mapView(root, content) {
  const [L, trees, cards, observations] = await Promise.all([loadLeaflet(), loadTrees(), getAll('cards'), getAll('observations')]);
  const levels = {};
  const bySp = cardsBySpecies(cards);
  for (const s of content.species) levels[s.id] = masteryLevel(bySp.get(s.id));
  const colors = levelColors();
  const sorted = [...content.species].sort((a, b) => a.common.localeCompare(b.common));

  root.insertAdjacentHTML('beforeend', `
    <div class="map-tools">
      <label class="visually-hidden" for="map-species">Show species</label>
      <select id="map-species">
        <option value="">All 26 species (${trees.length} trees)</option>
        ${sorted.map((s) => `<option value="${esc(s.id)}">${esc(s.common)} · ${esc(LEVELS[levels[s.id]])}</option>`).join('')}
      </select>
      <button type="button" class="seg-toggle" id="map-obs" aria-pressed="true">My observations</button>
    </div>
    <div class="map-box"><div id="campus-map"></div></div>
    <p class="map-legend">
      ${['new', 'learning', 'familiar', 'mastered'].map((k) => `<span><i style="background:${colors[k]}"></i>${LEVELS[k]}</span>`).join('')}
      <span><i class="obs" style="background:${colors.obs}"></i>Your observation</span>
    </p>
    <p class="small">Map data © OpenStreetMap contributors. Tree locations: UBC campus tree inventory.</p>`);

  const mapEl = root.querySelector('#campus-map');
  const map = L.map(mapEl, { preferCanvas: true, zoomControl: false, attributionControl: true }).setView(CAMPUS, 16);
  L.control.zoom({ position: 'topright' }).addTo(map);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  }).addTo(map);

  // "Where am I" button
  const Locate = L.Control.extend({
    onAdd() {
      const b = L.DomUtil.create('button', 'map-locate');
      b.type = 'button'; b.title = 'Show my location'; b.setAttribute('aria-label', 'Show my location');
      b.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/></svg>';
      L.DomEvent.on(b, 'click', (e) => { L.DomEvent.stop(e); map.locate({ setView: true, maxZoom: 18, enableHighAccuracy: true }); });
      return b;
    },
  });
  new Locate({ position: 'bottomright' }).addTo(map);
  let me;
  map.on('locationfound', (e) => {
    if (me) me.remove();
    me = L.layerGroup([L.circle(e.latlng, { radius: e.accuracy, weight: 1, color: '#1a73e8', fillOpacity: 0.08 }),
      L.circleMarker(e.latlng, { radius: 7, color: '#fff', weight: 2, fillColor: '#1a73e8', fillOpacity: 1 })]).addTo(map);
  });
  map.on('locationerror', () => mapEl.insertAdjacentHTML('afterend', '<p class="small map-msg">Couldn’t get your location. Check that location is allowed for Safari websites.</p>'));

  const treeLayer = L.layerGroup().addTo(map);
  // dots grow as you zoom in, so the whole-campus view isn't one green blob
  const dotSize = () => { const z = map.getZoom(); return z <= 15 ? 2.5 : z === 16 ? 4 : z === 17 ? 6 : 8; };
  map.on('zoomend', () => treeLayer.eachLayer((m) => m.setRadius(dotSize())));
  const drawTrees = (speciesId) => {
    treeLayer.clearLayers();
    const list = speciesId ? trees.filter((t) => t.sp === speciesId) : trees;
    for (const t of list) {
      const s = content.byId.get(t.sp);
      const m = L.circleMarker([t.lat, t.lon], {
        radius: dotSize(), weight: speciesId ? 1.5 : 0.6, color: '#ffffff', fillColor: colors[levels[t.sp]], fillOpacity: 0.9,
      });
      m.bindPopup(() => `<b>${esc(s.common)}</b>${t.cv ? ` ‘${esc(t.cv)}’` : ''}<br><i>${esc(s.botanical)}</i>
        <br>${[t.dbh ? `${t.dbh} cm DBH` : '', t.h ? `${t.h} m tall` : ''].filter(Boolean).join(' · ')}
        <br><span class="pop-muted">${esc(t.near)} · inventory #${t.oid}</span>
        <br><a href="#/species/${esc(s.id)}">Open species page</a>`);
      m.addTo(treeLayer);
    }
    if (speciesId && list.length) map.fitBounds(L.latLngBounds(list.map((t) => [t.lat, t.lon])), { padding: [30, 30], maxZoom: 18 });
  };

  const obsLayer = L.layerGroup().addTo(map);
  for (const o of observations.filter((x) => x.lat != null)) {
    const s = o.speciesId ? content.byId.get(o.speciesId) : null;
    const m = L.circleMarker([o.lat, o.lon], { radius: 8, weight: 2, color: '#ffffff', fillColor: colors.obs, fillOpacity: 1 });
    m.bindPopup(`<b>${s ? esc(s.common) : 'Species not set'}</b><br><span class="pop-muted">${esc(new Date(o.createdAt).toLocaleString('en-CA', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }))}</span>
      <div class="pop-photo"></div>${o.note ? `<p>${esc(o.note)}</p>` : ''}${s ? `<a href="#/species/${esc(s.id)}">Open species page</a>` : ''}`);
    m.on('popupopen', async (e) => {
      const slot = e.popup.getElement()?.querySelector('.pop-photo');
      if (!slot || slot.firstChild || !o.photoId) return;
      const f = await get('photos', o.photoId);
      if (f) { const url = URL.createObjectURL(f.thumb || f.blob); slot.innerHTML = `<img src="${url}" alt="">`; e.popup.update(); }
    });
    m.addTo(obsLayer);
  }

  drawTrees('');
  root.querySelector('#map-species').addEventListener('change', (e) => drawTrees(e.target.value));
  root.querySelector('#map-obs').addEventListener('click', (e) => {
    const on = e.currentTarget.getAttribute('aria-pressed') !== 'true';
    e.currentTarget.setAttribute('aria-pressed', String(on));
    if (on) obsLayer.addTo(map); else obsLayer.remove();
  });
  // the screen is attached to the page after this function returns
  setTimeout(() => {
    map.invalidateSize();
    map.fitBounds(L.latLngBounds(trees.map((t) => [t.lat, t.lon])), { padding: [10, 10] });
  }, 60);
}
