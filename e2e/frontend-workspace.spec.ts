/**
 * Operational-workspace regression coverage. Run only against the existing
 * guarded disposable e2e database. No production services; one test deliberately simulates a transport failure.
 * All tenants and rows are isolated through e2e/fixtures.ts.
 */
import { clickAntDialogButton, expectOpenAntDialog } from "./helpers/open-ant-dialog";
import { readFile } from 'node:fs/promises';
import { type Locator, type Page } from '@playwright/test';
import { test, expect, db } from './fixtures';
import { seedManyLoads } from './seed';

const DESKTOPS = [
  { width: 1366, height: 768 },
  { width: 1440, height: 900 },
  { width: 1920, height: 1080 },
];

function dataRows(page: Page) {
  return page.locator('[data-slot="table-container"] tbody tr.ant-table-row');
}
async function openRegister(page: Page, route: string) {
  await page.goto(route);
  await expect(dataRows(page).first()).toBeVisible({ timeout: 45_000 });
  await page.evaluate(() => document.fonts.ready);
}
async function assertPageFits(page: Page) {
  await expect.poll(() => page.evaluate(() =>
    document.documentElement.scrollWidth - document.documentElement.clientWidth
  )).toBeLessThanOrEqual(1);
}
async function setDensity(page: Page, value: 'Standard' | 'Compact') {
  const radio = page.getByRole('radio', { name: value, exact: true });
  await radio.locator('..').click();
  await expect(radio).toBeChecked();
}
async function renderedHeight(row: Locator) {
  const box = await row.boundingBox();
  if (!box) throw new Error('Expected a rendered data row');
  return box.height;
}

for (const viewport of DESKTOPS) {
  test(`records occupy the workspace at ${viewport.width}×${viewport.height}`, async ({ isolatedContext, seeded }, testInfo) => {
    await seedManyLoads(db(), seeded.orgId, 24);
    const page = await isolatedContext.newPage();
    await page.setViewportSize(viewport);
    for (const [route, firstRowLimit] of [['/dispatch?mode=table', 250], ['/billing', 360]] as const) {
      await openRegister(page, route);
      await assertPageFits(page);
      await expect.poll(async () => (await dataRows(page).first().boundingBox())?.y ?? Infinity, {
        message: `${route} should put records close to its controls`,
      }).toBeLessThanOrEqual(firstRowLimit);
      const first = await dataRows(page).first().boundingBox();
      if (!first) throw new Error('First record is missing');
      const table = page.locator('[data-slot="table-container"]');
      const tableBox = await table.boundingBox();
      if (!tableBox) throw new Error('Table workspace is missing');
      expect(tableBox.x).toBeGreaterThanOrEqual(0);
      expect(tableBox.x + tableBox.width).toBeLessThanOrEqual(viewport.width + 1);
      const columns = page.getByRole('button', { name: 'Choose visible columns' });
      const controlsBox = await columns.boundingBox();
      if (!controlsBox) throw new Error('Column control is missing');
      expect(controlsBox.y + controlsBox.height).toBeLessThanOrEqual(first.y);
      if (route.startsWith('/dispatch')) {
        const visible = await dataRows(page).evaluateAll(rows => rows.filter(row => {
          const rect = row.getBoundingClientRect();
          const workspaceBottom = row.closest('[data-slot="table-container"]')?.getBoundingClientRect().bottom ?? innerHeight;
          return rect.height > 0 && rect.top >= 0 && rect.bottom <= Math.min(innerHeight, workspaceBottom);
        }).length);
        expect(visible, 'Eight standard rows should fit at desktop size').toBeGreaterThanOrEqual(8);
      }
      await testInfo.attach(`${route.startsWith('/dispatch') ? 'dispatch' : 'billing'}-${viewport.width}`, {
        body: await page.screenshot({ animations: 'disabled' }), contentType: 'image/png',
      });
    }
  });
}

