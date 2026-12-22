// Imports a recipe from a web page. Most recipe sites embed a schema.org
// "Recipe" object as JSON-LD (it's what Google uses for recipe cards), so we
// read that: title, photo, times, servings, ingredients, steps.

const dns = require('dns').promises;
const net = require('net');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224;
  }
  const s = ip.toLowerCase();
  return s === '::1' || s === '::' || s.startsWith('fc') || s.startsWith('fd') || s.startsWith('fe80') || s.startsWith('::ffff:') && isPrivateIp(s.slice(7));
}

// Only public http(s) sites: the import box must not become a way to poke
// at devices on the home network.
async function checkPublicUrl(raw) {
  let u;
  try { u = new URL(String(raw).trim()); } catch { throw new Error("That doesn't look like a web link"); }
  if (!/^https?:$/.test(u.protocol)) throw new Error('Only http(s) links can be imported');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const addrs = net.isIP(host) ? [host] : (await dns.lookup(host, { all: true }).catch(() => [])).map(a => a.address);
  if (!addrs.length) throw new Error("Couldn't find that website");
  if (addrs.some(isPrivateIp)) throw new Error('Only public websites can be imported');
  return u;
}

async function fetchWithLimit(url, { accept, maxBytes }) {
  let current = url;
  for (let hop = 0; hop < 5; hop++) {
    await checkPublicUrl(current);
    const res = await fetch(current, {
      headers: { 'User-Agent': UA, Accept: accept, 'Accept-Language': 'en-CA,en;q=0.9' },
      redirect: 'manual',
      signal: AbortSignal.timeout(15000),
    });
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      current = new URL(res.headers.get('location'), current).toString();
      continue;
    }
    if (!res.ok) throw Object.assign(new Error(`The website answered ${res.status}`), { status: res.status });
    const len = +res.headers.get('content-length') || 0;
    if (len > maxBytes) throw new Error('That page is too large');
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > maxBytes) throw new Error('That page is too large');
    return { buf, type: res.headers.get('content-type') || '', finalUrl: current };
  }
  throw new Error('Too many redirects');
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', frac12: '½', frac14: '¼', frac34: '¾', deg: '°', ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', hellip: '…', eacute: 'é', egrave: 'è', ntilde: 'ñ', reg: '®', trade: '™', copy: '©' };
function decode(s) {
  return String(s ?? '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&([a-z]+\d*);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m)
    .replace(/\s+/g, ' ')
    .trim();
}

// ISO 8601 duration "PT1H30M" → 90 (minutes)
function minutes(d) {
  if (!d) return null;
  if (typeof d === 'number') return Math.round(d);
  const m = String(d).match(/P(?:(\d+)D)?T?(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+)S)?/i);
  if (!m || !m[0] || m[0] === 'P' || m[0] === 'PT') {
    const n = parseInt(d, 10);
    return Number.isFinite(n) ? n : null;
  }
  const total = (+m[1] || 0) * 1440 + (+m[2] || 0) * 60 + (+m[3] || 0) + Math.round((+m[4] || 0) / 60);
  return total || null;
}

const typeOf = n => [].concat(n?.['@type'] || []).map(t => String(t).toLowerCase());

function findRecipe(node, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 8) return null;
  if (Array.isArray(node)) { for (const n of node) { const r = findRecipe(n, depth + 1); if (r) return r; } return null; }
  if (typeOf(node).includes('recipe')) return node;
  for (const k of ['@graph', 'mainEntity', 'mainEntityOfPage', 'itemListElement', 'item']) {
    const r = findRecipe(node[k], depth + 1);
    if (r) return r;
  }
  return null;
}

function imageUrl(img) {
  if (!img) return null;
  if (typeof img === 'string') return img;
  if (Array.isArray(img)) {
    // Prefer the widest listed image
    const objs = img.map(i => (typeof i === 'string' ? { url: i } : i)).filter(i => i?.url || i?.contentUrl);
    objs.sort((a, b) => (+b.width || 0) - (+a.width || 0));
    return objs[0] ? objs[0].url || objs[0].contentUrl : null;
  }
  return img.url || img.contentUrl || null;
}

// recipeInstructions comes in many shapes: a string, strings, HowToStep,
// HowToSection with itemListElement. Returns [{header}|string].
function steps(instr) {
  const out = [];
  const walk = (n) => {
    if (!n) return;
    if (typeof n === 'string') {
      const t = decode(n);
      // One big blob: split on line breaks or numbered steps
      t.split(/\n+|\s(?=\d+\.\s)/).map(s => s.replace(/^\d+\.\s*/, '').trim()).filter(Boolean).forEach(s => out.push(s));
      return;
    }
    if (Array.isArray(n)) { n.forEach(walk); return; }
    const t = typeOf(n);
    if (t.includes('howtosection')) {
      if (n.name) out.push({ header: decode(n.name) });
      walk(n.itemListElement || n.steps);
      return;
    }
    const text = decode(n.text || n.name || n.description || '');
    if (text) out.push(text);
    else if (n.itemListElement) walk(n.itemListElement);
  };
  walk(instr);
  return out;
}

