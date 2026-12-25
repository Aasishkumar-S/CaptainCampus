import { chromium, expect, test, type BrowserContext, type Page, type APIRequestContext } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { readStudentXlsx } from '../../services/backend/src/tests/readStudentXlsx';
import { adminEmail, apiOrigin, authOrigin, browserOrigin, otherEmail, password, studentEmail } from './fixtures';

async function loopbackOnly(context: BrowserContext) {
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    return url.hostname === '127.0.0.1' && ['5178', '4010', '9099', '8080', '9000'].includes(url.port)
      ? route.continue() : route.abort('blockedbyclient');
  });
}

test.beforeEach(async ({ context }) => loopbackOnly(context));
const provisionedToken = (page: Page) => page.locator('input[aria-label="One-time device credential"]');
test.afterEach(async ({ page }, info) => {
  if (info.status !== info.expectedStatus && !page.isClosed()) {
    await page.screenshot({ path: info.outputPath('failure.png'), timeout: 5000, mask: [
      page.locator('input[type=password]'), provisionedToken(page), page.getByTestId('pairing-sensitive'),
    ] }).catch(() => {});
  }
});

async function signIn(page: Page, remember = true, email = adminEmail) {
  if (!page.url().includes('/login')) await page.goto('/login');
  await page.getByLabel('Administrator Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await expect(page.getByLabel('Remember session')).toBeChecked();
  if (!remember) await page.getByLabel('Remember session').uncheck();
  await page.getByRole('button', { name: 'Sign In to Dashboard' }).click();
}

const row = (page: Page, name: string | RegExp) => page.getByRole('row').filter({ hasText: name });
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const link = (page: Page, name: string) => page.getByRole('link', { name, exact: true });

async function dashboard(page: Page) {
  await signIn(page);
  await expect(page.getByRole('heading', { name: 'Campus Transit Operations' })).toBeVisible();
}

test('protects direct routes, refreshes the authorized URL, and signs out', async ({ page }) => {
  await page.goto('/routes');
  await expect(page).toHaveURL(/\/login$/);
  await signIn(page);
  await expect(page).toHaveURL(/\/routes$/);
  await expect(row(page, 'Synthetic Trip Loop')).toBeVisible();
  await page.reload();
  await expect(row(page, 'Synthetic Trip Loop')).toBeVisible();
  for (const name of ['Dashboard', 'Live Map', 'Buses', 'Drivers', 'Stops', 'Trips', 'GPS Devices', 'Students', 'Announcements', 'Reports', 'Settings']) {
    await link(page, name).click();
    await expect(page).toHaveURL(new RegExp('/' + name.toLowerCase().replaceAll(' ', '-') + '$'));
  }
  await button(page, 'Sign Out').click();
  await expect(page).toHaveURL(/\/login$/);
  await page.goto('/reports');
  await expect(page).toHaveURL(/\/login$/);
});

test('preserves nested login redirects and browser Back and Forward navigation', async ({ page }) => {
  const detailPath = '/buses/bus-e2e?view=details#fleet';
  await page.goto(detailPath);
  await expect(page).toHaveURL(/\/login$/);
  await signIn(page);
  await expect(page).toHaveURL(browserOrigin + detailPath);
  await expect(page.getByRole('heading', { name: 'E2E-TRIP-BUS' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'E2E-TRIP-BUS' })).toBeVisible();

  await link(page, 'Buses').click();
  await expect(page).toHaveURL(/\/buses$/);
  await link(page, 'Drivers').click();
  await expect(page).toHaveURL(/\/drivers$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/buses$/);
  await page.goBack();
  await expect(page).toHaveURL(browserOrigin + detailPath);
  await expect(page.getByRole('heading', { name: 'E2E-TRIP-BUS' })).toBeVisible();
  await page.goForward();
  await expect(page).toHaveURL(/\/buses$/);
  await page.goForward();
  await expect(page).toHaveURL(/\/drivers$/);

  await button(page, 'Sign Out').click();
  await expect(page).toHaveURL(/\/login$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/login$/);
  await expect(button(page, 'Sign In to Dashboard')).toBeVisible();
  await expect(link(page, 'Drivers')).toHaveCount(0);
});

for (const remember of [true, false]) {
  test(`Remember me ${remember ? 'preserves' : 'ends'} the session after a browser restart`, async ({}, info) => {
    const profile = info.outputPath('chromium-profile');
    async function launch() {
      const context = await chromium.launchPersistentContext(profile, { headless: true, serviceWorkers: 'block', baseURL: browserOrigin });
      await loopbackOnly(context);
      return context;
    }
    let context = await launch();
    let page = context.pages()[0];
    try {
      await signIn(page, remember);
      await expect(page.getByRole('heading', { name: 'Campus Transit Operations' })).toBeVisible();
      await context.close();
      context = await launch();
      page = context.pages()[0];
      await page.goto('/reports');
      if (remember) await expect(page.getByRole('heading', { name: 'Operational Reports' })).toBeVisible();
      else await expect(page).toHaveURL(/\/login$/);
    } catch (error) {
      if (!page.isClosed()) await page.screenshot({ path: info.outputPath('restart-failure.png'), timeout: 5000,
        mask: [page.locator('#password')] }).catch(() => {});
      throw error;
    } finally {
      await context.close();
    }
  });
}

test('shows invalid login feedback and denies an authenticated student', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('Administrator Email').fill(adminEmail);
  await page.locator('#password').fill('synthetic-incorrect-password');
  await button(page, 'Sign In to Dashboard').click();
  await expect(page.getByText('Invalid email or password.')).toBeVisible();
  await signIn(page, true, studentEmail);
  await expect(page.getByRole('alert')).toContainText('does not have active admin access');
});

