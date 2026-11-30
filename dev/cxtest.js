// CME expenses: add rows, budget, submit, badges, merge. node dev/cxtest.js /tmp/shots
const { chromium } = require('/opt/npm-tools/node_modules/playwright');
const OUT = process.argv[2] || '/tmp';
(async () => {
  const b = await chromium.launch();
  const errors = [];
  const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
  async function page(vp, mobile) {
    const ctx = await b.newContext({ viewport: vp, deviceScaleFactor: 2, isMobile: mobile, hasTouch: mobile, timezoneId: 'America/Denver' });
    const p = await ctx.newPage();
    await p.clock.install({ time: new Date('2026-11-29T11:00:00-07:00') });
    p.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
    p.on('console', (m) => { if (m.type() === 'error' && !/Failed to load|404|sync/i.test(m.text())) errors.push('console: ' + m.text()); });
    await p.goto('http://localhost:8765/'); await p.addStyleTag({ content: '#damage,#wrapUp{display:none!important}' }); await p.waitForTimeout(600);
    return p;
  }
  const p = await page({ width: 1280, height: 900 }, false);
  await p.click('[data-go="cme"]'); await p.waitForTimeout(300);
  ok(await p.locator('#cxCard').count() === 1, 'expense card shown');
  ok(await p.locator('#cxYear').inputValue() === '2026', 'year defaults to 2026');
  await p.fill('#cxBudget', '3000'); await p.locator('#cxBudget').blur();
  // three expenses: one old & unsubmitted (overdue), one recent, one submitted
  for (const [date, desc, loc, cat, amt] of [['2026-11-10', 'AACAP registration', 'Online', 'conf', '850'], ['2026-11-27', 'Stahl book', 'Amazon', 'books', '120.5'], ['2026-11-28', 'Flight to AACAP', 'Delta', 'travel', '412.30'], ['2026-11-29', 'AACAP membership', 'AACAP', 'member', '500']]) {
    await p.click('[data-cxadd]'); await p.waitForTimeout(200);
    const row = p.locator('.cx-row[data-cxid]').last();
    await row.locator('[data-cxf=date]').fill(date);
    await row.locator('[data-cxf=desc]').fill(desc);
    await row.locator('[data-cxf=location]').fill(loc);
    await row.locator('[data-cxf=cat]').selectOption(cat);
    await row.locator('[data-cxf=amount]').fill(amt); await row.locator('[data-cxf=amount]').blur();
  }
  await p.locator('.cx-row[data-cxid]').nth(3).locator('[data-cxf=nonCme]').check(); await p.waitForTimeout(200);
  const sumTxt = await p.locator('#cxSummary').innerText();
  ok(sumTxt.includes('$500.00') && sumTxt.includes('$1,882.80'), 'non-CME excluded from spent, still unsubmitted');
  ok(sumTxt.includes('$1,382.80'), 'spent total ' + sumTxt.split('\n').slice(0, 2).join(' '));
  ok(sumTxt.includes('$1,617.20'), 'left computed');
  ok(await p.locator('#cmeBadge').innerText() === '4', 'tab badge 4');
  ok(await p.locator('.cx-row.late').count() === 1, 'one overdue row');
  // submit the flight
  await p.locator('.cx-row[data-cxid]').nth(2).locator('[data-cxf=submitted]').check(); await p.waitForTimeout(300);
  ok(await p.locator('#cmeBadge').innerText() === '3', 'badge drops to 3');
  ok((await p.locator('.cx-alert').innerText()).includes('3 CME expenses'), 'head alert');
  // expected expenses (planner) on 2026: left now 1617.20; plan 400 CME + 200 non-CME
  for (const [desc, amt, nc] of [['APA annual meeting', '400', false], ['APA dues', '200', true]]) {
    await p.click('[data-pxadd]'); await p.waitForTimeout(200);
    const r = p.locator('.cx-row[data-pxid]').last();
    await r.locator('[data-pxf=desc]').fill(desc);
    await r.locator('[data-pxf=amount]').fill(amt); await r.locator('[data-pxf=amount]').blur();
    if (nc) await r.locator('[data-pxf=nonCme]').check();
  }
  await p.waitForTimeout(200);
  const pt = await p.locator('#cxPlanSummary').innerText();
  ok(pt.includes('$1,617.20') && pt.includes('$400.00') && pt.includes('$1,217.20') && pt.includes('$200.00'), 'plan summary: ' + pt.replace(/\n/g, ' '));
  await p.locator('#cxPlanCard').screenshot({ path: OUT + '/plan-desktop.png' });
  await p.locator('[data-pxbought]').first().click(); await p.waitForTimeout(400);
  ok(await p.locator('.cx-row[data-pxid]').count() === 1, 'bought plan removed');
  ok((await p.locator('#cxSummary').innerText()).includes('$1,782.80'), 'bought plan now in expenses');
  ok((await p.locator('#cxPlanSummary').innerText()).includes('$1,217.20'), 'expected left unchanged after buying');
  await p.locator('.cx-row[data-cxid]').last().locator('[data-cxf=submitted]').check(); await p.waitForTimeout(200);
  await p.screenshot({ path: OUT + '/cx-desktop.png', fullPage: false });
  await p.locator('#cxCard').screenshot({ path: OUT + '/cx-card-desktop.png' });
  // persistence + calendar chip
  await p.reload(); await p.addStyleTag({ content: '#damage,#wrapUp{display:none!important}' }); await p.waitForTimeout(600);
  await p.click('[data-go="calendar"]'); await p.waitForTimeout(300);
  ok(await p.locator('.cx-stat-chip').count() === 1, 'calendar chip shown');
  await p.click('.cx-stat-chip'); await p.waitForTimeout(400);
  ok(await p.locator('.cx-row[data-cxid]').count() === 5, 'rows persisted after reload');
  // year switch
  await p.selectOption('#cxYear', '2025'); await p.waitForTimeout(200);
  ok((await p.locator('#cxCard .cx-empty').count()) === 1, '2025 empty');
  ok((await p.locator('.cx-other').innerText()).includes('3 unsubmitted'), 'other-year hint');
  // merge
  const merged = await p.evaluate(() => {
    const C = window.__rvu.C, s = window.__rvu.state(), a = structuredClone(s), bb = structuredClone(s);
    const id = Object.keys(a.cme.exp)[0];
    bb.cme.exp[id] = { ...bb.cme.exp[id], amount: 999, updatedAt: Date.now() + 5000 };
    bb.cme.exp['x~new'] = { id: 'x~new', date: '2026-11-29', amount: 5, updatedAt: 1 };
    const m = C.mergeStates(a, bb);
    return [m.cme.exp[id].amount, !!m.cme.exp['x~new'], m.cme.budget['2026'].amount, Object.keys(m.cme.plan).length];
  });
  ok(merged[0] === 999 && merged[1] && merged[2] === 3000 && merged[3] === 2, 'merge keeps expenses + budget ' + JSON.stringify(merged));
  // phone layout
  const ls = await p.evaluate(() => JSON.stringify(Object.fromEntries(Object.entries(localStorage))));
  const q = await page({ width: 390, height: 844 }, true);
  await q.evaluate((d) => { localStorage.clear(); for (const [k, v] of Object.entries(JSON.parse(d))) localStorage.setItem(k, v); }, ls);
  await q.reload(); await q.addStyleTag({ content: '#damage,#wrapUp{display:none!important}' }); await q.waitForTimeout(700);
  await q.screenshot({ path: OUT + '/cx-phone-cal.png' });
  await q.click('[data-go="cme"]'); await q.waitForTimeout(300);
  await q.screenshot({ path: OUT + '/cx-phone-top.png' });
  await q.locator('#cxCard').scrollIntoViewIfNeeded();
  await q.locator('#cxCard').screenshot({ path: OUT + '/cx-card-phone.png' });
  await q.locator('#cxPlanCard').scrollIntoViewIfNeeded();
  await q.locator('#cxPlanCard').screenshot({ path: OUT + '/plan-phone.png' });
  ok(errors.length === 0, 'no page errors ' + errors.join(' | '));
  await b.close();
})();
