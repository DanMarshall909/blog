import { test, expect } from '@playwright/test';

const RETIRED_ARTICLE = '/articles/fluent-specifications-2-0/';
const REPLACEMENT_ARTICLE = '/articles/fluent-specifications-3-0/';

test('the retired Fluent Specifications 2.0 link reaches the combined article', async ({ page }) => {
  const response = await page.goto(RETIRED_ARTICLE);
  expect(response!.status(), 'a published link must not return 404').toBe(200);
  await page.waitForURL(`**${REPLACEMENT_ARTICLE}`);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Fluent Specifications 3.0');
});
