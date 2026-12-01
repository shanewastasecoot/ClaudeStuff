#!/usr/bin/env node
/**
 * Scans your PC Express order history and seeds purchase-history.json
 * so the grocery list knows your preferred products from day one.
 *
 * Usage:
 *   node scripts/scan-history.js          # scan + interactive review
 *   node scripts/scan-history.js --auto   # scan + save without prompts
 */

const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const { chromium } = require('playwright');
const fs   = require('fs');
const rl   = require('readline');

const SESSION_FILE  = path.join(__dirname, '..', '.pce-session.json');
const HISTORY_FILE  = path.join(__dirname, '..', 'purchase-history.json');
const PCE_URL       = 'https://www.pcexpress.ca';
const AUTO          = process.argv.includes('--auto');

// ── Helpers ──────────────────────────────────────────────────────────────────

function prompt(question) {
  const iface = rl.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise(resolve => iface.question(question, ans => { iface.close(); resolve(ans.trim()); }));
}

function loadExistingHistory() {
  if (!fs.existsSync(HISTORY_FILE)) return {};
  try { return JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8')); } catch { return {}; }
}

function saveHistory(data) {
  fs.writeFileSync(HISTORY_FILE, JSON.stringify(data, null, 2));
}

/**
 * Derive a short search key from a full product name.
 * "Beatrice 3.5% Partly Skimmed Milk 4L" → "milk"
 * "Dempster's Whole Wheat Bread 570g"     → "bread"
 * "Black Diamond Old Cheddar 200g"        → "cheddar"
 */
function suggestKey(productName) {
  const SIZE_RE    = /\b\d+(\.\d+)?\s*(ml|l|g|kg|oz|lb|ct|pk|pack|litre|liter|fl\.?\s*oz)\b/gi;
  const SKIP_WORDS = new Set([
    'the','and','or','with','without','no','low','fat','free','extra','old','new',
    'original','classic','natural','organic','farm','fresh','select','premium','value',
    'great','fine','best','pure','rich','light','full','partly','skimmed','whole','white',
    'brown','sliced','shredded','grated','diced','chopped','frozen','canned','dried',
    'brand','store','generic','pc','presidents','choice','blue','menu'
  ]);

  const words = productName
    .replace(SIZE_RE, '')
    .replace(/[^a-zA-Z\s'-]/g, '')
    .split(/\s+/)
    .map(w => w.toLowerCase().replace(/['-]/g, ''))
    .filter(w => w.length > 2 && !SKIP_WORDS.has(w));

  // Prefer the last meaningful word (usually the item type)
  return words[words.length - 1] || words[0] || productName.split(' ')[0].toLowerCase();
}

// ── PC Express scraping ───────────────────────────────────────────────────────

async function scrapeOrderHistory() {
  if (!process.env.PCE_EMAIL || !process.env.PCE_PASSWORD) {
    console.error('Error: set PCE_EMAIL and PCE_PASSWORD in .env first.');
    process.exit(1);
  }

  console.log('\nLaunching browser…');
  const browser = await chromium.launch({ headless: false }); // headed so you can see/handle any prompts
  const context = await browser.newContext({
    storageState: fs.existsSync(SESSION_FILE) ? SESSION_FILE : undefined,
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    viewport: { width: 1280, height: 900 },
    locale: 'en-CA',
  });
  const page = await context.newPage();

  try {
    // ── Login ──────────────────────────────────────────────────────────────
    console.log('Navigating to PC Express…');
    await page.goto(PCE_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForTimeout(2000);

    const signInLink = page.locator(
      'a[href*="sign-in"], button:has-text("Sign In"), [data-testid="sign-in"]'
    ).first();
    const needsLogin = await signInLink.isVisible({ timeout: 4000 }).catch(() => false);

    if (needsLogin) {
      console.log('Logging in…');
      await signInLink.click().catch(() =>
        page.goto(`${PCE_URL}/sign-in`, { waitUntil: 'domcontentloaded' })
      );
      await page.waitForTimeout(1500);

      await page.locator('input[type="email"], input[name="email"]').first().fill(process.env.PCE_EMAIL);
      await page.locator('input[type="password"]').first().fill(process.env.PCE_PASSWORD);
      await page.locator('button[type="submit"]').first().click();
      await page.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => {});
      await page.waitForTimeout(2000);

      if (page.url().includes('sign-in') || page.url().includes('login')) {
        console.error('Login failed. Check PCE_EMAIL/PCE_PASSWORD in .env.');
        await browser.close();
        process.exit(1);
      }
      await context.storageState({ path: SESSION_FILE });
      console.log('Logged in.');
    } else {
      console.log('Already logged in.');
    }

    // ── Navigate to order history ─────────────────────────────────────────
    console.log('Opening order history…');
    const ORDER_URLS = [
      `${PCE_URL}/order-history`,
      `${PCE_URL}/account/orders`,
      `${PCE_URL}/orders`,
      `${PCE_URL}/my-account/orders`,
    ];

    let landed = false;
    for (const url of ORDER_URLS) {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
      await page.waitForTimeout(1500);
      // Check if we see any order-like content
      const hasOrders = await page.locator(
        '[class*="order"], [data-testid*="order"], h2:has-text("Order"), h1:has-text("Order")'
      ).count();
      if (hasOrders > 0) { landed = true; break; }
    }

    if (!landed) {
      // Try clicking through navigation
      const ordersLink = page.locator(
        'a:has-text("Orders"), a:has-text("Order History"), a[href*="order"]'
      ).first();
      if (await ordersLink.isVisible({ timeout: 3000 }).catch(() => false)) {
        await ordersLink.click();
        await page.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => {});
        await page.waitForTimeout(1500);
        landed = true;
      }
    }

    if (!landed) {
      console.warn('\nWarning: could not find the order history page automatically.');
      console.warn('The browser is open — navigate to your order history manually, then press Enter here.');
      await prompt('Press Enter once you are on the order history page…');
    }

    // ── Scrape orders ─────────────────────────────────────────────────────
    console.log('Scanning orders (this may take a moment)…');
    const productCounts = {}; // productName → count

    // Expand all collapsed orders if there's an expand button
    const expandBtns = await page.locator(
      'button:has-text("View"), button:has-text("Details"), button[aria-label*="expand" i], [data-testid*="expand"]'
    ).all();
    for (const btn of expandBtns) {
      await btn.click().catch(() => {});
      await page.waitForTimeout(300);
    }

    // Load more orders if pagination exists
    let loadMoreAttempts = 0;
    while (loadMoreAttempts < 10) {
      const loadMore = page.locator(
        'button:has-text("Load more"), button:has-text("Show more"), a:has-text("Next"), [data-testid*="load-more"]'
      ).first();
      if (!await loadMore.isVisible({ timeout: 1000 }).catch(() => false)) break;
      await loadMore.click();
      await page.waitForTimeout(1500);
      loadMoreAttempts++;
    }

    // Extract all product names
    const rawProducts = await page.evaluate(() => {
      const nameSels = [
        '[data-testid*="product-name"]',
        '[class*="product-name"]',
        '[class*="product-title"]',
        '[class*="item-name"]',
        '[class*="orderItem"] h3',
        '[class*="orderItem"] h4',
        '[class*="order-item"] p',
      ];
      const names = [];
      for (const sel of nameSels) {
        document.querySelectorAll(sel).forEach(el => {
          const t = el.textContent.trim();
          if (t.length > 3) names.push(t);
        });
      }
      return names;
    });

    for (const name of rawProducts) {
      productCounts[name] = (productCounts[name] || 0) + 1;
    }

    if (Object.keys(productCounts).length === 0) {
      console.warn('\nNo products found on the page. Try running with PCE_DEBUG=true to see screenshots,');
      console.warn('or use the manual preferences UI in the app to add products one by one.');
      await browser.close();
      return {};
    }

    console.log(`\nFound ${Object.keys(productCounts).length} unique products across your order history.`);
    return productCounts;

  } finally {
    await browser.close();
  }
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main() {
  const productCounts = await scrapeOrderHistory();
  if (Object.keys(productCounts).length === 0) return;

  // Sort by order frequency (most bought first)
  const sorted = Object.entries(productCounts)
    .sort(([, a], [, b]) => b - a);

  // Build suggested preferences
  const suggestions = {}; // key → { product, count }
  const keyConflicts = {}; // key → [products] when multiple products share a key

  for (const [product, count] of sorted) {
    const key = suggestKey(product);
    if (!suggestions[key]) {
      suggestions[key] = { product, count };
    } else {
      (keyConflicts[key] = keyConflicts[key] || [suggestions[key].product]).push(product);
    }
  }

  console.log('\n── Suggested preferences (' + Object.keys(suggestions).length + ') ──────────────────────────────');
  for (const [key, { product, count }] of Object.entries(suggestions)) {
    const conflict = keyConflicts[key] ? ` ⚠ also matched: ${keyConflicts[key].slice(1).join(', ')}` : '';
    console.log(`  "${key}" → ${product}  (ordered ×${count})${conflict}`);
  }

  if (Object.keys(keyConflicts).length > 0) {
    console.log(`\n  ⚠  ${Object.keys(keyConflicts).length} key(s) had multiple matching products.`);
    console.log('  The most-ordered product was kept. You can fix these in the app under Preferences.\n');
  }

  let save = AUTO;
  if (!AUTO) {
    const ans = await prompt('\nSave these as your preferences? [Y/n] ');
    save = ans === '' || ans.toLowerCase() === 'y';
  }

  if (!save) {
    console.log('Nothing saved. Run again or use the in-app Preferences editor.');
    return;
  }

  // Merge with existing history (don't overwrite manually-set entries)
  const existing = loadExistingHistory();
  let added = 0, skipped = 0;

  for (const [key, { product, count }] of Object.entries(suggestions)) {
    if (existing[key]) {
      skipped++;
    } else {
      existing[key] = { product, count, lastAdded: new Date().toISOString() };
      added++;
    }
  }

  saveHistory(existing);
  console.log(`\n✓  Saved ${added} preference(s) to purchase-history.json.`);
  if (skipped > 0) console.log(`   ${skipped} already-existing preference(s) were left unchanged.`);
  console.log('\nStart the app with  npm start  and your preferences will be active immediately.\n');
}

main().catch(err => { console.error(err.message); process.exit(1); });
