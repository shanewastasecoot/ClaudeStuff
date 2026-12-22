const express = require('express');
const fs = require('fs');
const path = require('path');
require('dotenv').config();

const history = require('./history');
const pricing = require('./pricing');

const app = express();
const PORT = process.env.PORT || 3000;
const DATA_FILE = path.join(__dirname, 'grocery-list.json');

// 'claude'     — items queue as pending; a scheduled Claude task fills the cart
//                via Claude in Chrome and reports back through /api/cart-queue.
// 'playwright' — legacy in-process Playwright sync (blocked by the store's bot
//                protection as of 2026-12; kept for reference).
const SYNC_MODE = (process.env.PCE_SYNC_MODE || 'claude').toLowerCase();
const STORE_URL = (process.env.PCE_STORE_URL || 'https://www.realcanadiansuperstore.ca').replace(/\/+$/, '');
const MAX_PER_RUN = Math.max(1, parseInt(process.env.CART_MAX_PER_RUN, 10) || 8);
const usePlaywright = () =>
  SYNC_MODE === 'playwright' && !!(process.env.PCE_EMAIL && process.env.PCE_PASSWORD);

// Requests that arrive through Cloudflare Tunnel also come from 127.0.0.1
// (cloudflared runs locally), so a loopback address alone is not enough:
// reject anything carrying proxy headers.
function isLocalRequest(req) {
  const ip = req.socket.remoteAddress || '';
  const loopback = ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
  const proxied = req.headers['cf-connecting-ip'] || req.headers['cf-ray'] || req.headers['x-forwarded-for'];
  return loopback && !proxied;
}

