// Today: dashboard, species of the day, today's controversy, Start review.
import { getAll, count } from './db.js';
import { studyPlan, masteryLevel, cardsBySpecies, DAILY_MAX } from './scheduler.js';
import { speciesOfDay, controversyOfDay, checkItems, verifiedMap, isVerified, dayNumber } from './content.js';
import { esc, checkChip, firstPhoto } from './ui.js';

export async function dashboardStats(content) {
  const [plan, reviews, observations] = await Promise.all([studyPlan(content), getAll('reviews'), count('observations')]);
  let mastered = 0;
  for (const list of cardsBySpecies(plan.cards).values()) if (masteryLevel(list) === 'mastered') mastered++;
  const due = plan.due.length;

  const days = new Set(reviews.map((r) => dayNumber(new Date(r.at))));
  let d = dayNumber();
  if (!days.has(d)) d -= 1; // today's review not done yet: the streak is still alive
  let streak = 0;
  while (days.has(d)) { streak++; d--; }

  return { mastered, total: content.species.length, due, fresh: plan.fresh.length, session: plan.total, answeredToday: plan.answeredToday, observations, streak };
}

export async function todayView(root, content) {
  const st = await dashboardStats(content);
  const sp = speciesOfDay(content);
  const cv = controversyOfDay(content);
  const vmap = await verifiedMap();
  const cvItem = checkItems(cv, content.locations).find((i) => i.key.endsWith('|controversy'));
  const photo = firstPhoto(content, sp.id, 'leaf');
  const dateLabel = new Date().toLocaleDateString('en-CA', { weekday: 'long', day: 'numeric', month: 'long' });
  const blurb = sp.tour_point.text || sp.ecology.text || '';

  root.innerHTML = `
    <header class="page-head">
      <p class="eyebrow">${esc(dateLabel)}</p>
      <h1>Today</h1>
    </header>

    <section class="stats" aria-label="Your progress">
      <div class="stat"><b>${st.mastered}</b><span>Mastered</span><small>of ${st.total} species</small></div>
      <div class="stat"><b>${st.due}</b><span>Due</span><small>${st.fresh ? `+ ${st.fresh} new ${st.fresh === 1 ? 'species' : 'species'}` : 'cards to review'}</small></div>
      <div class="stat"><b>${st.observations}</b><span>Observations</span><small>your field notes</small></div>
      <div class="stat"><b>${st.streak}</b><span>Day streak</span><small>${st.streak === 1 ? 'day' : 'days'} in a row</small></div>
    </section>

    <a class="card sotd" href="#/species/${esc(sp.id)}">
      ${photo ? `<img src="${esc(photo.file)}" alt="${esc(sp.common)}, ${esc(photo.role)}" loading="lazy">` : ''}
      <div class="sotd-body">
        <p class="eyebrow">Species of the day</p>
        <h2>${esc(sp.common)}</h2>
        <p class="latin">${esc(sp.botanical)}</p>
        <p class="clamp">${esc(blurb)}</p>
      </div>
    </a>

    <section class="card cv">
      <p class="eyebrow">Today's controversy · <a href="#/species/${esc(cv.id)}/controversy">${esc(cv.common)}</a></p>
      <p class="cv-text">${esc(cv.controversy.text)}</p>
      ${cvItem ? checkChip(isVerified(vmap, cvItem)) : ''}
      ${(cv.controversy_points || []).length ? `<details class="cv-points">
        <summary>Think first, then show 2 points</summary>
        <ul>${cv.controversy_points.map((p) => `<li>${esc(p.text)}</li>`).join('')}</ul>
      </details>` : ''}
    </section>

    <div class="cta-wrap">
      ${st.session
        ? `<a class="cta" href="#/review">${st.answeredToday ? 'Continue review' : 'Start review'}<small>${st.session} ${st.session === 1 ? 'question' : 'questions'} left today · about ${Math.max(1, Math.round(st.session * 0.3))} min</small></a>`
        : `<a class="cta secondary" href="#/review">${st.answeredToday >= DAILY_MAX ? 'Done for today' : 'All caught up'}<small>${st.answeredToday >= DAILY_MAX ? `${DAILY_MAX} of ${DAILY_MAX} questions answered` : 'Nothing due right now'}</small></a>`}
    </div>
  `;
}