test('column choices, keyboard sorting, density and filtered-empty recovery work together', async ({ isolatedContext }) => {
  const page = await isolatedContext.newPage();
  await page.setViewportSize(DESKTOPS[0]);
  await openRegister(page, '/dispatch?mode=table');
  const search = page.getByRole('textbox', { name: 'Search loads', exact: true });
  const rateHeader = page.getByRole('columnheader', { name: 'Rate', exact: true });
  const sort = rateHeader.getByRole('button', { name: 'Rate', exact: true });
  await sort.focus();
  await page.keyboard.press('Enter');
  await expect(rateHeader).toHaveAttribute('aria-sort', 'ascending');
  await expect(dataRows(page).first()).toContainText('Beta Logistics');
  await page.keyboard.press('Enter');
  await expect(rateHeader).toHaveAttribute('aria-sort', 'descending');
  await expect(dataRows(page).first()).toContainText('Zenith Hauling');

  await setDensity(page, 'Standard');
  const standardHeight = await renderedHeight(dataRows(page).first());
  await setDensity(page, 'Compact');
  await expect.poll(() => renderedHeight(dataRows(page).first())).toBeLessThan(standardHeight);
  await expect.poll(() => renderedHeight(dataRows(page).first())).toBeGreaterThanOrEqual(40);

  const chooserButton = page.getByRole('button', { name: 'Choose visible columns' });
  await chooserButton.click();
  const chooser = page.getByRole('dialog', { name: 'Choose visible columns' });
  await expectOpenAntDialog(chooser);
  const origin = chooser.getByRole('checkbox', { name: 'Origin', exact: true });
  await origin.setChecked(true);
  await page.keyboard.press('Escape');
  await expect(chooser).not.toBeVisible();
  await expect(chooserButton).toBeFocused();
  await expect(page.getByRole('columnheader', { name: 'Origin', exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('columnheader', { name: 'Origin', exact: true })).toBeVisible();
  await expect(page.getByRole('radio', { name: 'Compact', exact: true })).toBeChecked();

  await search.fill('L-1001');
  await expect(dataRows(page)).toHaveCount(1);
  await expect(dataRows(page).first()).toContainText('Acme Freight');
  await search.fill('NO-SUCH-FRONTEND-LOAD');
  await expect(dataRows(page)).toHaveCount(0);
  await expect(search).toBeVisible();
  await search.clear();
  await expect(dataRows(page)).toHaveCount(3);
});

test('horizontal overflow scrolls inside the table and remains keyboard accessible', async ({ isolatedContext }) => {
  const page = await isolatedContext.newPage();
  await page.setViewportSize(DESKTOPS[0]);
  await openRegister(page, '/billing');
  await page.getByRole('button', { name: 'Choose visible columns' }).click();
  const chooser = page.getByRole('dialog', { name: 'Choose visible columns' });
  await expectOpenAntDialog(chooser);
  await expect(chooser).toBeVisible();
  await expect(chooser.getByRole('checkbox').first()).toBeVisible();
  for (const checkbox of await chooser.getByRole('checkbox').all()) await checkbox.setChecked(true);
  await page.keyboard.press('Escape');
  await expect(chooser).not.toBeVisible();
  await expect(page.getByRole('button', { name: 'Choose visible columns' })).toBeFocused();
  const scroller = page.getByRole('region', { name: 'Scrollable data table' });
  await expect(scroller).toBeVisible();
  const before = await scroller.evaluate(el => ({ width: el.clientWidth, scroll: el.scrollWidth, left: el.scrollLeft }));
  expect(before.scroll).toBeGreaterThan(before.width);
  await scroller.focus();
  await expect(scroller).toBeFocused();
  await scroller.press('ArrowRight');
  await expect.poll(() => scroller.evaluate(el => el.scrollLeft)).toBeGreaterThan(before.left);
  await assertPageFits(page);
});

test('Billing summary preserves metric labels, keyboard dismissal and filtered AR export', async ({ isolatedContext }) => {
  const page = await isolatedContext.newPage();
  await openRegister(page, '/billing');
  let writes = 0;
  page.on('request', request => {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method()) && new URL(request.url()).pathname.startsWith('/api/')) writes++;
  });
  const summaryButton = page.getByRole('button', { name: 'Summary', exact: true });
  const summary = page.getByRole('dialog', { name: 'Billing summary', exact: true });
  await summaryButton.press('Enter');
  await expect(summary).toBeVisible();
  await expect(summary).toContainText('All listed loads · 3 loads');
  for (const label of ['Outstanding AR', 'Overdue (31+ days)', 'Unbilled, delivered', 'Paid transport']) {
    await expect(summary.getByText(label, { exact: true })).toBeVisible();
  }
  await page.keyboard.press('Escape');
  await expect(summary).not.toBeVisible();
  await expect(summaryButton).toBeFocused();

  await page.getByRole('textbox', { name: 'Search loads', exact: true }).fill('L-1001');
  await expect(dataRows(page)).toHaveCount(1);
  await summaryButton.press('Enter');
  await expect(summary.getByText('Current search and filters · 1 load', { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(summary).not.toBeVisible();
  await expect(summaryButton).toBeFocused();

  const exportButton = page.getByRole('button', { name: 'Export AR', exact: true });
  await expect(exportButton).toBeEnabled();
  const downloadReady = page.waitForEvent('download');
  await exportButton.click();
  const download = await downloadReady;
  expect(download.suggestedFilename()).toMatch(/^ar-ledger-\d{4}-\d{2}-\d{2}\.csv$/);
  expect(await download.failure()).toBeNull();
  const path = await download.path();
  if (!path) throw new Error('AR export did not create a local download');
  const csv = await readFile(path, 'utf8');
  expect(csv.split('\n')[0]).toContain('Broker,Load #,Invoice #,Invoice status');
  expect(csv.split('\n')[0]).toContain('Paid,Written off,Balance,Payment terms');
  expect(csv).toContain('Acme Freight,L-1001');
  expect(csv).not.toContain('L-1002');
  expect(csv).not.toContain('L-1003');
  expect(writes).toBe(0);
});

test('opening and closing a billing record preserves search, selection and keyboard focus', async ({ isolatedContext }) => {
  const page = await isolatedContext.newPage();
  await openRegister(page, '/billing');
  const search = page.getByRole('textbox', { name: 'Search loads', exact: true });
  await search.fill('L-1001');
  await expect(dataRows(page)).toHaveCount(1);
  const row = dataRows(page).first();
  const select = row.getByRole('checkbox', { name: /^Select row / });
  await select.check();
  await expect(page.getByText('1 selected', { exact: true })).toBeVisible();
  const open = row.getByRole('button', { name: /Open load L-1001/ });
  await open.focus();
  await page.keyboard.press('Enter');
  const inspector = page.getByRole('dialog').filter({ hasText: 'L-1001' });
  await expect(inspector).toBeVisible();
  await inspector.getByRole('button', { name: 'Close panel', exact: true }).click();
  await expect(inspector).not.toBeVisible();
  await expect(search).toHaveValue('L-1001');
  await expect(select).toBeChecked();
  await expect(page.getByText('1 selected', { exact: true })).toBeVisible();
  await expect(open).toBeFocused();
});

test('new-load Cancel keeps unsaved input; confirmed discard leaves no load behind', async ({ isolatedContext, seeded }) => {
  const page = await isolatedContext.newPage();
  await openRegister(page, '/dispatch?mode=table');
  const countBefore = await db().load.count({ where: { orgId: seeded.orgId } });
  const trigger = page.getByRole('button', { name: 'New Load', exact: true });
  await trigger.click();
  const editor = page.getByRole('dialog', { name: 'New load', exact: true });
  await expect(editor).toBeVisible();
  await editor.getByRole('button', { name: 'Enter manually', exact: true }).click();
  await expect(editor.getByRole('button', { name: 'Create load', exact: true })).toBeVisible();
  const origin = editor.getByPlaceholder('Origin (City, ST)');
  await origin.fill('Chicago, IL');
  await page.keyboard.press('Escape');
  const confirm = page.getByRole('alertdialog').filter({ hasText: 'Discard this load?' });
  await expect(confirm).toBeVisible();
  await clickAntDialogButton(confirm, "Cancel");
  await expect(confirm).not.toBeVisible();
  await expect(editor).toBeVisible();
  await expect(origin).toHaveValue('Chicago, IL');
  await page.keyboard.press('Escape');
  await expect(confirm).toBeVisible();
  await clickAntDialogButton(confirm, "Discard");
  await expect(editor).not.toBeVisible();
  await expect(trigger).toBeFocused();
  expect(await db().load.count({ where: { orgId: seeded.orgId } })).toBe(countBefore);
});

// Inbox list records intentionally retain their distinct stored exposure bases.
// This presentation regression never posts money or calls a financial action.
test('Review opens an inspector without combining payment, balance, estimate or unknown amounts', async ({ isolatedContext, seeded }) => {
  const loads = await db().load.findMany({ where: { orgId: seeded.orgId }, include: { financials: true }, orderBy: { loadNumber: 'asc' } });
  const bases = [
    { basis: 'evidence', amount: 42000, display: '$420.00', label: /Payment evidence/i },
    { basis: 'invoice', amount: 65000, display: '$650.00', label: /Invoice balance/i },
    { basis: 'estimate', amount: 90000, display: '$900.00', label: /Estimate/i },
    { basis: 'none', amount: null, display: null, label: /No invoice or payment amount|Unpriced|Not priced|Needs facts/i },
  ] as const;
  for (let index = 0; index < bases.length; index++) {
    const item = bases[index];
    const id = `${seeded.orgId}-workspace-${item.basis}`;
    await db().inboxItem.create({ data: {
      id, orgId: seeded.orgId, threadId: `v1:${seeded.orgId}:item:${id}`, graphKey: 'itemGraph', graphVersion: '0.0.0-inert',
      sourceType: 'load', sourceId: id, sourceAgent: item.basis === 'none' ? 'watch' : 'verify', sourceChannel: 'agent',
      kind: item.basis === 'none' ? 'pipeline_alarm' : 'verify_no_doc', reasonCode: `Workspace ${item.basis} fixture`,
      entityType: item.basis === 'none' ? 'PipelineStream' : 'Load', entityId: loads[index % loads.length].id,
      loadId: item.basis === 'none' ? null : loads[index % loads.length].id,
      financialsId: item.basis === 'none' ? null : loads[index % loads.length].financials?.id,
      proposedBy: 'rule', priorityRank: index, priorityTier: 'Review', priorityAt: new Date(),
      sourceFingerprint: `v1:workspace:${id}`, exposureCents: item.amount, exposureBand: item.amount === null ? 1 : 0, exposureBasis: item.basis,
    } });
  }
  const page = await isolatedContext.newPage();
  await page.setViewportSize(DESKTOPS[0]);
  await page.goto('/decisions');
  await expect(page.getByRole('button', { name: /^Review / }).first()).toBeVisible({ timeout: 45_000 });
  await expect(page.getByRole('button', { name: /Mark paid/i })).toHaveCount(0);
  for (const fixture of bases) {
    const row = fixture.display
      ? page.getByRole('row').filter({ hasText: fixture.display })
      : page.getByRole('row').filter({ hasText: /Needs facts/ });
    await expect(row).toHaveCount(1);
    const review = row.getByRole('button', { name: /^Review / });
    await review.click();
    const inspector = page.getByRole('dialog');
    await expect(inspector).toBeVisible();
    if (fixture.display) await expect(inspector.getByText(fixture.display, { exact: true })).toBeVisible();
    await expect(inspector).toContainText(fixture.label);
    await page.keyboard.press('Escape');
    await expect(inspector).not.toBeVisible();
    await expect(review).toBeFocused();
  }
});

test('narrow and equivalent 200% reflow widths keep controls reachable without page overflow', async ({ isolatedContext }) => {
  const page = await isolatedContext.newPage();
  // 683 CSS px approximates the layout viewport of a 1366px screen at 200%
  // browser zoom. Actual browser zoom remains a distinct manual QA step.
  for (const width of [768, 683, 390]) {
    await page.setViewportSize({ width, height: 900 });
    for (const route of ['/dispatch?mode=table', '/billing']) {
      await page.goto(route);
      const search = page.getByRole('textbox', { name: 'Search loads', exact: true });
      await expect(search).toBeVisible({ timeout: 45_000 });
      await assertPageFits(page);
      await search.fill('L-1001');
      await expect(page.getByRole('button', { name: /Open load L-1001/ }).first()).toBeVisible();
    }
  }
});

async function fillInvoiceDueDate(page: Page, day: string) {
  const dialog = page.getByRole('dialog', { name: 'Due date · L-1001', exact: true });
  await expectOpenAntDialog(dialog);
  const input = dialog.getByRole('textbox', { name: 'Due date for load L-1001', exact: true });
  // The shared Ant date control accepts its visible month/day/year format.
  await input.fill(day);
  await input.press('Enter');
  await expect(input).toHaveValue(day);
  return dialog;
}

test('Billing due-date Cancel leaves the stored date unchanged and Save persists once', async ({ isolatedContext, seeded }) => {
  const load = await db().load.findFirstOrThrow({ where: { orgId: seeded.orgId, loadNumber: 'L-1001' }, include: { financials: true } });
  if (!load.financials) throw new Error('Seeded invoice missing');
  const financialsId = load.financials.id;
  await db().financials.update({ where: { id: financialsId }, data: { dueDate: new Date('2026-09-15T00:00:00.000Z') } });
  const page = await isolatedContext.newPage();
  await openRegister(page, '/billing');
  const editorButton = page.getByRole('button', { name: 'Edit due date for load L-1001', exact: true });
  let dueDateWrites = 0;
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/api/loads' && request.method() === 'PUT') {
      const payload: unknown = request.postDataJSON();
      if (typeof payload === 'object' && payload !== null && 'id' in payload && payload.id === load.id) dueDateWrites++;
    }
  });
  await editorButton.click();
  let dialog = await fillInvoiceDueDate(page, 'Sep 30, 2026');
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(dialog).not.toBeVisible();
  expect(dueDateWrites).toBe(0);
  expect((await db().financials.findUniqueOrThrow({ where: { id: financialsId } })).dueDate?.toISOString()).toBe('2026-09-15T00:00:00.000Z');
  await expect(editorButton).toBeFocused();

  await editorButton.click();
  dialog = await fillInvoiceDueDate(page, 'Sep 30, 2026');
  const saved = page.waitForResponse(response => new URL(response.url()).pathname === '/api/loads' && response.request().method() === 'PUT');
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  expect((await saved).ok()).toBe(true);
  await expect(dialog).not.toBeVisible();
  expect(dueDateWrites).toBe(1);
  expect((await db().financials.findUniqueOrThrow({ where: { id: financialsId } })).dueDate?.toISOString()).toBe('2026-09-30T00:00:00.000Z');
  await page.reload();
  await editorButton.click();
  await expect(page.getByRole('dialog', { name: 'Due date · L-1001' }).getByRole('textbox', { name: 'Due date for load L-1001' })).toHaveValue('Sep 30, 2026');
});

