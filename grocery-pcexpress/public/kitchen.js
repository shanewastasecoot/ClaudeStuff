// Kitchen app: tabs, recipes, pantry. Runs after the grocery-list script in
// index.html and reuses its api() / toast helpers and `items` list.
(() => {
'use strict';

// ── Helpers ──────────────────────────────────────────────────────────────────
const $ = (sel, root = document) => root.querySelector(sel);
const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const svg = (d, extra = '') => `<svg fill="none" viewBox="0 0 24 24" ${extra}><path d="${d}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const IC = {
  heart: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 21s-7.5-4.6-9.6-9.3C.9 8.3 3 4.5 6.7 4.5c2.1 0 3.6 1.2 4.3 2.4h2c.7-1.2 2.2-2.4 4.3-2.4 3.7 0 5.8 3.8 4.3 7.2C19.5 16.4 12 21 12 21Z"/></svg>',
  heartO: svg('M12 20s-7-4.3-9-8.6C1.6 8.2 3.6 5 6.8 5c2 0 3.5 1.2 4.2 2.4h2C13.7 6.2 15.2 5 17.2 5c3.2 0 5.2 3.2 3.8 6.4C19 15.7 12 20 12 20Z'),
  back: svg('M15 5l-7 7 7 7'),
  edit: svg('M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4ZM13.5 6.5l4 4'),
  more: '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>',
  search: svg('M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14ZM20 20l-4-4'),
  plus: svg('M12 5v14M5 12h14'),
  check: svg('M5 12.5l4.5 4.5L19 7.5', 'stroke-width="3"'),
  clock: svg('M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 7v5l3 2', 'width="13" height="13"'),
  cart: svg('M3 4h2l2.4 10.2a1.5 1.5 0 0 0 1.46 1.15h8.1a1.5 1.5 0 0 0 1.45-1.1L20.5 8H6.2', 'width="18" height="18"'),
  camera: svg('M4 8h3l2-3h6l2 3h3v11H4V8ZM12 16.5a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z', 'width="28" height="28"'),
  cal: svg('M4 6.5A1.5 1.5 0 0 1 5.5 5h13A1.5 1.5 0 0 1 20 6.5v12a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18.5v-12ZM4 10h16M8.5 3v4M15.5 3v4', 'width="18" height="18"'),
  link: svg('M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1', 'width="15" height="15"'),
};

async function req(method, url, body) {
  const res = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

let toastTimer;
function note(msg, action) {
  const el = document.getElementById('toast');
  el.innerHTML = `<span>${esc(msg)}</span>${action ? `<button type="button">${esc(action.label)}</button>` : ''}`;
  if (action) el.querySelector('button').onclick = () => { el.classList.remove('show'); action.run(); };
  el.classList.add('show');
  clearTimeout(toastTimer); clearTimeout(el._t);
  toastTimer = setTimeout(() => el.classList.remove('show'), action ? 5000 : 2600);
}

function fmtMin(m) {
  if (!m) return null;
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60), r = m % 60;
  return r ? `${h} hr ${r} min` : `${h} hr`;
}
function ago(iso) {
  if (!iso) return '';
  const d = Math.floor((Date.now() - Date.parse(iso)) / 864e5);
  return d <= 0 ? 'today' : d === 1 ? 'yesterday' : d < 7 ? `${d} days ago` : d < 60 ? `${Math.round(d / 7)} wk ago` : `${Math.round(d / 30)} mo ago`;
}

const FRACS = [[0, ''], [1 / 8, '⅛'], [1 / 4, '¼'], [1 / 3, '⅓'], [3 / 8, '⅜'], [1 / 2, '½'], [5 / 8, '⅝'], [2 / 3, '⅔'], [3 / 4, '¾'], [7 / 8, '⅞'], [1, '']];
function fmtQty(q, unit) {
  if (q == null) return '';
  if (['g', 'ml'].includes(unit) && q >= 20) return String(q >= 200 ? Math.round(q / 5) * 5 : Math.round(q));
  let whole = Math.floor(q), frac = q - whole;
  let best = FRACS[0], diff = 1;
  for (const f of FRACS) { const dd = Math.abs(frac - f[0]); if (dd < diff) { diff = dd; best = f; } }
  if (diff > 0.04) return String(Math.round(q * 10) / 10);
  if (best[0] === 1) { whole += 1; best = FRACS[0]; }
  return whole ? `${whole}${best[1]}` : (best[1] || '0');
}
const PLURAL = { cup: 'cups', clove: 'cloves', can: 'cans', package: 'packages', stick: 'sticks', slice: 'slices', bunch: 'bunches', head: 'heads', sprig: 'sprigs', handful: 'handfuls', jar: 'jars', bag: 'bags', box: 'boxes', bottle: 'bottles', piece: 'pieces', container: 'containers', stalk: 'stalks', pinch: 'pinches', dash: 'dashes', drop: 'drops', quart: 'quarts', pint: 'pints', lb: 'lb' };
function amount(ing, scale) {
  if (ing.qty == null) return ing.unit ? ing.unit : '';
  const q = ing.qty * scale, qm = ing.qtyMax != null ? ing.qtyMax * scale : null;
  const n = `${fmtQty(q, ing.unit)}${qm != null ? '–' + fmtQty(qm, ing.unit) : ''}`;
  if (!ing.unit) return n;
  const unit = (qm || q) > 1 && PLURAL[ing.unit] ? PLURAL[ing.unit] : ing.unit;
  return `${n} ${unit}`;
}
// What goes on the grocery list: plain name, count only for countable things.
function shopName(ing, scale) {
  const name = ing.name.replace(/\b(to taste|optional)\b/gi, '').trim();
  if (ing.qty != null && !ing.unit && ing.key !== 'egg') {
    const n = Math.ceil(ing.qty * scale - 0.01);
    if (n > 1 && n <= 24) return `${n} ${name}`;
  }
  return name;
}

const FOOD_EMOJI = [[/cookie|biscuit/, '🍪'], [/brownie|chocolate/, '🍫'], [/cake|cupcake/, '🍰'], [/pie\b|tart/, '🥧'], [/bread|loaf|banana bread/, '🍞'], [/pancake|waffle|crepe/, '🥞'], [/muffin/, '🧁'], [/pizza/, '🍕'], [/pasta|spaghetti|lasagna|mac|noodle/, '🍝'], [/soup|stew|chili|chowder/, '🍲'], [/salad/, '🥗'], [/taco|burrito|quesadilla|enchilada|fajita/, '🌮'], [/burger/, '🍔'], [/sandwich|wrap/, '🥪'], [/chicken|wing/, '🍗'], [/steak|beef|roast/, '🥩'], [/fish|salmon|tilapia|cod|tuna|shrimp/, '🐟'], [/rice|stir.?fry|curry|chop suey/, '🍛'], [/egg|omelet|frittata/, '🍳'], [/smoothie|shake/, '🥤'], [/hummus|dip/, '🥙'], [/potato|fries/, '🥔'], [/baby|puree/, '🍼']];
function emojiFor(title) { const t = String(title || '').toLowerCase(); for (const [re, e] of FOOD_EMOJI) if (re.test(t)) return e; return '🍽️'; }
function tint(title) { let h = 0; for (const c of String(title || '')) h = (h * 31 + c.charCodeAt(0)) % 360; return `linear-gradient(135deg, hsl(${h} 70% 88%), hsl(${(h + 40) % 360} 75% 80%))`; }

// ── Sheets (bottom pop-ups) ──────────────────────────────────────────────────
function openSheet(html, onMount) {
  closeSheet();
  const bg = document.createElement('div');
  bg.className = 'sheet-bg';
  bg.innerHTML = `<div class="sheet" role="dialog" aria-modal="true"><div class="sheet-grab"></div>${html}</div>`;
  bg.addEventListener('click', e => { if (e.target === bg) closeSheet(); });
  document.body.appendChild(bg);
  document.body.style.overflow = 'hidden';
  onMount?.(bg.querySelector('.sheet'));
  return bg.querySelector('.sheet');
}
function closeSheet() { document.querySelectorAll('.sheet-bg').forEach(b => b.remove()); document.body.style.overflow = ''; }
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeSheet(); });

// ── State ────────────────────────────────────────────────────────────────────
const state = { recipes: null, pantry: null, filter: 'all', search: '', current: null, scale: 1, servings: null, doneSteps: {} };

async function loadRecipes() { state.recipes = await req('GET', '/api/recipes'); }
async function loadPantry() { state.pantry = await req('GET', '/api/pantry'); }

// ── Router ───────────────────────────────────────────────────────────────────
const views = ['list', 'recipes', 'recipe', 'edit', 'pantry', 'cook', 'ideas', 'plan', 'prices', 'costco'];
function route() {
  const parts = (location.hash.replace(/^#\/?/, '') || 'list').split('/');
  const name = views.includes(parts[0]) ? parts[0] : 'list';
  const tab = ['recipe', 'edit', 'cook', 'ideas'].includes(name) ? 'recipes' : name === 'prices' ? 'list' : name;
  for (const v of views) document.getElementById('view-' + v).hidden = v !== name;
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.dataset.tab === tab));
  document.documentElement.style.setProperty('--page-w', name === 'list' || name === 'pantry' || name === 'edit' ? '640px' : '1120px');
  document.getElementById('pce-status').style.display = name === 'list' ? '' : 'none';
  document.getElementById('page-name').textContent = { list: 'Grocery list', pantry: 'Pantry', plan: 'Meal plan', prices: 'Prices', costco: 'Costco' }[name] || 'Recipes';
  document.body.classList.toggle('cooking', name === 'cook');
  if (name !== 'cook') leaveCookMode();
  closeSheet();
  if (name === 'recipes') showRecipes();
  if (name === 'recipe') showRecipe(parts[1]);
  if (name === 'edit') showEditor(parts[1]);
  if (name === 'pantry') showPantry();
  if (name === 'cook') showCook(parts[1], parts[2]);
  if (name === 'ideas') showIdeas();
  if (name === 'plan') showPlan(parts[1]);
  if (name === 'prices') showPrices();
  if (name === 'costco') showCostco();
  window.scrollTo(0, 0);
}
window.addEventListener('hashchange', route);
const go = h => { if (location.hash === h) route(); else location.hash = h; };

// List tab badge: items still waiting for a cart
const baseRenderList = window.renderList;
window.renderList = renderList = function () {
  baseRenderList();
  const n = (window.items || items).filter(i => !i.checked && (i.syncStatus === 'pending' || i.syncStatus === 'syncing' || i.syncStatus === 'failed')).length;
  const b = document.getElementById('list-badge');
  b.hidden = !n; b.textContent = n;
};

// ── Recipes list ─────────────────────────────────────────────────────────────
const rView = document.getElementById('view-recipes');

async function showRecipes() {
  if (!state.recipes) {
    rView.innerHTML = `<div class="page-head"><h1 class="page-title">Recipes</h1></div><div class="recipe-grid">${'<div class="r-card"><div class="r-thumb shimmer"></div><div class="r-body"><div class="shimmer" style="height:14px;border-radius:6px"></div></div></div>'.repeat(4)}</div>`;
    try { await Promise.all([loadRecipes(), state.pantry ? null : loadPantry()]); } catch (e) { rView.innerHTML = `<div class="err-box">${esc(e.message)}</div>`; return; }
  }
  renderRecipes();
  loadTonight().then(changed => { if (changed && currentView() === 'recipes') renderRecipes(); });
}

function renderRecipes() {
  const all = state.recipes || [];
  if (!all.length) {
    rView.innerHTML = `
      <div class="empty-big">
        <div class="emoji">📖</div>
        <h2>Your recipe box is empty</h2>
        <p>Paste a link from a recipe website, or type in a family favourite.</p>
        <div class="row"><button class="k-btn primary" data-act="add">${IC.plus} Add a recipe</button></div>
      </div>`;
    rView.querySelector('[data-act=add]').onclick = openAddSheet;
    return;
  }
  const tagCount = {};
  all.forEach(r => (r.tags || []).forEach(t => { tagCount[t] = (tagCount[t] || 0) + 1; }));
  const topTags = Object.entries(tagCount).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([t]) => t);
  const filters = [['all', 'All'], ['fav', '♥ Favourites'], ['ready', '✓ Ready to make'], ['quick', '⏱ Under 30 min'], ...topTags.map(t => ['tag:' + t, t])];
  const q = state.search.trim().toLowerCase();
  const shown = all.filter(r => {
    if (q && !(`${r.title} ${(r.tags || []).join(' ')} ${r.sourceName || ''}`.toLowerCase().includes(q))) return false;
    if (state.filter === 'fav') return r.favorite;
    if (state.filter === 'ready') return r.status === 'ready' && r.ingredientCount && r.missingCount === 0;
    if (state.filter === 'quick') return r.totalMin && r.totalMin <= 30;
    if (state.filter.startsWith('tag:')) return (r.tags || []).includes(state.filter.slice(4));
    return true;
  });
  // Favourites first, then most recently changed
  shown.sort((a, b) => (b.favorite - a.favorite) || (b.updatedAt || '').localeCompare(a.updatedAt || ''));

  rView.innerHTML = `
    <div class="page-head">
      <div class="search-wrap">${IC.search}<input class="k-input" id="r-search" type="search" placeholder="Search ${all.length} recipe${all.length === 1 ? '' : 's'}…" value="${esc(state.search)}" autocomplete="off"></div>
      <button class="k-btn primary" data-act="add">${IC.plus.replace('<svg', '<svg width="18" height="18"')} Add</button>
    </div>
    <div class="chips">${filters.map(([k, label]) => `<button class="chip${state.filter === k ? ' on' : ''}" data-filter="${esc(k)}">${esc(label)}</button>`).join('')}</div>
    ${tonightHtml()}
    ${(() => {
      const ok = all.filter(r => r.status === 'ready' && r.ingredientCount);
      const ready = ok.filter(r => r.missingCount === 0).length, one = ok.filter(r => r.missingCount === 1).length;
      return ok.length ? `<a class="ideas-banner" href="#/ideas"><span class="ib-ico">✨</span><span><b>What can I make?</b><span>${ready ? `${ready} ready now` : 'See what’s close'}${one ? ` · ${one} need just one thing` : ''}</span></span><span class="ib-go">›</span></a>` : '';
    })()}
    ${shown.length ? `<div class="recipe-grid">${shown.map(cardHtml).join('')}</div>`
      : `<div class="empty-big"><div class="emoji">🔍</div><h2>Nothing here yet</h2><p>${state.filter === 'fav' ? 'Tap the heart on a recipe to keep it here.' : state.filter === 'ready' ? "Nothing can be made with only what's in the pantry yet." : 'Try a different search.'}</p></div>`}`;

  const search = $('#r-search', rView);
  search.oninput = () => { state.search = search.value; const pos = search.selectionStart; renderRecipes(); const s = $('#r-search', rView); s.focus(); s.setSelectionRange(pos, pos); };
  rView.querySelector('[data-act=add]').onclick = openAddSheet;
  rView.querySelectorAll('[data-filter]').forEach(b => b.onclick = () => { state.filter = b.dataset.filter; renderRecipes(); });
  rView.querySelectorAll('.r-card').forEach(c => c.onclick = e => {
    const fav = e.target.closest('.r-fav');
    if (fav) { e.stopPropagation(); toggleFav(c.dataset.id); return; }
    go('#/recipe/' + c.dataset.id);
  });
}

function cardHtml(r) {
  let status;
  if (r.status === 'importing') status = `<div class="r-status busy"><span class="spin" style="width:12px;height:12px;border-width:2px"></span> Importing…</div>`;
  else if (r.status === 'failed') status = `<div class="r-status bad">Import failed</div>`;
  else if (!r.ingredientCount) status = `<div class="r-status muted">No ingredients yet</div>`;
  else if (r.missingCount === 0) status = `<div class="r-status ok">✓ Ready to make</div>`;
  else status = `<div class="r-status miss">Missing ${r.missingCount}</div>`;
  const time = fmtMin(r.totalMin);
  return `<div class="r-card" role="button" tabindex="0" data-id="${r.id}">
    <div class="r-thumb${r.status === 'importing' ? ' shimmer' : ''}">
      ${r.image ? `<img src="${esc(r.image)}" alt="" loading="lazy">` : `<div class="r-ph" style="background:${tint(r.title)}">${emojiFor(r.title)}</div>`}
      <button class="r-fav${r.favorite ? ' on' : ''}" aria-label="${r.favorite ? 'Remove from' : 'Add to'} favourites">${r.favorite ? IC.heart : IC.heartO}</button>
      ${time ? `<span class="r-time">${IC.clock} ${time}</span>` : ''}
    </div>
    <div class="r-body"><div class="r-title">${esc(r.title)}</div>${status}</div>
  </div>`;
}

async function toggleFav(id) {
  const r = state.recipes?.find(x => x.id === id);
  const cur = state.current?.id === id ? state.current : null;
  const next = !(r?.favorite ?? cur?.favorite);
  if (r) r.favorite = next;
  if (cur) cur.favorite = next;
  rerender();
  try { await req('POST', `/api/recipes/${id}/favorite`, { favorite: next }); note(next ? 'Added to favourites' : 'Removed from favourites'); }
  catch (e) { note(e.message); }
}

// ── Add a recipe ─────────────────────────────────────────────────────────────
function openAddSheet() {
  const sheet = openSheet(`
    <h2>Add a recipe</h2>
    <p class="sub">Paste a link, snap a cookbook page, or type it in.</p>
    <div class="option" style="cursor:default;flex-wrap:wrap">
      <div class="o-ico">🔗</div>
      <div style="flex:1;min-width:180px"><b>From a link</b><span>Recipe websites, TikTok, Instagram, YouTube</span></div>
      <form class="url-row" id="imp-form" style="width:100%">
        <input class="k-input" id="imp-url" type="url" inputmode="url" placeholder="https://…" autocomplete="off" required>
        <button class="k-btn primary" id="imp-go" type="submit">Import</button>
      </form>
      <div id="imp-msg" style="width:100%"></div>
    </div>
    <button class="option" id="photo-it">
      <div class="o-ico" style="background:var(--syncing-s)">📷</div>
      <div><b>Photo of a recipe</b><span>Cookbook page or handwritten card (up to 4 photos)</span></div>
    </button>
    <input type="file" id="photo-file" accept="image/*" multiple hidden>
    <button class="option" id="paste-it">
      <div class="o-ico" style="background:var(--pending-s)">📋</div>
      <div><b>Paste recipe text</b><span>Copied from a website, email or message</span></div>
    </button>
    <button class="option" id="type-it">
      <div class="o-ico" style="background:var(--warm-s)">✍️</div>
      <div><b>Type it in</b><span>Family recipes in your head</span></div>
    </button>`);
  const input = $('#imp-url', sheet);
  $('#paste-it', sheet).onclick = openPasteSheet;
  const pf = $('#photo-file', sheet);
  $('#photo-it', sheet).onclick = () => pf.click();
  pf.onchange = () => uploadRecipePhotos([...pf.files].slice(0, 4));
  // Pre-fill from the clipboard when it holds a link (only if the browser allows it quietly)
  navigator.clipboard?.readText?.().then(t => { if (/^https?:\/\/\S+$/.test(t.trim()) && !input.value) input.value = t.trim(); }).catch(() => {});
  $('#type-it', sheet).onclick = () => { closeSheet(); go('#/edit/new'); };
  $('#imp-form', sheet).onsubmit = async e => {
    e.preventDefault();
    const btn = $('#imp-go', sheet), msg = $('#imp-msg', sheet);
    btn.disabled = true; btn.innerHTML = '<span class="spin"></span> Reading…'; msg.innerHTML = '';
    try {
      const r = await req('POST', '/api/recipes/import', { url: input.value.trim() });
      state.recipes = null;
      closeSheet();
      note(r.existing ? 'You already have this one' : r.queued ? "Importing in Chrome — it'll be ready in about 15 minutes" : 'Recipe imported');
      go('#/recipe/' + r.recipe.id);
    } catch (err) {
      msg.innerHTML = `<div class="err-box">${esc(err.message)}</div>`;
      btn.disabled = false; btn.textContent = 'Import';
    }
  };
  setTimeout(() => input.focus(), 250);
}

function openPasteSheet() {
  const sheet = openSheet(`
    <h2>Paste recipe text</h2>
    <p class="sub">Paste the whole thing: name, ingredients and steps. Tidy text is split right away; messy text is tidied up by Claude within about 15 minutes.</p>
    <textarea class="k-textarea" id="paste-text" rows="10" placeholder="Grandma's Banana Bread&#10;&#10;Ingredients&#10;3 ripe bananas&#10;...&#10;&#10;Directions&#10;1. Preheat the oven..."></textarea>
    <div id="paste-msg"></div>
    <div class="sheet-foot"><button class="k-btn soft" data-x>Cancel</button><button class="k-btn primary" id="paste-go">Import</button></div>`);
  $('[data-x]', sheet).onclick = closeSheet;
  const ta = $('#paste-text', sheet);
  navigator.clipboard?.readText?.().then(t => { if (t && t.length > 40 && !ta.value) ta.value = t; }).catch(() => {});
  $('#paste-go', sheet).onclick = async e => {
    const btn = e.currentTarget;
    btn.disabled = true; btn.innerHTML = '<span class="spin"></span>';
    try {
      const r = await req('POST', '/api/recipes/import-text', { text: ta.value });
      state.recipes = null; closeSheet();
      note(r.queued ? 'Claude will tidy this up within about 15 minutes' : 'Recipe imported — check it over');
      go('#/recipe/' + r.recipe.id);
    } catch (err) {
      $('#paste-msg', sheet).innerHTML = `<div class="err-box">${esc(err.message)}</div>`;
      btn.disabled = false; btn.textContent = 'Import';
    }
  };
  setTimeout(() => ta.focus(), 250);
}

async function uploadRecipePhotos(files) {
  if (!files.length) return;
  closeSheet();
  note(`Uploading ${files.length} photo${files.length > 1 ? 's' : ''}…`);
  let id = null;
  try {
    for (let i = 0; i < files.length; i++) {
      const blob = await shrinkImage(files[i], 2200, 0.88);
      const q = new URLSearchParams();
      if (id) q.set('id', id);
      if (i === files.length - 1) q.set('last', '1');
      const res = await fetch(`/api/recipes/import-photo?${q}`, { method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: blob });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Upload failed');
      id = data.recipe.id;
    }
    state.recipes = null;
    note('Got it — Claude will read the photo within about 15 minutes');
    go('#/recipe/' + id);
  } catch (e) { note(e.message); }
}

// ── Recipe page ──────────────────────────────────────────────────────────────
const dView = document.getElementById('view-recipe');

async function showRecipe(id, keepScale) {
  if (!keepScale || state.current?.id !== id) {
    dView.innerHTML = `<div class="r-layout"><div><div class="r-hero shimmer"></div></div><div></div></div>`;
  }
  try {
    const r = await req('GET', `/api/recipes/${id}`);
    if (!keepScale || state.current?.id !== id) state.servings = r.servings || null;
    state.current = r;
    renderRecipe();
  } catch (e) {
    dView.innerHTML = `<div class="empty-big"><div class="emoji">🤔</div><h2>Recipe not found</h2><p>${esc(e.message)}</p><div class="row"><a class="k-btn soft" href="#/recipes">Back to recipes</a></div></div>`;
  }
}

function scaleNow() { const r = state.current; return r?.servings && state.servings ? state.servings / r.servings : 1; }

function renderRecipe() {
  const r = state.current;
  if (!r) return;
  const scale = scaleNow();
  const ings = r.ingredients || [];
  const real = ings.filter(i => !i.header);
  const missing = real.filter(i => !i.have);
  const haveN = real.length - missing.length;
  const done = state.doneSteps[r.id] || (state.doneSteps[r.id] = new Set());
  const meta = [['Prep', fmtMin(r.prepMin)], ['Cook', fmtMin(r.cookMin)], ['Total', fmtMin(r.totalMin)]];

  let stepNo = 0;
  const importing = r.status === 'importing', failed = r.status === 'failed';

  dView.innerHTML = `
    <div class="r-top">
      <button class="back" data-act="back">${IC.back.replace('<svg', '<svg width="22" height="22"')} Recipes</button>
      <span class="spacer"></span>
      <button class="icon-btn" data-act="fav" aria-label="Favourite" style="color:${r.favorite ? 'var(--heart)' : 'var(--fg)'}">${r.favorite ? IC.heart : IC.heartO}</button>
      <button class="icon-btn" data-act="edit" aria-label="Edit">${IC.edit}</button>
      <button class="icon-btn" data-act="more" aria-label="More">${IC.more}</button>
    </div>
    <div class="r-layout">
      <div class="r-side">
        ${r.image ? `<img class="r-hero" src="${esc(r.image)}" alt="">` : `<div class="r-hero ph" style="background:${tint(r.title)}">${emojiFor(r.title)}</div>`}
        <h1 class="r-h1">${esc(r.title)}</h1>
        ${r.sourceUrl ? `<div class="r-source">from <a href="${esc(r.sourceUrl)}" target="_blank" rel="noopener">${esc(r.sourceName || 'the web')} ↗</a></div>` : ''}
        ${r.description ? `<p class="r-desc">${esc(r.description)}</p>` : ''}
        ${meta.some(m => m[1]) ? `<div class="r-meta">${meta.map(([k, v]) => `<div><b>${v || '—'}</b><span>${k}</span></div>`).join('')}</div>` : ''}
        ${r.madeCount ? `<div class="r-made">🍳 Made ${r.madeCount === 1 ? 'once' : r.madeCount + ' times'} · last ${ago(r.lastMadeAt)}</div>` : ''}
        ${r.tags?.length ? `<div class="r-tags">${r.tags.map(t => `<span class="chip static">${esc(t)}</span>`).join('')}</div>` : ''}

        ${importing ? `<div class="card" style="margin-top:16px;display:flex;gap:12px;align-items:flex-start"><span class="spin" style="color:var(--syncing);flex-shrink:0;margin-top:3px"></span><div><b>${{ social: 'Reading the post…', text: 'Tidying up your text…', photo: r.importReady === false ? 'Uploading photos…' : `Reading your photo${r.importPhotos > 1 ? 's' : ''}…` }[r.importKind] || 'Importing in Chrome…'}</b><p class="muted" style="margin:6px 0 0">${{ social: "Claude is reading the post's caption in your Chrome and writing out the recipe.", text: 'Claude is sorting it into ingredients and steps.', photo: 'Claude is reading the recipe off the picture.' }[r.importKind] || "This website doesn't let apps read it directly, so it's being read in your Chrome."} It'll be ready within about 15 minutes. You can leave this page.</p></div></div>` : ''}
        ${failed ? `<div class="card" style="margin-top:16px"><b style="color:var(--failed)">Import didn't work</b><p class="muted" style="margin:6px 0 12px">${esc(r.importError || '')}</p><div class="r-actions"><button class="k-btn soft" data-act="retry">Try again</button><button class="k-btn outline" data-act="edit">Type it in</button></div></div>` : ''}

        ${real.length ? `
        <div class="card" style="margin-top:16px">
          <div class="card-head">
            <h2 class="card-title">Ingredients</h2>
            ${r.servings ? `<div class="servings"><button data-act="less" aria-label="Fewer servings">−</button><span>${state.servings} serving${state.servings === 1 ? '' : 's'}</span><button data-act="more-serv" aria-label="More servings">+</button></div>` : ''}
          </div>
          <div class="have-sum">${haveN} of ${real.length} at home${scale !== 1 ? ` · amounts ×${fmtQty(scale)}` : ''}</div>
          <div class="have-bar"><i style="width:${Math.round(haveN / real.length * 100)}%"></i></div>
          <ul class="ing-list">${ings.map((i, idx) => i.header ? `<li class="ing-head">${esc(i.header)}</li>` : `
            <li class="ing ${i.always ? 'always' : i.have ? 'have' : 'miss'}" data-idx="${idx}">
              <span class="ing-dot">${i.have ? IC.check : ''}</span>
              <span class="ing-text">${amount(i, scale) ? `<span class="ing-amt">${esc(amount(i, scale))}</span> ` : ''}<span class="ing-name">${esc(i.name)}</span>${i.note ? `<span class="ing-note">, ${esc(i.note)}</span>` : ''}</span>
              ${i.always ? '' : `<span class="ing-tag">${i.have ? 'Have' : 'Need'}</span>`}
            </li>`).join('')}</ul>
          ${missing.length ? `<button class="k-btn warm block" data-act="add-missing" style="margin-top:14px">${IC.cart} Add ${missing.length} missing to list</button>`
            : `<div class="all-set">🎉 You have everything for this one</div>`}
          <p class="k-help" style="text-align:center">Tap an ingredient to mark it as at home or used up.</p>
        </div>` : ''}
      </div>

      <div>
        ${r.steps?.length ? `
        <button class="k-btn primary block cook-cta" data-act="cook">👩‍🍳 Start cooking <span class="muted-light">step by step, with timers</span></button>
        <div class="card">
          <div class="card-head"><h2 class="card-title">Steps</h2>${done.size ? `<button class="chip" data-act="reset-steps" style="min-height:30px;font-size:13px">Reset</button>` : ''}</div>
          <ol class="steps">${r.steps.map((s, i) => typeof s === 'object' ? `<li class="step-head">${esc(s.header)}</li>` : `<li class="step${done.has(i) ? ' done' : ''}" data-step="${i}" data-n="${++stepNo}"><p>${esc(s)}</p></li>`).join('')}</ol>
          <p class="k-help" style="text-align:center">Tap a step to tick it off as you go.</p>
        </div>` : ''}
        ${r.notes ? `<div class="card"><h2 class="card-title" style="margin-bottom:8px">Notes</h2><p class="notes">${esc(r.notes)}</p></div>` : ''}
        ${!importing ? `<div class="r-actions"><button class="k-btn outline" data-act="plan">${IC.cal} Add to plan</button><button class="k-btn primary" data-act="made">🍳 I made this</button></div>` : ''}
      </div>
    </div>`;

  dView.onclick = onRecipeClick;
}

async function onRecipeClick(e) {
  const r = state.current;
  const act = e.target.closest('[data-act]')?.dataset.act;
  const ingEl = e.target.closest('.ing');
  const stepEl = e.target.closest('.step');
  if (act === 'back') return go('#/recipes');
  if (act === 'fav') return toggleFav(r.id);
  if (act === 'edit') return go('#/edit/' + r.id);
  if (act === 'more') return openMoreSheet();
  if (act === 'retry') { await req('POST', `/api/recipes/${r.id}/retry-import`); state.recipes = null; return showRecipe(r.id); }
  if (act === 'less' || act === 'more-serv') {
    state.servings = Math.max(1, Math.min(99, state.servings + (act === 'less' ? -1 : 1)));
    return renderRecipe();
  }
  if (act === 'add-missing') return openAddMissingSheet();
  if (act === 'cook') return go('#/cook/' + r.id);
  if (act === 'made') return openMadeSheet();
  if (act === 'plan') return openPlanDaySheet(r, state.servings);
  if (act === 'reset-steps') { state.doneSteps[r.id] = new Set(); return renderRecipe(); }
  if (stepEl) {
    const set = state.doneSteps[r.id];
    const i = +stepEl.dataset.step;
    set.has(i) ? set.delete(i) : set.add(i);
    stepEl.classList.toggle('done');
    return;
  }
  if (ingEl) {
    const ing = r.ingredients[+ingEl.dataset.idx];
    if (!ing || ing.always) return;
    if (ing.have) {
      const ids = ing.pantryIds || [];
      if (!ids.length) return;
      const removed = state.pantry?.filter(p => ids.includes(p.id)) || [];
      await req('DELETE', `/api/pantry/${ids.join(',')}`);
      note(`Marked ${removed.map(p => p.name).join(' & ') || ing.name} as used up`, { label: 'Undo', run: async () => { await req('POST', '/api/pantry', { names: removed.map(p => p.name) }); } });
    } else {
      await req('POST', '/api/pantry', { name: ing.name });
      note(`${ing.name} is in the pantry now`);
    }
    // pantry-updated (SSE) refreshes the page; refresh here too in case SSE is slow
    await loadPantry().catch(() => {});
    showRecipe(r.id, true);
  }
}

function openAddMissingSheet() {
  const r = state.current, scale = scaleNow();
  const real = r.ingredients.filter(i => !i.header && !i.always);
  const missing = real.filter(i => !i.have), have = real.filter(i => i.have);
  const row = (i, checked) => `<div class="check-row"><input type="checkbox" ${checked ? 'checked' : ''} aria-label="Add ${esc(shopName(i, scale))}"><span class="cr-text"><input class="cr-edit" value="${esc(shopName(i, scale))}" aria-label="Name on the list"><span class="cr-sub">${esc(amount(i, scale) ? amount(i, scale) + ' in the recipe' : 'for the recipe')}</span></span></div>`;
  const sheet = openSheet(`
    <h2>Add to grocery list</h2>
    <p class="sub">Untick anything you already have. Tap a name to change it (e.g. drop a brand). They'll be added for “${esc(r.title)}”.</p>
    <div class="check-list">${missing.map(i => row(i, true)).join('')}</div>
    ${have.length ? `<details style="margin-top:12px"><summary class="muted" style="cursor:pointer;font-size:14px;padding:6px 0">Also at home (${have.length}) — add any you're low on</summary><div class="check-list">${have.map(i => row(i, false)).join('')}</div></details>` : ''}
    <div class="sheet-foot"><button class="k-btn soft" data-x>Cancel</button><button class="k-btn warm" id="am-go">Add to list</button></div>`);
  const btn = $('#am-go', sheet);
  const count = () => { const n = sheet.querySelectorAll('input[type=checkbox]:checked').length; btn.textContent = n ? `Add ${n} to list` : 'Nothing selected'; btn.disabled = !n; };
  sheet.addEventListener('change', count); count();
  // Tapping the row (not the name box) toggles it
  sheet.addEventListener('click', e => { const row = e.target.closest('.check-row'); if (row && !e.target.closest('input')) { const cb = row.querySelector('input[type=checkbox]'); cb.checked = !cb.checked; count(); } });
  $('[data-x]', sheet).onclick = closeSheet;
  btn.onclick = async () => {
    const names = [...sheet.querySelectorAll('input[type=checkbox]:checked')].map(cb => cb.closest('.check-row').querySelector('.cr-edit').value.trim()).filter(Boolean);
    btn.disabled = true; btn.innerHTML = '<span class="spin"></span>';
    try {
      const res = await req('POST', `/api/recipes/${r.id}/add-to-list`, { names });
      closeSheet();
      const a = res.added.length, s = res.skipped.length;
      note(`${a ? `Added ${a} to the list` : 'Nothing new to add'}${s ? ` · ${s} already on it` : ''}`, a ? { label: 'View list', run: () => go('#/list') } : null);
    } catch (e) { note(e.message); count(); }
  };
}

function openMadeSheet() {
  const r = state.current;
  const used = r.ingredients.filter(i => !i.header && i.have && !i.always && i.pantryIds?.length);
  const sheet = openSheet(`
    <h2>Nice! 🍳</h2>
    <p class="sub">${used.length ? 'Did you use anything up? Tick it and it comes off the pantry.' : "We'll remember you made this."}</p>
    ${used.length ? `<div class="check-list">${used.map(i => `<label class="check-row"><input type="checkbox" value="${esc(i.pantryIds.join(','))}"><span class="cr-text">${esc(i.name)}</span></label>`).join('')}</div>
    <label class="check-row" style="border:none;margin-top:6px"><input type="checkbox" id="mk-list" checked><span class="cr-text">Also add used-up items to the grocery list</span></label>` : ''}
    <div class="sheet-foot"><button class="k-btn primary" id="mk-go">Done</button></div>`);
  $('#mk-go', sheet).onclick = async () => {
    const picked = [...sheet.querySelectorAll('.check-list input:checked')];
    const ids = picked.flatMap(i => i.value.split(','));
    const names = picked.map(i => i.closest('label').textContent.trim());
    try {
      await req('POST', `/api/recipes/${r.id}/made`);
      if (ids.length) await req('DELETE', `/api/pantry/${[...new Set(ids)].join(',')}`);
      if (ids.length && $('#mk-list', sheet)?.checked) await req('POST', `/api/recipes/${r.id}/add-to-list`, { names });
      closeSheet();
      note(ids.length ? `Updated the pantry (${ids.length} used up)` : 'Marked as made');
      state.recipes = null;
      await loadPantry().catch(() => {});
      showRecipe(r.id, true);
    } catch (e) { note(e.message); }
  };
}

function openMoreSheet() {
  const r = state.current;
  const sheet = openSheet(`
    <h2>${esc(r.title)}</h2>
    <div style="display:grid;gap:10px;margin-top:14px">
      ${r.sourceUrl ? `<a class="k-btn outline block" href="${esc(r.sourceUrl)}" target="_blank" rel="noopener">${IC.link} Open the original page</a>` : ''}
      <button class="k-btn outline block" data-a="edit">${IC.edit.replace('<svg', '<svg width="18" height="18"')} Edit recipe</button>
      <button class="k-btn danger block" data-a="del">Delete recipe</button>
    </div>`);
  sheet.querySelector('[data-a=edit]').onclick = () => { closeSheet(); go('#/edit/' + r.id); };
  sheet.querySelector('[data-a=del]').onclick = e => {
    const b = e.currentTarget;
    if (b.dataset.sure) {
      req('DELETE', `/api/recipes/${r.id}`).then(() => { state.recipes = null; closeSheet(); note('Recipe deleted'); go('#/recipes'); }).catch(err => note(err.message));
    } else { b.dataset.sure = '1'; b.textContent = 'Tap again to delete for good'; }
  };
}

// ── Editor ───────────────────────────────────────────────────────────────────
const eView = document.getElementById('view-edit');
let pendingPhoto = null; // Blob waiting to upload

async function showEditor(id) {
  pendingPhoto = null;
  let r = { title: '', description: '', prepMin: null, cookMin: null, totalMin: null, servings: null, ingredientLines: [], steps: [], tags: [], notes: '', sourceUrl: '', image: null };
  const isNew = !id || id === 'new';
  if (!isNew) {
    try { r = await req('GET', `/api/recipes/${id}`); } catch (e) { eView.innerHTML = `<div class="err-box">${esc(e.message)}</div>`; return; }
  }
  if (!state.recipes) loadRecipes().catch(() => {});
  const allTags = [...new Set((state.recipes || []).flatMap(x => x.tags || []))].filter(t => !(r.tags || []).includes(t)).slice(0, 12);
  const stepsText = (r.steps || []).map(s => (typeof s === 'object' ? s.header + ':' : s)).join('\n');
  eView.innerHTML = `
    <div class="r-top"><button class="back" data-act="cancel">${IC.back.replace('<svg', '<svg width="22" height="22"')} ${isNew ? 'Recipes' : 'Back'}</button></div>
    <h1 class="page-title" style="margin-bottom:14px">${isNew ? 'New recipe' : 'Edit recipe'}</h1>
    <form id="ed-form" autocomplete="off">
      <div class="ed-photo" id="ed-photo" role="button" tabindex="0">
        ${r.image ? `<img src="${esc(r.image)}" alt="">` : `<div>${IC.camera}<div style="margin-top:6px">Add a photo</div></div>`}
        <div class="ed-photo-btns">${r.image ? '<button type="button" class="k-btn soft" data-act="rm-photo" style="min-height:36px;padding:6px 12px">Remove</button>' : ''}</div>
      </div>
      <input type="file" id="ed-file" accept="image/*" hidden>

      <label class="k-label" for="ed-title">Recipe name</label>
      <input class="k-input" id="ed-title" name="title" required maxlength="160" value="${esc(r.title)}" placeholder="e.g. Grandma's lasagna">

      <div class="ed-row">
        <div><label class="k-label">Prep (min)</label><input class="k-input" name="prepMin" type="number" inputmode="numeric" min="0" value="${r.prepMin ?? ''}"></div>
        <div><label class="k-label">Cook (min)</label><input class="k-input" name="cookMin" type="number" inputmode="numeric" min="0" value="${r.cookMin ?? ''}"></div>
        <div><label class="k-label">Total (min)</label><input class="k-input" name="totalMin" type="number" inputmode="numeric" min="0" value="${r.totalMin ?? ''}" placeholder="auto"></div>
        <div><label class="k-label">Servings</label><input class="k-input" name="servings" type="number" inputmode="numeric" min="1" value="${r.servings ?? ''}"></div>
      </div>

      <label class="k-label" for="ed-ings">Ingredients</label>
      <textarea class="k-textarea" id="ed-ings" name="ingredientsText" rows="8" placeholder="2 cups flour&#10;1 tsp baking soda&#10;3 eggs&#10;Sauce:&#10;1 can crushed tomatoes">${esc((r.ingredientLines || []).join('\n'))}</textarea>
      <p class="k-help">One per line, amount first. End a line with a colon (like <b>Sauce:</b>) to start a section.</p>

      <label class="k-label" for="ed-steps">Steps</label>
      <textarea class="k-textarea" id="ed-steps" name="stepsText" rows="8" placeholder="Preheat the oven to 350°F.&#10;Mix the dry ingredients.&#10;Bake for 25 minutes.">${esc(stepsText)}</textarea>
      <p class="k-help">One step per line. Numbers at the start are fine; they're tidied up.</p>

      <label class="k-label" for="ed-tags">Tags</label>
      <input class="k-input" id="ed-tags" name="tags" value="${esc((r.tags || []).join(', '))}" placeholder="dinner, kid-friendly, freezer">
      ${allTags.length ? `<div class="chips" style="margin-top:8px;flex-wrap:wrap">${allTags.map(t => `<button type="button" class="chip add" data-tag="${esc(t)}">${esc(t)}</button>`).join('')}</div>` : ''}

      <label class="k-label" for="ed-notes">Notes</label>
      <textarea class="k-textarea" id="ed-notes" name="notes" rows="3" style="min-height:80px" placeholder="Kids loved it. Double the garlic next time.">${esc(r.notes || '')}</textarea>

      <label class="k-label" for="ed-src">Link to the original (optional)</label>
      <input class="k-input" id="ed-src" name="sourceUrl" type="url" inputmode="url" value="${esc(r.sourceUrl || '')}" placeholder="https://…">

      <div class="ed-foot"><button type="button" class="k-btn soft" data-act="cancel">Cancel</button><button type="submit" class="k-btn primary" id="ed-save">Save recipe</button></div>
    </form>`;

  const form = $('#ed-form', eView), file = $('#ed-file', eView), photo = $('#ed-photo', eView);
  let removePhoto = false;
  photo.onclick = e => { if (e.target.closest('[data-act=rm-photo]')) return; file.click(); };
  photo.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); file.click(); } };
  file.onchange = async () => {
    const f = file.files[0];
    if (!f) return;
    try {
      pendingPhoto = await shrinkImage(f);
      removePhoto = false;
      photo.innerHTML = `<img src="${URL.createObjectURL(pendingPhoto)}" alt=""><div class="ed-photo-btns"><button type="button" class="k-btn soft" data-act="rm-photo" style="min-height:36px;padding:6px 12px">Remove</button></div>`;
    } catch { note("Couldn't read that picture — try a JPEG or PNG"); }
  };
  eView.onclick = e => {
    const a = e.target.closest('[data-act]')?.dataset.act;
    if (a === 'cancel') { isNew ? go('#/recipes') : go('#/recipe/' + id); }
    if (a === 'rm-photo') { e.stopPropagation(); pendingPhoto = null; removePhoto = true; photo.innerHTML = `<div>${IC.camera}<div style="margin-top:6px">Add a photo</div></div>`; }
    const tag = e.target.closest('[data-tag]');
    if (tag) { const t = $('#ed-tags', eView); t.value = [...t.value.split(',').map(s => s.trim()).filter(Boolean), tag.dataset.tag].join(', '); tag.remove(); }
  };
  form.onsubmit = async e => {
    e.preventDefault();
    const fd = Object.fromEntries(new FormData(form));
    if (!fd.title.trim()) return;
    const btn = $('#ed-save', eView);
    btn.disabled = true; btn.innerHTML = '<span class="spin"></span> Saving…';
    try {
      const body = { ...fd, removeImage: removePhoto && !pendingPhoto };
      const saved = isNew ? await req('POST', '/api/recipes', body) : await req('PUT', `/api/recipes/${id}`, body);
      if (pendingPhoto) {
        const res = await fetch(`/api/recipes/${saved.id}/image`, { method: 'POST', headers: { 'Content-Type': pendingPhoto.type || 'image/jpeg' }, body: pendingPhoto });
        if (!res.ok) note('Saved, but the photo did not upload');
      }
      state.recipes = null;
      note(isNew ? 'Recipe saved' : 'Changes saved');
      go('#/recipe/' + saved.id);
    } catch (err) {
      note(err.message);
      btn.disabled = false; btn.textContent = 'Save recipe';
    }
  };
  if (isNew) setTimeout(() => $('#ed-title', eView).focus(), 100);
}

// Phone photos are huge: shrink to 1600px JPEG before upload.
async function shrinkImage(file, maxSide = 1600, quality = 0.85) {
  const bmp = await createImageBitmap(file);
  const s = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * s); c.height = Math.round(bmp.height * s);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  return new Promise((ok, bad) => c.toBlob(b => (b ? ok(b) : bad(new Error('encode'))), 'image/jpeg', quality));
}

// ── Pantry ───────────────────────────────────────────────────────────────────
const pView = document.getElementById('view-pantry');
const CAT_EMOJI = { 'Produce': '🥬', 'Dairy & eggs': '🥛', 'Meat & fish': '🥩', 'Bakery': '🍞', 'Frozen': '🧊', 'Spices & seasonings': '🧂', 'Baking': '🧁', 'Pantry': '🥫', 'Drinks': '🥤', 'Snacks': '🍿', 'Baby': '🍼', 'Household': '🏠', 'Other': '📦' };
const CAT_ORDER = Object.keys(CAT_EMOJI);
let pFilter = '', suggestOpen = null, suggestions = null;

async function showPantry() {
  if (!state.pantry) {
    pView.innerHTML = `<h1 class="page-title">Pantry</h1><div class="shimmer" style="height:120px;border-radius:16px;margin-top:16px"></div>`;
    try { await loadPantry(); } catch (e) { pView.innerHTML = `<div class="err-box">${esc(e.message)}</div>`; return; }
  }
  if (suggestOpen === null) suggestOpen = state.pantry.length < 12;
  if (suggestOpen && !suggestions) req('GET', '/api/pantry/suggestions').then(s => { suggestions = s; renderPantry(); }).catch(() => {});
  renderPantry();
}

function renderPantry() {
  const items = state.pantry || [];
  const f = pFilter.trim().toLowerCase();
  const shown = items.filter(p => !f || p.name.toLowerCase().includes(f));
  const groups = {};
  shown.forEach(p => (groups[p.category || 'Other'] ||= []).push(p));
  const focused = document.activeElement?.id === 'p-input';
  const sel = focused ? document.activeElement.selectionStart : null;

  pView.innerHTML = `
    <div class="page-head"><h1 class="page-title">Pantry</h1></div>
    <form class="p-add" id="p-form">
      <div class="search-wrap">${IC.search}<input class="k-input" id="p-input" placeholder="Find or add… (e.g. rice, eggs)" value="${esc(pFilter)}" autocomplete="off" enterkeyhint="done"></div>
      <button class="k-btn primary" type="submit">Add</button>
    </form>
    <div class="p-count"><span>${items.length ? `${items.length} thing${items.length === 1 ? '' : 's'} at home` : 'Nothing here yet'}</span><button type="button" data-act="suggest">${suggestOpen ? 'Hide quick add' : '+ Quick add'}</button></div>
    ${suggestOpen ? suggestHtml() : ''}
    ${!items.length && !suggestOpen ? `<div class="empty-big"><div class="emoji">🫙</div><h2>What's in your kitchen?</h2><p>Add what you have, and recipes will show what's missing. Things you buy get added on their own.</p></div>` : ''}
    ${CAT_ORDER.filter(c => groups[c]).map(c => `
      <div class="p-group">
        <h2 class="p-group-h">${CAT_EMOJI[c]} ${esc(c)} <small>${groups[c].length}</small></h2>
        <div class="p-items">${groups[c].sort((a, b) => a.name.localeCompare(b.name)).map(p => `
          <div class="p-item" data-id="${p.id}">
            <span class="p-name">${esc(p.name)}<span class="p-detail">${esc([p.detail, p.source === 'order' ? 'from Superstore order' : p.source === 'walmart' ? 'from Walmart order' : null, ago(p.stockedAt || p.addedAt)].filter(Boolean).join(' · '))}</span></span>
            <button class="p-out" data-act="out" aria-label="Used up ${esc(p.name)}">Used up</button>
          </div>`).join('')}</div>
      </div>`).join('')}
    ${f && !shown.length ? `<p class="muted" style="text-align:center;margin-top:24px">Not in the pantry. Press <b>Add</b> to add “${esc(pFilter)}”.</p>` : ''}`;

  const input = $('#p-input', pView);
  if (focused) { input.focus(); input.setSelectionRange(sel, sel); }
  input.oninput = () => { pFilter = input.value; renderPantry(); };
  $('#p-form', pView).onsubmit = async e => {
    e.preventDefault();
    const names = pFilter.split(',').map(s => s.trim()).filter(Boolean);
    if (!names.length) return;
    try { await req('POST', '/api/pantry', { names }); pFilter = ''; await loadPantry(); renderPantry(); $('#p-input', pView).focus(); note(names.length > 1 ? `Added ${names.length} things` : `Added ${names[0]}`); }
    catch (err) { note(err.message); }
  };
  pView.onclick = async e => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'suggest') { suggestOpen = !suggestOpen; if (suggestOpen) { suggestions = null; showPantry(); } else renderPantry(); return; }
    const chip = e.target.closest('[data-add]');
    if (chip) {
      chip.remove();
      try { await req('POST', '/api/pantry', { name: chip.dataset.add }); await loadPantry(); if (suggestions) { suggestions.recent = suggestions.recent.filter(x => x !== chip.dataset.add); suggestions.staples = suggestions.staples.filter(x => x !== chip.dataset.add); } renderPantry(); }
      catch (err) { note(err.message); }
      return;
    }
    if (act === 'out') {
      const row = e.target.closest('.p-item');
      const p = state.pantry.find(x => x.id === row.dataset.id);
      row.style.opacity = '.4';
      try {
        await req('DELETE', `/api/pantry/${p.id}`);
        state.pantry = state.pantry.filter(x => x.id !== p.id);
        renderPantry();
        note(`${p.name} used up`, { label: 'Add to list', run: async () => { await req('POST', '/api/items', { name: p.name }); note(`${p.name} added to the list`); } });
      } catch (err) { row.style.opacity = ''; note(err.message); }
    }
  };
}

function suggestHtml() {
  if (!suggestions) return `<div class="card p-suggest"><span class="spin" style="color:var(--muted)"></span></div>`;
  const { recent, staples } = suggestions;
  if (!recent.length && !staples.length) return `<div class="card p-suggest muted">Nothing to suggest — your pantry has the basics.</div>`;
  return `<div class="card p-suggest">
    <b>Tap what you have</b>
    ${recent.length ? `<h3>From your recent orders</h3><div class="chips">${recent.map(n => `<button class="chip add" data-add="${esc(n)}">${esc(n)}</button>`).join('')}</div>` : ''}
    ${staples.length ? `<h3>Kitchen basics</h3><div class="chips">${staples.map(n => `<button class="chip add" data-add="${esc(n)}">${esc(n)}</button>`).join('')}</div>` : ''}
  </div>`;
}

// ── Cook mode ────────────────────────────────────────────────────────────────
const cView = document.getElementById('view-cook');
const cook = { r: null, i: 0, scale: 1, steps: [], wake: null, video: null };

const NUM_WORDS = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, fifteen: 15, twenty: 20, thirty: 30, forty: 40, 'forty-five': 45, sixty: 60 };
const TIMER_VERBS = /(bake|roast|simmer|boil|cook|fry|saut[eé]|grill|broil|microwave|rest|chill|cool|refrigerate|freeze|rise|proof|soak|marinate|steep|blend|whisk|beat|knead|steam|toast|reduce|stir)/i;
// "bake 20-25 minutes", "1 hour 15 minutes", "about 30 seconds" → timers
function findTimers(text) {
  const out = [];
  const re = /(\d+(?:\.\d+)?|½|a|an|one|two|three|four|five|six|seven|eight|nine|ten|twelve|fifteen|twenty|thirty|forty(?:-five)?|sixty)(?:\s*(?:-|–|to)\s*(\d+(?:\.\d+)?))?\s*(hours?|hrs?|minutes?|mins?|seconds?|secs?)\b(?:\s*(?:and\s*)?(\d+)\s*(minutes?|mins?))?/gi;
  let m;
  while ((m = re.exec(text))) {
    const n = m[1] === '½' ? 0.5 : /^\d/.test(m[1]) ? parseFloat(m[1]) : NUM_WORDS[m[1].toLowerCase()];
    if (!n) continue;
    const unit = m[3].toLowerCase();
    const mult = unit.startsWith('h') ? 3600 : unit.startsWith('m') ? 60 : 1;
    let secs = n * mult, maxSecs = m[2] ? parseFloat(m[2]) * mult : null;
    if (m[4]) { secs += +m[4] * 60; if (maxSecs) maxSecs += +m[4] * 60; }
    if (secs < 10 || secs > 24 * 3600) continue;
    const before = text.slice(Math.max(0, m.index - 60), m.index);
    const verbs = [...before.matchAll(new RegExp(TIMER_VERBS, 'gi'))];
    const verb = verbs.length ? verbs[verbs.length - 1][1] : null;
    out.push({ secs: Math.round(secs), maxSecs: maxSecs ? Math.round(maxSecs) : null, text: m[0].trim(), verb: verb ? verb[0].toUpperCase() + verb.slice(1).toLowerCase() : null });
  }
  return out;
}
const fmtClock = s => { s = Math.max(0, Math.round(s)); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60; return h ? `${h}:${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}` : `${m}:${String(x).padStart(2, '0')}`; };
const fmtDur = s => s >= 3600 ? fmtMin(Math.round(s / 60)) : s >= 60 ? `${Math.round(s / 60)} min` : `${s} sec`;

// Ingredients a step mentions (by name), with scaled amounts
function stepIngredients(stepText, ings, scale) {
  const t = ' ' + stepText.toLowerCase().replace(/[^a-z\s]/g, ' ') + ' ';
  return ings.filter(i => {
    if (i.header || !i.key) return false;
    const words = i.key.split(' ');
    const last = words[words.length - 1];
    const stem = w => w.replace(/(es|s)$/, '');
    return t.includes(' ' + i.key + ' ') || (words.length <= 2 && last.length > 2 && new RegExp(`\\s${stem(last)}(s|es)?\\s`).test(t));
  }).map(i => `${amount(i, scale) ? amount(i, scale) + ' ' : ''}${i.name}`);
}

async function showCook(id, stepNo) {
  if (!state.current || state.current.id !== id) {
    try { state.current = await req('GET', `/api/recipes/${id}`); state.servings = state.current.servings || null; }
    catch { go('#/recipes'); return; }
  }
  cook.r = state.current;
  cook.scale = scaleNow();
  cook.steps = [];
  let section = null;
  for (const s of cook.r.steps || []) { if (typeof s === 'object') section = s.header; else cook.steps.push({ text: s, section }); }
  if (!cook.steps.length) { note('This recipe has no steps yet'); go('#/recipe/' + id); return; }
  cook.i = Math.min(Math.max(0, (+stepNo || 1) - 1), cook.steps.length - 1);
  keepAwake();
  renderCook();
}

function renderCook() {
  const { r, i, steps, scale } = cook;
  const s = steps[i];
  const uses = stepIngredients(s.text, r.ingredients || [], scale);
  const tms = findTimers(s.text);
  const last = i === steps.length - 1;
  cView.innerHTML = `
    <div class="cook">
      <div class="cook-top">
        <button class="icon-btn" data-c="close" aria-label="Close cook mode">${svg('M6 6l12 12M18 6L6 18')}</button>
        <div class="cook-title"><b>${esc(r.title)}</b><span>Step ${i + 1} of ${steps.length}${scale !== 1 ? ` · ${state.servings} servings` : ''}</span></div>
        <button class="k-btn soft" data-c="ings" style="min-height:40px;padding:8px 14px">Ingredients</button>
      </div>
      <div class="cook-progress">${steps.map((_, k) => `<i class="${k < i ? 'past' : k === i ? 'now' : ''}" data-c="jump" data-k="${k}"></i>`).join('')}</div>
      <div class="cook-body" id="cook-body">
        ${s.section ? `<div class="cook-section">${esc(s.section)}</div>` : ''}
        <p class="cook-text">${esc(s.text)}</p>
        ${uses.length ? `<div class="cook-uses"><span>You'll need</span>${uses.map(u => `<b>${esc(u)}</b>`).join('')}</div>` : ''}
        ${tms.length ? `<div class="cook-timers">${tms.map((t, k) => `<button class="k-btn warm" data-c="timer" data-k="${k}">⏱ Start ${esc(t.maxSecs ? `${fmtDur(t.secs)}–${fmtDur(t.maxSecs)}`.replace(/ min–/, '–') : fmtDur(t.secs))} timer</button>`).join('')}${tms.some(t => t.maxSecs) ? '<p class="k-help">Ranges start at the shorter time, so you can check early.</p>' : ''}</div>` : ''}
      </div>
      <div class="cook-nav">
        <button class="k-btn outline" data-c="prev" ${i === 0 ? 'disabled' : ''}>${IC.back.replace('<svg', '<svg width="20" height="20"')} Back</button>
        <button class="k-btn ${last ? 'warm' : 'primary'}" data-c="next">${last ? '🎉 Finish' : 'Next step'} ${last ? '' : IC.back.replace('<svg', '<svg width="20" height="20" style="transform:scaleX(-1)"')}</button>
      </div>
    </div>`;
  cView.onclick = e => {
    const c = e.target.closest('[data-c]');
    if (!c) return;
    const a = c.dataset.c;
    if (a === 'close') go('#/recipe/' + r.id);
    if (a === 'prev') cookGo(-1);
    if (a === 'next') last ? finishCooking() : cookGo(1);
    if (a === 'jump') { cook.i = +c.dataset.k; renderCook(); }
    if (a === 'ings') openCookIngredients();
    if (a === 'timer') {
      const t = tms[+c.dataset.k];
      startTimer(`${t.verb || 'Step ' + (i + 1)} · ${r.title}`, t.secs, `Step ${i + 1}: ${s.text.slice(0, 90)}${s.text.length > 90 ? '…' : ''}`);
      c.disabled = true; c.textContent = '⏱ Timer running';
    }
  };
  // Swipe between steps
  const body = $('#cook-body', cView);
  let x0 = null, y0 = null;
  body.ontouchstart = e => { x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; };
  body.ontouchend = e => {
    if (x0 == null) return;
    const dx = e.changedTouches[0].clientX - x0, dy = e.changedTouches[0].clientY - y0;
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) cookGo(dx < 0 ? 1 : -1);
    x0 = null;
  };
}
function cookGo(d) {
  const n = cook.i + d;
  if (n < 0 || n >= cook.steps.length) return;
  cook.i = n;
  history.replaceState(null, '', `#/cook/${cook.r.id}/${n + 1}`);
  renderCook();
}
document.addEventListener('keydown', e => {
  if (!document.body.classList.contains('cooking') || document.querySelector('.sheet-bg')) return;
  if (e.key === 'ArrowRight' || e.key === ' ') { e.preventDefault(); cook.i === cook.steps.length - 1 ? finishCooking() : cookGo(1); }
  if (e.key === 'ArrowLeft') cookGo(-1);
});

function openCookIngredients() {
  const r = cook.r, scale = cook.scale;
  openSheet(`<h2>Ingredients</h2><p class="sub">${state.servings ? `${state.servings} servings` : ''}</p>
    <ul class="ing-list">${(r.ingredients || []).map(i => i.header ? `<li class="ing-head">${esc(i.header)}</li>` : `<li class="ing ${i.always ? 'always' : i.have ? 'have' : 'miss'}" style="cursor:default"><span class="ing-dot">${i.have ? IC.check : ''}</span><span class="ing-text">${amount(i, scale) ? `<span class="ing-amt">${esc(amount(i, scale))}</span> ` : ''}${esc(i.name)}${i.note ? `<span class="ing-note">, ${esc(i.note)}</span>` : ''}</span></li>`).join('')}</ul>
    <div class="sheet-foot"><button class="k-btn soft" data-x>Close</button></div>`, s => { $('[data-x]', s).onclick = closeSheet; });
}

function finishCooking() {
  const id = cook.r.id;
  go('#/recipe/' + id);
  setTimeout(() => { if (state.current?.id === id) openMadeSheet(); }, 400);
}

// Keep the screen on while cooking. Browsers only allow the proper way
// (Wake Lock) on secure pages; over the home network we fall back to a tiny
// silent looping video, which phones also treat as "keep the screen on".
async function keepAwake() {
  try {
    if ('wakeLock' in navigator && window.isSecureContext) { cook.wake = await navigator.wakeLock.request('screen'); return; }
  } catch {}
  if (cook.video) return;
  try {
    const c = document.createElement('canvas'); c.width = c.height = 2;
    const ctx = c.getContext('2d');
    const stream = c.captureStream(1);
    const v = document.createElement('video');
    Object.assign(v, { muted: true, playsInline: true, loop: true });
    v.setAttribute('playsinline', ''); v.setAttribute('muted', '');
    v.style.cssText = 'position:fixed;bottom:0;left:0;width:2px;height:2px;opacity:.01;pointer-events:none';
    v.srcObject = stream;
    document.body.appendChild(v);
    let f = 0; cook.paint = setInterval(() => { ctx.fillStyle = f++ % 2 ? '#000' : '#111'; ctx.fillRect(0, 0, 2, 2); }, 1000);
    await v.play();
    cook.video = v;
  } catch {}
}
function leaveCookMode() {
  try { cook.wake?.release(); } catch {}
  cook.wake = null;
  if (cook.video) { cook.video.remove(); cook.video = null; clearInterval(cook.paint); }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && document.body.classList.contains('cooking')) keepAwake(); });

