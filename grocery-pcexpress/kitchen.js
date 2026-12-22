// Kitchen: recipes + pantry. Registered on the main Express app by server.js.
//
//   recipes.json        – saved recipes (ingredient lines kept as typed/imported,
//                         parsed on read so parser fixes apply to old recipes)
//   pantry.json         – what's at home
//   recipe-images/      – recipe photos, served at /recipe-images/…
//   mealplan.json       – planned meals: [{id, date:'YYYY-MM-DD', recipeId|text, servings}]

const fs = require('fs');
const path = require('path');
const express = require('express');
const ING = require('./ingredients');
const { importFromUrl, downloadImage, fromBrowserRecipe, checkPublicUrl } = require('./recipe-import');

const RECIPES_FILE = path.join(__dirname, 'recipes.json');
const PANTRY_FILE = path.join(__dirname, 'pantry.json');
const PLAN_FILE = path.join(__dirname, 'mealplan.json');
const IMG_DIR = path.join(__dirname, 'recipe-images');
const IMPORT_DIR = path.join(__dirname, 'recipe-imports'); // cookbook photos waiting to be read
fs.mkdirSync(IMG_DIR, { recursive: true });
fs.mkdirSync(IMPORT_DIR, { recursive: true });

// Video/social posts have no recipe card: the scheduled task reads the post's
// caption in Chrome and writes the recipe out.
const SOCIAL_HOSTS = /(^|\.)(tiktok\.com|instagram\.com|youtube\.com|youtu\.be|facebook\.com|fb\.watch|threads\.net|x\.com|twitter\.com)$/i;
const isSocial = url => { try { return SOCIAL_HOSTS.test(new URL(url).hostname); } catch { return false; } };
const chromeImportsOn = () => process.env.CHROME_RECIPE_IMPORT === '1';

