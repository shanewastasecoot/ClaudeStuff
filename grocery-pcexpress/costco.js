/**
 * Costco recommendations.
 *
 * Watches what the family buys (every item the cart task adds is logged in
 * purchases.json) and suggests repeat buys that may be cheaper at Costco.
 *
 * costco.ca hides warehouse prices for most groceries, so prices come from:
 *   - Costco receipt photos (read by the scheduled task), or
 *   - a price the user types in the Costco tab.
 * The scheduled task also looks each repeat buy up on costco.ca (a couple per
 * run) to find the matching Costco product and its pack size, and keeps any
 * price the site does show (online prices run higher than the warehouse).
 *
 * costco.json shape:
 *   { items: { "<term>": { costcoProduct, costcoUrl, warehouseOnly, notFound,
 *                          lookedUpAt, price, priceSource, priceAt, dismissed } },
 *     receipts: [ { id, files, status, at, readAt, date, lines, matched, error } ],
 *     blockedUntil }
 */
const fs = require('fs');
const path = require('path');
const express = require('express');

const COSTCO_FILE = path.join(__dirname, 'costco.json');
const PURCHASES_FILE = path.join(__dirname, 'purchases.json');
const RECEIPT_DIR = path.join(__dirname, 'costco-receipts');

const MIN_BUYS = 2;            // bought at least this many times to be a candidate
const WORTH_PCT = 0.10;        // Costco must be this much cheaper per unit
const LOOKUPS_PER_RUN = 2;     // costco.ca searches per scheduled run
const LOOKUP_REFRESH_DAYS = 90;
const BLOCK_PAUSE_HOURS = 12;

// Spoils quickly: a Costco-size pack only pays off if it gets used in time.
const PERISHABLE = /\b(banana|berr|raspberr|strawberr|blueberr|avocado|lettuce|spinach|salad|tomato|cucumber|(?:red|green|yellow|orange|bell|sweet) peppers?\b|snap peas|mushroom|bread|buns?\b|bagel|milk|(?:whipping|heavy|sour|table) cream\b|yogurt|herb|cilantro|parsley|green onion|onion)/i;

const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const writeJson = (f, data) => fs.writeFile(f, JSON.stringify(data, null, 2), () => {});
const now = () => new Date().toISOString();
const str = (v, max = 200) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const num = v => { const n = typeof v === 'number' ? v : parseFloat(String(v ?? '').replace(/[^0-9.]/g, '')); return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null; };
const termOf = k => String(k || '').replace(/^walmart:/, '').toLowerCase().trim();

