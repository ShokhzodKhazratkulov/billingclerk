/** Synthetic Week/Board workflow regression coverage; existing guarded tenant fixtures only. */
import { clickAntDialogButton } from "./helpers/open-ant-dialog";
import { type Locator, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { test, expect, db } from './fixtures';
import { settle } from '../src/lib/money';


const WEEK = '2026-09-07';
const DRIVER = 'Workspace driver — Northeast automotive transport';
const MULTI = 'WORKSPACE-MULTI-VIN-2026-000001';
const UNDATED = 'WORKSPACE-UNDATED-2026-000001';
const VEHICLES = ['2026 Ford F-150 Lightning Platinum', '2025 Toyota Camry XSE', '2025 Chevrolet Tahoe Premier', '2024 Honda CR-V Hybrid'];
const VINS = ['1FTFW1E50NFA00101', '1FTFW1E50NFA00102', '1FTFW1E50NFA00103', '1FTFW1E50NFA00104'];

async function seedDispatchWorkspace(orgId: string) {
  const driver = await db().driver.create({ data: { orgId, name: DRIVER, marginPercent: 10, type: 'Company Driver' } });
  const emptyDriver = await db().driver.create({ data: { orgId, name: 'Workspace empty driver', marginPercent: 10, type: 'Company Driver' } });
  const busyIds: string[] = [];
  for (let i = 0; i < 8; i++) {
    const load = await db().load.create({ data: {
      orgId, loadNumber: i === 0 ? MULTI : `WORKSPACE-BUSY-${String(i + 1).padStart(2, '0')}`,
      customerName: 'North American Remarketing and Specialty Vehicle Logistics — Northeast Division',
      origin: 'Port Newark / Elizabeth Marine Terminal, NJ', destination: 'South San Francisco Vehicle Distribution Center, CA',
      status: 'Pending', paymentMethod: 'BILL', pickupDate: new Date(`${WEEK}T00:00:00.000Z`),
      driverId: driver.id, driverAssigned: driver.name, boardPosition: i + 1,
      vehicleCount: i === 0 ? 4 : 1, vehicleInfo: i === 0 ? VEHICLES[0] : '2025 Toyota Camry XSE', vin: i === 0 ? VINS[0] : null,
      financials: { create: { orgId, ...settle(i === 0 ? 123456789 : 100000, 10), invoiceStatus: 'Pending' } },
    } });
    busyIds.push(load.id);
    if (i === 0) {
      const vehicles = await db().vehicle.findMany({ where: { orgId, assignedLoadId: load.id }, orderBy: { position: 'asc' } });
      if (vehicles.length !== 4) throw new Error('Expected existing P6 mirror to create four assigned vehicles');
      for (let index = 0; index < vehicles.length; index++) await db().vehicle.update({ where: { id: vehicles[index].id }, data: {
        rawVin: VINS[index], normalizedVin: VINS[index], vehicleInfo: VEHICLES[index], source: 'manual', needsReview: false,
      } });
    }
  }
  const undated = await db().load.create({ data: {
    orgId, loadNumber: UNDATED, customerName: 'Workspace customer without dates',
    origin: '', destination: '', status: 'Pending', pickupDate: null, deliveryDate: null,
    driverId: null, vehicleInfo: '2026 Mercedes-Benz Sprinter 3500 Extended',
    financials: { create: { orgId, ...settle(100000, 10), invoiceStatus: 'Pending' } },
  } });
  await db().load.create({ data: {
    orgId, loadNumber: 'WORKSPACE-UNASSIGNED', customerName: 'Workspace unassigned customer',
    origin: 'Dallas, TX', destination: 'Austin, TX', status: 'InTransit', driverId: null,
    pickupDate: new Date(`${WEEK}T00:00:00.000Z`), vehicleInfo: '2025 Toyota Camry',
    financials: { create: { orgId, ...settle(200000, 10), invoiceStatus: 'Pending' } },
  } });
  await db().load.create({ data: {
    orgId, loadNumber: 'WORKSPACE-DELIVERED', customerName: 'Workspace delivered customer',
    origin: 'Reno, NV', destination: 'Boise, ID', status: 'Delivered', driverId: driver.id, driverAssigned: driver.name,
    pickupDate: new Date('2026-09-08T00:00:00.000Z'), deliveryDate: new Date('2026-09-09T00:00:00.000Z'),
    vehicleInfo: '2026 BMW X5', financials: { create: { orgId, ...settle(300000, 10), invoiceStatus: 'Pending' } },
  } });
  return { driver, emptyDriver, busyIds, undated };
}

test.beforeEach(async ({ seeded }) => { await seedDispatchWorkspace(seeded.orgId); });

const weekBoard = (page: Page) => page.getByRole('region', { name: 'Dispatch week board', exact: true });
const boardColumns = (page: Page) => page.getByRole('region', { name: 'Dispatch board columns', exact: true });
const busyDay = (page: Page) => weekBoard(page).getByRole('group', { name: new RegExp(`^${DRIVER} lane, Mon`) });
const loadCard = (scope: Locator, reference: string) => scope.getByRole('button', { name: new RegExp(`^Load ${reference}\\.`) });

async function openLayout(page: Page, mode: 'week' | 'board') {
  await page.goto(`/dispatch?mode=${mode}&week=${WEEK}`);
  if (mode === 'board') {
    const all = page.getByRole('radio', { name: /^All \d+/ });
    await all.locator('..').click();
    await expect(all).toBeChecked();
  }
  const region = mode === 'week' ? weekBoard(page) : boardColumns(page);
  await expect(region).toBeVisible({ timeout: 45_000 });
  await expect(loadCard(region, MULTI)).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  return region;
}

async function assertPageFits(page: Page) {
  await expect.poll(() => page.evaluate(() =>
    document.documentElement.scrollWidth - document.documentElement.clientWidth
  )).toBeLessThanOrEqual(1);
}

for (const width of [1366, 1440, 1920, 683, 2560]) {
  test(`Week and Board contain overflow and use the available workspace at ${width}px`, async ({ isolatedContext }, testInfo) => {
    const page = await isolatedContext.newPage();
    await page.setViewportSize({ width, height: width >= 1920 ? 1080 : width === 1440 ? 900 : 768 });
    for (const mode of ['week', 'board'] as const) {
      const region = await openLayout(page, mode);
      await assertPageFits(page);
      const bounds = await region.boundingBox();
      if (!bounds) throw new Error('Expected dispatch workspace bounds');
      expect(bounds.x).toBeGreaterThanOrEqual(0);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(width + 1);
      if (mode === 'week') {
        const geometry = await region.evaluate(element => {
          const grid = element.firstElementChild;
          if (!(grid instanceof HTMLElement)) throw new Error('Expected week grid');
          const lastHeader = grid.children[8];
          return {
            clientWidth: element.clientWidth, scrollWidth: element.scrollWidth,
            gridRight: grid.getBoundingClientRect().right,
            lastHeaderRight: lastHeader.getBoundingClientRect().right,
          };
        });
        // Every track fills the grid; a min-width calendar may still scroll internally.
        expect(Math.abs(geometry.gridRight - geometry.lastHeaderRight)).toBeLessThanOrEqual(2);
        if (width === 2560) expect(geometry.scrollWidth - geometry.clientWidth).toBeLessThanOrEqual(2);
        if (width === 683) expect(geometry.scrollWidth).toBeGreaterThan(geometry.clientWidth);
        const empty = region.getByRole('group', { name: /^Workspace empty driver lane, Mon/ });
        const emptyBounds = await empty.boundingBox();
        if (!emptyBounds) throw new Error('Expected compact empty driver lane');
        expect(emptyBounds.height).toBeLessThanOrEqual(96);
      } else {
        const columns = [
          region.getByRole('region', { name: /^Pending — \d+ loads?$/ }),
          region.getByRole('region', { name: /^In Transit — \d+ loads?$/ }),
          region.getByRole('region', { name: /^Delivered — \d+ loads?$/ }),
        ];
        const boxes = await Promise.all(columns.map(column => column.boundingBox()));
        if (boxes.some(box => !box)) throw new Error('Expected three status columns');
        const widths = boxes.map(box => box!.width);
        expect(Math.max(...widths) - Math.min(...widths)).toBeLessThanOrEqual(2);
        if (width >= 1366) {
          const right = boxes[2]!.x + boxes[2]!.width;
          expect(bounds.x + bounds.width - right).toBeLessThanOrEqual(24);
        }
        for (const [index, status] of ['Pending', 'In Transit', 'Delivered'].entries()) {
          await expect(columns[index].getByRole('region', { name: `${status} load cards`, exact: true })).toHaveAttribute('tabindex', '0');
        }
      }
      if ([1366, 1440, 1920].includes(width)) await testInfo.attach(`${mode}-${width}`, { body: await page.screenshot({ animations: 'disabled' }), contentType: 'image/png' });
    }
  });
}

test('busy days expand all eight records in pickup order and collapse without losing totals', async ({ isolatedContext }) => {
  const page = await isolatedContext.newPage();
  await openLayout(page, 'week');
  const day = busyDay(page);
  const cards = day.getByRole('button', { name: /^Load / });
  await expect(cards).toHaveCount(2);
  await expect(day.getByText('$1,241,567.89', { exact: true })).toBeVisible();
  await day.getByRole('button', { name: 'Show 6 more', exact: true }).click();
  await expect(cards).toHaveCount(8);
  expect(await cards.evaluateAll(elements => elements.map(element => element.getAttribute('aria-label')?.split('.')[0].slice(5)))).toEqual([
    MULTI, ...Array.from({ length: 7 }, (_, i) => `WORKSPACE-BUSY-${String(i + 2).padStart(2, '0')}`),
  ]);
  await day.getByRole('button', { name: 'Show fewer', exact: true }).click();
  await expect(cards).toHaveCount(2);
  await expect(day.getByText('$1,241,567.89', { exact: true })).toBeVisible();
});

test('Week cards retain full identifiers, vehicle details and money with a separate status control', async ({ isolatedContext }) => {
  const page = await isolatedContext.newPage();
  await page.setViewportSize({ width: 1366, height: 768 });
  await openLayout(page, 'week');
  const day = busyDay(page);
  const card = loadCard(day, MULTI);
  const identifier = card.getByText(MULTI, { exact: true });
  await expect(identifier).toBeVisible();
  expect(await identifier.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await expect(card.getByText('$1,234,567.89', { exact: true })).toBeVisible();
  await expect(card).toHaveAttribute('aria-label', /4 vehicles/);
  await expect(card.getByRole('combobox')).toHaveCount(0);
  const status = day.getByRole('combobox', { name: `Status for load ${MULTI}`, exact: true });
  await expect(status).toBeVisible();
  let writes = 0;
  page.on('request', request => {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method()) && new URL(request.url()).pathname.startsWith('/api/')) writes++;
  });
  await status.press('Enter');
  await expect(status).toHaveAttribute('aria-expanded', 'true');
  const openStatusContrast = await new AxeBuilder({ page }).include('.ant-select-open').include('.ant-select-dropdown').withRules(['color-contrast']).analyze();
  expect(openStatusContrast.violations).toEqual([]);
  await status.press('Escape');
  await expect(status).not.toHaveAttribute('aria-expanded', 'true');
  // Begin the next keyboard gesture immediately. A closing Select portal must
  // not intercept Escape and leave this card stuck in its active drag state.
  await card.press('Space');
  await expect(card).toHaveAttribute('aria-pressed', 'true');
  // As in Board, let the sensor install its deferred cancellation listener.
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await page.keyboard.press('Escape');
  await expect(card).not.toHaveAttribute('aria-pressed', 'true');
  await expect(card).toBeFocused();
  await expect(page.locator('.ant-select-dropdown:visible')).toHaveCount(0);
  expect(writes).toBe(0);
  const cardBounds = await card.boundingBox();
  const statusBounds = await status.evaluate(el => el.closest('.ant-select')!.getBoundingClientRect().toJSON());
  expect(cardBounds!.y + cardBounds!.height).toBeLessThanOrEqual(statusBounds.top + 1);
  const reveal = day.getByRole('button', { name: `Show 4 vehicles for load ${MULTI}`, exact: true });
  await reveal.press('Enter');
  const vehicles = day.getByRole('list', { name: `Vehicles for load ${MULTI}`, exact: true });
  await expect(vehicles).toBeVisible();
  for (const vehicle of VEHICLES) await expect(vehicles.getByText(vehicle, { exact: true })).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await day.getByRole('button', { name: `Hide 4 vehicles for load ${MULTI}`, exact: true }).press('Enter');
  await expect(vehicles).not.toBeVisible();
  await card.press('Enter');
  const inspector = page.getByRole('dialog').filter({ hasText: MULTI });
  await expect(inspector).toBeVisible();
  await expect.poll(() => inspector.getByRole('textbox', { name: 'VIN', exact: true }).evaluateAll(inputs => inputs.map(input => (input as HTMLInputElement).value))).toEqual(expect.arrayContaining(VINS));
  await inspector.getByRole('button', { name: 'Close panel', exact: true }).click();
  await expect(inspector).not.toBeVisible();
  await expect(card).toBeFocused();
});

