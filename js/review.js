// Review session: photo cards (name the tree) and reverse cards (recall its
// 3 ID features), rated Again / Hard / Good / Easy.
import { get, put } from './db.js';
import { featureLabel } from './content.js';
import { studyPlan, newCard, schedule, countIntroduced, DAILY_MAX } from './scheduler.js';
import { esc } from './ui.js';
import { ownPhotos } from './observe.js';

const QUIZ_ROLES = ['leaf', 'bark', 'form'];
const ROLE_LABEL = { leaf: 'Leaf', bark: 'Bark', form: 'Form', flower: 'Flower', fruit: 'Fruit', seasonal: 'Seasonal' };

// ---------- answer checking ----------
const norm = (s) => String(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
  .replace(/×/g, 'x').replace(/[^a-z]/g, '');

function acceptedNames(s) {
  const names = [s.common, s.botanical];
  const m = s.common.match(/^(.*?)\s*\((.*?)\)\s*(.*)$/); // "Austrian (black) pine", "arbutus (Pacific madrone)"
  if (m) {
    names.push(`${m[1]} ${m[3]}`, `${m[2]} ${m[3]}`);
    if (!m[3]) names.push(m[2]);
  }
  return names.map(norm).filter(Boolean);
}

function distance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  return d[a.length][b.length];
}

// Returns the species the typed text best matches (allowing small typos), or null.
function matchTyped(text, content) {
  const t = norm(text);
  if (t.length < 3) return null;
  let best = null, bestD = Infinity;
  for (const s of content.species) {
    for (const name of acceptedNames(s)) {
      const dd = distance(t, name);
      const allowed = name.length <= 6 ? 1 : name.length <= 12 ? 2 : 3;
      if (dd <= allowed && dd < bestD) { best = s; bestD = dd; }
    }
  }
  return best;
}

// ---------- multiple choice ----------
function lookalikeIds(s, content) {
  const ids = [];
  for (const l of s.lookalikes) {
    const ln = norm(l.name);
    const hit = content.species.find((o) => o.id !== s.id && acceptedNames(o).some((n) => ln.includes(n) || n.includes(ln)));
    if (hit && !ids.includes(hit.id)) ids.push(hit.id);
  }
  return ids;
}

const shuffle = (arr) => {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
};

function choicesFor(s, content) {
  const picks = new Set();
  for (const id of shuffle(lookalikeIds(s, content))) if (picks.size < 2) picks.add(id);
  for (const o of shuffle(content.species.filter((o) => o.group === s.group && o.id !== s.id))) if (picks.size < 3) picks.add(o.id);
  for (const o of shuffle(content.species.filter((o) => o.id !== s.id))) if (picks.size < 3) picks.add(o.id);
  return shuffle([s.id, ...picks]).map((id) => content.byId.get(id));
}

const photoKey = (p) => p.key || p.file;

// Your own photos are used about two times in three when you have one of the
// right kind, so they gradually take over from the seed photos.
function pickPhoto(content, card, own) {
  const mine = (own[card.speciesId] || []).filter((p) => p.key !== card.lastPhoto);
  if (mine.length && Math.random() < 0.67) return mine[Math.floor(Math.random() * mine.length)];
  const all = content.photos[card.speciesId] || [];
  const quiz = all.filter((p) => QUIZ_ROLES.includes(p.role));
  const pool = quiz.length ? quiz : all;
  // rotate leaf -> bark -> form across reviews, then pick a random photo of that role
  const roles = QUIZ_ROLES.filter((r) => pool.some((p) => p.role === r));
  const role = roles.length ? roles[card.reps % roles.length] : null;
  const options = pool.filter((p) => !role || p.role === role).filter((p) => photoKey(p) !== card.lastPhoto);
  const list = options.length ? options : pool;
  return list[Math.floor(Math.random() * list.length)];
}