test('creates and edits buses, drivers and stops and reports failed operations', async ({ page }) => {
  await dashboard(page);
  await link(page, 'Buses').click();
  await button(page, 'Add Bus').click();
  const bus = page.getByRole('dialog');
  await bus.getByPlaceholder('e.g. BUS-01').fill('E2E-CREATED-BUS');
  await bus.getByPlaceholder('e.g. KA01AB1234').fill('TN01AA1001');
  await bus.locator('input[type=number]').first().fill('32');
  await bus.getByRole('button', { name: 'Create Bus' }).click();
  await expect(bus.getByText(/already exists|already registered/)).toBeVisible();
  await bus.getByPlaceholder('e.g. KA01AB1234').fill('TN01AA1002');
  await bus.getByRole('button', { name: 'Create Bus' }).click();
  await expect(row(page, 'E2E-CREATED-BUS')).toBeVisible();
  await row(page, 'E2E-CREATED-BUS').getByTitle('Edit Bus').click();
  await bus.locator('input[type=number]').first().fill('38');
  await bus.getByRole('button', { name: 'Save Changes' }).click();
  await expect(row(page, 'E2E-CREATED-BUS')).toContainText('38');

  await link(page, 'Drivers').click();
  await button(page, 'Add Driver').click();
  const driver = page.getByRole('dialog');
  await driver.getByPlaceholder('e.g. Ramesh Chandra').fill('Synthetic Created Driver');
  await driver.getByPlaceholder('9876543210').fill('0000000101');
  await driver.getByPlaceholder('DL-0420110012345').fill('E2E-LIC-002');
  await driver.locator('input[type=date]').fill('2035-01-01');
  await driver.getByRole('button', { name: 'Register Driver' }).click();
  await expect(row(page, 'Synthetic Created Driver')).toBeVisible();
  await row(page, 'Synthetic Created Driver').getByTitle('Edit Driver').click();
  await driver.getByPlaceholder('e.g. Ramesh Chandra').fill('Synthetic Edited Driver');
  await driver.getByRole('button', { name: 'Save Changes' }).click();
  await expect(row(page, 'Synthetic Edited Driver')).toBeVisible();

  await link(page, 'Stops').click();
  await button(page, 'Add Stop').click();
  const stop = page.getByRole('dialog');
  await stop.getByPlaceholder('e.g. Main Gate Terminal').fill('Synthetic Created Stop');
  await stop.getByPlaceholder('12.9716').fill('10.05');
  await stop.getByPlaceholder('77.5946').fill('78.05');
  await stop.getByRole('button', { name: 'Create Stop' }).click();
  await expect(row(page, 'Synthetic Created Stop')).toBeVisible();
  await row(page, 'Synthetic Created Stop').getByTitle('Edit Stop').click();
  await stop.getByPlaceholder('e.g. Main Gate Terminal').fill('Synthetic Edited Stop');
  await stop.getByRole('button', { name: 'Save Changes' }).click();
  await expect(row(page, 'Synthetic Edited Stop')).toBeVisible();
});