test('undated records remain available when the week changes', async ({ isolatedContext }) => {
  const page = await isolatedContext.newPage();
  await openLayout(page, 'week');
  const holding = page.getByRole('region', { name: 'Open-week holding area', exact: true });
  await expect(holding).toBeVisible();
  await expect(loadCard(holding, UNDATED)).not.toBeVisible();
  await holding.locator('summary').press('Enter');
  await expect(loadCard(holding, UNDATED)).toBeVisible();
  await expect(loadCard(holding, UNDATED)).toContainText('Origin not set');
  await expect(loadCard(holding, UNDATED)).toContainText('Destination not set');
  const undatedBounds = await loadCard(holding, UNDATED).boundingBox();
  expect(undatedBounds!.width).toBeGreaterThanOrEqual(220);
  await page.getByRole('button', { name: 'Previous week', exact: true }).click();
  await expect(page).toHaveURL(/[?&]week=2026-08-31/);
  await expect(loadCard(weekBoard(page), MULTI)).toHaveCount(0);
  await expect(loadCard(holding, UNDATED)).toBeVisible();
  await page.getByRole('button', { name: 'Next week', exact: true }).click();
  await expect(loadCard(weekBoard(page), MULTI)).toBeVisible();
  await page.getByRole('button', { name: 'This week', exact: true }).click();
  await expect(page).not.toHaveURL(/[?&]week=/);
});

