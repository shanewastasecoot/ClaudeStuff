/**
 * Purchase history — remembers which PC Express product was matched
 * for each search term so future syncs prefer the same product.
 *
 * history.json shape:
 *   { "milk": { "product": "Beatrice 3.5% Partly Skimmed Milk 4L", "count": 3, "lastAdded": "…" } }
 */

const fs   = require('fs');
const path = require('path');

const HISTORY_FILE = path.join(__dirname, 'purchase-history.json');

let _history = (() => {
  if (!fs.existsSync(HISTORY_FILE)) return {};
  try { return JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8')); } catch { return {}; }
})();

function normalise(term) {
  return term.toLowerCase().trim();
}

function flush() {
  fs.writeFile(HISTORY_FILE, JSON.stringify(_history, null, 2), () => {});
}

/** Returns { product, count, lastAdded } or null */
function getPreference(term) {
  return _history[normalise(term)] || null;
}

/** Saves or increments a purchase record for this search term. */
function recordPurchase(term, productName) {
  const key = normalise(term);
  const prev = _history[key];
  _history[key] = {
    product: productName,
    count: (prev?.count || 0) + 1,
    lastAdded: new Date().toISOString(),
  };
  flush();
}

/** Explicitly sets a preference (manual override or seed from order history). */
function setPreference(term, productName, count) {
  const key = normalise(term);
  const prev = _history[key];
  _history[key] = {
    product: productName,
    count: count ?? (prev?.count || 1),
    lastAdded: prev?.lastAdded || new Date().toISOString(),
  };
  flush();
}

/** Removes the preference so the next sync picks fresh. */
function clearPreference(term) {
  delete _history[normalise(term)];
  flush();
}

function getAllPreferences() {
  return { ..._history };
}

module.exports = { getPreference, recordPurchase, setPreference, clearPreference, getAllPreferences };
