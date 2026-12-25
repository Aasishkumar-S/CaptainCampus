import { expect, test, type Locator } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { adminEmail, apiOrigin, authOrigin, password } from './fixtures';

async function fullyVisible(locator: Locator) {
  return locator.evaluate(element => {
    const rect = element.getBoundingClientRect();
    const scroll = element.closest('.overflow-y-auto')?.getBoundingClientRect();
    const top = Math.max(0, scroll?.top ?? 0);
    const bottom = Math.min(window.innerHeight, scroll?.bottom ?? window.innerHeight);
    return rect.width > 0 && rect.height > 0 && rect.top >= top - 1 && rect.bottom <= bottom + 1 &&
      rect.left >= 0 && rect.right <= window.innerWidth;
  });
}

test('driver pairing QR reveals the complete image and responsive controls at normal zoom', async ({ page, request, context }) => {
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    return url.hostname === '127.0.0.1' && ['5178', '4010', '9099', '8080', '9000'].includes(url.port)
      ? route.continue() : route.abort('blockedbyclient');
  });
  const session = await request.post(`${authOrigin}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo`, {
    data: { email: adminEmail, password, returnSecureToken: true },
  });
  expect(session.ok()).toBeTruthy();
  const headers = { Authorization: `Bearer ${(await session.json()).idToken}` };
  const suffix = randomUUID().slice(0, 8);
  const name = `Synthetic QR Layout ${suffix}`;
  const created = await request.post(`${apiOrigin}/admin/drivers`, { headers, data: {
    name, phone: '0000000145', licenceNumber: `LAYOUT-${suffix}`, licenceExpiry: '2035-01-01', status: 'active',
  } });
  expect(created.ok()).toBeTruthy();
  const driverId = (await created.json()).data.driverId;
  expect((await request.post(`${apiOrigin}/admin/drivers/${driverId}/account`, { headers, data: {
    email: `qr-layout-${suffix}@example.test`, password,
  } })).ok()).toBeTruthy();
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto('/drivers');
  await page.getByLabel('Administrator Email').fill(adminEmail);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign In to Dashboard' }).click();
  const row = page.getByRole('row').filter({ hasText: name });
  for (const size of [{ width: 1280, height: 720 }, { width: 360, height: 640 }]) {
    await page.setViewportSize(size);
    await row.getByRole('button', { name: 'Manage access' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: 'Generate pairing code' }).click();
    const qr = dialog.getByRole('img', { name: 'Device pairing QR code' });
    await expect(qr).toBeVisible();
    await expect.poll(() => fullyVisible(qr)).toBe(true);
    const manual = dialog.getByLabel('Temporary manual code');
    if (size.width >= 640) await expect.poll(() => fullyVisible(manual)).toBe(true);
    await manual.scrollIntoViewIfNeeded();
    await expect.poll(() => fullyVisible(manual)).toBe(true);
    const revoke = dialog.getByRole('button', { name: 'Revoke pairing code' });
    await revoke.scrollIntoViewIfNeeded();
    await expect.poll(() => fullyVisible(revoke)).toBe(true);
    await dialog.getByRole('button', { name: 'Close dialog' }).click();
  }
  await request.post(`${apiOrigin}/admin/drivers/${driverId}/revoke`, { headers });
});