test('day quick-add prefills the driver and pickup date; Cancel retains the draft and discard creates nothing', async ({ isolatedContext, seeded }) => {
  const page = await isolatedContext.newPage();
  await openLayout(page, 'week');
  const count = await db().load.count({ where: { orgId: seeded.orgId } });
  const day = weekBoard(page).getByRole('group', { name: new RegExp(`^${DRIVER} lane, Tue`) });
  const trigger = day.getByRole('button', { name: /^Add load — / });
  await trigger.click();
  const editor = page.getByRole('dialog', { name: 'New load', exact: true });
  await expect(editor).toBeVisible();
  await expect(editor.getByText(`Scheduling: ${DRIVER} · 9/8/2026`, { exact: true })).toBeVisible();
  await editor.getByRole('button', { name: 'Enter manually', exact: true }).click();
  await expect(editor.getByLabel('Pickup date', { exact: true })).toHaveValue('2026-09-08');
  const driver = editor.getByRole('combobox', { name: 'Select driver', exact: true });
  expect(await driver.evaluate(el => el.closest('.ant-select')?.textContent)).toContain(DRIVER);
  await editor.getByPlaceholder('Origin (City, ST)').fill('Chicago, IL');
  await editor.getByRole('button', { name: 'Close panel', exact: true }).click();
  const discard = page.getByRole('alertdialog').filter({ hasText: 'Discard this load?' });
  await expect(discard).toBeVisible();
  await clickAntDialogButton(discard, "Cancel");
  await expect(discard).not.toBeVisible();
  await expect(editor.getByPlaceholder('Origin (City, ST)')).toHaveValue('Chicago, IL');
  await expect(editor.getByLabel('Pickup date', { exact: true })).toHaveValue('2026-09-08');
  await editor.getByRole('button', { name: 'Close panel', exact: true }).click();
  await clickAntDialogButton(discard, "Discard");
  await expect(editor).not.toBeVisible();
  expect(await db().load.count({ where: { orgId: seeded.orgId } })).toBe(count);
  await expect(trigger).toBeFocused();
});

