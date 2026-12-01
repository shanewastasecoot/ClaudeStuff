/**
 * PC Express cart automation via Playwright.
 * Logs in once, persists the session, then searches and adds items to cart.
 */

const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');
require('dotenv').config();

const SESSION_FILE = path.join(__dirname, '.pce-session.json');
const DEBUG_DIR = path.join(__dirname, 'debug-screenshots');

const PCE_URL = 'https://www.pcexpress.ca';

let _browser = null;
let _context = null;
// Lock prevents concurrent ensureLoggedIn calls from racing on a fresh session
let _loginInProgress = null;

async function getBrowser() {
  if (!_browser) {
    _browser = await chromium.launch({
      headless: process.env.PCE_HEADED !== 'true',
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    });
  }
  return _browser;
}

async function getContext() {
  if (_context) return _context;

  let browser;
  try {
    browser = await getBrowser();
    const storageState = fs.existsSync(SESSION_FILE) ? SESSION_FILE : undefined;

    _context = await browser.newContext({
      storageState,
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      viewport: { width: 1280, height: 900 },
      locale: 'en-CA',
    });
  } catch (err) {
    // Reset so the next call can retry from scratch
    _browser = null;
    _context = null;
    throw err;
  }

  return _context;
}

async function saveSession() {
  if (_context) {
    await _context.storageState({ path: SESSION_FILE });
  }
}

function debugScreenshot(page, label) {
  if (process.env.PCE_DEBUG !== 'true') return Promise.resolve();
  if (!fs.existsSync(DEBUG_DIR)) fs.mkdirSync(DEBUG_DIR, { recursive: true });
  return page
    .screenshot({ path: path.join(DEBUG_DIR, `${label}-${Date.now()}.png`) })
    .catch(() => {});
}

async function ensureLoggedIn(page) {
  // Serialize logins — if another page is mid-login, wait for it to finish
  if (_loginInProgress) {
    await _loginInProgress.catch(() => {});
  }

  await page.goto(PCE_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(2000);

  // Detect if already logged in: sign-in link absent = logged in
  const signInLink = page.locator(
    'a[href*="sign-in"], button:has-text("Sign In"), [data-testid="sign-in"]'
  ).first();
  const signInVisible = await signInLink.isVisible({ timeout: 3000 }).catch(() => false);

  if (!signInVisible) {
    console.log('[PCE] Already logged in');
    return;
  }

  console.log('[PCE] Logging in…');
  await debugScreenshot(page, 'before-login');

  let _loginResolve, _loginReject;
  _loginInProgress = new Promise((res, rej) => { _loginResolve = res; _loginReject = rej; });

  // Navigate to sign-in page
  if (await signInLink.isVisible({ timeout: 5000 }).catch(() => false)) {
    await signInLink.click();
  } else {
    await page.goto(`${PCE_URL}/sign-in`, { waitUntil: 'domcontentloaded' });
  }

  await page.waitForTimeout(1500);
  await debugScreenshot(page, 'sign-in-page');

  // Fill email
  const emailInput = page.locator(
    'input[type="email"], input[name="email"], input[id*="email" i], input[placeholder*="email" i]'
  ).first();
  await emailInput.waitFor({ timeout: 10000 });
  await emailInput.fill(process.env.PCE_EMAIL || '');

  // Fill password
  const passwordInput = page.locator(
    'input[type="password"], input[name="password"]'
  ).first();
  await passwordInput.fill(process.env.PCE_PASSWORD || '');

  // Submit
  const submitButton = page.locator(
    'button[type="submit"], button:has-text("Sign In"), button:has-text("Log in")'
  ).first();
  await submitButton.click();

  await page.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => {});
  await page.waitForTimeout(2000);
  await debugScreenshot(page, 'after-login');

  // Handle store selection modal if it appears
  const storeModal = page.locator(
    '[data-testid="store-modal"], [aria-label*="store" i], .store-selector-modal'
  ).first();
  if (await storeModal.isVisible({ timeout: 3000 }).catch(() => false)) {
    console.log('[PCE] Store selection modal detected — picking first available store');
    const firstStore = page.locator(
      '[data-testid="store-option"], .store-option, button:has-text("Select"), li[class*="store"]'
    ).first();
    if (await firstStore.isVisible({ timeout: 3000 }).catch(() => false)) {
      await firstStore.click();
      await page.waitForTimeout(1500);
    }
  }

  // Check for CAPTCHA or unexpected page
  const url = page.url();
  if (url.includes('sign-in') || url.includes('login')) {
    const err = new Error(
      'Login failed — still on sign-in page. Check PCE_EMAIL/PCE_PASSWORD in .env, or set PCE_HEADED=true to debug visually.'
    );
    _loginInProgress = null;
    if (_loginReject) _loginReject(err);
    throw err;
  }

  await saveSession();
  _loginInProgress = null;
  if (_loginResolve) _loginResolve();
  console.log('[PCE] Logged in successfully');
}