// ---------- the session ----------
export async function reviewView(root, content) {
  const plan = await studyPlan(content);
  const own = await ownPhotos();
  const queue = plan.due.map((card) => ({ card, isNew: false }));
  for (const s of plan.fresh) queue.push({ card: newCard(s.id, 'photo'), isNew: true });
  const budget = plan.remaining;
  queue.splice(budget);
  const tally = { done: 0, photoAsked: 0, photoRight: 0, newNames: [] };

  if (!queue.length) return caughtUp(root, plan.nextDue, plan.remaining === 0);

  const next = () => {
    if (!queue.length) return finished(root, content, tally);
    const item = queue.shift();
    const s = content.byId.get(item.card.speciesId);
    if (!s) return next();
    const pos = `${plan.answeredToday + tally.done + 1} of ${DAILY_MAX}`;
    if (item.card.kind === 'reverse') showRecall(root, content, s, item, onRated, pos, own);
    else showPhoto(root, content, s, item, onRated, pos, own);
    window.scrollTo(0, 0);
  };

  const onRated = async (item, rating, extra) => {
    const now = Date.now();
    const before = item.card;
    const after = schedule(before, rating, now);
    if (extra.photo) after.lastPhoto = extra.photo;
    await put('cards', after);
    await put('reviews', {
      cardId: after.id, speciesId: after.speciesId, kind: after.kind, rating,
      correct: extra.correct ?? null, answer: extra.answer ?? null, mode: extra.mode ?? null,
      photo: extra.photo ?? null, intervalBefore: before.interval, intervalAfter: after.interval,
      at: new Date(now).toISOString(),
    });
    if (item.isNew) {
      await countIntroduced();
      tally.newNames.push(content.byId.get(after.speciesId).common);
    }
    // Add the reverse card the day after the photo card is first passed.
    if (after.kind === 'photo' && after.state === 'review' && !(await get('cards', `${after.speciesId}:reverse`))) {
      const rev = newCard(after.speciesId, 'reverse', now);
      const d = new Date(now); d.setHours(3, 0, 0, 0); d.setDate(d.getDate() + 1);
      rev.due = d.getTime();
      await put('cards', rev);
    }
    tally.done++;
    if (typeof extra.correct === 'boolean') {
      tally.photoAsked++;
      if (extra.correct) tally.photoRight++;
    }
    // Cards still in learning come back later in this session.
    if (after.state === 'learning' && after.due - now < 20 * 60 * 1000 && tally.done + queue.length < budget) {
      queue.push({ card: after, isNew: false });
    }
    next();
  };

  next();
}

function header(item, label, pos) {
  return `<div class="quiz-top">
    <span class="eyebrow">${esc(label)}${item.isNew ? ' · <span class="new-badge">New species</span>' : ''}</span>
    <span class="quiz-pos">${esc(pos)}</span>
    <a class="quiz-end" href="#/today" aria-label="End session">End</a>
  </div>`;
}

// After every answer: correct = Good, wrong = Again, scheduled automatically.
// When you were right, "I knew it well" schedules it as Easy instead.
function nextBar(correct) {
  return `<div class="rate-bar next-bar">
    ${correct ? '<button type="button" class="linkish easy-link" data-rate="easy">I knew it well</button>' : ''}
    <button type="button" class="cta" data-rate="${correct ? 'good' : 'again'}">Next</button>
  </div>`;
}

function bindNext(root, item, onRated, extra) {
  const bar = root.querySelector('.next-bar');
  bar.addEventListener('click', (e) => {
    const b = e.target.closest('[data-rate]');
    if (!b) return;
    bar.querySelectorAll('button').forEach((x) => { x.disabled = true; });
    onRated(item, b.dataset.rate, extra);
  });
}

function verdict(correct, rightLabel, yours) {
  return `<div class="result ${correct ? 'right' : 'wrong'}">
    <p class="verdict">${correct ? '✓ Correct' : `✗ Not quite${yours ? `: you said “${esc(yours)}”` : ''}`}</p>
    ${rightLabel}
  </div>`;
}