test('Board labels populated driver groups and keyboard opening stays separate from drag cancellation', async ({ isolatedContext, seeded }) => {
  const page = await isolatedContext.newPage();
  const board = await openLayout(page, 'board');
  for (const status of ['Pending', 'Delivered']) {
    const column = board.getByRole('region', { name: new RegExp(`^${status} — \\d+ loads?$`) });
    const group = column.getByRole('group', { name: `${DRIVER} lane`, exact: true });
    await expect(group.getByText(DRIVER, { exact: true })).toBeVisible();
  }
  const card = loadCard(board, MULTI);
  await card.press('Enter');
  const inspector = page.getByRole('dialog').filter({ hasText: MULTI });
  await expect(inspector).toBeVisible();
  await inspector.getByRole('button', { name: 'Close panel', exact: true }).click();
  await expect(inspector).not.toBeVisible();
  await expect(card).toBeFocused();
  const before = await db().load.findFirstOrThrow({ where: { orgId: seeded.orgId, loadNumber: MULTI }, select: { driverId: true, pickupDate: true, status: true, boardPosition: true } });
  let writes = 0;
  page.on('request', request => { if (['PUT', 'PATCH'].includes(request.method()) && new URL(request.url()).pathname.startsWith('/api/loads')) writes++; });
  const emptyTarget = board.getByRole('region', { name: /^Delivered — \d+ loads?$/ }).getByRole('group', { name: 'Workspace empty driver lane', exact: true });
  await expect(emptyTarget).toHaveCount(0);
  await card.press('Space');
  await expect(emptyTarget).toBeVisible();
  await expect(emptyTarget.getByText('Drop to assign here', { exact: true })).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  // The sensor defers its key listener until after the activating Space event.
  // Let that activation frame settle before exercising cancellation.
  await page.evaluate(() => new Promise<void>(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await page.keyboard.press('Escape');
  await expect(emptyTarget).toHaveCount(0);
  expect(writes).toBe(0);
  expect(await db().load.findFirstOrThrow({ where: { orgId: seeded.orgId, loadNumber: MULTI }, select: { driverId: true, pickupDate: true, status: true, boardPosition: true } })).toEqual(before);
});

test('a prompt pointer drop reaches a newly revealed empty driver and status target', async ({ isolatedContext, seeded }, testInfo) => {
  const load = await db().load.findFirstOrThrow({ where: { orgId: seeded.orgId, loadNumber: MULTI } });
  const emptyDriver = await db().driver.findFirstOrThrow({ where: { orgId: seeded.orgId, name: 'Workspace empty driver' } });
  const page = await isolatedContext.newPage();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/dispatch?mode=board&week=${WEEK}`);
  const all = page.getByRole('radio', { name: /^All \d+/ });
  await all.locator('..').click();
  await expect(all).toBeChecked();
  const board = page.getByRole('region', { name: 'Dispatch board columns', exact: true });
  const source = board.getByRole('region', { name: /^Pending — \d+ loads?$/ })
    .getByRole('group', { name: `${DRIVER} lane`, exact: true })
    .getByRole('button', { name: new RegExp(`^Load ${MULTI}\\.`) });
  await expect(source).toBeVisible();
  const target = board.getByRole('region', { name: /^In Transit — \d+ loads?$/ })
    .getByRole('group', { name: 'Workspace empty driver lane', exact: true });
  await expect(target).toHaveCount(0);
  await source.scrollIntoViewIfNeeded();
  const sourceBox = await source.boundingBox();
  if (!sourceBox) throw new Error('Source card unavailable');
  await page.mouse.move(sourceBox.x + sourceBox.width / 2, sourceBox.y + 24);
  await page.mouse.down();
  const started = Date.now();
  await page.mouse.move(sourceBox.x + sourceBox.width / 2 + 12, sourceBox.y + 24);
  await expect(target).toBeVisible();
  await target.scrollIntoViewIfNeeded();
  const targetBox = await target.boundingBox();
  if (!targetBox) throw new Error('Newly revealed target unavailable');
  const request = page.waitForRequest(req => req.method() === 'PUT' && new URL(req.url()).pathname === '/api/loads');
  const response = page.waitForResponse(res => res.request().method() === 'PUT' && new URL(res.url()).pathname === '/api/loads');
  await page.mouse.move(targetBox.x + targetBox.width / 2, targetBox.y + targetBox.height / 2);
  await page.mouse.up();
  const elapsed = Date.now() - started;
  const sent = await request;
  const received = await response;
  const payload: unknown = sent.postDataJSON();
  const result: unknown = await received.json();
  await testInfo.attach('drop-observation', { body: JSON.stringify({ elapsedMs: elapsed, payload, status: received.status(), result }), contentType: 'application/json' });
  expect(payload).toMatchObject({ id: load.id, driverId: emptyDriver.id, status: 'InTransit' });
  expect(received.ok(), `Observed drop response: ${JSON.stringify(result)}`).toBe(true);
  await expect.poll(() => db().load.findUniqueOrThrow({ where: { id: load.id }, select: { driverId: true, status: true } })).toEqual({ driverId: emptyDriver.id, status: 'InTransit' });
  await expect(target.getByRole('button', { name: new RegExp(`^Load ${MULTI}\\.`) })).toBeVisible();
  console.log('FAST_DROP_RESULT', JSON.stringify({ elapsedMs: elapsed, status: received.status(), driverMatched: true, statusMatched: true }));
});