/**
 * Searches for itemName on PC Express and adds the first result to the cart.
 * Returns { productName } on success. Rejects after 90 seconds total.
 */
async function addToCart(itemName) {
  if (!process.env.PCE_EMAIL || !process.env.PCE_PASSWORD) {
    throw new Error('PCE_EMAIL and PCE_PASSWORD must be set in .env');
  }

  const timeoutMs = 90_000;
  const deadline = new Promise((_, reject) =>
    setTimeout(() => reject(new Error(`Timed out adding "${itemName}" to cart after 90s`)), timeoutMs)
  );

  return Promise.race([_addToCartInner(itemName), deadline]);
}

async function _addToCartInner(itemName) {
  const context = await getContext();
  const page = await context.newPage();

  try {
    await ensureLoggedIn(page);

    console.log(`[PCE] Searching for: ${itemName}`);

    // Search
    const searchInput = page.locator(
      'input[placeholder*="Search" i], input[aria-label*="search" i], input[name="searchTerm"], #search-bar-input, [data-testid="search-input"]'
    ).first();
    await searchInput.waitFor({ timeout: 10000 });
    await searchInput.click();
    await searchInput.fill(itemName);
    await page.keyboard.press('Enter');

    await page.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => {});
    await page.waitForTimeout(1500);
    await debugScreenshot(page, `search-${itemName.replace(/\s+/g, '-')}`);

    // Find first "Add to Cart" button on a product card.
    // Avoid the overly broad aria-label*="Add" which matches wishlist/filter buttons.
    const addButton = page
      .locator(
        'button:has-text("Add to Cart"), button:has-text("Add to cart"), ' +
        '[data-testid*="add-to-cart"], [data-testid*="addToCart"], ' +
        'button[aria-label*="Add to cart" i], button[aria-label*="Add to Cart" i]'
      )
      .first();

    await addButton.waitFor({ state: 'visible', timeout: 10000 });

    // Try to get the product name from surrounding card
    let productName = itemName;
    try {
      const card = addButton.locator(
        'xpath=ancestor::*[contains(@class,"product") or contains(@class,"item") or contains(@class,"card")][1]'
      );
      const nameEl = card.locator(
        '[data-testid*="product-name"], [class*="product-name"], [class*="item-name"], h2, h3'
      ).first();
      const text = await nameEl.innerText({ timeout: 2000 });
      if (text.trim()) productName = text.trim();
    } catch {}

    await addButton.click();
    await page.waitForTimeout(1500);
    await debugScreenshot(page, `added-${itemName.replace(/\s+/g, '-')}`);

    await saveSession();
    console.log(`[PCE] Added to cart: ${productName}`);
    return { productName };
  } finally {
    await page.close();
  }
}

async function closeBrowser() {
  try {
    if (_context) await _context.close();
    if (_browser) await _browser.close();
  } catch {}
  _context = null;
  _browser = null;
}

process.on('exit', () => closeBrowser().catch(() => {}));
process.on('SIGINT', () => closeBrowser().then(() => process.exit(0)).catch(() => process.exit(1)));

module.exports = { addToCart, closeBrowser };
