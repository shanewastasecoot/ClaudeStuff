// Store choice + price comparison between Superstore and Walmart.
//
//   store-prefs.json – where a product should come from: { "steak strips": "walmart" }
//                      ('superstore' | 'walmart' | 'auto' = cheapest)
//   prices.json      – price book, filled by the cart task as it shops:
//                      { "milk": { superstore: {product, price, unitText, unit, at}, walmart: {…} } }
//   savings.json     – log of comparisons: [{ at, product, store, saved, prices }]
//
// Prices only ever come from the scheduled Claude task reading the store pages
// in the user's own Chrome; this module never fetches anything itself.

const fs = require('fs');
const path = require('path');

const PREFS_FILE = path.join(__dirname, 'store-prefs.json');
const PRICES_FILE = path.join(__dirname, 'prices.json');
const SAVINGS_FILE = path.join(__dirname, 'savings.json');

const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
function writeJson(file, data) {
  const tmp = file + '.tmp';
  fs.writeFile(tmp, JSON.stringify(data, null, 2), err => { if (!err) fs.rename(tmp, file, () => {}); });
}

let prefs = readJson(PREFS_FILE, {});
let prices = readJson(PRICES_FILE, {});
let savings = readJson(SAVINGS_FILE, []);

const STORES = ['superstore', 'walmart'];
const MODES = ['superstore', 'walmart', 'auto'];
const cfg = {
  // Items with no store said or saved get compared (user's choice, 2026-12-07)
  defaultMode: MODES.includes(process.env.STORE_DEFAULT_MODE) ? process.env.STORE_DEFAULT_MODE : 'auto',
  // Home store when prices are close or unknown
  homeStore: 'superstore',
  switchPct: parseFloat(process.env.PRICE_SWITCH_PCT) || 0.10,
  switchDollars: parseFloat(process.env.PRICE_SWITCH_DOLLARS) || 0.50,
  freshDays: parseFloat(process.env.PRICE_FRESH_DAYS) || 7,
};

// Word order doesn't matter: "2% milk" and "milk 2%" share prices and store.
const key = s => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}%.]+/gu, ' ').trim().split(' ').filter(Boolean).sort().join(' ');

// ── Store preferences ────────────────────────────────────────────────────────
function getPref(product) { const v = prefs[key(product)]; return (v && typeof v === 'object' ? v.mode : v) || null; }
function setPref(product, mode) {
  const k = key(product);
  if (!k) return;
  if (!mode || mode === 'clear') delete prefs[k];
  else if (MODES.includes(mode)) prefs[k] = { mode, name: String(product).trim().slice(0, 80) };
  writeJson(PREFS_FILE, prefs);
}
// { 'display name': mode } for the Prices page
const allPrefs = () => Object.fromEntries(Object.entries(prefs).map(([k, v]) => typeof v === 'object' ? [v.name || k, v.mode] : [k, v]));

// ── Prices ───────────────────────────────────────────────────────────────────
function money(v) {
  if (typeof v === 'number') return Number.isFinite(v) && v > 0 ? Math.round(v * 100) / 100 : null;
  const m = String(v || '').replace(',', '.').match(/(\d+(?:\.\d+)?)\s*(¢)?/);
  if (!m) return null;
  const n = parseFloat(m[1]) / (m[2] ? 100 : 1);
  return n > 0 ? Math.round(n * 100) / 100 : null;
}

