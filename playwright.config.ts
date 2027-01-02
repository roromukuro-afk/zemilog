import { defineConfig } from '@playwright/test'
export default defineConfig({
  testDir: 'tests/e2e', timeout: 60_000, workers: 3, fullyParallel: true, reporter: 'list',
  use: { baseURL: 'http://localhost:5190', viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, locale: 'ja-JP', timezoneId: 'Asia/Tokyo', trace: 'off', /* 同期の案内は閉じた状態から始める */ storageState: { cookies: [], origins: [{ origin: 'http://localhost:5190', localStorage: [{ name: 'zemi-sync-later', value: '1' }] }] }, actionTimeout: 8000, launchOptions: { env: { ...process.env, LC_ALL: 'C.UTF-8' } as Record<string, string> } },
  globalSetup: './tests/e2e/fixture.ts',
  webServer: { command: 'node tests/e2e/server.mjs', url: 'http://localhost:5190', reuseExistingServer: true },
})
