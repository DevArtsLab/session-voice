const { chromium } = require('playwright-core');

const CDP = 'http://localhost:9222';

async function main() {
  const [cmd, ...args] = process.argv.slice(2);
  const browser = await chromium.connectOverCDP(CDP);
  try {
    const ctx = browser.contexts()[0];
    if (!ctx) throw new Error('no browser context');
    const pages = ctx.pages();
    if (cmd === 'tabs') {
      pages.forEach((p, i) => console.log(`${i}: ${p.url()}`));
      return;
    }
    if (cmd === 'focus') {
      const p = pages[Number(args[0]) ?? pages.length - 1];
      await p.bringToFront();
      console.log('focused:', p.url());
      return;
    }
    const page = pages[pages.length - 1];
    if (!page) throw new Error('no open tab');

    switch (cmd) {
      case 'nav':
        await page.goto(args[0], { waitUntil: 'domcontentloaded', timeout: 30000 });
        console.log('OK', page.url());
        break;
      case 'url':
        console.log(page.url());
        break;
      case 'title':
        console.log(await page.title());
        break;
      case 'text': {
        const sel = args[0] || 'body';
        const el = await page.$(sel);
        if (!el) { console.log('(no element: ' + sel + ')'); break; }
        const t = (await el.innerText()).trim();
        console.log(t.slice(0, 6000));
        break;
      }
      case 'eval': {
        const r = await page.evaluate(args[0]);
        console.log(JSON.stringify(r, null, 1)?.slice(0, 6000));
        break;
      }
      case 'click':
        await page.click(args[0], { timeout: 5000 });
        console.log('clicked', args[0]);
        break;
      case 'fill':
        await page.fill(args[0], args[1], { timeout: 5000 });
        console.log('filled', args[0]);
        break;
      case 'shot':
        await page.screenshot({ path: args[0] || 'shot.png', fullPage: false });
        console.log('saved', args[0] || 'shot.png');
        break;
      default:
        console.log('commands: tabs nav url title text eval click fill shot');
    }
  } finally {
    await browser.close();
  }
}

main().catch(e => { console.error('ERR:', e.message); process.exit(1); });