// "$0.44/100g", "44.4 ¢/100g", "$5.47/1kg", "$1.10/ea", "$2.20 /1lb" →
// { value, per: '100g' | '100ml' | 'each' } so both stores compare like for like.
// Cents arrive as "¢", "c", "cents", or as "�" / "Â¢" when the sender's text
// encoding mangled the ¢ sign on the way here.
const UNIT_RE = /\$?\s*(\d+(?:\.\d+)?)\s*(¢|â¢|ï¿½|\uFFFD|cents?|c)?\s*(?:\/|per)\s*(\d+(?:\.\d+)?)?\s*(kg|g|lb|lbs|l|ml|ea|each|ct|count|un|unit|units)\b/;
function parseUnitPrice(text) {
  const t = String(text || '').toLowerCase().replace(/,/g, '.').replace(/\s+/g, ' ');
  const m = t.match(UNIT_RE);
  if (!m) return null;
  const v = parseFloat(m[1]) / (m[2] ? 100 : 1);
  const n = m[3] ? parseFloat(m[3]) : 1;
  if (!(v > 0) || !(n > 0)) return null;
  const u = m[4];
  if (u === 'g') return { value: v / n * 100, per: '100g' };
  if (u === 'kg') return { value: v / (n * 1000) * 100, per: '100g' };
  if (u === 'lb' || u === 'lbs') return { value: v / (n * 453.6) * 100, per: '100g' };
  if (u === 'ml') return { value: v / n * 100, per: '100ml' };
  if (u === 'l') return { value: v / (n * 1000) * 100, per: '100ml' };
  return { value: v / n, per: 'each' };
}

// Unit price text as shown in the app: garbled cents back to "¢".
const cleanUnitText = t => String(t || '').trim()
  .replace(/(\d)\s*(?:Â¢|ï¿½|\uFFFD|¢)/g, '$1¢')
  .replace(/(\d)\s*c(?=\s*\/)/gi, '$1¢')
  .slice(0, 40) || null;

// Package size from a product name: "987 ml", "12.4kg", "(4 l)", "5 x 200 ml",
// "12 Mega Rolls", "28 pouches", "6-Pack", "64 Count" → { g?, ml?, each? }.
// Sold-by-weight ranges ("0.53 - 0.85 KG") have no fixed size.
function sizeOf(name) {
  const t = String(name || '').toLowerCase().replace(/(\d),(\d)/g, '$1.$2');
  if (/\d(?:\.\d+)?\s*(?:-|–|to)\s*\d+(?:\.\d+)?\s*(?:kg|g|lb|lbs)\b/.test(t)) return null;
  const base = (n, u) => {
    if (u === 'kg') return ['g', n * 1000];
    if (/^(g|gr|grams?)$/.test(u)) return ['g', n];
    if (/^lbs?$/.test(u)) return ['g', n * 453.6];
    if (u === 'oz') return ['g', n * 28.35];
    if (/^(l|litres?|liters?)$/.test(u)) return ['ml', n * 1000];
    return ['ml', n];
  };
  const out = {};
  const multi = t.match(/(\d+)\s*[x×]\s*(\d+(?:\.\d+)?)\s*(kg|g|ml|l)\b/);
  const one = t.match(/(\d+(?:\.\d+)?)\s*(kg|g|gr|grams?|l|litres?|liters?|ml|lbs?|oz)\b/);
  if (multi) { const [d, q] = base(parseFloat(multi[2]), multi[3]); out[d] = q * parseInt(multi[1], 10); }
  else if (one) { const [d, q] = base(parseFloat(one[1]), one[2]); out[d] = q; }
  const cnt = t.match(/(\d+)\s*-?\s*(?:mega |double |family |regular |jumbo )?(count|ct|pack|pk|pouches|packets|pods|rolls|wieners|eggs|bars|pieces|pcs|cans|bottles|boxes|bags|slices|sheets|diapers|cups)\b/);
  if (cnt && parseInt(cnt[1], 10) > 0) out.each = parseInt(cnt[1], 10);
  return Object.keys(out).length ? out : null;
}