function servingsFrom(y) {
  const vals = [].concat(y || []).map(v => String(v));
  for (const v of vals) { const m = v.match(/\d+/); if (m) return { servings: +m[0], yieldText: decode(vals.find(x => /\D/.test(x)) || v) }; }
  return { servings: null, yieldText: vals[0] ? decode(vals[0]) : null };
}

function keywordsFrom(r) {
  const words = [];
  for (const f of [r.recipeCategory, r.recipeCuisine]) for (const v of [].concat(f || [])) words.push(...String(v).split(','));
  return [...new Set(words.map(w => decode(w).toLowerCase()).filter(w => w && w.length <= 24))].slice(0, 6);
}

function fromJsonLd(r, pageUrl) {
  const { servings, yieldText } = servingsFrom(r.recipeYield);
  const prep = minutes(r.prepTime), cook = minutes(r.cookTime);
  let total = minutes(r.totalTime);
  if (!total && (prep || cook)) total = (prep || 0) + (cook || 0);
  let img = imageUrl(r.image);
  if (img) { try { img = new URL(img, pageUrl).toString(); } catch { img = null; } }
  return {
    title: decode(r.name) || 'Untitled recipe',
    description: decode(r.description).slice(0, 400) || null,
    imageUrl: img,
    prepMin: prep, cookMin: cook, totalMin: total,
    servings, yieldText,
    ingredientLines: [].concat(r.recipeIngredient || r.ingredients || []).map(decode).filter(Boolean),
    steps: steps(r.recipeInstructions),
    tags: keywordsFrom(r),
  };
}

function siteName(url, html) {
  const og = html.match(/<meta[^>]+property=["']og:site_name["'][^>]+content=["']([^"']+)/i) || html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:site_name/i);
  if (og) return decode(og[1]);
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return null; }
}

async function importFromUrl(rawUrl) {
  const u = await checkPublicUrl(rawUrl);
  let page;
  try {
    page = await fetchWithLimit(u.toString(), { accept: 'text/html,application/xhtml+xml', maxBytes: 6 * 1024 * 1024 });
  } catch (e) {
    // Sites that refuse apps (401/402/403/429/503) can still be read in the
    // user's own Chrome by the scheduled task: flag it so the caller queues it.
    if ([401, 402, 403, 429, 503].includes(e.status)) throw Object.assign(new Error("That website doesn't let apps read it directly"), { blocked: true });
    throw e;
  }
  const html = page.buf.toString('utf8');
  let recipe = null;
  const re = /<script[^>]*type=["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while (!recipe && (m = re.exec(html))) {
    const raw = m[1].trim().replace(/^<!--|-->$/g, '');
    try { recipe = findRecipe(JSON.parse(raw)); }
    catch { try { recipe = findRecipe(JSON.parse(raw.replace(/[\u0000-\u001f]+/g, ' '))); } catch {} }
  }
  if (!recipe) throw new Error("No recipe found on that page. If it's a video or social post, copy the recipe text and use “Type it in”.");
  const out = fromJsonLd(recipe, page.finalUrl);
  if (!out.ingredientLines.length && !out.steps.length) throw new Error('That page has a recipe card but no ingredients or steps in it');
  out.sourceUrl = u.toString();
  out.sourceName = siteName(page.finalUrl, html);
  return out;
}

// Downloads a recipe photo (public sites only) → { buf, ext } or null
async function downloadImage(url) {
  try {
    const { buf, type } = await fetchWithLimit(url, { accept: 'image/avif,image/webp,image/*', maxBytes: 12 * 1024 * 1024 });
    const ext = /png/.test(type) ? 'png' : /webp/.test(type) ? 'webp' : /gif/.test(type) ? 'gif' : /avif/.test(type) ? 'avif' : /jpe?g/.test(type) ? 'jpg' : null;
    if (!ext) return null;
    return { buf, ext };
  } catch { return null; }
}

// A Recipe object read from the page in the user's Chrome (by the scheduled
// task) → the same shape importFromUrl returns.
function fromBrowserRecipe(node, pageUrl, site) {
  const recipe = findRecipe(node);
  if (!recipe) throw new Error('No recipe found on that page');
  const out = fromJsonLd(recipe, pageUrl);
  if (!out.ingredientLines.length && !out.steps.length) throw new Error('That page has a recipe card but no ingredients or steps in it');
  out.sourceName = site ? decode(site) : (() => { try { return new URL(pageUrl).hostname.replace(/^www\./, ''); } catch { return null; } })();
  return out;
}

module.exports = { importFromUrl, downloadImage, fromBrowserRecipe, checkPublicUrl };