// ── Timers (keep running on every screen, survive a reload) ──────────────────
let timers = JSON.parse(localStorage.getItem('kitchen-timers') || '[]').filter(t => t.endAt > Date.now() - 3600e3);
let audioCtx = null, alarmLoop = null;
const saveTimers = () => localStorage.setItem('kitchen-timers', JSON.stringify(timers));

function startTimer(label, secs, detail) {
  // Starting a timer is a tap, which lets us unlock sound for the alarm
  try { audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)(); audioCtx.resume(); } catch {}
  timers.push({ id: Date.now().toString(36), label, detail, total: secs, endAt: Date.now() + secs * 1000, done: false });
  saveTimers(); renderTimers();
  note(`Timer started: ${fmtDur(secs)}`);
}
function beep() {
  if (!audioCtx) return;
  const t0 = audioCtx.currentTime;
  [0, 0.25, 0.5].forEach(d => {
    const o = audioCtx.createOscillator(), g = audioCtx.createGain();
    o.type = 'sine'; o.frequency.value = 880;
    g.gain.setValueAtTime(0.0001, t0 + d); g.gain.exponentialRampToValueAtTime(0.4, t0 + d + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t0 + d + 0.2);
    o.connect(g).connect(audioCtx.destination); o.start(t0 + d); o.stop(t0 + d + 0.22);
  });
}
function ringFor(t) {
  t.done = true; saveTimers();
  if (!alarmLoop) { beep(); navigator.vibrate?.([400, 200, 400, 200, 400]); alarmLoop = setInterval(() => { beep(); navigator.vibrate?.([400, 200, 400]); }, 2000); }
  openSheet(`<div style="text-align:center;padding:10px 0"><div style="font-size:56px">⏰</div><h2>Time's up!</h2><p class="sub" style="font-size:16px;color:var(--fg);font-weight:600">${esc(t.label)}</p><p class="sub">${esc(t.detail || '')}</p></div>
    <div class="sheet-foot"><button class="k-btn soft" data-a="plus">+1 min</button><button class="k-btn primary" data-a="stop">Stop alarm</button></div>`, s => {
    const stop = () => { clearInterval(alarmLoop); alarmLoop = null; timers = timers.filter(x => x.id !== t.id); saveTimers(); renderTimers(); closeSheet(); };
    s.querySelector('[data-a=stop]').onclick = stop;
    s.querySelector('[data-a=plus]').onclick = () => { stop(); startTimer(t.label, 60, t.detail); };
  });
}
function renderTimers() {
  const tray = document.getElementById('timer-tray');
  tray.hidden = !timers.length;
  tray.innerHTML = timers.map(t => {
    const left = (t.endAt - Date.now()) / 1000;
    return `<div class="timer-pill${left <= 0 ? ' ring' : left < 60 ? ' soon' : ''}" data-id="${t.id}"><span class="tp-time">${left <= 0 ? 'Done!' : fmtClock(left)}</span><span class="tp-label">${esc(t.label)}</span><button aria-label="Cancel timer" data-cancel="${t.id}">✕</button></div>`;
  }).join('');
}
document.getElementById('timer-tray').addEventListener('click', e => {
  const c = e.target.closest('[data-cancel]');
  if (c) { timers = timers.filter(t => t.id !== c.dataset.cancel); saveTimers(); renderTimers(); if (!timers.some(t => t.done)) { clearInterval(alarmLoop); alarmLoop = null; } }
});
setInterval(() => {
  if (!timers.length) return;
  for (const t of timers) if (!t.done && t.endAt <= Date.now()) ringFor(t);
  // Update the countdowns in place (no full re-render each second)
  for (const el of document.querySelectorAll('.timer-pill')) {
    const t = timers.find(x => x.id === el.dataset.id); if (!t) continue;
    const left = (t.endAt - Date.now()) / 1000;
    el.querySelector('.tp-time').textContent = left <= 0 ? 'Done!' : fmtClock(left);
    el.classList.toggle('soon', left > 0 && left < 60); el.classList.toggle('ring', left <= 0);
  }
}, 1000);
renderTimers();