function recordPrice(product, store, info) {
  if (!STORES.includes(store) || !info) return null;
  const price = money(info.price);
  if (!price) return null;
  const k = key(product);
  if (!k) return null;
  const unitText = cleanUnitText(info.unitPrice || info.unitText);
  const entry = {
    product: String(info.product || '').trim().slice(0, 160) || null,
    price,
    unitText,
    unit: parseUnitPrice(unitText),
    onSale: !!info.onSale,
    at: new Date().toISOString(),
  };
  prices[k] = { ...(prices[k] || {}), name: String(product).trim().slice(0, 80), [store]: entry };
  writeJson(PRICES_FILE, prices);
  return entry;
}
// Entries saved before cents spellings were understood: read their unit price again
for (const row of Object.values(prices)) for (const st of ['superstore', 'walmart']) {
  const e = row && row[st];
  if (!e || !e.unitText) continue;
  if (!e.unit) e.unit = parseUnitPrice(e.unitText);
  e.unitText = cleanUnitText(e.unitText);
}
const getPrices = product => prices[key(product)] || {};
const isFresh = p => !!p && Date.now() - Date.parse(p.at || 0) < cfg.freshDays * 864e5;
const allPrices = () => prices;

// ── Deciding ─────────────────────────────────────────────────────────────────
const PER_DIM = { '100g': 'g', '100ml': 'ml', each: 'each' };
const PER_TXT = { g: 'per 100 g', ml: 'per 100 ml', each: 'each' };
function fmtSize(dim, q) {
  if (dim === 'each') return `${Math.round(q)} ct`;
  if (q >= 1000) return `${+(q / 1000).toFixed(2)} ${dim === 'g' ? 'kg' : 'L'}`;
  return `${Math.round(q)} ${dim}`;
}
// One store's offer in comparable terms: for each of g / ml / each, the
// package size and price per 100 g / 100 ml / item. Sizes read from the
// product name beat the unit price text (which is sometimes misread).
function offerUnits(p) {
  const out = {};
  for (const [dim, q] of Object.entries(sizeOf(p.product) || {})) {
    if (q > 0) out[dim] = { qty: q, unit: dim === 'each' ? p.price / q : p.price / q * 100, fromName: true };
  }
  if (p.unit && p.unit.value > 0) {
    const dim = PER_DIM[p.unit.per];
    if (dim && !out[dim]) out[dim] = { qty: dim === 'each' ? p.price / p.unit.value : p.price / p.unit.value * 100, unit: p.unit.value, fromName: false };
  }
  return out;
}
// How to compare two offers: same-size packages by shelf price; different
// sizes by unit price; unknown sizes by shelf price.
function basisFor(s, w) {
  const us = offerUnits(s), uw = offerUnits(w);
  const common = ['g', 'ml', 'each'].filter(d => us[d] && uw[d]);
  const d = common.find(x => us[x].fromName && uw[x].fromName) || common[0];
  if (!d) return { basis: 'price' };
  const a = us[d], b = uw[d];
  const sizes = { dim: d, superstore: a.qty, walmart: b.qty };
  if (Math.abs(a.qty - b.qty) / Math.max(a.qty, b.qty) <= 0.05) return { basis: 'price', sameSize: true, sizes };
  return { basis: 'unit', sv: a.unit, wv: b.unit, sizes };
}
function cheaperOf(s, w) {
  if (!s || !w) return null;
  const b = basisFor(s, w);
  const sv = b.basis === 'unit' ? b.sv : s.price, wv = b.basis === 'unit' ? b.wv : w.price;
  return sv < wv ? 'superstore' : wv < sv ? 'walmart' : null;
}