test('reorders route stops and preserves the sequence on reopen and refresh', async ({ page }) => {
  await dashboard(page);
  await link(page, 'Routes').click();
  await button(page, 'Add Route').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByPlaceholder('e.g. R1').fill('E2E-ORDER');
  await dialog.getByPlaceholder('e.g. North Campus Express').fill('Synthetic Ordered Route');
  for (const stop of ['Synthetic Origin', 'Synthetic Library', 'Synthetic Campus']) {
    await dialog.getByRole('checkbox', { name: stop }).check();
  }
  await dialog.getByRole('button', { name: 'Move stop up' }).nth(1).click();
  await dialog.getByRole('button', { name: 'Create Route' }).click();
  const route = row(page, 'Synthetic Ordered Route');
  await expect(route).toBeVisible();
  await route.getByTitle('Edit Route').click();
  await expect(dialog.getByRole('button', { name: 'Move stop up' }).first().locator('..')).toContainText('Synthetic Library');
  await dialog.getByRole('button', { name: 'Move stop down' }).first().click();
  await dialog.getByRole('button', { name: 'Save Changes' }).click();
  await expect(dialog).toHaveCount(0);
  await page.reload();
  await route.getByRole('button', { name: 'Expand stops' }).click();
  await expect(page.getByRole('list', { name: 'Stop sequence' }).getByRole('listitem')).toHaveText([
    /Synthetic Origin/, /Synthetic Library/, /Synthetic Campus/,
  ]);
});

test('creates, filters, starts and ends a trip', async ({ page }) => {
  await dashboard(page);
  await link(page, 'Trips').click();
  await button(page, 'Create Trip').click();
  await page.locator('#trip-newBusId').selectOption('bus-e2e');
  await page.locator('#trip-newDriverId').selectOption('driver-e2e');
  await page.locator('#trip-newRouteId').selectOption('route-e2e');
  await page.locator('#trip-newScheduledStart').fill('2030-12-12T10:00');
  await page.getByRole('dialog').getByRole('button', { name: 'Create Trip' }).click();
  await page.getByLabel('Search trips').fill('E2E-TRIP-BUS');
  await button(page, 'Scheduled').click();
  const trip = row(page, 'E2E-TRIP-BUS');
  await trip.getByTitle('Start Trip').click();
  await button(page, 'Active').click();
  await expect(trip).toContainText('In Progress');
  await trip.getByTitle('End Trip').click();
  await button(page, 'Completed').click();
  await expect(trip).toContainText('Completed');
});