// Pasted text with clear "Ingredients" / "Directions" headings is split right
// away; anything messier is handed to Claude via the scheduled task.
function parsePastedRecipe(text) {
  const lines = String(text || '').replace(/\r/g, '').split('\n').map(l => l.replace(/ /g, ' ').trim());
  const isIngHead = l => /^(ingredients?|what you('|’)?ll need|you will need)\s*:?$/i.test(l);
  const isStepHead = l => /^(instructions?|directions?|method|steps|preparation|how to make( it)?)\s*:?$/i.test(l);
  const iI = lines.findIndex(isIngHead), iS = lines.findIndex(isStepHead);
  if (iI < 0 || iS < 0 || iS < iI) return null;
  const head = lines.slice(0, iI).filter(Boolean);
  const ing = lines.slice(iI + 1, iS).filter(Boolean);
  const steps = lines.slice(iS + 1).filter(Boolean);
  if (ing.length < 2 || !steps.length) return null;
  // Notes / nutrition after the steps
  const cut = steps.findIndex(l => /^(notes?|nutrition|tips?)\s*:?$/i.test(l));
  const stepLines = cut >= 0 ? steps.slice(0, cut) : steps;
  const notes = cut >= 0 ? steps.slice(cut + 1).join('\n') : null;
  const all = head.join(' ');
  const mins = re => { const m = all.match(re); if (!m) return null; const n = parseFloat(m[1]); return /h/i.test(m[2]) ? Math.round(n * 60) : Math.round(n); };
  const serv = all.match(/(?:serves|servings?|yield|makes)\s*:?\s*(\d+)/i) || all.match(/(\d+)\s*servings/i);
  const title = head.find(l => l.length <= 90 && !/^(prep|cook|total|serves|servings|yield)/i.test(l)) || 'Pasted recipe';
  return {
    title,
    description: head.filter(l => l !== title && l.length > 40).join(' ').slice(0, 400) || null,
    prepMin: mins(/prep(?:aration)?(?: time)?\s*:?\s*(\d+(?:\.\d+)?)\s*(min|minutes|hr|hours?|h)\b/i),
    cookMin: mins(/cook(?:ing)?(?: time)?\s*:?\s*(\d+(?:\.\d+)?)\s*(min|minutes|hr|hours?|h)\b/i),
    totalMin: mins(/total(?: time)?\s*:?\s*(\d+(?:\.\d+)?)\s*(min|minutes|hr|hours?|h)\b/i),
    servings: serv ? +serv[1] : null,
    ingredientLines: ing,
    steps: stepLines,
    notes,
  };
}

const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
let recipes = readJson(RECIPES_FILE, []);
let pantry = readJson(PANTRY_FILE, []);
let plan = readJson(PLAN_FILE, []);
// Write via a temp file so a crash mid-write can't leave half a file.
function writeJson(file, data) {
  const tmp = file + '.tmp';
  fs.writeFile(tmp, JSON.stringify(data, null, 2), err => { if (!err) fs.rename(tmp, file, () => {}); });
}
const saveRecipes = () => writeJson(RECIPES_FILE, recipes);
const savePantry = () => writeJson(PANTRY_FILE, pantry);
const savePlan = () => writeJson(PLAN_FILE, plan);

const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const now = () => new Date().toISOString();
const str = (v, max = 200) => (v == null ? '' : String(v)).trim().slice(0, max);
const num = v => { const n = parseFloat(v); return Number.isFinite(n) && n > 0 ? Math.round(n) : null; };

const STAPLES = ['salt', 'black pepper', 'olive oil', 'vegetable oil', 'butter', 'all-purpose flour', 'sugar', 'brown sugar', 'eggs', 'milk', 'garlic', 'onions', 'rice', 'pasta', 'baking soda', 'baking powder', 'vanilla extract', 'cinnamon', 'paprika', 'chili powder', 'garlic powder', 'italian seasoning', 'soy sauce', 'ketchup', 'mustard', 'mayonnaise', 'chicken broth', 'canned tomatoes', 'cheddar cheese', 'bread'];

// ── Text helpers ─────────────────────────────────────────────────────────────

function linesFrom(v) {
  if (Array.isArray(v)) return v.map(x => (typeof x === 'string' ? x : x?.header ? x.header + ':' : '')).map(s => str(s, 300)).filter(Boolean);
  return String(v || '').split(/\r?\n/).map(s => str(s, 300)).filter(Boolean);
}
function stepsFrom(v) {
  const raw = Array.isArray(v) ? v : String(v || '').split(/\r?\n/);
  return raw.map(s => {
    if (s && typeof s === 'object' && s.header) return { header: str(s.header, 80) };
    const t = str(s, 2000).replace(/^(step\s*)?\d+[.):]\s*/i, '');
    if (!t) return null;
    if (/:$/.test(t) && t.length < 60) return { header: t.replace(/:$/, '') };
    return t;
  }).filter(Boolean);
}
function tagsFrom(v) {
  const list = Array.isArray(v) ? v : String(v || '').split(',');
  return [...new Set(list.map(t => str(t, 24).toLowerCase()).filter(Boolean))].slice(0, 12);
}

// ── Pantry ───────────────────────────────────────────────────────────────────

function pantryAdd(name, { source = 'manual', detail = null } = {}) {
  const clean = str(name, 80).replace(/\s+/g, ' ');
  if (!clean) return null;
  const key = ING.ingredientKey(clean);
  const existing = pantry.find(p => p.key === key);
  if (existing) { existing.stockedAt = now(); if (detail) existing.detail = detail; return existing; }
  const item = { id: newId(), name: clean, key, category: ING.guessCategory(clean), source, detail: detail ? str(detail, 120) : null, addedAt: now(), stockedAt: now() };
  pantry.push(item);
  return item;
}

// ── Recipes ──────────────────────────────────────────────────────────────────

function enrichIngredients(r) {
  return r.ingredientLines.map(line => {
    const p = ING.parseIngredient(line);
    if (!p) return null;
    if (p.header) return p;
    const m = ING.findPantryMatch(p, pantry);
    return { ...p, have: !!m, always: !!m?.always, pantryIds: m?.items ? m.items.map(i => i.id) : [] };
  }).filter(Boolean);
}

function summary(r) {
  const ings = enrichIngredients(r).filter(i => !i.header);
  return {
    id: r.id, title: r.title, image: r.image, totalMin: r.totalMin, prepMin: r.prepMin, cookMin: r.cookMin,
    servings: r.servings, tags: r.tags, favorite: !!r.favorite, createdAt: r.createdAt, updatedAt: r.updatedAt,
    lastMadeAt: r.lastMadeAt || null, madeCount: r.madeCount || 0, sourceName: r.sourceName || null,
    status: r.status || 'ready', importError: r.importError || null,
    ingredientCount: ings.length, missingCount: ings.filter(i => !i.have).length,
    missing: ings.filter(i => !i.have).slice(0, 4).map(i => i.name),
  };
}
const full = r => {
  const { importText, importFiles, ...rest } = r;
  return { ...rest, importPhotos: (importFiles || []).length, ingredients: enrichIngredients(r) };
};

function recipeFields(body, base = {}) {
  const out = { ...base };
  if (body.title !== undefined) out.title = str(body.title, 160) || 'Untitled recipe';
  if (body.description !== undefined) out.description = str(body.description, 600) || null;
  for (const f of ['prepMin', 'cookMin', 'totalMin', 'servings']) if (body[f] !== undefined) out[f] = num(body[f]);
  if (body.prepMin !== undefined || body.cookMin !== undefined) {
    if (!out.totalMin && (out.prepMin || out.cookMin)) out.totalMin = (out.prepMin || 0) + (out.cookMin || 0);
  }
  if (body.yieldText !== undefined) out.yieldText = str(body.yieldText, 60) || null;
  const ingSrc = body.ingredientLines !== undefined ? body.ingredientLines : body.ingredientsText;
  if (ingSrc !== undefined) out.ingredientLines = linesFrom(ingSrc);
  const stepSrc = body.steps !== undefined ? body.steps : body.stepsText;
  if (stepSrc !== undefined) out.steps = stepsFrom(stepSrc);
  if (body.tags !== undefined) out.tags = tagsFrom(body.tags);
  if (body.notes !== undefined) out.notes = str(body.notes, 4000) || null;
  if (body.sourceUrl !== undefined) out.sourceUrl = /^https?:\/\//i.test(str(body.sourceUrl, 800)) ? str(body.sourceUrl, 800) : null;
  if (body.sourceName !== undefined) out.sourceName = str(body.sourceName, 80) || null;
  return out;
}

function newRecipe(fields) {
  return {
    id: newId(), title: 'Untitled recipe', description: null, image: null, sourceUrl: null, sourceName: null,
    prepMin: null, cookMin: null, totalMin: null, servings: null, yieldText: null,
    ingredientLines: [], steps: [], tags: [], notes: null, favorite: false,
    createdAt: now(), updatedAt: now(), lastMadeAt: null, madeCount: 0,
    ...fields,
  };
}

function saveImage(recipe, buf, ext) {
  const file = `${recipe.id}-${Date.now().toString(36)}.${ext}`;
  fs.writeFileSync(path.join(IMG_DIR, file), buf);
  removeImage(recipe);
  recipe.image = `/recipe-images/${file}`;
}
function removeImage(recipe) {
  if (recipe.image && recipe.image.startsWith('/recipe-images/')) {
    fs.unlink(path.join(IMG_DIR, path.basename(recipe.image)), () => {});
  }
  recipe.image = null;
}

// ── Meal plan ────────────────────────────────────────────────────────────────

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const localDate = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
function addDays(date, n) { const d = new Date(date + 'T12:00:00'); d.setDate(d.getDate() + n); return localDate(d); }
function dateRange(q) {
  const from = DATE_RE.test(q.from || '') ? q.from : localDate();
  const days = Math.max(1, Math.min(31, parseInt(q.days, 10) || 7));
  return { from, to: addDays(from, days - 1) };
}
// Old plans aren't useful; keep two months of history.
function prunePlan() {
  const cutoff = addDays(localDate(), -60);
  const before = plan.length;
  plan = plan.filter(e => e.date >= cutoff);
  if (plan.length !== before) savePlan();
}
prunePlan();

// Same unit (or both unitless) → add the amounts up; otherwise list them.
const UNIT_SAME = { tbsp: 'tbsp', tablespoon: 'tbsp', tsp: 'tsp', teaspoon: 'tsp', cup: 'cup', g: 'g', kg: 'kg', ml: 'ml', l: 'l', lb: 'lb', oz: 'oz' };
const unitOf = u => (u ? UNIT_SAME[u] || u : '');
const VOL_TSP = { tsp: 1, tbsp: 3, cup: 48 };

// ── Routes ───────────────────────────────────────────────────────────────────

module.exports = function registerKitchen(app, { broadcast, addListItem, listItems, parseEntry, history, localOnly }) {
  const pantryChanged = () => { savePantry(); broadcast('pantry-updated', pantry); };
  const recipesChanged = id => { saveRecipes(); broadcast('recipes-updated', { id }); };
  const planChanged = () => { savePlan(); broadcast('plan-updated', {}); };
  const find = id => recipes.find(r => r.id === id);

  app.use('/recipe-images', express.static(IMG_DIR, { maxAge: '30d', immutable: true }));

  app.get('/api/recipes', (_req, res) => {
    res.json([...recipes].sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || '')).map(summary));
  });

  app.get('/api/recipes/:id', (req, res) => {
    const r = find(req.params.id);
    if (!r) return res.status(404).json({ error: 'Recipe not found' });
    res.json(full(r));
  });

  app.post('/api/recipes', (req, res) => {
    const r = newRecipe(recipeFields(req.body || {}));
    recipes.push(r);
    recipesChanged(r.id);
    res.json(full(r));
  });

  app.put('/api/recipes/:id', (req, res) => {
    const r = find(req.params.id);
    if (!r) return res.status(404).json({ error: 'Recipe not found' });
    Object.assign(r, recipeFields(req.body || {}, {}), { updatedAt: now() });
    if (req.body?.removeImage) removeImage(r);
    recipesChanged(r.id);
    res.json(full(r));
  });

  app.delete('/api/recipes/:id', (req, res) => {
    const r = find(req.params.id);
    if (!r) return res.status(404).json({ error: 'Recipe not found' });
    removeImage(r);
    for (const f of r.importFiles || []) fs.unlink(path.join(IMPORT_DIR, path.basename(f)), () => {});
    recipes = recipes.filter(x => x.id !== r.id);
    recipesChanged(r.id);
    if (plan.some(e => e.recipeId === r.id)) { plan = plan.filter(e => e.recipeId !== r.id); planChanged(); }
    res.json({ ok: true });
  });

  app.post('/api/recipes/:id/favorite', (req, res) => {
    const r = find(req.params.id);
    if (!r) return res.status(404).json({ error: 'Recipe not found' });
    r.favorite = req.body?.favorite !== undefined ? !!req.body.favorite : !r.favorite;
    recipesChanged(r.id);
    res.json({ favorite: r.favorite });
  });

  app.post('/api/recipes/:id/made', (req, res) => {
    const r = find(req.params.id);
    if (!r) return res.status(404).json({ error: 'Recipe not found' });
    r.madeCount = (r.madeCount || 0) + 1;
    r.lastMadeAt = now();
    recipesChanged(r.id);
    // Tick it off the meal plan if it was planned for today, yesterday or tomorrow
    const today = localDate();
    const planned = plan.filter(e => e.recipeId === r.id && !e.cooked && Math.abs(Date.parse(e.date) - Date.parse(today)) <= 864e5)
      .sort((a, b) => Math.abs(Date.parse(a.date) - Date.parse(today)) - Math.abs(Date.parse(b.date) - Date.parse(today)))[0];
    if (planned) { planned.cooked = true; planChanged(); }
    res.json(full(r));
  });

  // Photo upload from the phone (the page shrinks it to a JPEG first)
  app.post('/api/recipes/:id/image', express.raw({ type: 'image/*', limit: '15mb' }), (req, res) => {
    const r = find(req.params.id);
    if (!r) return res.status(404).json({ error: 'Recipe not found' });
    const type = req.headers['content-type'] || '';
    const ext = /png/.test(type) ? 'png' : /webp/.test(type) ? 'webp' : /jpe?g/.test(type) ? 'jpg' : null;
    if (!ext || !Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: 'Send a JPEG, PNG or WebP image' });
    saveImage(r, req.body, ext);
    r.updatedAt = now();
    recipesChanged(r.id);
    res.json({ image: r.image });
  });

  app.post('/api/recipes/import', async (req, res) => {
    const url = str(req.body?.url, 800);
    if (!url) return res.status(400).json({ error: 'Paste a link to a recipe' });
    const dupe = recipes.find(r => r.sourceUrl && r.sourceUrl.replace(/[?#].*$/, '') === url.replace(/[?#].*$/, ''));
    if (dupe) return res.json({ recipe: full(dupe), existing: true });
    if (isSocial(url)) {
      if (!chromeImportsOn()) return res.status(422).json({ error: 'Video and social links need the Chrome import switched on. Use “Type it in” for now.' });
      try { await checkPublicUrl(url); } catch (e) { return res.status(422).json({ error: e.message }); }
      return res.json({ recipe: full(queueImport({ kind: 'social', sourceUrl: url })), existing: false, queued: true });
    }
    try {
      const data = await importFromUrl(url);
      const r = newRecipe(recipeFields(data));
      if (data.imageUrl) {
        const img = await downloadImage(data.imageUrl);
        if (img) saveImage(r, img.buf, img.ext);
      }
      recipes.push(r);
      recipesChanged(r.id);
      res.json({ recipe: full(r), existing: false });
    } catch (e) {
      if (e.blocked && process.env.CHROME_RECIPE_IMPORT !== '1') {
        return res.status(422).json({ error: "That website doesn't let apps read it. Open the recipe, copy the ingredients and steps, and use “Type it in”.", blocked: true });
      }
      if (e.blocked) {
        // Read it later in the user's Chrome (scheduled task, ~15 min)
        return res.json({ recipe: full(queueImport({ kind: 'web', sourceUrl: url })), existing: false, queued: true });
      }
      res.status(422).json({ error: e.message || 'Could not import that page' });
    }
  });

  // Creates a placeholder recipe that the scheduled task fills in later.
  function queueImport({ kind, sourceUrl = null, text = null, title = null }) {
    let host = null;
    if (sourceUrl) { try { host = new URL(sourceUrl).hostname.replace(/^www\./, ''); } catch {} }
    const r = newRecipe({
      title: title || (kind === 'photo' ? 'Recipe from a photo' : kind === 'text' ? 'Pasted recipe' : `Recipe from ${host || 'a link'}`),
      sourceUrl, sourceName: host, status: 'importing', importKind: kind, importQueuedAt: now(),
      importText: text, importFiles: [], importReady: kind !== 'photo',
    });
    recipes.push(r);
    recipesChanged(r.id);
    return r;
  }
  function clearImportData(r) {
    for (const f of r.importFiles || []) fs.unlink(path.join(IMPORT_DIR, path.basename(f)), () => {});
    for (const k of ['status', 'importError', 'importQueuedAt', 'importKind', 'importText', 'importFiles', 'importReady']) delete r[k];
  }

  // Pasted text: split it now if it has clear headings, otherwise queue it.
  app.post('/api/recipes/import-text', (req, res) => {
    const text = String(req.body?.text || '').slice(0, 20000).trim();
    if (text.length < 20) return res.status(400).json({ error: 'Paste the whole recipe: ingredients and steps' });
    const parsed = parsePastedRecipe(text);
    if (parsed) {
      const r = newRecipe(recipeFields(parsed));
      recipes.push(r);
      recipesChanged(r.id);
      return res.json({ recipe: full(r), queued: false });
    }
    if (!chromeImportsOn()) return res.status(422).json({ error: "Couldn't find “Ingredients” and “Directions” headings in that text. Use “Type it in” instead." });
    res.json({ recipe: full(queueImport({ kind: 'text', text })), queued: true });
  });

  // Cookbook / handwritten photos: one call per page, ?last=1 on the final one.
  app.post('/api/recipes/import-photo', express.raw({ type: 'image/*', limit: '15mb' }), (req, res) => {
    const type = req.headers['content-type'] || '';
    const ext = /png/.test(type) ? 'png' : /webp/.test(type) ? 'webp' : /jpe?g/.test(type) ? 'jpg' : null;
    if (!ext || !Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: 'Send a JPEG, PNG or WebP photo' });
    let r = req.query.id ? find(String(req.query.id)) : null;
    if (req.query.id && (!r || r.importKind !== 'photo' || r.importReady)) return res.status(404).json({ error: 'No such photo import' });
    if (!r) {
      if (!chromeImportsOn()) return res.status(422).json({ error: 'Photo import needs the scheduled task switched on' });
      r = queueImport({ kind: 'photo' });
    }
    if ((r.importFiles || []).length >= 4) return res.status(400).json({ error: 'Up to 4 photos per recipe' });
    const file = `${r.id}-${(r.importFiles || []).length + 1}.${ext}`;
    fs.writeFileSync(path.join(IMPORT_DIR, file), req.body);
    r.importFiles = [...(r.importFiles || []), file];
    if (req.query.last === '1') r.importReady = true;
    recipesChanged(r.id);
    res.json({ recipe: full(r) });
  });

  // ── Import queue for the scheduled task (this PC only) ──
  app.get('/api/recipe-imports', localOnly, (_req, res) => {
    res.json(recipes.filter(r => r.status === 'importing' && r.importReady !== false).map(r => {
      const kind = r.importKind || 'web';
      const out = { id: r.id, kind };
      if (kind === 'web' || kind === 'social') out.url = r.sourceUrl;
      if (kind === 'text') out.text = r.importText;
      if (kind === 'photo') out.files = (r.importFiles || []).map(f => path.join(IMPORT_DIR, f));
      return out;
    }));
  });

  app.post('/api/recipe-imports/:id', localOnly, async (req, res) => {
    const r = find(req.params.id);
    if (!r || r.status !== 'importing') return res.status(404).json({ error: 'No such pending import' });
    if (req.body?.error) {
      r.status = 'failed';
      r.importError = str(req.body.error, 200);
      recipesChanged(r.id);
      return res.json({ ok: true, status: 'failed' });
    }
    try {
      let data;
      if (req.body?.structured) {
        // Written out by Claude from a caption, pasted text or photo
        const s = req.body.structured;
        data = { ...s, ingredientLines: linesFrom(s.ingredientLines || s.ingredients), steps: stepsFrom(s.steps) };
        if (!data.ingredientLines.length && !data.steps.length) throw new Error('No recipe could be read from it');
        delete data.sourceUrl; // keep the link the user pasted
        delete data.imageUrl;
        if (r.importKind === 'social' && req.body.imageUrl) data.imageUrl = str(req.body.imageUrl, 800);
      } else {
        data = fromBrowserRecipe(req.body?.recipe, str(req.body?.url, 800) || r.sourceUrl, str(req.body?.siteName, 80));
      }
      Object.assign(r, recipeFields(data), { updatedAt: now() });
      clearImportData(r);
      if (data.imageUrl) {
        try { await checkPublicUrl(data.imageUrl); const img = await downloadImage(data.imageUrl); if (img) saveImage(r, img.buf, img.ext); } catch {}
      }
      recipesChanged(r.id);
      res.json({ ok: true, title: r.title, ingredients: r.ingredientLines.length, steps: r.steps.length, image: !!r.image });
    } catch (e) {
      r.status = 'failed';
      r.importError = e.message;
      recipesChanged(r.id);
      res.status(422).json({ error: e.message });
    }
  });

  // Try a failed import again
  app.post('/api/recipes/:id/retry-import', (req, res) => {
    const r = find(req.params.id);
    if (!r || !(r.sourceUrl || r.importText || r.importFiles?.length)) return res.status(404).json({ error: 'Nothing to import again' });
    r.status = 'importing'; r.importQueuedAt = now(); delete r.importError;
    recipesChanged(r.id);
    res.json(full(r));
  });

  // Adds chosen ingredients to the grocery list, noting which recipe they're for.
  app.post('/api/recipes/:id/add-to-list', (req, res) => {
    const r = find(req.params.id);
    if (!r) return res.status(404).json({ error: 'Recipe not found' });
    const names = [].concat(req.body?.names || []).map(n => str(n, 120)).filter(Boolean).slice(0, 60);
    const queued = new Set(listItems().filter(i => !i.checked && i.syncStatus !== 'synced').map(i => ING.ingredientKey(parseEntry(i.name).product)));
    const added = [], skipped = [];
    for (const name of names) {
      const key = ING.ingredientKey(parseEntry(name).product);
      if (queued.has(key)) { skipped.push(name); continue; }
      queued.add(key);
      addListItem(name, { note: `for ${r.title}`, recipeId: r.id });
      added.push(name);
    }
    res.json({ added, skipped });
  });

  // ── Meal plan routes ──
  const planOut = e => {
    const r = e.recipeId ? find(e.recipeId) : null;
    return { ...e, recipe: r ? summary(r) : null };
  };
  const queuedKeys = () => new Set(listItems().filter(i => !i.checked && i.syncStatus !== 'synced').map(i => ING.ingredientKey(parseEntry(i.name).product)));

  app.get('/api/plan', (req, res) => {
    const { from, to } = dateRange(req.query);
    const entries = plan.filter(e => e.date >= from && e.date <= to)
      .sort((a, b) => a.date.localeCompare(b.date) || (a.addedAt || '').localeCompare(b.addedAt || ''));
    res.json({ from, to, today: localDate(), entries: entries.map(planOut) });
  });

  app.post('/api/plan', (req, res) => {
    const b = req.body || {};
    if (!DATE_RE.test(b.date || '')) return res.status(400).json({ error: 'Pick a day' });
    const r = b.recipeId ? find(b.recipeId) : null;
    const text = str(b.text, 80);
    if (!r && !text) return res.status(400).json({ error: 'Pick a recipe' });
    const e = { id: newId(), date: b.date, recipeId: r ? r.id : null, text: r ? null : text, servings: r ? num(b.servings) || r.servings || null : null, cooked: false, addedAt: now() };
    plan.push(e);
    planChanged();
    res.json(planOut(e));
  });

  app.patch('/api/plan/:id', (req, res) => {
    const e = plan.find(x => x.id === req.params.id);
    if (!e) return res.status(404).json({ error: 'Not found' });
    const b = req.body || {};
    if (b.date !== undefined) { if (!DATE_RE.test(b.date)) return res.status(400).json({ error: 'Bad date' }); e.date = b.date; }
    if (b.servings !== undefined) e.servings = num(b.servings);
    if (b.cooked !== undefined) e.cooked = !!b.cooked;
    if (b.text !== undefined && !e.recipeId) e.text = str(b.text, 80) || e.text;
    planChanged();
    res.json(planOut(e));
  });

  app.delete('/api/plan/:id', (req, res) => {
    const before = plan.length;
    plan = plan.filter(e => e.id !== req.params.id);
    if (plan.length === before) return res.status(404).json({ error: 'Not found' });
    planChanged();
    res.json({ ok: true });
  });

  // Everything the planned (not yet cooked, not past) meals need that isn't at
  // home, combined across recipes and scaled to each meal's servings.
  app.get('/api/plan/shopping', (req, res) => {
    const { from, to } = dateRange(req.query);
    const start = from < localDate() ? localDate() : from;
    const meals = plan.filter(e => e.recipeId && !e.cooked && e.date >= start && e.date <= to).map(e => ({ e, r: find(e.recipeId) })).filter(x => x.r && x.r.status !== 'importing');
    const byKey = new Map();
    let haveCount = 0;
    for (const { e, r } of meals) {
      const scale = r.servings && e.servings ? e.servings / r.servings : 1;
      for (const ing of enrichIngredients(r)) {
        if (ing.header || ing.always) continue;
        if (ing.have) { haveCount++; continue; }
        const key = ing.key || ING.ingredientKey(ing.name);
        let g = byKey.get(key);
        if (!g) { g = { key, name: ing.name, category: ING.guessCategory(ing.name), parts: [], recipes: [], recipeIds: [] }; byKey.set(key, g); }
        if (!g.recipeIds.includes(r.id)) { g.recipeIds.push(r.id); g.recipes.push(r.title); }
        g.parts.push({ qty: ing.qty != null ? ing.qty * scale : null, unit: unitOf(ing.unit), key: ing.key, name: ing.name });
      }
    }
    const queued = queuedKeys();
    const items = [...byKey.values()].map(g => {
      // Sum amounts that share a unit
      const sums = new Map();
      let vol = 0; // tsp/tbsp/cup add up in teaspoons, shown in the biggest sensible unit
      for (const p of g.parts) {
        if (p.qty == null) continue;
        if (VOL_TSP[p.unit]) { vol += p.qty * VOL_TSP[p.unit]; continue; }
        sums.set(p.unit, (sums.get(p.unit) || 0) + p.qty);
      }
      if (vol) {
        const [unit, per] = vol >= 12 ? ['cup', 48] : vol >= 3 ? ['tbsp', 3] : ['tsp', 1];
        sums.set(unit, vol / per);
      }
      const unitless = sums.get('');
      const shopName = ING.shoppingName({ name: g.name, qty: unitless ?? null, unit: null, key: g.key }, 1);
      const amounts = [...sums.entries()].map(([unit, qty]) => ({ unit, qty: Math.round(qty * 100) / 100 }));
      return { key: g.key, name: shopName, baseName: g.name, category: g.category, amounts, recipes: g.recipes, onList: queued.has(ING.ingredientKey(parseEntry(shopName).product)) };
    }).sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
    res.json({ from: start, to, mealCount: meals.length, haveCount, items });
  });

  // Adds a batch of names to the grocery list, skipping ones already queued.
  app.post('/api/plan/add-to-list', (req, res) => {
    const list = [].concat(req.body?.items || []).slice(0, 120);
    const queued = queuedKeys();
    const added = [], skipped = [];
    for (const it of list) {
      const name = str(it?.name, 120);
      if (!name) continue;
      const key = ING.ingredientKey(parseEntry(name).product);
      if (queued.has(key)) { skipped.push(name); continue; }
      queued.add(key);
      addListItem(name, { note: str(it.note, 120) || 'for this week' });
      added.push(name);
    }
    res.json({ added, skipped });
  });

  // ── Pantry routes ──
  app.get('/api/pantry', (_req, res) => res.json(pantry));

  app.post('/api/pantry', (req, res) => {
    const names = [].concat(req.body?.names || req.body?.name || []).slice(0, 100);
    const added = names.map(n => pantryAdd(n)).filter(Boolean);
    if (!added.length) return res.status(400).json({ error: 'Name required' });
    pantryChanged();
    res.json({ added });
  });

  app.patch('/api/pantry/:id', (req, res) => {
    const p = pantry.find(x => x.id === req.params.id);
    if (!p) return res.status(404).json({ error: 'Not found' });
    if (req.body?.name) { p.name = str(req.body.name, 80); p.key = ING.ingredientKey(p.name); }
    if (req.body?.category) p.category = str(req.body.category, 40);
    pantryChanged();
    res.json(p);
  });

  app.delete('/api/pantry/:id', (req, res) => {
    const before = pantry.length;
    const ids = new Set(String(req.params.id).split(','));
    pantry = pantry.filter(p => !ids.has(p.id));
    if (pantry.length === before) return res.status(404).json({ error: 'Not found' });
    pantryChanged();
    res.json({ ok: true });
  });

  // Ideas for filling an empty-ish pantry: recent orders + common staples.
  app.get('/api/pantry/suggestions', (_req, res) => {
    const have = k => pantry.some(p => ING.keysMatch(p.key, k));
    const cutoff = Date.now() - 21 * 864e5;
    const recent = Object.entries(history.getAllPreferences())
      .filter(([, v]) => Date.parse(v.lastAdded || '') > cutoff)
      .map(([term]) => term.replace(/^walmart:/, ''))
      .filter(t => ING.guessCategory(t) !== 'Household')
      .filter(t => !have(ING.ingredientKey(t)));
    const staples = STAPLES.filter(s => !have(ING.ingredientKey(s)));
    res.json({ recent: [...new Set(recent)].slice(0, 30), staples });
  });

  // Called by server.js when a list item is ticked, or 3 days after it went
  // into a cart: it's now presumably at home.
  function stockFromListItem(item) {
    const { product, store } = parseEntry(item.name);
    if (!product || ING.guessCategory(product) === 'Household') return;
    pantryAdd(product, { source: store === 'walmart' ? 'walmart' : 'order', detail: item.syncedProduct || null });
    pantryChanged();
  }

  return { stockFromListItem };
};