// ----- photo card -----
function showPhoto(root, content, s, item, onRated, pos, own) {
  const photo = pickPhoto(content, item.card, own);
  const choices = choicesFor(s, content);
  root.innerHTML = `
    ${header(item, 'Name this tree', pos)}
    <figure class="quiz-photo">
      ${photo ? `<img src="${esc(photo.file)}" alt="Quiz photo: ${esc(ROLE_LABEL[photo.role] || photo.role)}">
      <span class="role">${esc(ROLE_LABEL[photo.role] || photo.role)}</span>` : '<div class="nophoto">No photo yet</div>'}
    </figure>
    <div class="answer-area">
      <div class="choices">
        ${choices.map((c) => `<button type="button" class="choice" data-id="${esc(c.id)}">${esc(c.common)}</button>`).join('')}
      </div>
      <button type="button" class="linkish" data-act="type">Type the name instead</button>
    </div>
  `;
  const area = root.querySelector('.answer-area');
  const reveal = (picked, mode, typedText) => {
    const correct = !!picked && picked.id === s.id;
    const tell = picked && !correct
      ? s.lookalikes.find((l) => acceptedNames(picked).some((n) => norm(l.name).includes(n) || n.includes(norm(l.name))))
      : null;
    const yours = mode === 'type' ? (typedText || '') : (picked ? picked.common : '');
    area.innerHTML = `
      ${verdict(correct, `<h2>${esc(s.common)}</h2><p class="latin">${esc(s.botanical)}</p>`, yours)}
      ${tell ? `<div class="tell"><h3>Telling it from ${esc(picked.common)}</h3><p>${esc(tell.text)}</p></div>` : ''}
      ${photo ? `<p class="credit">Photo: ${esc(photo.credit === 'no rights reserved' ? 'CC0' : photo.credit)} · ${esc(photo.source)}</p>` : ''}
      ${nextBar(correct)}
    `;
    bindNext(root, item, onRated, { correct, answer: yours || null, mode, photo: photo && photoKey(photo) });
  };

  area.addEventListener('click', (e) => {
    const choice = e.target.closest('.choice');
    if (choice) {
      area.querySelectorAll('.choice').forEach((b) => { b.disabled = true; });
      reveal(content.byId.get(choice.dataset.id), 'pick');
      return;
    }
    if (e.target.closest('[data-act="type"]')) {
      area.innerHTML = `
        <form class="type-form" autocomplete="off">
          <label for="typed">Common or botanical name</label>
          <input id="typed" name="typed" type="text" autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="done">
          <div class="type-actions">
            <button type="submit" class="cta small">Check</button>
            <button type="button" class="linkish" data-act="dontknow">I don’t know</button>
          </div>
        </form>`;
      const form = area.querySelector('form');
      const input = form.querySelector('input');
      input.focus();
      form.addEventListener('submit', (ev) => {
        ev.preventDefault();
        const text = input.value.trim();
        if (!text) return;
        input.blur();
        reveal(matchTyped(text, content), 'type', text);
      });
      form.querySelector('[data-act="dontknow"]').addEventListener('click', () => reveal(null, 'type', ''));
    }
  });
}

// ----- recall card: always pictures, never text alone -----
// Two formats, picked at random, each a 2x2 grid of photos of the SAME kind
// (all bark, all leaves...) from the species and three look-alikes:
//   "Which photo shows Douglas-fir bark?"
//   "Which tree matches this description?" (one key ID feature as the clue)
// After you answer, every photo is labelled and the key feature is shown
// next to the picture it describes.
function mask(text, sp) {
  let t = text;
  const [genus, epithet] = sp.botanical.replace(' × ', ' x ').split(' ').filter((w) => w !== 'x');
  for (const n of [sp.common, sp.botanical, genus, epithet, sp.common.replace(/\s*\(.*?\)\s*/g, ' ').trim()]) {
    if (n && n.length > 3) t = t.replace(new RegExp(n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), 'this tree');
  }
  return t.replace(/\s*\([^)]*this tree[^)]*\)/g, '');
}

const PART_PHRASE = {
  leaf: (n) => `${n} leaves`, bark: (n) => `${n} bark`, form: (n) => `a whole ${n}`,
  flower: (n) => `${n} flowers`, fruit: (n) => `${n} fruit or cones`, seasonal: (n) => `${n} in seasonal colour`,
};

function photosOf(content, own, spId, role) {
  return [...(own[spId] || []), ...(content.photos[spId] || [])].filter((p) => p.role === role);
}
const pickOne = (arr) => arr[Math.floor(Math.random() * arr.length)];

// Up to 3 other species that have a photo of `role`: look-alikes first, then same group, then any.
function rivalsWith(s, content, own, role) {
  const order = [...shuffle(lookalikeIds(s, content)).map((id) => content.byId.get(id)),
    ...shuffle(content.species.filter((o) => o.group === s.group)), ...shuffle(content.species)];
  const out = [];
  for (const o of order) {
    if (o.id === s.id || out.includes(o)) continue;
    if (photosOf(content, own, o.id, role).length) out.push(o);
    if (out.length === 3) break;
  }
  return out;
}