test('a failed due-date Save retains the draft and local error until a successful retry', async ({ isolatedContext, seeded }) => {
  const load = await db().load.findFirstOrThrow({ where: { orgId: seeded.orgId, loadNumber: 'L-1001' }, include: { financials: true } });
  if (!load.financials) throw new Error('Seeded invoice missing');
  const financialsId = load.financials.id;
  const original = load.financials.dueDate?.toISOString() ?? null;
  const page = await isolatedContext.newPage();
  await openRegister(page, '/billing');
  // A deliberately failed transport response is confined to this isolated test
  // context. All successful requests still exercise the real app and test DB.
  await page.route('**/api/loads', async route => {
    if (route.request().method() !== 'PUT') return route.continue();
    const payload: unknown = route.request().postDataJSON();
    if (typeof payload !== 'object' || payload === null || !('id' in payload) || payload.id !== load.id) return route.continue();
    await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Temporary test outage — retry this date' }) });
  });
  await page.getByRole('button', { name: 'Edit due date for load L-1001', exact: true }).click();
  const dialog = await fillInvoiceDueDate(page, 'Oct 8, 2026');
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('Temporary test outage');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('textbox', { name: 'Due date for load L-1001' })).toHaveValue('Oct 8, 2026');
  await expect(dialog.getByRole('button', { name: 'Save', exact: true })).toBeEnabled();
  await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeEnabled();
  expect((await db().financials.findUniqueOrThrow({ where: { id: financialsId } })).dueDate?.toISOString() ?? null).toBe(original);

  await page.unroute('**/api/loads');
  const saved = page.waitForResponse(response => new URL(response.url()).pathname === '/api/loads' && response.request().method() === 'PUT');
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  expect((await saved).ok()).toBe(true);
  await expect(dialog).not.toBeVisible();
  expect((await db().financials.findUniqueOrThrow({ where: { id: financialsId } })).dueDate?.toISOString()).toBe('2026-10-08T00:00:00.000Z');
});
test('record-field Cancel and dirty-close Cancel preserve data; failed Save keeps the draft for retry', async ({ isolatedContext, seeded }) => {
  const load = await db().load.findFirstOrThrow({ where: { orgId: seeded.orgId, loadNumber: 'L-1001' } });
  const page = await isolatedContext.newPage();
  await openRegister(page, '/dispatch?mode=table');
  await page.getByRole('textbox', { name: 'Search loads', exact: true }).fill('L-1001');
  await dataRows(page).first().getByRole('button', { name: /Open load L-1001/ }).first().click();
  const inspector = page.getByRole('dialog').filter({ hasText: 'L-1001' });
  await expect(inspector).toBeVisible();
  const edit = inspector.getByRole('button', { name: 'Edit Origin', exact: true });
  await edit.click();
  const input = inspector.getByRole('textbox', { name: 'Origin', exact: true });
  await input.fill('Chicago, IL');
  await inspector.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(input).not.toBeVisible();
  expect((await db().load.findUniqueOrThrow({ where: { id: load.id } })).origin).toBe(load.origin);

  await edit.click();
  await input.fill('Chicago, IL');
  await inspector.getByRole('button', { name: 'Close panel', exact: true }).click();
  const discard = page.getByRole('alertdialog').filter({ hasText: 'Discard unsaved field changes?' });
  await expect(discard).toBeVisible();
  await clickAntDialogButton(discard, "Cancel");
  await expect(discard).not.toBeVisible();
  await expect(inspector).toBeVisible();
  await expect(input).toHaveValue('Chicago, IL');

  await page.route('**/api/loads', async route => {
    if (route.request().method() !== 'PUT') return route.continue();
    const payload: unknown = route.request().postDataJSON();
    if (typeof payload !== 'object' || payload === null || !('id' in payload) || payload.id !== load.id) return route.continue();
    await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Temporary origin save outage' }) });
  });
  await inspector.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(inspector.getByRole('alert')).toContainText('Temporary origin save outage');
  await expect(input).toHaveValue('Chicago, IL');
  expect((await db().load.findUniqueOrThrow({ where: { id: load.id } })).origin).toBe(load.origin);
  await page.unroute('**/api/loads');
  const saved = page.waitForResponse(response => new URL(response.url()).pathname === '/api/loads' && response.request().method() === 'PUT');
  await inspector.getByRole('button', { name: 'Save', exact: true }).click();
  expect((await saved).ok()).toBe(true);
  await expect(input).not.toBeVisible();
  await expect(edit).toBeFocused();
  expect((await db().load.findUniqueOrThrow({ where: { id: load.id } })).origin).toBe('Chicago, IL');
});

