#!/usr/bin/env node
/**
 * Diagnostic: loads the store site (no login, no clicks) and dumps the page
 * structure the automation needs: sign-in link, search box, product tiles,
 * add-to-cart buttons. Output → debug-screenshots/probe.json + screenshots.
 */
const path = require('path');
const fs = require('fs');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const { firefox } = require('playwright');

const BASE = process.env.PCE_STORE_URL || 'https://www.realcanadiansuperstore.ca';
const OUT = path.join(__dirname, '..', 'debug-screenshots');
fs.mkdirSync(OUT, { recursive: true });

function describe() {
  const attrs = el => {
    const o = { tag: el.tagName.toLowerCase(), text: (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 60) };
    for (const a of ['id', 'name', 'type', 'href', 'placeholder', 'aria-label', 'data-testid', 'class']) {
      const v = el.getAttribute(a);
      if (v) o[a] = v.slice(0, 120);
    }
    return o;
  };
  const all = [...document.querySelectorAll('a, button, input')];
  return {
    url: location.href,
    title: document.title,
    signIn: all.filter(e => /sign.?in|log.?in|my account|account/i.test((e.textContent || '') + ' ' + (e.getAttribute('aria-label') || '') + ' ' + (e.getAttribute('href') || ''))).slice(0, 15).map(attrs),
    inputs: [...document.querySelectorAll('input')].filter(i => i.type !== 'checkbox' && i.type !== 'hidden').slice(0, 10).map(attrs),
    addButtons: all.filter(e => /add/i.test((e.textContent || '') + ' ' + (e.getAttribute('aria-label') || '') + ' ' + (e.getAttribute('data-testid') || ''))).slice(0, 10).map(attrs),
    testids: [...new Set([...document.querySelectorAll('[data-testid]')].map(e => e.getAttribute('data-testid')))].slice(0, 150),
  };
}

(async () => {
  const browser = await firefox.launch({ headless: false });
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'en-CA' })).newPage();
  const result = {};
  try {
    for (const [label, url] of [['home', `${BASE}/en`], ['search', `${BASE}/en/search?search-bar=milk`]]) {
      console.log(`Loading ${label}: ${url}`);
      const resp = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(e => ({ status: () => 'ERR ' + e.message }));
      await page.waitForTimeout(8000);
      await page.screenshot({ path: path.join(OUT, `probe-${label}.png`) }).catch(() => {});
      result[label] = { status: resp && resp.status(), ...(await page.evaluate(describe).catch(e => ({ error: e.message }))) };
      console.log(`  status ${result[label].status} — "${result[label].title}"`);
    }
  } finally {
    fs.writeFileSync(path.join(OUT, 'probe.json'), JSON.stringify(result, null, 2));
    console.log(`\nSaved ${path.join(OUT, 'probe.json')}`);
    await browser.close();
  }
})().catch(e => { console.error(e.message); process.exit(1); });