// Phones and PCs on the home network (private 10.x / 192.168.x / 172.16-31.x
// addresses, connecting directly, not through a tunnel) may use the list UI.
// The cart queue / Keep import endpoints stay on this PC only (localOnly).
function isHomeNetworkRequest(req) {
  if (req.headers['cf-connecting-ip'] || req.headers['cf-ray'] || req.headers['x-forwarded-for']) return false;
  const ip = (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  return /^10\./.test(ip) || /^192\.168\./.test(ip) || /^172\.(1[6-9]|2\d|3[01])\./.test(ip);
}

// Splits a spoken/typed entry into how many and what: "6 apples" → 6 × apples,
// "8 random baby packs" → 8 assorted baby packs, "Apples (3)" → 3 × Apples.
// Numbers that describe the product itself stay put: "2% milk", "4L milk",
// "12 pack coke", "2 litres of milk".
const NUMBER_WORDS = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7,
  eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
const UNIT_AFTER_NUMBER = /^(%|l\b|litres?\b|liters?\b|ml\b|lbs?\b|pounds?\b|kg\b|g\b|grams?\b|oz\b|packs?\b|pk\b|ct\b|count\b|cans?\b|bottles?\b|rolls?\b|-)/i;
function parseEntry(raw) {
  let text = String(raw).trim().replace(/\s+/g, ' ');
  let qty = null;
  let random = false;
  // Store: Superstore unless the entry mentions Walmart anywhere
  // ("steak strips from Walmart", "Walmart steak strips", "steak strips (walmart)").
  let store = 'superstore';
  let storeMode = null; // what the entry itself asked for, if anything
  // "cheapest milk", "milk (cheapest)", "milk best price" → compare both stores
  if (/\b(cheapest|cheaper|best price|lowest price)\b/i.test(text)) {
    storeMode = 'auto';
    text = text.replace(/\(\s*(cheapest|cheaper|best price|lowest price)\s*\)/gi, ' ')
               .replace(/\s*\b(?:wherever(?: is)?|whichever(?: is)?)?\s*(cheapest|cheaper|best price|lowest price)\b/gi, ' ')
               .replace(/\s+/g, ' ').trim();
  }
  if (/\b(super ?store|rcss)\b/i.test(text)) {
    storeMode = 'superstore';
    text = text.replace(/\(\s*(super ?store|rcss)\s*\)/gi, ' ')
               .replace(/\s*\b(?:from|at|@|in)\s+(?:the\s+)?(?:real canadian\s+)?(super ?store|rcss)\b/gi, ' ')
               .replace(/\b(?:real canadian\s+)?(super ?store|rcss)(?:'s)?\b/gi, ' ')
               .replace(/\s+/g, ' ').trim();
  }
  if (/\bwal-?mart\b/i.test(text)) {
    storeMode = 'walmart';
    store = 'walmart';
    text = text.replace(/\(\s*wal-?mart\s*\)/gi, ' ')
               .replace(/\s*\b(?:from|at|@|in)\s+wal-?mart\b/gi, ' ')
               .replace(/\bwal-?mart(?:'s)?\b/gi, ' ')
               .replace(/\s+/g, ' ').trim();
  }
  // Bracketed instructions anywhere: "(6)", "(random)"
  text = text.replace(/\((\d{1,2})\)/g, (_, n) => { qty = parseInt(n, 10); return ''; })
             .replace(/\((random|assorted|mixed|different)\)/gi, () => { random = true; return ''; });
  // Leading count: "6 apples", "six apples", "a couple of avocados".
  // "a dozen eggs" stays one carton ("dozen" describes the product).
  const m = text.match(/^(\d{1,2}|a couple(?: of)?|[a-z]+)\s+(.*)$/i);
  if (m && qty === null) {
    const word = m[1].toLowerCase().replace(/ of$/, '');
    const n = /^\d+$/.test(word) ? parseInt(word, 10)
      : word.startsWith('a couple') ? 2 : NUMBER_WORDS[word];
    if (n && !UNIT_AFTER_NUMBER.test(m[2])) {
      qty = n;
      text = m[2].replace(/^of\s+/i, '');
    }
  }
  // "random"/"assorted"/"different" right after the count: "8 random baby packs"
  text = text.replace(/^(random|assorted|mixed|different)\s+/i, () => { random = true; return ''; })
             .replace(/\s+(random|assorted|mixed)$/i, () => { random = true; return ''; })
             .trim();
  if (!text) text = String(raw).trim();
  // Plain "beef" means ground beef unless the entry says otherwise (user,
  // 2026-12-09): "Beef", "2 beef", "lean beef", "2 lbs of beef" → ground beef.
  // Anything naming a cut or kind ("stir fry beef", "beef jerky") stays as is.
  if (/^(?:\d+(?:\.\d+)?\s*(?:lbs?|pounds?|kg|g|grams?)\s+(?:of\s+)?)?(?:(?:extra[- ]?lean|lean|medium|regular)\s+)?beef$/i.test(text)) {
    text = text.replace(/beef$/i, 'ground beef');
  }
  return { product: text, quantity: qty || 1, random, store, storeMode };
}

// Where an item goes. Order: a choice made on this item in the app, then what
// the entry said ("… from Walmart", "cheapest …"), then the product's saved
// store, then the default (compare). 'auto' items get a store once prices are
// known (item.decidedStore); until then store is null.
function resolveStore(item) {
  const entry = parseEntry(item.name);
  const mode = item.storeMode || entry.storeMode || pricing.getPref(entry.product) || pricing.cfg.defaultMode;
  if (mode !== 'auto') return { mode, store: mode, entry };
  // Assorted picks ("8 random baby packs") have no one product to price
  if (entry.random) return { mode, store: pricing.cfg.homeStore, entry };
  return { mode, store: item.decidedStore || null, entry };
}
// What the page gets for an item
function itemOut(item) {
  const { mode, store } = resolveStore(item);
  return { ...item, store: store || 'undecided', storeMode: mode, preference: history.getPreference(item.name) };
}

function localOnly(req, res, next) {
  if (isLocalRequest(req)) return next();
  res.status(403).json({ error: 'Local requests only' });
}

// SSE subscribers
const clients = new Set();

// Anything not coming straight from this PC or the home network (i.e. through
// a tunnel such as ngrok / cloudflared) may only use the voice
// webhook, and only when WEBHOOK_TOKEN is set. The list UI, preferences and
// cart queue stay private to this computer.
app.use((req, res, next) => {
  if (isLocalRequest(req) || isHomeNetworkRequest(req)) return next();
  const isVoice = req.path === '/api/voice-add' && (req.method === 'GET' || req.method === 'POST');
  if (!isVoice) return res.status(404).send('Not found');
  if (!process.env.WEBHOOK_TOKEN) {
    return res.status(403).json({ error: 'Remote access disabled: set WEBHOOK_TOKEN in .env' });
  }
  next();
});

app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// Costco recommendations (costco.js): logs purchases, compares with Costco
const costco = require('./costco')(app, {
  localOnly: (...a) => localOnly(...a),
  broadcast: (...a) => broadcast(...a),
  history,
  pricing,
  isPaused: () => isPaused(),
});

// Duplicate guard (dupes.js): holds look-alike list entries, cart check
const dupes = require('./dupes')(app, {
  localOnly: (...a) => localOnly(...a),
  broadcast: (...a) => broadcast(...a),
  loadItems: () => loadItems(),
  saveItems: (...a) => saveItems(...a),
  itemOut: (...a) => itemOut(...a),
  parseEntry: (...a) => parseEntry(...a),
  isPaused: () => isPaused(),
  lastPauseAt: () => lastPauseAt,
  storeUrl: () => STORE_URL,
});

// Recipes + pantry (kitchen.js)
const kitchen = require('./kitchen')(app, {
  broadcast: (...a) => broadcast(...a),
  addListItem: (...a) => addListItem(...a),
  listItems: () => loadItems(),
  parseEntry: (...a) => parseEntry(...a),
  history,
  localOnly: (...a) => localOnly(...a),
});

// ── Persistence — in-memory with disk flush ───────────────────────────────────
// Keeping items in memory avoids concurrent-write races when multiple syncs run.

let _items = (() => {
  if (!fs.existsSync(DATA_FILE)) return [];
  try { return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); } catch { return []; }
})();

function loadItems() {
  return _items;
}

function saveItems(items) {
  _items = items;
  // Fire-and-forget async write to avoid blocking the event loop
  fs.writeFile(DATA_FILE, JSON.stringify(items, null, 2), () => {});
}

// ── Automatic cleanup ────────────────────────────────────────────────────────
// Items that are done (added to a cart, or ticked) disappear CLEANUP_DAYS
// (default 3) days after that happened. Queued, in-progress and failed items
// always stay. Saved product preferences live in purchase-history.json and are
// not touched, and the Keep seen-list stops removed entries being re-imported.
const CLEANUP_DAYS = Math.max(1, parseFloat(process.env.CLEANUP_DAYS) || 3);

function doneAt(item) {
  if (item.checked) return item.checkedAt || item.syncedAt || item.addedAt;
  if (item.syncStatus === 'synced') return item.syncedAt || item.addedAt;
  return null; // not done yet: keep
}

function cleanupOldItems() {
  const cutoff = Date.now() - CLEANUP_DAYS * 24 * 60 * 60 * 1000;
  const items = loadItems();
  const removed = items.filter(i => { const t = Date.parse(doneAt(i) || ''); return t && t < cutoff; });
  if (!removed.length) return;
  // Things that went into a cart 3+ days ago are presumably at home now.
  for (const i of removed) if (!i.pantried && i.syncStatus === 'synced') { i.pantried = true; kitchen.stockFromListItem(i); }
  const gone = new Set(removed.map(i => i.id));
  saveItems(items.filter(i => !gone.has(i.id)));
  for (const i of removed) broadcast('item-deleted', { id: i.id });
  console.log(`  🧹  Cleanup removed ${removed.length} item(s) done more than ${CLEANUP_DAYS} days ago`);
}

// ── Real-time push ────────────────────────────────────────────────────────────

function broadcast(event, data) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of clients) {
    try { res.write(payload); } catch {}
  }
}

app.get('/events', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();
  clients.add(res);
  res.write('event: connected\ndata: {}\n\n');
  req.on('close', () => clients.delete(res));
});

// ── REST API ─────────────────────────────────────────────────────────────────

app.get('/api/items', (_req, res) => {
  res.json(loadItems().map(itemOut));
});

let lastItemId = 0;
function addListItem(name, extra = {}) {
  const items = loadItems();
  // Unique, increasing ids even when several are added in the same millisecond
  lastItemId = Math.max(Date.now(), lastItemId + 1);
  const item = {
    id: String(lastItemId),
    name,
    checked: false,
    syncStatus: 'pending',
    syncedProduct: null,
    syncError: null,
    addedAt: new Date().toISOString(),
    ...extra,
  };
  dupes.holdIfDuplicate(item, items);
  items.push(item);
  saveItems(items);
  broadcast('item-added', itemOut(item));
  if (usePlaywright() && item.syncStatus === 'pending') syncItem(item.id).catch(console.error);
  return item;
}

app.post('/api/items', async (req, res) => {
  const name = (req.body.name || '').trim();
  if (!name) return res.status(400).json({ error: 'Name required' });
  res.json(addListItem(name));
});

app.patch('/api/items/:id', (req, res) => {
  const items = loadItems();
  const item = items.find(i => i.id === req.params.id);
  if (!item) return res.status(404).json({ error: 'Not found' });
  // Whitelist mutable fields — never let the client set syncStatus/id directly
  if (req.body.checked !== undefined) {
    item.checked = !!req.body.checked;
    item.checkedAt = item.checked ? new Date().toISOString() : null;
    // Ticked = got it → it's in the pantry now
    if (item.checked && !item.pantried) { item.pantried = true; kitchen.stockFromListItem(item); }
  }
  if (req.body.name !== undefined) {
    item.name = String(req.body.name).trim() || item.name;
    item.decidedStore = null; item.compare = null;
    // Renamed a held look-alike: hold it only if it still looks like another entry
    if (item.syncStatus === 'held') { item.syncStatus = 'pending'; item.dupOf = null; dupes.holdIfDuplicate(item, items); }
  }
  // Store choice from the app: 'superstore' | 'walmart' | 'auto'; always=true
  // also saves it for this product from now on.
  if (req.body.store !== undefined && pricing.MODES.includes(req.body.store)) {
    if (item.syncStatus === 'synced') return res.status(409).json({ error: 'Already in a cart' });
    item.storeMode = req.body.store;
    item.decidedStore = null; item.compare = null;
    if (req.body.always) pricing.setPref(parseEntry(item.name).product, req.body.store);
    if (item.syncStatus === 'failed') { item.syncStatus = 'pending'; item.syncError = null; }
  }
  saveItems(items);
  broadcast('item-updated', itemOut(item));
  res.json(itemOut(item));
});

app.delete('/api/items/:id', (req, res) => {
  const items = loadItems().filter(i => i.id !== req.params.id);
  saveItems(items);
  broadcast('item-deleted', { id: req.params.id });
  res.json({ ok: true });
});

// Puts an item back in the cart queue (Claude mode).
function queueItem(itemId) {
  const items = loadItems();
  const item = items.find(i => i.id === itemId);
  if (!item) return false;
  item.syncStatus = 'pending';
  item.syncError = null;
  saveItems(items);
  broadcast('item-updated', itemOut(item));
  return true;
}

app.post('/api/items/:id/sync', (req, res) => {
  if (usePlaywright()) {
    res.json({ ok: true });
    return syncItem(req.params.id).catch(console.error);
  }
  if (!queueItem(req.params.id)) return res.status(404).json({ error: 'Not found' });
  res.json({ ok: true, queued: true });
});

app.post('/api/sync-all', (req, res) => {
  const pending = loadItems().filter(i => i.syncStatus !== 'synced' && !i.checked);
  res.json({ ok: true, count: pending.length });
  if (usePlaywright()) {
    (async () => {
      for (const item of pending) await syncItem(item.id).catch(console.error);
    })();
  } else {
    for (const item of pending) if (item.syncStatus === 'failed') queueItem(item.id);
  }
});

app.get('/api/status', (_req, res) => {
  const configured = SYNC_MODE === 'playwright'
    ? !!(process.env.PCE_EMAIL && process.env.PCE_PASSWORD)
    : true;
  res.json({ configured, mode: SYNC_MODE, pause: pauseOut() });
});

// ── Pause while the user checks out ──────────────────────────────────────────
// A cart that changes mid-checkout (an item added by the scheduled task) makes
// the store's checkout reload or recalculate. While paused the queues hand out
// nothing and new 'syncing' marks are refused, so no run touches either cart.
// A pause always ends on its own so the task can't stay off by accident.
const PAUSE_FILE = path.join(__dirname, 'pause.json');
const PAUSE_DEFAULT_MIN = 60;
let pausedUntil = (() => {
  try { return Date.parse(JSON.parse(fs.readFileSync(PAUSE_FILE, 'utf8')).until) || 0; } catch { return 0; }
})();
let pauseTimer = null;
// When cart fill was last paused (= the user was checking out): list entries
// that went into a cart before that count as ordered for the duplicate check.
let lastPauseAt = (() => {
  try { return Date.parse(JSON.parse(fs.readFileSync(PAUSE_FILE, 'utf8')).pausedAt) || 0; } catch { return 0; }
})();
const isPaused = () => Date.now() < pausedUntil;
// A cart-fill run marked an item 'syncing' in the last 10 minutes: still working.
function runBusy() {
  return loadItems().some(i =>
    i.syncStatus === 'syncing' && i.syncingAt && Date.now() - Date.parse(i.syncingAt) < 10 * 60 * 1000);
}
function pauseOut() {
  return { paused: isPaused(), until: isPaused() ? new Date(pausedUntil).toISOString() : null, busy: runBusy() };
}
function schedulePauseEnd() {
  clearTimeout(pauseTimer);
  if (isPaused()) pauseTimer = setTimeout(() => broadcast('pause-updated', pauseOut()), pausedUntil - Date.now() + 500);
}
schedulePauseEnd();

app.get('/api/pause', (_req, res) => res.json(pauseOut()));

// { minutes: 60 } pauses (1-240 min); { minutes: 0 } resumes.
app.post('/api/pause', (req, res) => {
  const raw = req.body && req.body.minutes;
  const minutes = raw === undefined ? PAUSE_DEFAULT_MIN : Number(raw);
  if (!Number.isFinite(minutes) || minutes < 0) return res.status(400).json({ error: 'minutes must be 0-240' });
  if (minutes > 0 && !isPaused()) lastPauseAt = Date.now();
  pausedUntil = minutes > 0 ? Date.now() + Math.min(240, minutes) * 60 * 1000 : 0;
  fs.writeFile(PAUSE_FILE, JSON.stringify({ until: pausedUntil ? new Date(pausedUntil).toISOString() : null,
    pausedAt: lastPauseAt ? new Date(lastPauseAt).toISOString() : null }), () => {});
  schedulePauseEnd();
  console.log(pausedUntil ? `  ⏸️  Cart fill paused until ${new Date(pausedUntil).toLocaleTimeString()}` : '  ▶️  Cart fill resumed');
  broadcast('pause-updated', pauseOut());
  res.json(pauseOut());
});

// ── Cart queue for the scheduled Claude task (local only) ────────────────────

const WALMART_URL = 'https://www.walmart.ca';
// Preferences are kept per store: Superstore picks under the bare product
// ("apple sauce"), Walmart picks under "walmart:apple sauce".
const prefKey = (store, term) => (store === 'walmart' ? `walmart:${term}` : term);

// ?store=walmart hands out the Walmart queue; anything else is Superstore.
app.get('/api/cart-queue', localOnly, (req, res) => {
  const store = req.query.store === 'walmart' ? 'walmart' : 'superstore';
  const storeUrl = store === 'walmart' ? WALMART_URL : STORE_URL;
  decideFromCache();
  const queue = loadItems()
    .filter(i => !i.checked && (i.syncStatus === 'pending' || i.syncStatus === 'syncing'))
    .filter(i => resolveStore(i).store === store)
    .map(i => {
      const { product, quantity, random } = parseEntry(i.name);
      // Assorted picks have no single "usual" product.
      const pref = random ? null
        : (history.getPreference(prefKey(store, product)) || history.getPreference(prefKey(store, i.name)));
      const query = pref?.product || product;
      return {
        id: i.id,
        name: i.name,
        product,
        quantity,
        random,
        // Started by an earlier run that didn't finish: may already be in the cart
        retry: i.syncStatus === 'syncing',
        preferredProduct: pref?.product || null,
        searchUrl: store === 'walmart'
          ? `${WALMART_URL}/en/search?q=${encodeURIComponent(query)}`
          : `${STORE_URL}/en/search?search-bar=${encodeURIComponent(query)}`,
      };
    });
  // A run marks each item 'syncing' as it starts on it, so a recent 'syncing'
  // timestamp means a cart-fill run is still working; the next scheduled run
  // should skip instead of working the same items in parallel. A stale one
  // (run crashed) stops counting after 10 minutes and the item is retried.
  const busy = runBusy();
  // Hand out at most MAX_PER_RUN items per run: 30+ back-to-back searches made
  // Superstore answer "Access Denied", so a big backlog is spread over several
  // runs instead (the rest stay queued for the next run).
  // Price checks this run already used Superstore searches; keep the total
  // under the point where it blocked us.
  const used = store === 'superstore' && Date.now() - lastPriceCheck.at < 20 * 60 * 1000 ? lastPriceCheck.superstoreSearches : 0;
  const batch = isPaused() ? [] : queue.slice(0, Math.max(store === 'superstore' ? 3 : 1, MAX_PER_RUN - used));
  const { paused, until: pausedUntilIso } = pauseOut();
  res.json({ store, storeUrl, busy, paused, pausedUntil: pausedUntilIso, count: batch.length, remaining: queue.length - batch.length, items: batch });
});

// ── Price comparison (local only) ────────────────────────────────────────────
// 'auto' items need a price from both stores before they get a store. Fresh
// prices from the price book are used straight away; anything missing is
// handed to the task through /api/price-check, which reads the price on each
// store's search page and reports it to /api/items/:id/prices.
const PRICE_CHECK_MAX = Math.max(1, parseInt(process.env.PRICE_CHECK_MAX, 10) || 6);
let lastPriceCheck = { at: 0, superstoreSearches: 0 };

const searchUrlFor = (store, query) => store === 'walmart'
  ? `${WALMART_URL}/en/search?q=${encodeURIComponent(query)}`
  : `${STORE_URL}/en/search?search-bar=${encodeURIComponent(query)}`;

function applyDecision(item, entry, s, w) {
  const result = pricing.decide({ s, w, quantity: entry.quantity });
  item.decidedStore = result.store;
  item.compare = { ...result, rules: 2, at: new Date().toISOString() };
  return result;
}

// Items still waiting to be added were given a store by the older rules
// (Walmart order minimum, misread unit prices): decide them again once at
// startup. Items already in a cart or being added are left alone.
{
  const items = loadItems();
  let n = 0;
  for (const i of items) {
    if (i.checked || i.syncStatus !== 'pending' || !i.decidedStore || !i.compare) continue;
    if (resolveStore(i).mode !== 'auto') continue;
    if (i.compare.rules === 2) continue;
    delete i.decidedStore; delete i.compare; n++;
  }
  if (n) { saveItems(items); console.log(`Re-deciding ${n} waiting item(s) with the current price rules`); }
}

// Decide every waiting 'auto' item whose two prices are already known and fresh.
function decideFromCache() {
  const items = loadItems();
  let changed = false;
  for (const i of items) {
    if (i.checked || i.syncStatus !== 'pending') continue;
    const r = resolveStore(i);
    if (r.mode !== 'auto' || r.store) continue;
    const p = pricing.getPrices(r.entry.product);
    if (pricing.isFresh(p.superstore) && pricing.isFresh(p.walmart)) {
      applyDecision(i, r.entry, p.superstore, p.walmart);
      broadcast('item-updated', itemOut(i));
      changed = true;
    }
  }
  if (changed) saveItems(items);
}

app.get('/api/price-check', localOnly, (_req, res) => {
  decideFromCache();
  const waiting = loadItems()
    .filter(i => !i.checked && (i.syncStatus === 'pending' || i.syncStatus === 'syncing'))
    .filter(i => { const r = resolveStore(i); return r.mode === 'auto' && !r.store; });
  const batch = (isPaused() ? [] : waiting.slice(0, PRICE_CHECK_MAX)).map(i => {
    const { entry } = resolveStore(i);
    const p = pricing.getPrices(entry.product);
    const out = { id: i.id, name: i.name, product: entry.product, quantity: entry.quantity, retry: i.syncStatus === 'syncing', stores: {} };
    for (const st of pricing.STORES) {
      const pref = history.getPreference(prefKey(st, entry.product));
      out.stores[st] = {
        needPrice: !pricing.isFresh(p[st]),
        known: pricing.isFresh(p[st]) ? { product: p[st].product, price: p[st].price, unitPrice: p[st].unitText } : null,
        preferredProduct: pref?.product || null,
        searchUrl: searchUrlFor(st, pref?.product || entry.product),
      };
    }
    return out;
  });
  if (batch.length) lastPriceCheck = { at: Date.now(), superstoreSearches: batch.filter(b => b.stores.superstore.needPrice).length };
  const { paused, until: pausedUntilIso } = pauseOut();
  res.json({ busy: runBusy(), paused, pausedUntil: pausedUntilIso, count: batch.length, remaining: waiting.length - batch.length, items: batch });
});

// The task reports what each store charges for an item; the server picks the
// store (cheaper by 10% / $0.50, compared like for like on package size) and
// says where to add it.
app.post('/api/items/:id/prices', localOnly, (req, res) => {
  const items = loadItems();
  const item = items.find(i => i.id === req.params.id);
  if (!item) return res.status(404).json({ error: 'Not found' });
  const { entry } = resolveStore(item);
  const b = req.body || {};
  const got = {};
  for (const st of pricing.STORES) {
    const info = b[st];
    if (info && info.notFound) got[st] = 'none';
    else if (info) got[st] = pricing.recordPrice(entry.product, st, info) || 'none';
  }
  const p = pricing.getPrices(entry.product);
  const pick = st => got[st] === 'none' ? null : got[st] || (pricing.isFresh(p[st]) ? p[st] : null);
  const result = applyDecision(item, entry, pick('superstore'), pick('walmart'));
  saveItems(items);
  broadcast('item-updated', itemOut(item));
  const pref = history.getPreference(prefKey(result.store, entry.product));
  res.json({ store: result.store, reason: result.reason, saved: result.saved || 0, preferredProduct: pref?.product || null, searchUrl: searchUrlFor(result.store, pref?.product || entry.product) });
});

// Price book, saved stores and savings for the Prices page
app.get('/api/prices', (_req, res) => {
  const monthStart = new Date(); monthStart.setDate(1); monthStart.setHours(0, 0, 0, 0);
  const all = pricing.allSavings();
  const month = all.filter(x => Date.parse(x.at) >= monthStart.getTime());
  res.json({
    prices: pricing.allPrices(), prefs: pricing.allPrefs(),
    cheaper: Object.fromEntries(Object.entries(pricing.allPrices()).map(([k, r]) => [k, pricing.cheaperOf(r.superstore, r.walmart)])),
    savings: { month: Math.round(month.reduce((a, x) => a + x.saved, 0) * 100) / 100, monthCount: month.length, total: Math.round(all.reduce((a, x) => a + x.saved, 0) * 100) / 100, recent: all.slice(-30).reverse() },
    cfg: pricing.cfg,
  });
});

app.post('/api/store-prefs', (req, res) => {
  const product = String(req.body?.product || '').trim();
  const mode = req.body?.mode;
  if (!product) return res.status(400).json({ error: 'Product required' });
  if (mode !== 'clear' && !pricing.MODES.includes(mode)) return res.status(400).json({ error: 'Bad store' });
  pricing.setPref(product, mode);
  res.json({ ok: true, prefs: pricing.allPrefs() });
});

app.post('/api/items/:id/cart-result', localOnly, (req, res) => {
  const status = req.body.status;
  if (!['syncing', 'synced', 'failed'].includes(status)) {
    return res.status(400).json({ error: "status must be 'syncing', 'synced' or 'failed'" });
  }
  const items = loadItems();
  const item = items.find(i => i.id === req.params.id);
  if (!item) return res.status(404).json({ error: 'Not found' });
  // Paused mid-run: don't start another item (results for one already started still count).
  if (status === 'syncing' && isPaused()) {
    return res.json({ ok: false, paused: true, pausedUntil: new Date(pausedUntil).toISOString() });
  }

  item.syncStatus = status;
  if (status === 'synced') {
    const productName = String(req.body.productName || '').trim() || item.name;
    item.syncedProduct = productName;
    item.syncedAt = new Date().toISOString();
    item.syncError = null;
    // The product was already in that cart, so this entry raised its quantity
    item.alreadyInCart = req.body.alreadyInCart === true ? (parseInt(req.body.cartQuantity, 10) || true) : undefined;
    // Remember the pick under the bare product ("apples", not "6 apples"),
    // except for assorted picks, which have no single product to remember.
    const { entry, store } = resolveStore(item);
    const st = store || pricing.cfg.homeStore;
    item.cartStore = st;
    // Count the saving once, when it's actually bought at the cheaper store
    if (item.compare && item.compare.store === st && item.compare.saved > 0 && !item.savingLogged) {
      pricing.logSaving(entry.product, item.compare);
      item.savingLogged = true;
    }
    if (!entry.random) history.recordPurchase(prefKey(st, entry.product), productName);
    if (req.body.price !== undefined && !entry.random) {
      pricing.recordPrice(entry.product, st, { product: productName, price: req.body.price, unitPrice: req.body.unitPrice, onSale: req.body.onSale });
    }
    // Purchase log for the Costco tab (assorted picks have no single product)
    if (!entry.random) {
      costco.logPurchase({ term: entry.product, name: item.name, store: st, product: productName,
        price: req.body.price, unitPrice: req.body.unitPrice, quantity: entry.quantity });
    }
  } else if (status === 'failed') {
    item.syncError = String(req.body.error || 'Could not add to cart').slice(0, 300);
  } else {
    item.syncError = null;
    item.syncingAt = new Date().toISOString();
  }
  saveItems(items);
  broadcast('item-updated', itemOut(item));
  res.json({ ok: true, item: itemOut(item) });
});

// ── Google Keep import (local only) ──────────────────────────────────────────
// The scheduled task reads the unticked items of the shared Keep "Grocery" note
// (where "Hey Google, add X to my grocery list" lands) and posts them here.
// Keep is never modified: we remember which entries we've already seen and only
// queue entries that are new since the previous read. The very first read just
// records a baseline, so items already on the note are not imported.

const KEEP_SEEN_FILE = path.join(__dirname, 'keep-seen.json');
const normName = s => String(s).trim().replace(/\s+/g, ' ').toLowerCase();

app.post('/api/keep-sync', localOnly, (req, res) => {
  const current = (Array.isArray(req.body.items) ? req.body.items : [])
    .map(s => String(s).trim().replace(/\s+/g, ' '))
    .filter(s => s && s.length <= 100);

  let seen = null;
  try { seen = JSON.parse(fs.readFileSync(KEEP_SEEN_FILE, 'utf8')); } catch {}

  // An empty read is more likely a page that didn't load than a cleared note;
  // don't let it wipe the baseline (which would re-import everything later).
  if (current.length === 0) {
    return res.json({ ok: true, baseline: !seen, imported: [], note: 'Empty list — nothing changed' });
  }

  // Keep only renders the part of a long note that's on screen. Unless the
  // reader confirms it scrolled to the end (complete: true), treat the read as
  // partial: add what it saw to the baseline but don't forget entries it missed,
  // or they'd look "new" (and be imported) next time.
  const complete = req.body.complete === true;
  const save = () => {
    const next = complete ? current.map(normName) : [...new Set([...(seen || []), ...current.map(normName)])];
    fs.writeFileSync(KEEP_SEEN_FILE, JSON.stringify(next, null, 2));
  };

  if (!Array.isArray(seen)) {
    save();
    return res.json({ ok: true, baseline: true, imported: [], seenCount: current.length });
  }

  const seenSet = new Set(seen);
  const items = loadItems();
  const queuedNames = new Set(items.filter(i => !i.checked && i.syncStatus !== 'synced').map(i => normName(i.name)));
  const imported = [];
  for (const name of current) {
    const key = normName(name);
    if (seenSet.has(key) || queuedNames.has(key)) continue;
    const item = {
      id: `${Date.now()}${imported.length}`,
      name,
      checked: false,
      syncStatus: 'pending',
      syncedProduct: null,
      syncError: null,
      addedAt: new Date().toISOString(),
      source: 'keep',
    };
    dupes.holdIfDuplicate(item, items);
    items.push(item);
    queuedNames.add(key);
    imported.push(name);
    broadcast('item-added', itemOut(item));
  }
  if (imported.length) saveItems(items);
  save();
  res.json({ ok: true, baseline: false, imported });
});

// ── Purchase history ──────────────────────────────────────────────────────────

app.get('/api/history', (_req, res) => {
  res.json(history.getAllPreferences());
});

app.put('/api/history/:term', (req, res) => {
  const term    = decodeURIComponent(req.params.term);
  const product = (req.body.product || '').trim();
  if (!product) return res.status(400).json({ error: 'product required' });
  history.setPreference(term, product);
  broadcast('history-updated', history.getAllPreferences());
  res.json({ ok: true });
});

app.delete('/api/history/:term', (req, res) => {
  history.clearPreference(decodeURIComponent(req.params.term));
  broadcast('history-updated', history.getAllPreferences());
  res.json({ ok: true });
});

// ── Trigger order history scan ────────────────────────────────────────────────

app.post('/api/scan-orders', (req, res) => {
  if (SYNC_MODE !== 'playwright') {
    return res.status(410).json({
      message: 'Order import now runs through Claude in Chrome — ask Claude to re-read your Superstore order history.',
    });
  }
  res.json({ ok: true, message: 'Scan started — browser will open on this computer. Check the terminal for results.' });
  const { execFile } = require('child_process');
  execFile(process.execPath, [require('path').join(__dirname, 'scripts', 'scan-history.js'), '--auto'], {
    env: { ...process.env },
    cwd: __dirname,
  }, (err, stdout, stderr) => {
    if (err) {
      console.error('[scan-orders] failed:', err.message);
    } else {
      console.log('[scan-orders] complete\n', stdout);
      broadcast('history-updated', history.getAllPreferences());
    }
  });
});

// ── Google Home / IFTTT voice webhook ────────────────────────────────────────
// Accepts both POST (application/json body) and GET (?name=milk) so it works
// with IFTTT's Webhooks service using either method.
// Set WEBHOOK_TOKEN in .env to require ?token=... on every request.

function checkWebhookToken(req, res) {
  const expected = process.env.WEBHOOK_TOKEN;
  if (!expected) return true;
  const provided = req.query.token || req.headers['x-webhook-token'];
  if (provided !== expected) {
    res.status(401).json({ error: 'Invalid token' });
    return false;
  }
  return true;
}

function handleVoiceAdd(name, res) {
  name = (name || '').trim();
  if (!name) return res.status(400).json({ error: 'Missing item name' });

  const items = loadItems();
  const item = {
    id: Date.now().toString(),
    name,
    checked: false,
    syncStatus: 'pending',
    syncedProduct: null,
    syncError: null,
    addedAt: new Date().toISOString(),
    source: 'voice',
  };
  dupes.holdIfDuplicate(item, items);
  items.push(item);
  saveItems(items);
  broadcast('item-added', itemOut(item));
  res.json({ ok: true, item });

  if (usePlaywright() && item.syncStatus === 'pending') syncItem(item.id).catch(console.error);
}

app.post('/api/voice-add', (req, res) => {
  if (!checkWebhookToken(req, res)) return;
  handleVoiceAdd(req.body.name || req.body.item, res);
});

app.get('/api/voice-add', (req, res) => {
  if (!checkWebhookToken(req, res)) return;
  handleVoiceAdd(req.query.name || req.query.item, res);
});

// ── Sync logic ────────────────────────────────────────────────────────────────

async function syncItem(itemId) {
  // Mark as syncing
  let items = loadItems();
  const item = items.find(i => i.id === itemId);
  if (!item) return;
  item.syncStatus = 'syncing';
  item.syncError = null;
  saveItems(items);
  broadcast('item-updated', { ...item });

  const { addToCart } = require('./pcexpress');
  try {
    const result = await addToCart(item.name);
    item.syncStatus = 'synced';
    item.syncedProduct = result.productName;
    item.syncedAt = new Date().toISOString();
  } catch (err) {
    item.syncStatus = 'failed';
    item.syncError = err.message;
  }

  // Re-read in case list changed while we awaited
  items = loadItems();
  const idx = items.findIndex(i => i.id === itemId);
  if (idx !== -1) {
    items[idx] = { ...items[idx], ...item };
    saveItems(items);
    broadcast('item-updated', items[idx]);
  }
}

// ── Start ─────────────────────────────────────────────────────────────────────

app.listen(PORT, () => {
  cleanupOldItems();
  setInterval(cleanupOldItems, 60 * 60 * 1000); // hourly
  const url = process.env.PUBLIC_URL || `http://localhost:${PORT}`;
  console.log(`\n  Grocery list → ${url}\n`);
  if (SYNC_MODE === 'playwright') {
    console.log(usePlaywright()
      ? '  ✓  Playwright sync on. Items will auto-sync on add.\n'
      : '  ⚠  PCE_SYNC_MODE=playwright but PCE_EMAIL / PCE_PASSWORD are missing.\n');
  } else {
    console.log(`  ✓  Cart fill via scheduled Claude task. Queue: http://localhost:${PORT}/api/cart-queue (local only)\n`);
  }
  console.log('  Google Home / IFTTT webhook:');
  console.log(`    POST ${url}/api/voice-add  body: {"name":"<item>"}`);
  console.log(`    GET  ${url}/api/voice-add?name=<item>`);
  if (process.env.WEBHOOK_TOKEN) {
    console.log('    Token required: append ?token=<WEBHOOK_TOKEN from .env> or set X-Webhook-Token header\n');
  } else {
    console.log('    (no token required — set WEBHOOK_TOKEN in .env to secure it)\n');
  }
});
