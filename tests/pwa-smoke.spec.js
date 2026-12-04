const { test, expect } = require("@playwright/test");

test("PWA smoke suite passes", async ({ page }, testInfo) => {
  await page.goto("/tests/pwa-smoke.html");

  const summary = page.locator("#summary");
  await expect(summary).not.toContainText("Starting app", { timeout: 30_000 });

  const summaryText = await summary.innerText();
  expect(summaryText).toContain("passed");
  expect(summaryText).toContain("0 failed");

  const failures = await page.locator("#results .fail").count();
  expect(failures, `Smoke suite failed:\n${await page.locator("#results").innerText()}`).toBe(0);

  await page.goto("/index.html");
  const calendarLegend = page.getByLabel("Calendar legend");
  await expect(calendarLegend).toBeVisible();
  await expect(calendarLegend.locator(".legend-item")).toHaveCount(4);
  await expect(page.locator("#cloudSyncPill")).toBeVisible();
  await expect(page.locator("#toolsMenu").getByRole("button", { name: /Cloud Sync/ })).toHaveCount(0);

  if (testInfo.project.name === "mobile") {
    await expect(page.getByRole("heading", { name: "Conductor Schedule" })).toBeVisible();

    const layout = await page.evaluate(() => ({
      clientWidth: document.documentElement.clientWidth,
      scrollWidth: document.documentElement.scrollWidth
    }));
    expect(layout.scrollWidth).toBeLessThanOrEqual(layout.clientWidth + 1);

    const addButton = page.getByRole("button", { name: "+ Add Conductor" });
    await expect(addButton).toBeVisible();
  }
});
