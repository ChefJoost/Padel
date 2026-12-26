/**
 * Smoke-test: start de server, open de app in Chromium, controleer op fouten.
 * Blokkeert de push als er JS-fouten of CSP-schendingen zijn.
 */
import { spawn } from 'node:child_process';
import { chromium } from '/opt/node22/lib/node_modules/playwright/index.mjs';

const PORT = 3099; // aparte poort zodat hij niet conflicteert met een draaiende dev-server

function startServer() {
  return new Promise((resolve, reject) => {
    const proc = spawn('node', ['src/server.js'], {
      env: { ...process.env, PORT: String(PORT) },
      cwd: new URL('..', import.meta.url).pathname,
    });
    proc.stderr.on('data', () => {});
    proc.stdout.on('data', chunk => {
      if (chunk.toString().includes('draait op')) resolve(proc);
    });
    proc.on('error', reject);
    setTimeout(() => reject(new Error('Server startte niet op tijd')), 10_000);
  });
}

let serverProc;
let exitCode = 0;

try {
  process.stdout.write('Smoke-test: server starten... ');
  serverProc = await startServer();
  console.log('OK');

  const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
  const page = await browser.newPage();

  const errors = [];
  page.on('console', msg => {
    if (msg.type() === 'error') {
      const txt = msg.text();
      // 401 op /api/auth/me is verwacht (niet ingelogd)
      if (!txt.includes('401')) errors.push(txt);
    }
  });
  page.on('pageerror', err => errors.push('JS-fout: ' + err.message));

  process.stdout.write('Smoke-test: pagina laden... ');
  await page.goto(`http://localhost:${PORT}`);
  await page.waitForTimeout(2000);
  console.log('OK');

  // Auth-scherm moet zichtbaar zijn
  const authVisible = (await page.$('#auth-screen:not(.hidden)')) !== null;
  if (!authVisible) errors.push('Auth-scherm niet zichtbaar na laden');

  // Tabblad-knop moet klikbaar zijn (geen CSP-blokkade op inline onclick=)
  process.stdout.write('Smoke-test: tab-knop testen... ');
  const btn = await page.$('.seg-btn');
  if (btn) {
    await btn.click();
    await page.waitForTimeout(500);
    // Na klik mag er geen nieuwe CSP-fout zijn
    console.log('OK');
  } else {
    errors.push('Seg-knop (.seg-btn) niet gevonden');
  }

  await browser.close();

  if (errors.length > 0) {
    console.error('\nSmoke-test MISLUKT:');
    errors.forEach(e => console.error('  ✗', e));
    exitCode = 1;
  } else {
    console.log('Smoke-test geslaagd — push gaat door.');
  }
} catch (err) {
  console.error('\nSmoke-test fout:', err.message);
  exitCode = 1;
} finally {
  serverProc?.kill();
}

process.exit(exitCode);