// s, w: price-book entries (or null when that store has no match).
// Walmart has no order minimum for this family (user, 2026-12-09), so the
// cheaper store wins whenever the difference is worth switching for.
function decide({ s, w, quantity = 1 }) {
  const qty = Math.max(1, quantity || 1);
  if (!s && !w) return { store: cfg.homeStore, reason: 'No price found at either store' };
  if (!w) return { store: 'superstore', reason: 'Not found at Walmart' };
  if (!s) return { store: 'walmart', reason: 'Not found at Superstore' };

  const b = basisFor(s, w);
  const unit = b.basis === 'unit';
  const sv = unit ? b.sv : s.price, wv = unit ? b.wv : w.price;
  const hi = Math.max(sv, wv), lo = Math.min(sv, wv);
  const pct = hi > 0 ? (hi - lo) / hi : 0;
  const cheaper = wv < sv ? 'walmart' : sv < wv ? 'superstore' : null;
  // Money saved: the shelf difference for same-size packs. For different
  // sizes, the saving on the smaller of the two packages (so a much bigger
  // pack doesn't inflate the figure).
  const cheapPrice = cheaper === 'walmart' ? w.price : s.price;
  const dearPrice = cheaper === 'walmart' ? s.price : w.price;
  const unitSaved = Math.min(cheapPrice * (hi / lo - 1), dearPrice * pct);
  const saved = Math.round((unit ? unitSaved : hi - lo) * qty * 100) / 100;
  const sizeTxt = b.sizes && unit ? ` (Walmart ${fmtSize(b.sizes.dim, b.sizes.walmart)}, Superstore ${fmtSize(b.sizes.dim, b.sizes.superstore)})` : '';
  const perTxt = unit ? PER_TXT[b.sizes.dim] : '';
  const pctTxt = `${Math.max(1, Math.round(pct * 100))}%`;
  const compare = { superstore: s.price, walmart: w.price, basis: b.basis, sizes: b.sizes || null, pct: Math.round(pct * 1000) / 10, saved };
  const name = st => (st === 'walmart' ? 'Walmart' : 'Superstore');
  const how = st => (unit ? `${name(st)} ${pctTxt} less ${perTxt}${sizeTxt}` : `$${saved.toFixed(2)} cheaper at ${name(st)}`);

  if (!cheaper) return { store: cfg.homeStore, reason: unit ? `Same price ${perTxt} at both` : 'Same price at both', ...compare, saved: 0 };
  if (cheaper === 'superstore') return { store: 'superstore', reason: how('superstore'), ...compare };
  const worth = pct >= cfg.switchPct || saved >= cfg.switchDollars;
  if (!worth) {
    const reason = unit
      ? (pct < 0.03 ? `About the same ${perTxt} — staying with Superstore` : `Walmart only ${pctTxt} less ${perTxt} — not worth switching`)
      : `Walmart only $${saved.toFixed(2)} cheaper — not worth switching`;
    return { store: cfg.homeStore, reason, ...compare, saved: 0 };
  }
  return { store: 'walmart', reason: how('walmart'), ...compare };
}

function logSaving(product, result) {
  if (!result || !(result.saved > 0)) return;
  savings.push({ at: new Date().toISOString(), product: String(product).slice(0, 120), store: result.store, saved: result.saved, superstore: result.superstore, walmart: result.walmart, v: 2 });
  const cutoff = Date.now() - 400 * 864e5;
  savings = savings.filter(x => Date.parse(x.at) > cutoff);
  writeJson(SAVINGS_FILE, savings);
}
const allSavings = () => savings;

// Savings logged before 2026-12-09 came from misread unit prices (garbled ¢)
// and ignored package sizes: re-check each once against the price book.
{
  let changed = false;
  savings = savings.filter(x => {
    if (x.v === 2) return true;
    changed = true;
    x.v = 2;
    const row = prices[key(x.product)];
    const s = row && row.superstore, w = row && row.walmart;
    if (!s || !w || s.price !== x.superstore || w.price !== x.walmart) return true; // prices since changed: keep
    const r = decide({ s, w });
    if (r.store !== x.store || !(r.saved > 0)) return false;
    x.saved = r.saved;
    return true;
  });
  if (changed) writeJson(SAVINGS_FILE, savings);
}

module.exports = { cfg, MODES, STORES, key, getPref, setPref, allPrefs, money, parseUnitPrice, sizeOf, offerUnits, recordPrice, getPrices, isFresh, allPrices, decide, cheaperOf, logSaving, allSavings };