function showRecall(root, content, s, item, onRated, pos, own) {
  // roles this species can be quizzed on: it has a photo of that part, and 3 rivals do too
  const usable = ['leaf', 'bark', 'form', 'flower', 'fruit', 'seasonal']
    .filter((r) => photosOf(content, own, s.id, r).length && rivalsWith(s, content, own, r).length === 3);
  if (!usable.length) return showPhoto(root, content, s, item, onRated, pos, own); // fallback
  const describable = s.id_features.filter((f) => f.text && usable.includes(f.type));
  const useClue = describable.length && Math.random() < 0.5;
  const feat = useClue ? pickOne(describable) : null;
  const role = feat ? feat.type : pickOne(usable);
  const tiles = shuffle([s, ...rivalsWith(s, content, own, role)]).map((sp) => ({ sp, photo: pickOne(photosOf(content, own, sp.id, role)) }));
  const correctIdx = tiles.findIndex((t) => t.sp.id === s.id);
  const caption = s.id_features.find((f) => f.type === role && f.text);
  const phrase = (PART_PHRASE[role] || ((n) => n))(`<span class="hl">${esc(s.common)}</span>`);

  root.innerHTML = `
    ${header(item, feat ? 'Match the description' : 'Spot the tree', pos)}
    <div class="recall-card">
      ${feat
        ? `<p class="q-kicker">Which tree matches this?</p><blockquote class="statement"><b>${esc(featureLabel(feat.type, s.group))}</b>${esc(mask(feat.text, s))}</blockquote>`
        : `<p class="q-kicker">Which photo shows ${phrase}?</p>`}
    </div>
    <div class="answer-area">
      <div class="ptiles">
        ${tiles.map((t, i) => `<button type="button" class="ptile" data-i="${i}" aria-label="Photo ${i + 1}">
          <img src="${esc(t.photo.file)}" alt="" loading="eager"><span class="ptile-name" hidden>${esc(t.sp.common)}</span></button>`).join('')}
      </div>
    </div>`;
  const area = root.querySelector('.answer-area');
  area.addEventListener('click', (e) => {
    const b = e.target.closest('.ptile');
    if (!b || b.disabled) return;
    const i = Number(b.dataset.i);
    const correct = i === correctIdx;
    area.querySelectorAll('.ptile').forEach((x, j) => {
      x.disabled = true;
      x.querySelector('.ptile-name').hidden = false;
      if (j === correctIdx) x.classList.add('is-right');
      else if (j === i) x.classList.add('is-wrong');
    });
    const shown = feat ? null : caption; // the clue is already on screen for 'match the description'
    area.insertAdjacentHTML('beforeend', `
      ${verdict(correct, `<p><b>${esc(s.common)}</b>${correct ? '' : ` is the one outlined in green; you picked ${esc(tiles[i].sp.common)}`}.</p>`)}
      ${shown ? `<div class="tell"><h3>${esc(s.common)} · ${esc(featureLabel(shown.type, s.group))}</h3><p>${esc(shown.text)}</p></div>` : ''}
      ${nextBar(correct)}`);
    bindNext(root, item, onRated, { correct, answer: tiles[i].sp.common, mode: feat ? 'match-description' : 'spot-the-tree' });
  });
}

// ----- end states -----
function caughtUp(root, nextDue, capReached) {
  const when = Number.isFinite(nextDue)
    ? new Date(nextDue).toLocaleString('en-CA', { weekday: 'long', hour: 'numeric', minute: '2-digit' })
    : null;
  root.innerHTML = `
    <header class="page-head"><h1>${capReached ? 'Done for today' : 'All caught up'}</h1></header>
    <div class="placeholder">
      <p>${capReached ? `You’ve answered today’s ${DAILY_MAX} questions. Anything still due waits until tomorrow.`
        : `Nothing is due right now.${when ? ` Next review: ${esc(when)}.` : ''}`}</p>
      <a class="cta secondary" href="#/today">Back to Today</a>
    </div>`;
}

function finished(root, content, tally) {
  root.innerHTML = `
    <header class="page-head"><p class="eyebrow">Session complete</p><h1>Done for today</h1></header>
    <div class="placeholder">
      <p><b>${tally.done}</b> ${tally.done === 1 ? 'card' : 'cards'} reviewed.</p>
      ${tally.photoAsked ? `<p><b>${tally.photoRight} of ${tally.photoAsked}</b> answers correct.</p>` : ''}
      ${tally.newNames.length ? `<p>New today: ${tally.newNames.map(esc).join(', ')}.</p>` : ''}
      <a class="cta" href="#/today">Back to Today</a>
    </div>`;
}
