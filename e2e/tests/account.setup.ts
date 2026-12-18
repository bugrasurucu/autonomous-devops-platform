import { test as setup } from '@playwright/test';
import { register, uniqueEmail } from './helpers';

/** One account for the whole run; tests that need their own sign-in flow make their own. */
setup('create the shared account', async ({ page }) => {
    await register(page, uniqueEmail('e2e'), 'E2E Person');
    await page.context().storageState({ path: '.auth/user.json' });
});