for (const viewport of [{ width: 390, height: 700 }, { width: 1280, height: 800 }]) {
  test(`edit dialogs keep heading and actions visible at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await dashboard(page);
    for (const [path, trigger, heading, action] of [
      ['buses', 'Add Bus', 'Add New Bus', 'Create Bus'],
      ['drivers', 'Add Driver', 'Register New Driver', 'Register Driver'],
      ['stops', 'Add Stop', 'Add New Bus Stop', 'Create Stop'],
      ['routes', 'Add Route', 'Create Route', 'Create Route'],
      ['trips', 'Create Trip', 'Create Scheduled Trip', 'Create Trip'],
    ]) {
      await page.goto('/' + path);
      await button(page, trigger).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog.getByRole('heading', { name: heading })).toBeInViewport();
      await expect(dialog.getByRole('button', { name: action, exact: true })).toBeInViewport();
    }
  });
}

test('registers a GPS device and refreshes heartbeat state', async ({ page, request }) => {
  await dashboard(page);
  await link(page, 'GPS Devices').click();
  await button(page, 'Register Device').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Device ID').fill('e2e-device');
  await dialog.getByLabel('Display name').fill('Synthetic GPS Tracker');
  await dialog.getByLabel('Assigned bus').selectOption('bus-e2e');
  await dialog.getByLabel('Reporting interval (seconds)').fill('10');
  await dialog.getByRole('button', { name: 'Register', exact: true }).click();
  const credential = provisionedToken(page);
  await expect(credential).toBeVisible();
  const token = await credential.inputValue();
  await button(page, 'Done').click();
  const device = page.getByRole('listitem').filter({ has: page.getByRole('heading', { name: 'Synthetic GPS Tracker' }) });
  await expect(device.getByText('No telemetry', { exact: true })).toBeVisible();
  const telemetry = await request.post(apiOrigin + '/telemetry/location', {
    headers: { 'X-Device-Id': 'e2e-device', 'X-Device-Token': token },
    data: { busId: 'bus-e2e', latitude: 10, longitude: 78, timestamp: Date.now(), source: 'esp32' },
  });
  expect(telemetry.ok()).toBeTruthy();
  const refreshed = page.waitForResponse((response) =>
    response.url().endsWith('/admin/gps-devices') && response.request().method() === 'GET' && response.ok());
  await button(page, 'Poll Heartbeats').click();
  await refreshed;
  await expect(device.getByText('Fresh', { exact: true })).toBeVisible();
});

async function studentToken(request: APIRequestContext, email: string) {
  const response = await request.post(authOrigin + '/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo', {
    data: { email, password, returnSecureToken: true },
  });
  expect(response.ok()).toBeTruthy();
  return (await response.json()).idToken as string;
}

test('publishes a targeted announcement to only the eligible inbox', async ({ page, request }) => {
  await dashboard(page);
  await link(page, 'Announcements').click();
  await button(page, 'New announcement').click();
  await page.getByLabel('Title', { exact: true }).fill('Synthetic targeted campus notice');
  await page.getByLabel('Message', { exact: true }).fill('Local emulator browser testing notice.');
  await page.getByRole('combobox', { name: 'Route', exact: true }).selectOption('route-e2e');
  await page.getByRole('combobox', { name: 'Boarding stop', exact: true }).selectOption('origin-e2e');
  await button(page, 'Publish announcement').click();
  await expect(page.getByRole('heading', { name: 'Synthetic targeted campus notice' })).toBeVisible();
  for (const [email, eligible] of [[studentEmail, true], [otherEmail, false]] as const) {
    const token = await studentToken(request, email);
    const response = await request.get(apiOrigin + '/me/notifications', { headers: { Authorization: 'Bearer ' + token } });
    expect(response.ok()).toBeTruthy();
    const inbox = await response.json();
    expect(inbox.data.items.some((item: { title: string }) => item.title === 'Synthetic targeted campus notice')).toBe(eligible);
  }
});

async function download(page: Page, label: string, extension: string) {
  const waiting = page.waitForEvent('download');
  await button(page, label).click();
  const file = await waiting;
  expect(file.suggestedFilename()).toMatch(new RegExp('^captain-campus-.*\\.' + extension + '$'));
  return readFile((await file.path())!);
}

test('filters the student directory and validates CSV and XLSX downloads', async ({ page }) => {
  await dashboard(page);
  await link(page, 'Students').click();
  await page.getByRole('searchbox', { name: 'Search students' }).fill('Eligible Student');
  await page.getByLabel('Account status').selectOption('active');
  await expect(row(page, 'Synthetic Eligible Student')).toBeVisible();
  await expect(row(page, 'Synthetic Other Student')).toHaveCount(0);
  const csv = await download(page, 'Export CSV', 'csv');
  expect(csv.toString()).toContain('"00123"');
  expect(csv.toString()).not.toContain('Synthetic Other Student');
  const file = await download(page, 'Export XLSX', 'xlsx');
  const sheet = readStudentXlsx(file);
  expect(sheet.rows.length).toBe(2);
  expect(sheet.rows[1][0]).toBe('Synthetic Eligible Student');
  expect(sheet.rows[1][2]).toBe('00123');
});

test('changes reporting periods and validates CSV and PDF downloads', async ({ page }) => {
  await dashboard(page);
  await link(page, 'Reports').click();
  for (const period of ['last7', 'month']) {
    const loaded = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return url.pathname.endsWith('/admin/reports') && url.searchParams.get('period') === period && response.ok();
    });
    await page.getByLabel('Reporting period').selectOption(period);
    const { data: report } = await (await loaded).json();
    await expect(page.getByText(`${report.period.startDate} to ${report.period.endDate}`, { exact: false }).first()).toBeVisible();
  }
  await page.getByLabel('Reporting period').selectOption('today');
  await expect(page.getByLabel('Reporting period')).toHaveValue('today');
  const csv = await download(page, 'Export CSV', 'csv');
  expect(csv.toString()).toContain('Asia/Kolkata');
  expect(csv.toString()).toContain('Not measured');
  expect(csv.toString()).toMatch(/"Trips by date","\d{4}-\d{2}-\d{2}","Completed","[1-9]\d*"/);
  const pdf = await download(page, 'Download PDF', 'pdf');
  expect(pdf.toString('latin1')).toMatch(/^%PDF-[\s\S]*startxref\s+\d+\s+%%EOF\s*$/);
});

test('saves a 1000-metre walking radius from the 800-metre default', async ({ page }) => {
  await dashboard(page);
  await link(page, 'Settings').click();
  const radius = page.getByRole('spinbutton', { name: /Walking radius/ });
  await expect(radius).toHaveValue('800');
  await radius.fill('1000');
  await button(page, 'Save settings').click();
  await expect(page.getByText('Campus settings saved.')).toBeVisible();
  await page.reload();
  await expect(radius).toHaveValue('1000');
});

test('driver portal mobile registration assignment pairing expiry tracking and revocation', async ({ page, request }) => {
  test.setTimeout(150_000);
  await page.clock.install({ time: new Date() });
  await dashboard(page);
  await link(page, 'Buses').click();
  await button(page, 'Add Bus').click();
  const form = page.getByRole('dialog');
  await form.getByPlaceholder('e.g. BUS-01').fill('E2E-MOBILE-BUS');
  await form.getByPlaceholder('e.g. KA01AB1234').fill('TN01MOB1234');
  await form.getByLabel('Tracking source').selectOption('mobile_gps');
  await form.getByRole('button', { name: 'Create Bus' }).click();
  await expect(row(page, 'E2E-MOBILE-BUS')).toContainText('Mobile GPS tracker');
  await row(page, 'E2E-MOBILE-BUS').getByTitle('Edit Bus').click();
  await expect(form.getByLabel('Tracking source')).toHaveValue('mobile_gps');
  await form.getByLabel('Tracking source').selectOption('unconfigured');
  await form.getByRole('button', { name: 'Save Changes' }).click();
  await expect(row(page, 'E2E-MOBILE-BUS')).toContainText('Not configured');
  await row(page, 'E2E-MOBILE-BUS').getByTitle('Edit Bus').click();
  await form.getByLabel('Tracking source').selectOption('mobile_gps');
  await form.getByRole('button', { name: 'Save Changes' }).click();
  await expect(row(page, 'E2E-MOBILE-BUS')).toContainText('Mobile GPS tracker');
  await link(page, 'Drivers').click();
  await button(page, 'Add Driver').click();
  await form.getByPlaceholder('e.g. Ramesh Chandra').fill('Synthetic Mobile Driver');
  await form.getByPlaceholder('9876543210').fill('0000000112');
  await form.getByPlaceholder('DL-0420110012345').fill('E2E-MOBILE-LIC');
  await form.locator('input[type=date]').fill('2035-01-01');
  await form.getByRole('button', { name: 'Register Driver' }).click();
  const driverRow = row(page, 'Synthetic Mobile Driver');
  await driverRow.getByRole('button', { name: 'Manage access' }).click();
  await expect(form.getByText('Account: Not created')).toBeVisible();
  const email = 'mobile-driver-browser@example.test';
  await form.getByLabel('Driver email').fill(email);
  await form.getByLabel('Initial password').fill(password);
  await form.getByRole('button', { name: 'Create account' }).click();
  await expect(form.getByText('Account: Linked / driver active')).toBeVisible();
  await form.getByLabel('Assigned bus').selectOption({ label: 'E2E-MOBILE-BUS' });
  await form.getByRole('button', { name: 'Save assignment' }).click();
  await expect(form.getByText('Tracking source: Mobile GPS tracker')).toBeVisible();
  await form.getByRole('button', { name: 'Generate pairing code' }).click();
  await expect(form.getByRole('img', { name: 'Device pairing QR code' })).toBeVisible();
  await expect(form.getByText(/Expires in/)).toBeVisible();
  await page.clock.fastForward(301_000);
  await expect(form.getByText('Pairing code expired. Generate a new code.')).toBeVisible();
  await expect(form.getByLabel('Temporary manual code')).toHaveCount(0);
  await page.clock.setSystemTime(new Date());
  await form.getByRole('button', { name: 'Generate pairing code' }).click();
  await expect(form.getByLabel('Temporary manual code')).toBeVisible();
  const code = await form.getByLabel('Temporary manual code').inputValue();
  const token = await studentToken(request, email);
  const adminToken = await studentToken(request, adminEmail);
  const headers = { Authorization: `Bearer ${token}` };
  const adminHeaders = { Authorization: `Bearer ${adminToken}` };
  const installationId = 'browser-mobile-installation';
  const paired = await request.post(apiOrigin + '/driver/pair', { headers, data: { code, installationId } });
  expect(paired.status()).toBe(200);
  const credentials = { installationId, installationProof: (await paired.json()).data.installationProof };
  await form.getByRole('button', { name: 'Refresh status' }).click();
  await expect(form.getByText('Device: Paired', { exact: true })).toBeVisible();
  await expect(form.getByLabel('Temporary manual code')).toHaveCount(0);
  const own = await request.get(apiOrigin + '/driver/me', { headers });
  expect(own.ok()).toBeTruthy();
  const { driverId, bus } = (await own.json()).data;
  const busId = bus.busId;
  expect((await request.patch(apiOrigin + `/admin/buses/${busId}`, { headers: adminHeaders, data: { currentRouteId: 'route-e2e' } })).ok()).toBeTruthy();
  await form.getByRole('button', { name: 'Close dialog' }).click();
  await link(page, 'Trips').click();
  await page.reload();
  await button(page, 'Create Trip').click();
  await page.locator('#trip-newBusId').selectOption(busId);
  await page.locator('#trip-newDriverId').selectOption(driverId);
  await page.locator('#trip-newRouteId').selectOption('route-e2e');
  await page.locator('#trip-newScheduledStart').fill('2030-12-12T10:00');
  await form.getByRole('button', { name: 'Create Trip' }).click();
  await page.getByLabel('Search trips').fill('E2E-MOBILE-BUS');
  await button(page, 'Scheduled').click();
  const trip = row(page, 'E2E-MOBILE-BUS');
  await expect(trip).toContainText('Driver starts trip');
  await expect(trip.getByTitle('Start Trip')).toHaveCount(0);
  const assigned = await request.get(apiOrigin + '/driver/me', { headers });
  const tripId = (await assigned.json()).data.trips.find((entry: { status: string }) => entry.status === 'scheduled').tripId;
  const started = await request.post(apiOrigin + `/driver/trips/${tripId}/start`, { headers, data: { ...credentials, gpsReady: true, locationPermission: true, consent: true } });
  expect(started.status()).toBe(200);
  const sessionId = (await started.json()).data.sessionId;
  const telemetry = await request.post(apiOrigin + '/driver/telemetry/location', { headers, data: { ...credentials, sessionId, busId, tripId, source: 'phone_gps', latitude: 10, longitude: 78, accuracy: 10, timestamp: Date.now() } });
  expect(telemetry.status()).toBe(200);
  await link(page, 'GPS Devices').click();
  await expect(page.getByText(/Paired device.*Tracking active/)).toBeVisible();
  await link(page, 'Drivers').click();
  await driverRow.getByRole('button', { name: 'Manage access' }).click();
  await form.getByRole('button', { name: 'Revoke paired device' }).click();
  await form.getByRole('button', { name: 'Confirm revocation' }).click();
  await expect(form.getByText('Device: Not paired', { exact: true })).toBeVisible();
  await expect(form.getByText('Connectivity: Tracking interrupted')).toBeVisible();
  await form.getByRole('button', { name: 'Generate pairing code' }).click();
  await expect(form.getByRole('img', { name: 'Device pairing QR code' })).toBeVisible();
  const replacementCode = await form.getByLabel('Temporary manual code').inputValue();
  const replacement = await request.post(apiOrigin + '/driver/pair', { headers, data: { code: replacementCode, installationId } });
  expect(replacement.status()).toBe(200);
  await form.getByRole('button', { name: 'Refresh status' }).click();
  await expect(form.getByText('Device: Paired', { exact: true })).toBeVisible();
  await form.getByRole('button', { name: 'Suspend account' }).click();
  await form.getByRole('button', { name: 'Confirm suspension' }).click();
  await expect(form.getByText('Account: suspended')).toBeVisible();
  await expect(form.getByLabel('Temporary manual code')).toHaveCount(0);
  await form.getByRole('button', { name: 'Close dialog' }).click();
  await link(page, 'Trips').click();
  await page.getByLabel('Search trips').fill('E2E-MOBILE-BUS');
  await button(page, 'Active').click();
  await expect(trip.getByTitle('Emergency End Trip')).toBeVisible();
  page.once('dialog', dialog => dialog.accept());
  await trip.getByTitle('Emergency End Trip').click();
  await button(page, 'Completed').click();
  await expect(trip).toContainText('Completed');
});

test('driver portal ESP32 registration source and fixed arrival policy', async ({ page }) => {
  test.setTimeout(90_000);
  await dashboard(page);
  await link(page, 'GPS Devices').click();
  await button(page, 'Register Device').click();
  const form = page.getByRole('dialog');
  await form.getByLabel('Device ID').fill('e2e-esp32-source');
  await form.getByLabel('Display name').fill('Synthetic Source ESP32');
  await form.getByRole('button', { name: 'Register', exact: true }).click();
  await expect(provisionedToken(page)).toBeVisible();
  await button(page, 'Done').click();
  await link(page, 'Buses').click();
  await button(page, 'Add Bus').click();
  await form.getByPlaceholder('e.g. BUS-01').fill('E2E-HARDWARE-BUS');
  await form.getByPlaceholder('e.g. KA01AB1234').fill('TN01ESP1234');
  await form.getByLabel('Tracking source').selectOption('esp32');
  await form.getByLabel('Registered ESP32 device').selectOption({ label: 'Synthetic Source ESP32' });
  await form.getByRole('button', { name: 'Create Bus' }).click();
  await expect(row(page, 'E2E-HARDWARE-BUS')).toContainText('ESP32 hardware tracker');
  await link(page, 'GPS Devices').click();
  await expect(page.getByText('E2E-HARDWARE-BUS', { exact: true })).toBeVisible();
  await link(page, 'Settings').click();
  await expect(page.getByText(/Approved arrival reminder policy: one reminder at 5 minutes/)).toBeVisible();
  await expect(page.getByText(/Automatic arrival notifications are not operational yet/)).toBeVisible();
  await expect(page.getByLabel('Global arrival alert timing (minutes)')).toHaveCount(0);
});

test('admin live map receives pushed fleet changes and stops continuous REST polling', async ({ page, request }) => {
  test.setTimeout(90_000);
  await dashboard(page);
  const adminToken = await studentToken(request, adminEmail);
  const headers = { Authorization: `Bearer ${adminToken}` };
  const registry = await request.post(apiOrigin + '/admin/gps-devices', { headers, data: { deviceId: 'viewer-esp32-e2e', displayName: 'Synthetic Viewer ESP32', deviceType: 'esp32', assignedBusId: 'bus-e2e', firmwareVersion: 'test', reportingIntervalSeconds: 5, enabled: true } });
  expect(registry.status()).toBe(201);
  const deviceToken = (await registry.json()).data.provisioningToken;
  const created = await request.post(apiOrigin + '/admin/trips', { headers, data: { busId: 'bus-e2e', driverId: 'driver-e2e', routeId: 'route-e2e', scheduledStart: new Date().toISOString() } });
  expect(created.status()).toBe(201);
  const tripId = (await created.json()).data.tripId;
  expect((await request.patch(apiOrigin + `/admin/trips/${tripId}/start`, { headers })).status()).toBe(200);
  async function sample(speed: number) {
    const response = await request.post(apiOrigin + '/telemetry/location', { headers: { 'x-device-id': 'viewer-esp32-e2e', 'x-device-token': deviceToken }, data: { busId: 'bus-e2e', source: 'esp32', latitude: 10, longitude: 78, speed, timestamp: Date.now() } });
    expect(response.status()).toBe(200);
  }
  await sample(23);
  let snapshots = 0, pushedFrames = 0;
  page.on('request', req => { if (req.url().endsWith('/transit/locations')) snapshots++; });
  page.on('websocket', socket => { if (socket.url().startsWith('ws://127.0.0.1:4010/')) socket.on('framereceived', frame => { if (typeof frame.payload === 'string' && frame.payload.includes('fleet:locations')) pushedFrames++; }); });
  await link(page, 'Live Map').click();
  await expect(page.getByText('E2E-TRIP-BUS', { exact: true })).toBeVisible();
  await expect.poll(() => pushedFrames).toBeGreaterThan(0);
  await sample(37);
  await expect.poll(() => pushedFrames).toBeGreaterThan(1);
  await expect(page.getByText(/37.*km\/h/)).toBeVisible();
  const initialRequests = snapshots;
  await expect.poll(() => pushedFrames, { timeout: 16000 }).toBeGreaterThan(3);
  expect(snapshots).toBe(initialRequests);
  expect(initialRequests).toBeLessThanOrEqual(1);
  expect((await request.patch(apiOrigin + `/admin/trips/${tripId}/end`, { headers })).status()).toBe(200);
  await expect(page.getByText('No active fleet broadcasts')).toBeVisible();
});

test('admin live map uses bounded REST fallback while sockets are unavailable', async ({ page }) => {
  await page.clock.install({ time: new Date() });
  await dashboard(page);
  await page.routeWebSocket('ws://127.0.0.1:4010/socket.io/**', socket => socket.close());
  let snapshots = 0;
  page.on('request', req => { if (req.url().endsWith('/transit/locations')) snapshots++; });
  const initial = page.waitForResponse(response => response.url().endsWith('/transit/locations') && response.status() === 200);
  await link(page, 'Live Map').click();
  await initial;
  await expect(page.getByText('No active fleet broadcasts')).toBeVisible();
  await expect.poll(() => snapshots).toBe(1);
  await page.clock.fastForward(15_000);
  expect(snapshots).toBe(1);
  await page.clock.fastForward(16_000);
  await expect.poll(() => snapshots).toBe(2);
  await page.clock.fastForward(15_000);
  expect(snapshots).toBe(2);
});