// ── What can I make? ─────────────────────────────────────────────────────────
const iView = document.getElementById('view-ideas');
async function showIdeas() {
  iView.innerHTML = `<div class="shimmer" style="height:160px;border-radius:16px"></div>`;
  try { await Promise.all([loadRecipes(), loadPantry()]); } catch (e) { iView.innerHTML = `<div class="err-box">${esc(e.message)}</div>`; return; }
  const ok = (state.recipes || []).filter(r => r.status === 'ready' && r.ingredientCount);
  const by = n => ok.filter(r => r.missingCount === n).sort((a, b) => (b.favorite - a.favorite) || (a.totalMin || 999) - (b.totalMin || 999));
  const ready = by(0), one = by(1), two = by(2), more = ok.filter(r => r.missingCount > 2).length;
  const row = (r, showMissing) => `
    <div class="idea" data-id="${r.id}">
      ${r.image ? `<img src="${esc(r.image)}" alt="" loading="lazy">` : `<div class="idea-ph" style="background:${tint(r.title)}">${emojiFor(r.title)}</div>`}
      <div class="idea-body">
        <b>${r.favorite ? '<span style="color:var(--heart)">♥</span> ' : ''}${esc(r.title)}</b>
        <span class="muted">${[fmtMin(r.totalMin), `${r.ingredientCount} ingredients`].filter(Boolean).join(' · ')}</span>
        ${showMissing ? `<span class="idea-miss">Need: ${esc(r.missing.join(', '))}</span>` : ''}
      </div>
      ${showMissing ? `<button class="k-btn soft idea-add" data-add="${r.id}" aria-label="Add missing to list">${IC.cart}</button>` : ''}
    </div>`;
  const pantryN = state.pantry.length;
  iView.innerHTML = `
    <div class="r-top"><button class="back" data-i="back">${IC.back.replace('<svg', '<svg width="22" height="22"')} Recipes</button></div>
    <h1 class="page-title">What can I make?</h1>
    <p class="muted" style="margin:6px 0 4px">Based on the ${pantryN} thing${pantryN === 1 ? '' : 's'} in your pantry.${pantryN < 15 ? ' <a href="#/pantry" style="color:var(--accent);font-weight:600">Add more to the pantry</a> for better ideas.' : ''}</p>
    <div class="ideas-grid">
      <section><h2 class="idea-h">✅ Ready now <small>${ready.length}</small></h2>${ready.length ? ready.map(r => row(r, false)).join('') : '<p class="muted idea-empty">Nothing yet — check the next list for close ones.</p>'}</section>
      <section><h2 class="idea-h">🛒 Just 1 thing missing <small>${one.length}</small></h2>${one.length ? one.map(r => row(r, true)).join('') : '<p class="muted idea-empty">None right now.</p>'}</section>
      <section><h2 class="idea-h">2 things missing <small>${two.length}</small></h2>${two.length ? two.map(r => row(r, true)).join('') : '<p class="muted idea-empty">None right now.</p>'}</section>
    </div>
    ${more ? `<p class="muted" style="text-align:center;margin-top:18px">${more} other recipe${more === 1 ? ' needs' : 's need'} 3 or more things.</p>` : ''}`;
  iView.onclick = async e => {
    if (e.target.closest('[data-i=back]')) return go('#/recipes');
    const add = e.target.closest('[data-add]');
    if (add) {
      e.stopPropagation();
      const r = state.recipes.find(x => x.id === add.dataset.add);
      try {
        const full = await req('GET', `/api/recipes/${r.id}`);
        const names = full.ingredients.filter(i => !i.header && !i.have).map(i => shopName(i, 1));
        const res = await req('POST', `/api/recipes/${r.id}/add-to-list`, { names });
        note(res.added.length ? `Added ${res.added.join(', ')} to the list` : 'Already on the list', res.added.length ? { label: 'View list', run: () => go('#/list') } : null);
      } catch (err) { note(err.message); }
      return;
    }
    const card = e.target.closest('.idea');
    if (card) go('#/recipe/' + card.dataset.id);
  };
}

