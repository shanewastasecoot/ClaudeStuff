const express = require('express');
const fs = require('fs');
const path = require('path');
require('dotenv').config();

const history = require('./history');

const app = express();
const PORT = process.env.PORT || 3000;
const DATA_FILE = path.join(__dirname, 'grocery-list.json');

// SSE subscribers
const clients = new Set();

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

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
  const items = loadItems().map(item => ({
    ...item,
    preference: history.getPreference(item.name),
  }));
  res.json(items);
});

app.post('/api/items', async (req, res) => {
  const name = (req.body.name || '').trim();
  if (!name) return res.status(400).json({ error: 'Name required' });

  const items = loadItems();
  const item = {
    id: Date.now().toString(),
    name,
    checked: false,
    syncStatus: 'pending',
    syncedProduct: null,
    syncError: null,
    addedAt: new Date().toISOString(),
  };
  items.push(item);
  saveItems(items);
  broadcast('item-added', item);
  res.json(item);

  // Auto-sync when credentials are present
  if (process.env.PCE_EMAIL && process.env.PCE_PASSWORD) {
    syncItem(item.id).catch(console.error);
  }
});

app.patch('/api/items/:id', (req, res) => {
  const items = loadItems();
  const item = items.find(i => i.id === req.params.id);
  if (!item) return res.status(404).json({ error: 'Not found' });
  // Whitelist mutable fields — never let the client set syncStatus/id directly
  if (req.body.checked !== undefined) item.checked = !!req.body.checked;
  if (req.body.name !== undefined) item.name = String(req.body.name).trim() || item.name;
  saveItems(items);
  broadcast('item-updated', item);
  res.json(item);
});

app.delete('/api/items/:id', (req, res) => {
  const items = loadItems().filter(i => i.id !== req.params.id);
  saveItems(items);
  broadcast('item-deleted', { id: req.params.id });
  res.json({ ok: true });
});

app.post('/api/items/:id/sync', (req, res) => {
  res.json({ ok: true });
  syncItem(req.params.id).catch(console.error);
});

app.post('/api/sync-all', (req, res) => {
  const pending = loadItems().filter(i => i.syncStatus !== 'synced' && !i.checked);
  res.json({ ok: true, count: pending.length });
  (async () => {
    for (const item of pending) await syncItem(item.id).catch(console.error);
  })();
});

app.get('/api/status', (_req, res) => {
  const configured = !!(process.env.PCE_EMAIL && process.env.PCE_PASSWORD);
  res.json({ configured });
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
  items.push(item);
  saveItems(items);
  broadcast('item-added', { ...item, preference: history.getPreference(name) });
  res.json({ ok: true, item });

  if (process.env.PCE_EMAIL && process.env.PCE_PASSWORD) {
    syncItem(item.id).catch(console.error);
  }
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
  const url = process.env.PUBLIC_URL || `http://localhost:${PORT}`;
  console.log(`\n  Grocery list → ${url}\n`);
  if (!process.env.PCE_EMAIL) {
    console.log('  ⚠  No credentials found. Copy .env.example → .env and fill in PCE_EMAIL / PCE_PASSWORD.\n');
  } else {
    console.log('  ✓  PC Express credentials loaded. Items will auto-sync on add.\n');
  }
  console.log('  Google Home / IFTTT webhook:');
  console.log(`    POST ${url}/api/voice-add  body: {"name":"<item>"}`);
  console.log(`    GET  ${url}/api/voice-add?name=<item>`);
  if (process.env.WEBHOOK_TOKEN) {
    console.log(`    Token required: append ?token=${process.env.WEBHOOK_TOKEN} or set X-Webhook-Token header\n`);
  } else {
    console.log('    (no token required — set WEBHOOK_TOKEN in .env to secure it)\n');
  }
});
