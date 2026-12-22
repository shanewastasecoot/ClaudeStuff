// Duplicate guard (the user asked for it on 2026-12-12 after two chocolate milks
// ended up in the carts).
//
// 1. List entries: a new entry that looks like one already on the list (same
//    product once counts, sizes and store words are taken off, e.g. "Chocolate
//    milk" and "Chocolate milk 1 litre") is held as 'held' and goes to no cart
//    until someone taps "Add anyway" in the app (or removes it).
// 2. Cart check: the scheduled task reads both carts (read-only) after runs that
//    added items, or when the user asks, and reports lines that look like the
//    same thing twice (across the two stores or two lines in one cart). The app
//    shows them on the List tab so the extra can be removed before checkout.
const fs = require('fs');
const path = require('path');

module.exports = function (app, o) {
  const { localOnly, broadcast, loadItems, saveItems, itemOut, parseEntry, isPaused, lastPauseAt } = o;
  const FILE = path.join(__dirname, 'cart-check.json');
  const HOLD_DAYS = 3;                 // list items are cleaned up 3 days after they're done anyway
  const AUTO_EVERY_MS = 45 * 60 * 1000; // automatic cart check at most this often
  const STORES = { superstore: 'Superstore', walmart: 'Walmart' };

  // ── 1. Look-alike list entries ─────────────────────────────────────────────
  const STOP = new Set(('a an the of some more few another other extra and or for please get buy ' +
    'bag bags box boxes carton cartons jug jugs bottle bottles pack packs package packages can cans tub tubs ' +
    'walmart superstore rcss store large small big').split(' '));
  const UNIT = /^(\d+(\.\d+)?)?(l|lt|ltr|litre|litres|liter|liters|ml|g|gr|gram|grams|kg|kilo|kilos|lb|lbs|pound|pounds|oz|pk|ct|count|dozen|x)?$/;
  const sing = w => w.length > 4 && w.endsWith('ies') ? w.slice(0, -3) + 'y'
    : w.length > 4 && /(ches|shes|sses|xes|oes)$/.test(w) ? w.slice(0, -2)
    : w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w;
  function dupKey(name) {
    let p = name;
    try { p = parseEntry(name).product || name; } catch {}
    const words = String(p).toLowerCase().replace(/[%,.()/+&'’!:;"-]/g, ' ').split(/\s+/)
      .filter(w => w && !STOP.has(w) && !UNIT.test(w)).map(sing);
    return [...new Set(words)].sort().join(' ');
  }

  // Another entry for the same product that's still on its way to a cart, or
  // went into one since the last checkout (the last time cart fill was paused).
  function findDuplicate(item, items) {
    const key = dupKey(item.name);
    if (!key) return null;
    const since = Math.max(Date.now() - HOLD_DAYS * 864e5, lastPauseAt() || 0);
    return items.find(x => x.id !== item.id && !x.checked
      && (x.syncStatus === 'pending' || x.syncStatus === 'syncing'
        || (x.syncStatus === 'synced' && Date.parse(x.syncedAt || x.addedAt) > since))
      && dupKey(x.name) === key) || null;
  }

  // Called for every new entry before it's saved: marks it 'held' if it looks
  // like one already on the list.
  function holdIfDuplicate(item, items) {
    const d = findDuplicate(item, items);
    if (!d) return false;
    item.syncStatus = 'held';
    item.dupOf = { id: d.id, name: d.name, status: d.syncStatus, store: d.cartStore || null,
      product: d.syncedProduct || null, at: d.syncedAt || d.addedAt };
    console.log(`  ✋  Held "${item.name}": looks like "${d.name}" already on the list`);
    return true;
  }

  // "Add anyway": the user wants it even though it looks like a duplicate.
  app.post('/api/items/:id/not-duplicate', (req, res) => {
    const items = loadItems();
    const item = items.find(i => i.id === req.params.id);
    if (!item) return res.status(404).json({ error: 'Not found' });
    if (item.syncStatus === 'held') { item.syncStatus = 'pending'; item.syncError = null; }
    item.dupOf = null;
    item.dupOk = true;
    saveItems(items);
    broadcast('item-updated', itemOut(item));
    res.json(itemOut(item));
  });

  // ── 2. Cart check ──────────────────────────────────────────────────────────
  let state = { requestedAt: null, at: null, carts: {}, dups: [], dismissed: [] };
  try { state = { ...state, ...JSON.parse(fs.readFileSync(FILE, 'utf8')) }; } catch {}
  const save = () => fs.writeFile(FILE, JSON.stringify(state, null, 2), () => {});
  const ts = s => Date.parse(s || '') || 0;
  const lineKey = l => `${l.store}:${String(l.name).toLowerCase().replace(/\s+/g, ' ').trim()}`;
  const dupKeyOf = d => d.lines.map(lineKey).sort().join('|');

  function due() {
    if (isPaused()) return { due: false, reason: 'paused' };
    if (ts(state.requestedAt) > ts(state.at)) return { due: true, reason: 'requested' };
    const lastAdd = Math.max(0, ...loadItems().filter(i => i.syncStatus === 'synced').map(i => ts(i.syncedAt)));
    if (lastAdd > ts(state.at) && Date.now() - ts(state.at) > AUTO_EVERY_MS) return { due: true, reason: 'items added since the last check' };
    return { due: false, reason: 'up to date' };
  }
  function out() {
    const dismissed = new Set(state.dismissed);
    const dups = state.dups.filter(d => !dismissed.has(d.key));
    const carts = {};
    for (const s of Object.keys(STORES)) {
      const c = state.carts[s];
      if (c) carts[s] = { at: c.at, error: c.error || null, count: (c.lines || []).length,
        units: (c.lines || []).reduce((n, l) => n + (Number(l.quantity) || 1), 0), lines: c.lines || [] };
    }
    const d = due();
    return { requestedAt: state.requestedAt, at: state.at, pending: d.due && d.reason === 'requested',
      paused: isPaused(), carts, dups, hidden: state.dups.length - dups.length };
  }
  const changed = () => broadcast('cart-check-updated', out());

  app.get('/api/cart-check', (_req, res) => res.json(out()));

  app.post('/api/cart-check/request', (_req, res) => {
    state.requestedAt = new Date().toISOString();
    save(); changed();
    res.json(out());
  });

  // "Not a duplicate": hides that pair (it comes back only if the lines change).
  app.post('/api/cart-check/dismiss', (req, res) => {
    const key = String(req.body.key || '');
    if (!key) return res.status(400).json({ error: 'key required' });
    if (!state.dismissed.includes(key)) state.dismissed.push(key);
    state.dismissed = state.dismissed.slice(-200);
    save(); changed();
    res.json(out());
  });

  // For the task: is a cart check due this run, and where are the carts?
  app.get('/api/cart-check/task', localOnly, (_req, res) => {
    const d = due();
    res.json({ ...d, paused: isPaused(),
      stores: { superstore: { cartUrl: `${o.storeUrl()}/en/cartReview` }, walmart: { cartUrl: 'https://www.walmart.ca/en/cart' } },
      listItems: loadItems().filter(i => !i.checked && i.syncStatus === 'synced')
        .map(i => ({ name: i.name, store: i.cartStore || null, product: i.syncedProduct || null })) });
  });

  // The task's report:
  // { superstore: { lines: [{name, quantity, price}] } | { error },
  //   walmart: same,
  //   dups: [{ title, note, lines: [{ store, name, quantity }] }] }
  app.post('/api/cart-check', localOnly, (req, res) => {
    const now = new Date().toISOString();
    const b = req.body || {};
    for (const s of Object.keys(STORES)) {
      const c = b[s];
      if (!c) continue;
      if (c.error) { state.carts[s] = { at: now, error: String(c.error).slice(0, 200), lines: state.carts[s]?.lines || [] }; continue; }
      const arr = v => Array.isArray(v) ? v : (v && typeof v === "object" ? [v] : []);
      const lines = arr(c.lines).slice(0, 150).map(l => ({
        name: String(l.name || '').trim().slice(0, 160),
        quantity: Math.max(1, Math.min(99, parseInt(l.quantity, 10) || 1)),
        price: Number.isFinite(Number(l.price)) && l.price !== null && l.price !== '' ? Number(l.price) : null,
      })).filter(l => l.name);
      state.carts[s] = { at: now, error: null, lines };
    }
    state.dups = (Array.isArray(b.dups) ? b.dups : (b.dups && typeof b.dups === "object" ? [b.dups] : [])).slice(0, 30).map(d => {
      const lines = (Array.isArray(d.lines) ? d.lines : (d.lines && typeof d.lines === "object" ? [d.lines] : [])).filter(l => STORES[l.store] && l.name).slice(0, 6)
        .map(l => ({ store: l.store, name: String(l.name).trim().slice(0, 160), quantity: Math.max(1, parseInt(l.quantity, 10) || 1) }));
      const x = { title: String(d.title || lines[0]?.name || 'Possible duplicate').trim().slice(0, 80),
        note: d.note ? String(d.note).trim().slice(0, 200) : null, lines };
      x.key = dupKeyOf(x);
      return x;
    }).filter(d => d.lines.length >= 2);
    state.at = now;
    save(); changed();
    const o2 = out();
    console.log(`  🛒  Cart check: ${o2.dups.length} possible duplicate(s)`);
    res.json({ ok: true, dups: o2.dups.length });
  });

  return { holdIfDuplicate, findDuplicate, dupKey };
};