module.exports = function costco(app, { localOnly, broadcast, history, pricing, isPaused }) {
  if (!fs.existsSync(RECEIPT_DIR)) fs.mkdirSync(RECEIPT_DIR, { recursive: true });
  const data = readJson(COSTCO_FILE, {});
  data.items = data.items || {};
  data.receipts = data.receipts || [];
  const purchases = readJson(PURCHASES_FILE, []);

  const save = () => writeJson(COSTCO_FILE, data);
  const changed = () => { save(); broadcast('costco-updated', {}); };
  const entry = term => (data.items[term] = data.items[term] || {});

  // ── Purchase log (called by server.js when an item lands in a cart) ──
  function logPurchase({ term, name, store, product, price, unitPrice, quantity }) {
    term = termOf(term);
    if (!term) return;
    purchases.push({ at: now(), term, name: str(name, 120), store, product: str(product, 200),
      price: num(price), unitText: str(unitPrice, 40) || null, quantity: Math.max(1, quantity || 1) });
    writeJson(PURCHASES_FILE, purchases);
    broadcast('costco-updated', {});
  }

  // ── How often each thing is bought ──
  // purchase-history.json counts every cart add (and was seeded from past
  // PC Express orders); purchases.json has dated entries from now on.
  function buyStats() {
    const out = {};
    for (const [k, h] of Object.entries(history.getAllPreferences())) {
      const t = termOf(k);
      if (!t) continue;
      const o = out[t] = out[t] || { term: t, count: 0, last: null, products: {} };
      o.count += h.count || 0;
      if (!o.last || (h.lastAdded || '') > o.last) o.last = h.lastAdded;
      if (h.product) o.products[k.startsWith('walmart:') ? 'walmart' : 'superstore'] = h.product;
    }
    const first = Object.values(out).map(o => o.last).filter(Boolean).sort()[0] || now();
    // Seeded counts span an unknown stretch before tracking began, so assume
    // at least 90 days: this keeps the yearly estimate on the low side.
    const days = Math.max(90, (Date.now() - Date.parse(first)) / 864e5);
    for (const o of Object.values(out)) o.perYear = o.count * 365 / days;
    return out;
  }

  // The family's usual buy: the cheaper of the two stores in the price book,
  // otherwise the last logged purchase with a price.
  // Returns the offers to compare against, best first: the cheaper store,
  // then the other store (used when the first has no package size).
  function usualOffers(term) {
    const p = pricing.getPrices(term);
    const s = p.superstore && p.superstore.price ? p.superstore : null;
    const w = p.walmart && p.walmart.price ? p.walmart : null;
    const mk = (store, o) => ({ store, product: o.product, price: o.price, unit: o.unit || null, unitText: o.unitText || null, at: o.at });
    if (s || w) {
      const first = s && w ? (pricing.cheaperOf(s, w) || 'superstore') : s ? 'superstore' : 'walmart';
      const out = [mk(first, first === 'walmart' ? w : s)];
      if (s && w) {
        const other = first === 'walmart' ? mk('superstore', s) : mk('walmart', w);
        // Same product listed without a size at the cheaper store: borrow the
        // other store's package size rather than comparing the dearer price.
        const a = out[0];
        if (!Object.keys(pricing.offerUnits(a)).length && Object.keys(pricing.offerUnits(other)).length && sameProduct(a.product, other.product)) {
          out.unshift({ ...a, sizeFrom: other.product });
        }
        out.push(other);
      }
      return out;
    }
    for (let i = purchases.length - 1; i >= 0; i--) {
      const x = purchases[i];
      if (x.term === term && x.price) return [{ store: x.store, product: x.product, price: x.price, unit: pricing.parseUnitPrice(x.unitText), unitText: x.unitText, at: x.at }];
    }
    return [];
  }

  const words = t => new Set(String(t || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(' ').filter(x => x.length > 2 && !/^\d/.test(x)));
  function sameProduct(x, y) {
    const a = words(x), b = words(y);
    if (!a.size || !b.size) return false;
    let n = 0; for (const t of a) if (b.has(t)) n++;
    return n / Math.min(a.size, b.size) >= 0.6;
  }

  // Compare per 100 g / 100 ml / item; null when the sizes can't be matched.
  function compare(ours, cost) {
    const a = pricing.offerUnits(ours.sizeFrom ? { ...ours, product: ours.sizeFrom } : ours), b = pricing.offerUnits({ product: cost.costcoProduct || '', price: cost.price, unit: null });
    const dim = ['g', 'ml', 'each'].find(d => a[d] && b[d] && a[d].fromName && b[d].fromName) || ['g', 'ml', 'each'].find(d => a[d] && b[d]);
    if (!dim) return null;
    const ou = a[dim].unit, cu = b[dim].unit;
    if (!(ou > 0 && cu > 0)) return null;
    const pct = (ou - cu) / ou;
    const perPack = (ou - cu) * (dim === 'each' ? a[dim].qty : a[dim].qty / 100);
    return { dim, ourUnit: ou, costcoUnit: cu, pct, perPack, ourQty: a[dim].qty, costcoQty: b[dim].qty, packs: b[dim].qty / a[dim].qty };
  }

  function report() {
    const stats = buyStats();
    const rows = [];
    for (const s of Object.values(stats)) {
      if (s.count < MIN_BUYS && !data.items[s.term]?.price) continue;
      const c = data.items[s.term] || {};
      const offers = usualOffers(s.term);
      let ours = offers[0] || null, cmp = null;
      if (c.price) for (const o of offers) { const x = compare(o, c); if (x) { ours = o; cmp = x; break; } }
      const row = {
        term: s.term, count: s.count, last: s.last, perYear: Math.round(s.perYear * 10) / 10,
        perishable: PERISHABLE.test(s.term),
        ours: ours && { store: ours.store, product: ours.product, price: ours.price, unitText: ours.unitText, sizeFrom: ours.sizeFrom || null }, costco: {
          product: c.costcoProduct || null, url: c.costcoUrl || null, warehouseOnly: !!c.warehouseOnly,
          notFound: !!c.notFound, lookedUpAt: c.lookedUpAt || null,
          price: c.price || null, priceSource: c.priceSource || null, priceAt: c.priceAt || null,
        },
        dismissed: !!c.dismissed,
      };
      let status;
      if (c.price && ours) {
        row.compare = cmp;
        if (!cmp) status = 'sizes';
        else if (cmp.pct >= WORTH_PCT) status = 'costco';
        else status = 'not-worth';
        if (cmp && cmp.perPack > 0) row.yearly = Math.round(cmp.perPack * s.perYear * 100) / 100;
      } else if (c.price && !ours) status = 'no-usual';
      else if (c.notFound) status = 'not-found';
      else if (c.costcoProduct) status = 'need-price';
      else status = 'looking';
      row.status = status;
      rows.push(row);
    }
    rows.sort((x, y) => (y.yearly || 0) - (x.yearly || 0) || y.count - x.count || x.term.localeCompare(y.term));
    const worth = rows.filter(r => r.status === 'costco' && !r.dismissed);
    return {
      rows,
      summary: {
        yearly: Math.round(worth.reduce((t, r) => t + (r.yearly || 0), 0) * 100) / 100,
        worth: worth.length,
        needPrice: rows.filter(r => r.status === 'need-price' && !r.dismissed).length,
        looking: rows.filter(r => r.status === 'looking' && !r.dismissed).length,
        purchasesLogged: purchases.length,
        trackingSince: purchases[0]?.at || null,
      },
      rules: { minBuys: MIN_BUYS, worthPct: WORTH_PCT },
      receipts: data.receipts.slice(-6).reverse().map(r => ({ id: r.id, status: r.status, at: r.at, date: r.date || null, matched: r.matched || 0, lines: (r.lines || []).length, error: r.error || null })),
      blockedUntil: data.blockedUntil && Date.parse(data.blockedUntil) > Date.now() ? data.blockedUntil : null,
    };
  }

  // ── Page ──
  app.get('/api/costco', (_req, res) => res.json(report()));

  // Price seen in the warehouse (or corrected product / pack size)
  app.post('/api/costco/:term/price', (req, res) => {
    const t = termOf(req.params.term);
    const price = req.body?.price === null || req.body?.price === '' ? null : num(req.body?.price);
    if (req.body?.price !== null && req.body?.price !== '' && !price) return res.status(400).json({ error: 'Enter the Costco price, e.g. 12.99' });
    const e = entry(t);
    if (req.body?.product !== undefined) { const p = str(req.body.product, 200); if (p) { e.costcoProduct = p; e.notFound = false; } }
    if (price) { e.price = price; e.priceSource = 'typed'; e.priceAt = now(); }
    else { delete e.price; delete e.priceSource; delete e.priceAt; }
    changed();
    res.json({ ok: true });
  });

  app.post('/api/costco/:term/dismiss', (req, res) => {
    const e = entry(termOf(req.params.term));
    e.dismissed = req.body?.dismissed !== false;
    changed();
    res.json({ ok: true });
  });

  // Receipt photos: one call per photo, ?last=1 on the final one (long receipts)
  app.post('/api/costco/receipt', express.raw({ type: 'image/*', limit: '15mb' }), (req, res) => {
    const type = req.headers['content-type'] || '';
    const ext = /png/.test(type) ? 'png' : /webp/.test(type) ? 'webp' : /jpe?g/.test(type) ? 'jpg' : null;
    if (!ext || !Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: 'Send a JPEG, PNG or WebP photo' });
    let r = req.query.id ? data.receipts.find(x => x.id === String(req.query.id) && x.status === 'uploading') : null;
    if (req.query.id && !r) return res.status(404).json({ error: 'No such receipt' });
    if (!r) { r = { id: Date.now().toString(36), files: [], status: 'uploading', at: now() }; data.receipts.push(r); }
    if (r.files.length >= 6) return res.status(400).json({ error: 'Up to 6 photos per receipt' });
    const file = `${r.id}-${r.files.length + 1}.${ext}`;
    fs.writeFileSync(path.join(RECEIPT_DIR, file), req.body);
    r.files.push(file);
    if (req.query.last === '1') r.status = 'waiting';
    changed();
    res.json({ id: r.id, status: r.status });
  });

  app.delete('/api/costco/receipt/:id', (req, res) => {
    const i = data.receipts.findIndex(x => x.id === req.params.id);
    if (i < 0) return res.status(404).json({ error: 'No such receipt' });
    for (const f of data.receipts[i].files || []) fs.unlink(path.join(RECEIPT_DIR, path.basename(f)), () => {});
    data.receipts.splice(i, 1);
    changed();
    res.json({ ok: true });
  });

  // ── Work for the scheduled task (this PC only) ──
  // Shelf-stable and frozen things first: they're where a Costco pack pays off.
  const repeatBuys = () => Object.values(buyStats()).filter(s => s.count >= MIN_BUYS)
    .sort((a, b) => PERISHABLE.test(a.term) - PERISHABLE.test(b.term) || b.count - a.count);

  app.get('/api/costco/lookups', localOnly, (_req, res) => {
    const blocked = data.blockedUntil && Date.parse(data.blockedUntil) > Date.now();
    const due = blocked || isPaused() ? [] : repeatBuys().filter(s => {
      const e = data.items[s.term];
      if (e?.dismissed) return false;
      return !e?.lookedUpAt || Date.now() - Date.parse(e.lookedUpAt) > LOOKUP_REFRESH_DAYS * 864e5;
    });
    const batch = due.slice(0, LOOKUPS_PER_RUN).map(s => ({
      term: s.term,
      usualProduct: s.products.superstore || s.products.walmart || null,
      searchUrl: `https://www.costco.ca/s?keyword=${encodeURIComponent(s.term)}`,
    }));
    res.json({ count: batch.length, remaining: due.length - batch.length, blocked: !!blocked, items: batch });
  });

  app.post('/api/costco/lookups/:term', localOnly, (req, res) => {
    const e = entry(termOf(req.params.term));
    const b = req.body || {};
    e.lookedUpAt = now();
    if (b.notFound) { e.notFound = true; delete e.costcoProduct; delete e.costcoUrl; }
    else {
      const p = str(b.product, 200);
      if (!p) return res.status(400).json({ error: 'product (with pack size) or notFound is required' });
      e.notFound = false;
      e.costcoProduct = p;
      e.costcoUrl = /^https:\/\/www\.costco\.ca\//.test(String(b.url || '')) ? str(b.url, 400) : null;
      e.warehouseOnly = !!b.warehouseOnly;
      // A price costco.ca shows is an online price; keep it only until a
      // warehouse price (receipt or typed) is known.
      const price = num(b.price);
      if (price && (!e.priceSource || e.priceSource === 'costco.ca')) { e.price = price; e.priceSource = 'costco.ca'; e.priceAt = now(); }
    }
    changed();
    res.json({ ok: true });
  });

  // costco.ca showed a block / "Access Denied" page: leave it alone for a while
  app.post('/api/costco/blocked', localOnly, (_req, res) => {
    data.blockedUntil = new Date(Date.now() + BLOCK_PAUSE_HOURS * 3600e3).toISOString();
    changed();
    res.json({ ok: true, blockedUntil: data.blockedUntil });
  });

  app.get('/api/costco/receipts', localOnly, (_req, res) => {
    const waiting = data.receipts.filter(r => r.status === 'waiting');
    const items = Object.values(buyStats()).filter(s => s.count >= MIN_BUYS || data.items[s.term])
      .map(s => ({ term: s.term, usualProduct: s.products.superstore || s.products.walmart || null, costcoProduct: data.items[s.term]?.costcoProduct || null }));
    res.json({
      count: waiting.length,
      receipts: waiting.map(r => ({ id: r.id, files: r.files.map(f => path.join(RECEIPT_DIR, f)) })),
      items,
    });
  });

  // lines: [{ text, price, term? , product? }] — price is what was paid for
  // ONE unit after any instant-savings line; term matches a repeat buy.
  app.post('/api/costco/receipts/:id', localOnly, (req, res) => {
    const r = data.receipts.find(x => x.id === req.params.id);
    if (!r) return res.status(404).json({ error: 'No such receipt' });
    if (req.body?.error) { r.status = 'failed'; r.error = str(req.body.error, 200); changed(); return res.json({ ok: true }); }
    const lines = Array.isArray(req.body?.lines) ? req.body.lines.slice(0, 200) : [];
    r.date = str(req.body?.date, 20) || null;
    r.lines = lines.map(l => ({ text: str(l.text, 80), price: num(l.price), term: l.term ? termOf(l.term) : null, product: str(l.product, 200) || null }));
    let matched = 0;
    for (const l of r.lines) {
      if (!l.term || !l.price) continue;
      const e = entry(l.term);
      // Newest receipt wins; don't let an older receipt overwrite a newer price.
      const when = r.date && !isNaN(Date.parse(r.date)) ? new Date(r.date).toISOString() : now();
      if (e.priceSource === 'receipt' && e.priceAt && e.priceAt > when) continue;
      e.price = l.price; e.priceSource = 'receipt'; e.priceAt = when;
      if (l.product) { e.costcoProduct = l.product; e.notFound = false; }
      matched++;
    }
    r.matched = matched;
    r.status = 'read';
    r.readAt = now();
    changed();
    res.json({ ok: true, matched });
  });

  return { logPurchase };
};