// ── Meal plan ────────────────────────────────────────────────────────────────
const plView = document.getElementById('view-plan');
const currentView = () => (location.hash.replace(/^#\/?/, '') || 'list').split('/')[0];
const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const todayStr = () => ymd(new Date());
function plusDays(date, n) { const d = new Date(date + 'T12:00:00'); d.setDate(d.getDate() + n); return ymd(d); }
const dayDate = s => new Date(s + 'T12:00:00');
function dayLabel(s) {
  const t = todayStr();
  if (s === t) return 'Today';
  if (s === plusDays(t, 1)) return 'Tomorrow';
  if (s === plusDays(t, -1)) return 'Yesterday';
  return dayDate(s).toLocaleDateString(undefined, { weekday: 'long' });
}
const shortDate = s => dayDate(s).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
const QUICK_MEALS = [['🥡', 'Leftovers'], ['🍕', 'Eating out'], ['🌮', 'Takeout']];

state.plan = null;      // { from, to, today, entries }
state.planFrom = null;  // first day shown
state.tonight = null;   // today's entries, for the Recipes page

async function loadPlan(from) { state.plan = await req('GET', `/api/plan?from=${from}&days=7`); }
async function loadTonight() {
  try {
    const t = todayStr();
    const d = await req('GET', `/api/plan?from=${t}&days=1`);
    const before = JSON.stringify(state.tonight);
    state.tonight = d.entries;
    return before !== JSON.stringify(state.tonight);
  } catch { return false; }
}
function tonightHtml() {
  const list = (state.tonight || []).filter(e => !e.cooked);
  if (!list.length) return '';
  const e = list[0], r = e.recipe;
  const title = r ? r.title : e.text;
  return `<a class="tonight" href="${r ? '#/recipe/' + r.id : '#/plan'}">
    ${r?.image ? `<img src="${esc(r.image)}" alt="">` : `<span class="tn-ph" style="background:${tint(title)}">${r ? emojiFor(title) : '🍽️'}</span>`}
    <span class="tn-body"><small>Tonight${list.length > 1 ? ` · +${list.length - 1} more` : ''}</small><b>${esc(title)}</b>${r ? `<span>${[fmtMin(r.totalMin), r.missingCount ? `<em>${r.missingCount} missing</em>` : '✓ Got everything'].filter(Boolean).join(' · ')}</span>` : ''}</span>
    <span class="ib-go">›</span></a>`;
}

async function showPlan(from) {
  const f = /^\d{4}-\d{2}-\d{2}$/.test(from || '') ? from : (state.planFrom || todayStr());
  state.planFrom = f;
  if (!state.plan || state.plan.from !== f) plView.innerHTML = `<div class="shimmer" style="height:200px;border-radius:16px"></div>`;
  try { await Promise.all([loadPlan(f), state.recipes ? null : loadRecipes()]); } catch (e) { plView.innerHTML = `<div class="err-box">${esc(e.message)}</div>`; return; }
  renderPlan();
}

function planEntryHtml(e, past) {
  const r = e.recipe;
  if (!r && e.recipeId) return '';
  const title = r ? r.title : e.text;
  const quick = !r && QUICK_MEALS.find(q => q[1] === e.text);
  const status = e.cooked ? '<span class="pe-ok">✓ Made</span>'
    : !r ? '' : r.status !== 'ready' ? '<span class="muted">Importing…</span>'
    : r.missingCount ? `<span class="pe-miss">${r.missingCount} missing</span>` : '<span class="pe-ok">Got everything</span>';
  return `<div class="pe${e.cooked ? ' cooked' : ''}" data-e="${e.id}">
    ${r?.image ? `<img src="${esc(r.image)}" alt="" loading="lazy">` : `<span class="pe-ph" style="background:${r ? tint(title) : 'var(--pending-s)'}">${r ? emojiFor(title) : quick ? quick[0] : '🍽️'}</span>`}
    <span class="pe-body"><b>${esc(title)}</b><span>${[r && e.servings ? `${e.servings} serving${e.servings === 1 ? '' : 's'}` : '', r ? fmtMin(r.totalMin) : '', past && !e.cooked ? '' : status].filter(Boolean).join(' · ')}</span></span>
    <span class="pe-more">${IC.more}</span>
  </div>`;
}

function renderPlan() {
  const p = state.plan, t = todayStr();
  const days = Array.from({ length: 7 }, (_, i) => plusDays(p.from, i));
  const upcoming = p.entries.filter(e => e.recipe && !e.cooked && e.date >= t);
  const missing = new Set(upcoming.flatMap(e => e.recipe.missingCount ? [e.recipe.id] : [])).size;
  plView.innerHTML = `
    <div class="plan-head">
      <div class="plan-nav">
        <button class="icon-btn" data-p="prev" aria-label="Previous week">${IC.back}</button>
        <span>${shortDate(days[0])} – ${shortDate(days[6])}</span>
        <button class="icon-btn" data-p="next" aria-label="Next week" style="transform:scaleX(-1)">${IC.back}</button>
      </div>
    </div>
    ${p.from !== t ? `<button class="chip" data-p="today" style="margin-bottom:10px">Jump to today</button>` : ''}
    <button class="shop-cta" data-p="shop" ${upcoming.length ? '' : 'disabled'}>
      <span class="sc-ico">${IC.cart.replace('width="18" height="18"', 'width="24" height="24"')}</span>
      <span><b>Shop for these meals</b><span>${upcoming.length ? `${upcoming.length} meal${upcoming.length === 1 ? '' : 's'} planned${missing ? ` · ${missing} need${missing === 1 ? 's' : ''} things` : ' · you have everything'}` : 'Plan some meals first'}</span></span>
      <span class="ib-go">›</span>
    </button>
    ${days.some(d => d >= t && !p.entries.some(e => e.date === d)) && (state.recipes || []).some(r => r.status === 'ready') ? `<button class="k-btn outline block" data-p="fill" style="margin:-6px 0 14px">✨ Fill my week <span class="muted" style="font-weight:500">— suggest dinners for empty days</span></button>` : ''}
    <div class="plan-days">${days.map(d => {
      const list = p.entries.filter(e => e.date === d);
      const past = d < t;
      return `<section class="day${d === t ? ' today' : ''}${past ? ' past' : ''}" data-day="${d}">
        <div class="day-head"><b>${dayLabel(d)}</b><span>${shortDate(d)}</span></div>
        ${list.map(e => planEntryHtml(e, past)).join('')}
        <button class="day-add" data-add="${d}">${IC.plus.replace('<svg', '<svg width="16" height="16"')} ${list.length ? 'Add another' : 'Add a meal'}</button>
      </section>`;
    }).join('')}</div>`;
  plView.onclick = onPlanClick;
}

function onPlanClick(e) {
  const p = e.target.closest('[data-p]')?.dataset.p;
  if (p === 'prev' || p === 'next') return go('#/plan/' + plusDays(state.planFrom, p === 'prev' ? -7 : 7));
  if (p === 'today') { state.planFrom = todayStr(); return go('#/plan/' + state.planFrom); }
  if (p === 'shop') return openShopSheet();
  if (p === 'fill') return openFillSheet();
  const add = e.target.closest('[data-add]');
  if (add) return openPickRecipeSheet(add.dataset.add);
  const pe = e.target.closest('[data-e]');
  if (pe) return openPlanEntrySheet(state.plan.entries.find(x => x.id === pe.dataset.e));
}

// ── Fill my week: suggest dinners for empty days ──
const NOT_DINNER = /\b(dessert|snack|appetizer|breakfast|brunch|baking|quick breads?|cookies?|drinks?|dip|side)\b/i;
function rankForWeek(exclude) {
  const recent = Date.now() - 14 * 864e5;
  return (state.recipes || []).filter(r => r.status === 'ready' && r.ingredientCount && !exclude.has(r.id))
    .filter(r => !(r.tags || []).some(t => NOT_DINNER.test(t)) && !/cookie|cake|muffin|brownie|pancake|bread|hummus|dip/i.test(r.title))
    .map(r => ({ r, score: (r.favorite ? 3 : 0) - Math.min(r.missingCount, 10) * 0.5 + (Date.parse(r.lastMadeAt || 0) < recent ? 1 : -2) + Math.random() * 1.5 }))
    .sort((a, b) => b.score - a.score).map(x => x.r);
}
function openFillSheet() {
  const p = state.plan, t = todayStr();
  const empty = Array.from({ length: 7 }, (_, i) => plusDays(p.from, i)).filter(d => d >= t && !p.entries.some(e => e.date === d));
  const used = new Set(p.entries.map(e => e.recipeId).filter(Boolean));
  let pool = rankForWeek(used);
  if (!pool.length) return note('No dinner recipes to suggest yet — add some on the Recipes tab.');
  const picks = empty.map((d, i) => ({ d, r: pool[i % pool.length], on: i < pool.length }));
  let next = picks.length;
  const sheet = openSheet(`<h2>Fill my week</h2><p class="sub">Favourites and recipes you have most things for come first. Untick a day to leave it empty, or tap Swap.</p><div id="fill-list"></div><div class="sheet-foot"><button class="k-btn soft" data-x>Cancel</button><button class="k-btn primary" id="fill-go">Add to plan</button></div>`);
  const draw = () => {
    $('#fill-list', sheet).innerHTML = picks.map((x, i) => `<div class="check-row" data-i="${i}"><input type="checkbox" ${x.on ? 'checked' : ''} aria-label="Plan ${esc(dayLabel(x.d))}"><span class="cr-text"><b style="font-size:13px;color:var(--muted)">${dayLabel(x.d)}, ${shortDate(x.d)}</b><span style="display:block;font-weight:600">${esc(x.r.title)}</span><span class="cr-sub">${[fmtMin(x.r.totalMin), x.r.missingCount ? `${x.r.missingCount} missing` : '✓ Got everything'].filter(Boolean).join(' · ')}</span></span>${pool.length > 1 ? `<button class="chip" data-swap="${i}" style="min-height:32px">Swap</button>` : ''}</div>`).join('');
    const n = picks.filter(x => x.on).length;
    const b = $('#fill-go', sheet); b.textContent = n ? `Add ${n} to plan` : 'Nothing selected'; b.disabled = !n;
  };
  draw();
  $('[data-x]', sheet).onclick = closeSheet;
  sheet.addEventListener('click', e => {
    const sw = e.target.closest('[data-swap]');
    if (sw) { const x = picks[+sw.dataset.swap]; const taken = new Set(picks.map(y => y.r.id)); let tries = 0; do { x.r = pool[next++ % pool.length]; } while (taken.has(x.r.id) && ++tries < pool.length); x.on = true; return draw(); }
    const row = e.target.closest('.check-row');
    if (row) { const x = picks[+row.dataset.i]; x.on = !x.on; draw(); }
  });
  $('#fill-go', sheet).onclick = async () => {
    const chosen = picks.filter(x => x.on);
    closeSheet();
    try {
      for (const x of chosen) await req('POST', '/api/plan', { date: x.d, recipeId: x.r.id });
      await showPlan(state.planFrom); loadTonight();
      note(`Planned ${chosen.length} dinner${chosen.length === 1 ? '' : 's'}`, { label: 'Shop for them', run: openShopSheet });
    } catch (err) { note(err.message); }
  };
}

async function addToPlan(body) {
  const e = await req('POST', '/api/plan', body);
  if (currentView() === 'plan') await showPlan(state.planFrom);
  loadTonight();
  return e;
}

function openPickRecipeSheet(date) {
  const all = [...(state.recipes || [])].filter(r => r.status !== 'failed')
    .sort((a, b) => (b.favorite - a.favorite) || (a.missingCount - b.missingCount) || a.title.localeCompare(b.title));
  const row = r => `<button class="pick" data-r="${r.id}">
      ${r.image ? `<img src="${esc(r.image)}" alt="" loading="lazy">` : `<span class="pe-ph" style="background:${tint(r.title)}">${emojiFor(r.title)}</span>`}
      <span class="pe-body"><b>${r.favorite ? '<span style="color:var(--heart)">♥</span> ' : ''}${esc(r.title)}</b><span>${[fmtMin(r.totalMin), r.status !== 'ready' ? 'Importing…' : r.missingCount ? `${r.missingCount} missing` : '✓ Got everything'].filter(Boolean).join(' · ')}</span></span>
    </button>`;
  const sheet = openSheet(`
    <h2>${dayLabel(date)}, ${shortDate(date)}</h2>
    <p class="sub">Pick a recipe, or a quick option.</p>
    <div class="chips" style="margin:0 0 12px">${QUICK_MEALS.map(([ic, t]) => `<button class="chip" data-q="${esc(t)}">${ic} ${esc(t)}</button>`).join('')}<button class="chip" data-q="">✏️ Something else</button></div>
    ${all.length > 6 ? `<div class="search-wrap" style="margin-bottom:8px">${IC.search}<input class="k-input" id="pick-search" type="search" placeholder="Search recipes…" autocomplete="off"></div>` : ''}
    <div class="pick-list" id="pick-list">${all.length ? all.map(row).join('') : '<p class="muted">No recipes yet — add some on the Recipes tab.</p>'}</div>`);
  const search = $('#pick-search', sheet);
  if (search) search.oninput = () => {
    const q = search.value.trim().toLowerCase();
    $('#pick-list', sheet).innerHTML = all.filter(r => !q || r.title.toLowerCase().includes(q) || (r.tags || []).some(t => t.includes(q))).map(row).join('') || '<p class="muted">No matches.</p>';
  };
  sheet.addEventListener('click', async e => {
    const q = e.target.closest('[data-q]');
    const pick = e.target.closest('[data-r]');
    try {
      if (q) {
        let text = q.dataset.q;
        if (!text) {
          q.outerHTML = `<form id="q-form" style="display:flex;gap:8px;width:100%"><input class="k-input" id="q-text" placeholder="e.g. Grilled cheese" maxlength="80" style="flex:1"><button class="k-btn primary">Add</button></form>`;
          const f = $('#q-form', sheet); $('#q-text', sheet).focus();
          f.onsubmit = async ev => { ev.preventDefault(); const v = $('#q-text', sheet).value.trim(); if (!v) return; closeSheet(); await addToPlan({ date, text: v }); note(`Added ${v} to ${dayLabel(date).toLowerCase() === 'today' ? 'today' : dayLabel(date)}`); };
          return;
        }
        closeSheet();
        await addToPlan({ date, text });
        note(`${text} on ${dayLabel(date)}`);
      } else if (pick) {
        const r = all.find(x => x.id === pick.dataset.r);
        closeSheet();
        await addToPlan({ date, recipeId: r.id });
        note(`${r.title} on ${dayLabel(date)}`);
      }
    } catch (err) { note(err.message); }
  });
}

function dayChips(selected, from) {
  return Array.from({ length: 14 }, (_, i) => plusDays(from, i)).map(d => {
    const n = (state.plan?.entries || []).filter(e => e.date === d).length;
    return `<button class="daychip${d === selected ? ' on' : ''}" data-d="${d}"><small>${d === todayStr() ? 'Today' : dayDate(d).toLocaleDateString(undefined, { weekday: 'short' })}</small><b>${dayDate(d).getDate()}</b>${n ? '<i></i>' : ''}</button>`;
  }).join('');
}

// From a recipe page: pick the day
async function openPlanDaySheet(r, servings) {
  const t = todayStr();
  let serv = servings || r.servings || null;
  const sheet = openSheet(`
    <h2>Add to meal plan</h2>
    <p class="sub">Which day are you making “${esc(r.title)}”?</p>
    <div class="daychips">${dayChips(null, t)}</div>
    ${serv ? `<div class="servings" style="margin:16px auto 0;width:max-content"><button data-s="-1" aria-label="Fewer servings">−</button><span id="ps-n">${serv} servings</span><button data-s="1" aria-label="More servings">+</button></div>` : ''}`);
  sheet.addEventListener('click', async e => {
    const s = e.target.closest('[data-s]');
    if (s) { serv = Math.max(1, Math.min(99, serv + +s.dataset.s)); $('#ps-n', sheet).textContent = `${serv} serving${serv === 1 ? '' : 's'}`; return; }
    const d = e.target.closest('[data-d]');
    if (!d) return;
    closeSheet();
    try {
      await addToPlan({ date: d.dataset.d, recipeId: r.id, servings: serv });
      note(`Planned for ${dayLabel(d.dataset.d) === 'Today' ? 'today' : dayLabel(d.dataset.d)}`, { label: 'View plan', run: () => { state.planFrom = todayStr(); go('#/plan/' + state.planFrom); } });
    } catch (err) { note(err.message); }
  });
}

function openPlanEntrySheet(e) {
  if (!e) return;
  const r = e.recipe;
  const title = r ? r.title : e.text;
  let serv = e.servings;
  const sheet = openSheet(`
    <h2>${esc(title)}</h2>
    <p class="sub">${dayLabel(e.date)}, ${shortDate(e.date)}</p>
    ${r ? `<div class="r-actions" style="margin:0 0 14px"><button class="k-btn outline" data-a="open">Open recipe</button>${r.status === 'ready' ? `<button class="k-btn primary" data-a="cook">👩‍🍳 Cook</button>` : ''}</div>` : ''}
    ${r && serv ? `<div class="pe-row"><span>Servings</span><div class="servings"><button data-s="-1" aria-label="Fewer servings">−</button><span id="pe-n">${serv}</span><button data-s="1" aria-label="More servings">+</button></div></div>` : ''}
    <div class="pe-row" style="display:block"><span>Move to</span><div class="daychips" style="margin-top:8px">${dayChips(e.date, e.date < todayStr() ? e.date : todayStr())}</div></div>
    <div style="display:grid;gap:10px;margin-top:16px">
      ${r ? `<button class="k-btn soft block" data-a="cooked">${e.cooked ? 'Mark as not made' : '✓ Mark as made'}</button>` : ''}
      <button class="k-btn danger block" data-a="remove">Remove from plan</button>
    </div>`);
  let servTimer;
  sheet.addEventListener('click', async ev => {
    const a = ev.target.closest('[data-a]')?.dataset.a;
    const s = ev.target.closest('[data-s]');
    const d = ev.target.closest('[data-d]');
    try {
      if (a === 'open') { closeSheet(); return go('#/recipe/' + r.id); }
      if (a === 'cook') { closeSheet(); return go('#/cook/' + r.id); }
      if (s) {
        serv = Math.max(1, Math.min(99, serv + +s.dataset.s));
        $('#pe-n', sheet).textContent = serv;
        clearTimeout(servTimer);
        servTimer = setTimeout(() => req('PATCH', `/api/plan/${e.id}`, { servings: serv }).then(() => showPlan(state.planFrom)).catch(err => note(err.message)), 500);
        return;
      }
      if (d) {
        if (d.dataset.d === e.date) return;
        closeSheet();
        await req('PATCH', `/api/plan/${e.id}`, { date: d.dataset.d });
        note(`Moved to ${dayLabel(d.dataset.d)}`);
        return showPlan(state.planFrom);
      }
      if (a === 'cooked') { closeSheet(); await req('PATCH', `/api/plan/${e.id}`, { cooked: !e.cooked }); return showPlan(state.planFrom); }
      if (a === 'remove') {
        closeSheet();
        await req('DELETE', `/api/plan/${e.id}`);
        loadTonight();
        await showPlan(state.planFrom);
        note(`Removed ${title}`, { label: 'Undo', run: () => addToPlan({ date: e.date, recipeId: e.recipeId, text: e.text, servings: e.servings }).catch(err => note(err.message)) });
      }
    } catch (err) { note(err.message); }
  });
}

function fmtAmounts(it) {
  return (it.amounts || []).filter(a => !(a.unit === '' && /^\d/.test(it.name))).map(a => {
    if (!a.unit) return `×${Math.ceil(a.qty - 0.01)}`;
    const unit = a.qty > 1 && PLURAL[a.unit] ? PLURAL[a.unit] : a.unit;
    return `${fmtQty(a.qty, a.unit)} ${unit}`;
  }).join(' + ');
}

async function openShopSheet() {
  const p = state.plan;
  const sheet = openSheet(`<h2>Shop for these meals</h2><div class="shimmer" style="height:120px;border-radius:14px;margin-top:12px"></div>`);
  let data;
  try { data = await req('GET', `/api/plan/shopping?from=${p.from}&days=7`); } catch (e) { sheet.innerHTML = `<div class="sheet-grab"></div><div class="err-box">${esc(e.message)}</div>`; return; }
  if (!sheet.isConnected) return;
  const groups = {};
  data.items.forEach((it, i) => { it.i = i; (groups[it.category] = groups[it.category] || []).push(it); });
  const row = it => `<div class="check-row${it.onList ? ' on-list' : ''}" data-i="${it.i}"><input type="checkbox" ${it.onList ? '' : 'checked'} aria-label="Add ${esc(it.name)}"><span class="cr-text"><input class="cr-edit" value="${esc(it.name)}" aria-label="Name on the list"><span class="cr-sub">${it.onList ? '<b class="ol">Already on the list</b> · ' : ''}${esc([fmtAmounts(it), 'for ' + it.recipes.join(', ')].filter(Boolean).join(' · '))}</span></span></div>`;
  sheet.innerHTML = `<div class="sheet-grab"></div>
    <h2>Shop for these meals</h2>
    <p class="sub">${data.mealCount} meal${data.mealCount === 1 ? '' : 's'} from ${dayLabel(data.from) === 'Today' ? 'today' : shortDate(data.from)} to ${shortDate(data.to)}${data.haveCount ? ` · ${data.haveCount} ingredient${data.haveCount === 1 ? ' is' : 's are'} already at home` : ''}. Untick anything you don't need; tap a name to change it.</p>
    ${data.items.length ? Object.entries(groups).map(([cat, list]) => `<div class="shop-cat">${esc(cat)}</div><div class="check-list">${list.map(row).join('')}</div>`).join('')
      : `<div class="all-set">🎉 You have everything for these meals</div>`}
    <div class="sheet-foot"><button class="k-btn soft" data-x>Close</button>${data.items.length ? `<button class="k-btn warm" id="shop-go">Add to list</button>` : ''}</div>`;
  $('[data-x]', sheet).onclick = closeSheet;
  const btn = $('#shop-go', sheet);
  if (!btn) return;
  const count = () => { const n = sheet.querySelectorAll('input[type=checkbox]:checked').length; btn.textContent = n ? `Add ${n} to list` : 'Nothing selected'; btn.disabled = !n; };
  sheet.addEventListener('change', count); count();
  sheet.addEventListener('click', e => { const r = e.target.closest('.check-row'); if (r && !e.target.closest('input')) { const cb = r.querySelector('input[type=checkbox]'); cb.checked = !cb.checked; count(); } });
  btn.onclick = async () => {
    const items = [...sheet.querySelectorAll('.check-row')].filter(r => r.querySelector('input[type=checkbox]').checked).map(r => {
      const it = data.items[+r.dataset.i];
      const recs = it.recipes;
      return { name: r.querySelector('.cr-edit').value.trim(), note: `for ${recs[0]}${recs.length > 1 ? ` +${recs.length - 1} more` : ''}` };
    }).filter(x => x.name);
    btn.disabled = true; btn.innerHTML = '<span class="spin"></span>';
    try {
      const res = await req('POST', '/api/plan/add-to-list', { items });
      closeSheet();
      const a = res.added.length, s = res.skipped.length;
      note(`${a ? `Added ${a} to the list` : 'Nothing new to add'}${s ? ` · ${s} already on it` : ''}`, a ? { label: 'View list', run: () => go('#/list') } : null);
    } catch (e) { note(e.message); count(); }
  };
}

// ── Store per item (list) ────────────────────────────────────────────────────
const STORE_NAMES = { superstore: 'Superstore', walmart: 'Walmart', auto: 'Cheapest' };
document.addEventListener('click', e => {
  const chip = e.target.closest('[data-store-item]');
  if (!chip) return;
  e.preventDefault(); e.stopPropagation();
  const item = (window.items || items).find(i => i.id === chip.dataset.storeItem);
  if (item) openStoreSheet(item);
}, true);

function openStoreSheet(item) {
  const opt = (mode, ico, title, sub) => `<button class="option${item.storeMode === mode ? ' on' : ''}" data-mode="${mode}"><span class="o-ico">${ico}</span><span><b>${title}</b><span class="muted">${sub}</span></span></button>`;
  const sheet = openSheet(`
    <h2>Where should this come from?</h2>
    <p class="sub">“${esc(item.name)}”</p>
    <div style="display:grid;gap:10px">
      ${opt('auto', '⚖️', 'Cheapest', 'Compare both stores and pick the better price')}
      ${opt('superstore', '🛒', 'Superstore', 'Always the Superstore cart')}
      ${opt('walmart', '🏬', 'Walmart', 'Always the Walmart cart')}
    </div>
    <label class="check-row" style="border:none;margin-top:10px"><input type="checkbox" id="st-always" checked><span class="cr-text">Remember this for next time</span></label>`);
  sheet.addEventListener('click', async e => {
    const b = e.target.closest('[data-mode]');
    if (!b) return;
    const always = $('#st-always', sheet).checked;
    closeSheet();
    try {
      await req('PATCH', `/api/items/${item.id}`, { store: b.dataset.mode, always });
      note(`${STORE_NAMES[b.dataset.mode]}${always ? ' — remembered' : ''}`);
    } catch (err) { note(err.message); }
  });
}

// ── Prices & savings ─────────────────────────────────────────────────────────
const prView = document.getElementById('view-prices');
let priceSearch = '';
async function showPrices() {
  prView.innerHTML = `<div class="shimmer" style="height:160px;border-radius:16px"></div>`;
  let d;
  try { d = await req('GET', '/api/prices'); } catch (e) { prView.innerHTML = `<div class="err-box">${esc(e.message)}</div>`; return; }
  state.priceData = d;
  renderPrices();
}
function priceCell(p, cheaper) {
  if (!p) return `<span class="muted">—</span>`;
  return `<span class="pc${cheaper ? ' win' : ''}"><b>$${p.price.toFixed(2)}</b>${p.unitText ? `<small>${esc(p.unitText)}</small>` : ''}${p.onSale ? '<small class="sale">sale</small>' : ''}</span>`;
}
// The server works out which store is cheaper (it compares package sizes)
const cheaperOf = k => (state.priceData?.cheaper || {})[k] || null;
function renderPrices() {
  const d = state.priceData;
  const q = priceSearch.trim().toLowerCase();
  const rows = Object.entries(d.prices).map(([k, r]) => [r.name || k, r, k]).filter(([k]) => !q || k.toLowerCase().includes(q))
    .sort((a, b) => Math.max(Date.parse(b[1].superstore?.at || 0), Date.parse(b[1].walmart?.at || 0)) - Math.max(Date.parse(a[1].superstore?.at || 0), Date.parse(a[1].walmart?.at || 0)));
  const prefs = Object.entries(d.prefs).sort((a, b) => a[0].localeCompare(b[0]));
  const c = d.cfg;
  const focused = document.activeElement?.id === 'pr-search';
  prView.innerHTML = `
    <div class="r-top"><button class="back" data-pr="back">${IC.back.replace('<svg', '<svg width="22" height="22"')} List</button></div>
    <div class="save-card">
      <div><small>Saved this month</small><b>$${d.savings.month.toFixed(2)}</b><span>${d.savings.monthCount} item${d.savings.monthCount === 1 ? '' : 's'} bought at the cheaper store${d.savings.total > d.savings.month ? ` · $${d.savings.total.toFixed(2)} all time` : ''}</span></div>
      <span class="save-ico">💰</span>
    </div>
    <p class="muted rules">Items are compared unless you pick a store. It switches to the cheaper store when that's at least ${Math.round(c.switchPct * 100)}% or $${c.switchDollars.toFixed(2)} less, comparing the price per 100 g / 100 ml / item when package sizes differ. Prices come from the cart task as it shops and are reused for ${c.freshDays} days.</p>

    <div class="card">
      <div class="card-head"><h2 class="card-title">Price book</h2><span class="muted" style="font-size:13px">${Object.keys(d.prices).length} products</span></div>
      ${Object.keys(d.prices).length ? `<div class="search-wrap" style="margin-bottom:8px">${IC.search}<input class="k-input" id="pr-search" type="search" placeholder="Find a product…" value="${esc(priceSearch)}" autocomplete="off"></div>
      <div class="pb-head"><span>Product</span><span>Superstore</span><span>Walmart</span></div>
      ${rows.map(([k, r, pk]) => { const ch = cheaperOf(pk); return `<div class="pb-row"><span class="pb-name">${esc(k)}<small>${esc((r[ch || 'superstore'] || r.walmart || {}).product || '')}</small></span>${priceCell(r.superstore, ch === 'superstore')}${priceCell(r.walmart, ch === 'walmart')}</div>`; }).join('') || '<p class="muted">No matches.</p>'}`
      : `<p class="muted" style="margin:0">Empty for now. Prices are saved each time the cart task adds or compares something, so this fills up as you shop.</p>`}
    </div>

    <div class="card">
      <div class="card-head"><h2 class="card-title">Always from…</h2></div>
      ${prefs.length ? prefs.map(([k, m]) => `<div class="pref-row"><span>${esc(k)}</span><select class="k-input pref-sel" data-pref="${esc(k)}">${['auto', 'superstore', 'walmart'].map(o => `<option value="${o}"${o === m ? ' selected' : ''}>${STORE_NAMES[o]}</option>`).join('')}<option value="clear">Forget</option></select></div>`).join('')
        : `<p class="muted" style="margin:0">Nothing saved yet. Tap the store button on a list item to pick a store and remember it.</p>`}
    </div>

    ${d.savings.recent.length ? `<div class="card"><h2 class="card-title" style="margin-bottom:6px">Recent savings</h2>${d.savings.recent.map(x => `<div class="pref-row"><span>${esc(x.product)} <small class="muted">${ago(x.at)}</small></span><span class="win-txt">${STORE_NAMES[x.store]} · saved $${x.saved.toFixed(2)}</span></div>`).join('')}</div>` : ''}`;
  const sr = $('#pr-search', prView);
  if (sr) { sr.oninput = () => { priceSearch = sr.value; renderPrices(); }; if (focused) { sr.focus(); sr.setSelectionRange(sr.value.length, sr.value.length); } }
  prView.onclick = e => { if (e.target.closest('[data-pr=back]')) go('#/list'); };
  prView.querySelectorAll('[data-pref]').forEach(sel => sel.onchange = async () => {
    try { await req('POST', '/api/store-prefs', { product: sel.dataset.pref, mode: sel.value }); note(sel.value === 'clear' ? 'Forgotten' : `Saved: ${STORE_NAMES[sel.value]}`); showPrices(); } catch (err) { note(err.message); }
  });
}

// ── Costco recommendations ───────────────────────────────────────────────────
const coView = document.getElementById('view-costco');
const DIM_TXT = { g: '100 g', ml: '100 ml', each: 'item' };
const money2 = v => '$' + Number(v).toFixed(2);
async function showCostco() {
  if (!state.costco) coView.innerHTML = `<div class="shimmer" style="height:160px;border-radius:16px"></div>`;
  try { state.costco = await req('GET', '/api/costco'); } catch (e) { coView.innerHTML = `<div class="err-box">${esc(e.message)}</div>`; return; }
  renderCostco();
}
function coName(t) { return t.charAt(0).toUpperCase() + t.slice(1); }
function coUsual(r) {
  if (!r.ours) return '';
  return `${STORE_NAMES[r.ours.store] || r.ours.store}: ${esc(r.ours.product || '')} · ${money2(r.ours.price)}${r.ours.sizeFrom ? ` <span class="muted">(size taken from “${esc(r.ours.sizeFrom)}”)</span>` : ''}`;
}
function coCompare(r) {
  const c = r.compare;
  if (!c) return '';
  const per = DIM_TXT[c.dim];
  const store = STORE_NAMES[r.ours.store] || r.ours.store;
  return `${money2(c.costcoUnit)} per ${per} at Costco vs ${money2(c.ourUnit)} at ${store}`;
}
function coRow(r, extra = '') {
  const cp = r.costco;
  const src = cp.priceSource === 'receipt' ? 'from receipt' : cp.priceSource === 'typed' ? 'typed in' : cp.priceSource === 'costco.ca' ? 'costco.ca online price' : '';
  const packs = r.compare && r.compare.packs >= 1.5 ? ` · Costco pack is about ${Math.round(r.compare.packs * 10) / 10}× yours` : '';
  return `<div class="co-row" data-term="${esc(r.term)}">
    <div class="co-main">
      <div class="co-name">${esc(coName(r.term))}${r.perishable ? ' <span class="co-tag">spoils fast</span>' : ''}</div>
      ${cp.product ? `<small>Costco: ${cp.url ? `<a href="${esc(cp.url)}" target="_blank" rel="noopener">${esc(cp.product)}</a>` : esc(cp.product)}${cp.price ? ` · <b>${money2(cp.price)}</b>${src ? ` <span class="muted">(${src})</span>` : ''}` : ''}</small>` : ''}
      ${r.ours ? `<small>Usual — ${coUsual(r)}</small>` : ''}
      ${r.compare ? `<small>${coCompare(r)}${packs}</small>` : ''}
      <small class="muted">Bought ${r.count}× · about ${r.perYear < 1 ? 'once' : Math.round(r.perYear) + ' times'} a year</small>
      ${extra}
    </div>
    <div class="co-side">
      ${r.status === 'costco' ? `<span class="co-pct">${Math.round(r.compare.pct * 100)}% less</span>${r.yearly ? `<span class="win-txt">~${money2(r.yearly)}/yr</span>` : ''}` : ''}
      ${r.status === 'not-worth' && r.compare ? `<span class="muted co-small">${r.compare.pct > 0 ? Math.round(r.compare.pct * 100) + '% less' : Math.round(-r.compare.pct * 100) + '% more'}</span>` : ''}
      <button class="co-btn" data-co="edit">${cp.price ? 'Edit' : 'Add price'}</button>
      <button class="co-btn quiet" data-co="${r.dismissed ? 'unhide' : 'hide'}">${r.dismissed ? 'Show' : 'Hide'}</button>
    </div>
  </div>`;
}
function renderCostco() {
  const d = state.costco;
  const vis = d.rows.filter(r => !r.dismissed);
  const by = s => vis.filter(r => r.status === s);
  const worth = by('costco'), need = [...by('need-price'), ...by('sizes')], waitUsual = by('no-usual'), notWorth = by('not-worth');
  const looking = by('looking'), notFound = by('not-found'), hidden = d.rows.filter(r => r.dismissed);
  const sm = d.summary;
  const pending = d.receipts.filter(r => r.status === 'waiting' || r.status === 'uploading').length;
  coView.innerHTML = `
    <div class="co-card">
      <div><small>Could save at Costco</small><b>${sm.yearly ? `~${money2(sm.yearly)}<em>/yr</em>` : '—'}</b>
      <span>${sm.worth ? `${sm.worth} item${sm.worth === 1 ? ' is' : 's are'} cheaper there` : 'Nothing confirmed cheaper yet'}${sm.needPrice ? ` · ${sm.needPrice} need a Costco price` : ''}</span></div>
      <span class="save-ico">🛒</span>
    </div>
    <div class="co-actions">
      <label class="k-btn primary">📷 Add a Costco receipt<input type="file" accept="image/*" multiple hidden id="co-receipt"></label>
    </div>
    ${pending ? `<p class="co-note">🧾 ${pending} receipt${pending === 1 ? '' : 's'} waiting — Claude reads them within about 15 minutes.</p>` : ''}
    ${d.blockedUntil ? `<p class="co-note">costco.ca showed a block page, so lookups are paused until ${new Date(d.blockedUntil).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.</p>` : ''}
    <p class="muted rules">Things you've bought ${d.rules.minBuys}+ times. Costco wins when it's at least ${Math.round(d.rules.worthPct * 100)}% cheaper per 100 g, 100 ml or item. costco.ca hides most warehouse prices, so snap your Costco receipt or type a price you saw in the store. Yearly savings are rough, based on how often you buy each thing.</p>

    ${worth.length ? `<div class="card"><div class="card-head"><h2 class="card-title">Cheaper at Costco</h2><span class="muted" style="font-size:13px">${worth.length}</span></div>${worth.map(r => coRow(r)).join('')}</div>` : ''}

    <div class="card"><div class="card-head"><h2 class="card-title">Add a Costco price</h2><span class="muted" style="font-size:13px">${need.length}</span></div>
      ${need.length ? need.map(r => coRow(r, r.status === 'sizes' ? '<small class="co-warn">Couldn\u2019t match pack sizes — tap Edit and add the size to the Costco product (e.g. “24 × 355 ml”).</small>' : '')).join('')
        : `<p class="muted" style="margin:0">${looking.length ? 'Claude is finding the matching Costco products (a couple every 15 minutes).' : 'Nothing waiting.'}</p>`}
    </div>

    ${waitUsual.length ? `<div class="card"><div class="card-head"><h2 class="card-title">Waiting for your usual price</h2><span class="muted" style="font-size:13px">${waitUsual.length}</span></div><p class="muted" style="font-size:13px;margin:0 0 4px">These have a Costco price, but no Superstore or Walmart price yet. They compare after the cart task next buys them.</p>${waitUsual.map(r => coRow(r)).join('')}</div>` : ''}

    ${notWorth.length ? `<div class="card"><div class="card-head"><h2 class="card-title">Better where you buy it now</h2><span class="muted" style="font-size:13px">${notWorth.length}</span></div>${notWorth.map(r => coRow(r)).join('')}</div>` : ''}

    ${looking.length ? `<div class="card"><div class="card-head"><h2 class="card-title">Looking up on costco.ca</h2><span class="muted" style="font-size:13px">${looking.length}</span></div><p class="muted co-list">${looking.map(r => esc(coName(r.term))).join(' · ')}</p></div>` : ''}
    ${notFound.length ? `<div class="card"><div class="card-head"><h2 class="card-title">Not at Costco</h2><span class="muted" style="font-size:13px">${notFound.length}</span></div>${notFound.map(r => coRow(r)).join('')}</div>` : ''}
    ${d.receipts.length ? `<div class="card"><h2 class="card-title" style="margin-bottom:6px">Receipts</h2>${d.receipts.map(x => `<div class="pref-row"><span>${x.date ? esc(x.date) : 'Uploaded ' + ago(x.at)}</span><span class="${x.status === 'failed' ? 'co-warn' : 'muted'}" style="font-size:13px">${x.status === 'read' ? `${x.matched} price${x.matched === 1 ? '' : 's'} used of ${x.lines} lines` : x.status === 'failed' ? esc(x.error || 'Couldn\u2019t read it') : 'Waiting to be read'} <button class="co-btn quiet" data-rc="${esc(x.id)}">Remove</button></span></div>`).join('')}</div>` : ''}
    ${hidden.length ? `<details class="card co-hidden"><summary>Hidden (${hidden.length})</summary>${hidden.map(r => coRow(r)).join('')}</details>` : ''}`;

  $('#co-receipt', coView).onchange = e => uploadReceipt([...e.target.files]);
  coView.onclick = async e => {
    const rc = e.target.closest('[data-rc]');
    if (rc) { try { await req('DELETE', `/api/costco/receipt/${rc.dataset.rc}`); showCostco(); } catch (err) { note(err.message); } return; }
    const b = e.target.closest('[data-co]');
    if (!b) return;
    const term = b.closest('[data-term]').dataset.term;
    const r = state.costco.rows.find(x => x.term === term);
    if (b.dataset.co === 'edit') return editCostco(r);
    try {
      await req('POST', `/api/costco/${encodeURIComponent(term)}/dismiss`, { dismissed: b.dataset.co === 'hide' });
      note(b.dataset.co === 'hide' ? `Hid ${term}` : `Showing ${term} again`);
      showCostco();
    } catch (err) { note(err.message); }
  };
}
function editCostco(r) {
  openSheet(`<h2>${esc(coName(r.term))} at Costco</h2>
    <label class="k-label" for="co-prod">Costco product, with pack size</label><input class="k-input" id="co-prod" value="${esc(r.costco.product || '')}" placeholder="e.g. Kirkland Signature Large Eggs, 24-count">
    <label class="k-label" for="co-price">Warehouse price</label><input class="k-input" id="co-price" inputmode="decimal" value="${r.costco.price && r.costco.priceSource !== 'costco.ca' ? r.costco.price.toFixed(2) : ''}" placeholder="${r.costco.price ? r.costco.price.toFixed(2) : '0.00'}">
    ${r.costco.priceSource === 'costco.ca' ? `<p class="muted" style="font-size:13px;margin:4px 0 0">costco.ca shows ${money2(r.costco.price)} online; the warehouse is usually less.</p>` : ''}
    <div class="sheet-foot">${r.costco.price ? '<button class="k-btn soft" id="co-clear">Clear price</button>' : ''}<button class="k-btn primary" id="co-save">Save</button></div>`, sheet => {
    const save = async price => {
      try {
        await req('POST', `/api/costco/${encodeURIComponent(r.term)}/price`, { product: $('#co-prod', sheet).value, price });
        closeSheet(); note('Saved'); showCostco();
      } catch (err) { note(err.message); }
    };
    $('#co-save', sheet).onclick = () => save($('#co-price', sheet).value.trim() || (r.costco.price ? r.costco.price : null));
    const clr = $('#co-clear', sheet); if (clr) clr.onclick = () => save(null);
    setTimeout(() => $('#co-price', sheet).focus(), 250);
  });
}
async function uploadReceipt(files) {
  if (!files.length) return;
  note(`Uploading ${files.length} photo${files.length > 1 ? 's' : ''}…`);
  let id = null;
  try {
    for (let i = 0; i < files.length; i++) {
      const blob = await shrinkImage(files[i], 2400, 0.9);
      const q = new URLSearchParams();
      if (id) q.set('id', id);
      if (i === files.length - 1) q.set('last', '1');
      const res = await fetch(`/api/costco/receipt?${q}`, { method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: blob });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Upload failed');
      id = data.id;
    }
    note('Got it — Claude will read the receipt within about 15 minutes');
    showCostco();
  } catch (e) { note(e.message); }
}

// ── Live updates from other phones ───────────────────────────────────────────
function rerender() {
  const v = (location.hash.replace(/^#\/?/, '') || 'list').split('/')[0];
  if (v === 'recipes' && state.recipes) renderRecipes();
  if (v === 'recipe' && state.current) renderRecipe();
}
window.onKitchenSSE = es => {
  es.addEventListener('pantry-updated', async e => {
    state.pantry = JSON.parse(e.data);
    const v = (location.hash.replace(/^#\/?/, '') || 'list').split('/')[0];
    if (v === 'pantry') renderPantry();
    if (v === 'plan' && !document.querySelector('.sheet-bg')) showPlan(state.planFrom);
    if (v === 'recipe' && state.current) showRecipe(state.current.id, true);
    if (state.recipes) { await loadRecipes().catch(() => {}); if (v === 'recipes') renderRecipes(); }
  });
  es.addEventListener('plan-updated', () => {
    if (currentView() === 'plan' && !document.querySelector('.sheet-bg')) showPlan(state.planFrom);
    loadTonight().then(ch => { if (ch && currentView() === 'recipes' && state.recipes) renderRecipes(); });
  });
  let coTimer = null;
  es.addEventListener('costco-updated', () => {
    clearTimeout(coTimer);
    coTimer = setTimeout(() => { if (currentView() === 'costco' && !document.querySelector('.sheet-bg')) showCostco(); }, 400);
  });
  es.addEventListener('recipes-updated', async e => {
    const { id } = JSON.parse(e.data);
    const v = (location.hash.replace(/^#\/?/, '') || 'list').split('/')[0];
    if (state.recipes) { await loadRecipes().catch(() => {}); if (v === 'recipes') renderRecipes(); }
    if (v === 'recipe' && state.current?.id === id) showRecipe(id, true);
  });
};

// ── Start ────────────────────────────────────────────────────────────────────
// Phones opening the bare address land on Recipes; the list is one tap away.
if (!location.hash) history.replaceState(null, '', '#/list');
route();
})();