// A rejected optimistic update must not discard the editor when its row leaves a filter.
test('failed due date update under Past due keeps editor and draft',async({isolatedContext,seeded} )=>{
 const load=await db().load.findFirstOrThrow({where:{orgId:seeded.orgId,loadNumber:'L-1001'},include:{financials:true}});
 if(!load.financials)throw new Error('Missing fixture invoice');
 await db().financials.update({where:{id:load.financials.id},data:{dueDate:new Date('2026-08-01T00:00:00.000Z')}});
 const page=await isolatedContext.newPage();
 await page.goto('/billing');
 await expect(page.getByRole('button',{name:'Edit due date for load L-1001',exact:true})).toBeVisible({timeout:45000});
 await page.getByRole('group',{name:'Filters'}).getByRole('button',{name:'Due date',exact:true}).click();
 await page.getByRole('dialog',{name:'Filter: Due date'}).getByRole('button',{name:'Past due (1+)',exact:true}).click();
 await page.keyboard.press('Escape');
 await page.getByRole('button',{name:'Edit due date for load L-1001',exact:true}).click();
 const modal=page.getByRole('dialog',{name:'Due date · L-1001',exact:true});
 await expectOpenAntDialog(modal);
 const input=modal.getByRole('textbox',{name:'Due date for load L-1001',exact:true});
 await input.fill('Jan 1, 2030');await input.press('Enter');
 let release:()=>void=()=>{};const gate=new Promise<void>(resolve=>{release=resolve});
 await page.route('**/api/loads',async route=>{if(route.request().method()!=='PUT')return route.continue();await gate;await route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'Repro: due date service temporarily unavailable'})});});
 const requested=page.waitForRequest(req=>new URL(req.url()).pathname==='/api/loads'&&req.method()==='PUT');
 const failed=page.waitForResponse(res=>new URL(res.url()).pathname==='/api/loads'&&res.request().method()==='PUT');
 await modal.getByRole('button',{name:'Save',exact:true}).click();await requested;
 await expect(page.locator('[data-slot="table-container"] tbody tr.ant-table-row')).toHaveCount(0);
 await expect(modal).toBeVisible();
 release();await failed;
 await expect(page.getByRole('button',{name:'Edit due date for load L-1001',exact:true})).toBeVisible();
 expect((await db().financials.findUniqueOrThrow({where:{id:load.financials.id}})).dueDate?.toISOString()).toBe('2026-08-01T00:00:00.000Z');
 await expect(modal).toBeVisible();
 await expect(input).toHaveValue('Jan 1, 2030');
 await expect(modal.getByRole('alert')).toContainText('temporarily unavailable');
});
