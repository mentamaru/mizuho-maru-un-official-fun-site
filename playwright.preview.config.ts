import { defineConfig } from '@playwright/test';
import config from './playwright.config';

const port = Number(process.env.PLAYWRIGHT_PORT ?? 44321);

export default defineConfig({
  ...config,
  testMatch: 'calendar.spec.ts',
  webServer: {
    command: `npm run build -- --config tests/fixtures/astro.config.mjs --outDir .calendar-preview && npm run preview -- --outDir .calendar-preview --host 127.0.0.1 --port ${port} --ignore-lock`,
    // Keep preview in the foreground for Playwright, including agent sessions.
    env: { ASTRO_PREVIEW_BACKGROUND: '1' },
    port,
    reuseExistingServer: false,
    timeout: 120_000
  }
});
