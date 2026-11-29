import { expect, test } from "@playwright/test";

test("integration cards separate configuration from health and open dedicated pages", async ({ page }) => {
  const response = (data: unknown) => ({ json: { success: true, data } });
  await page.route("**/api/vault", (route) => route.fulfill(response({
    masterKeyPresent: true, configured: true, authMode: "secret", entries: [],
    apps: {
      "microsoft365-automation": { configured: false, authMode: "none" },
      "microsoft365-agents": { configured: true, authMode: "certificate" },
    },
  })));
  await page.route("**/api/integrations", (route) => route.fulfill(response([
    { provider: "microsoft365", status: "error", errorMessage: "Saved credentials have expired." },
    { provider: "microsoft365-automation", status: "disconnected" },
    { provider: "microsoft365-agents", status: "disconnected" },
  ])));

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/settings/integrations");
  await expect(page.getByTestId("reporting-integration-overview")).toContainText("Needs attention");
  await expect(page.getByTestId("automation-integration-overview")).toContainText("Not set up");
  await expect(page.getByTestId("ai-agents-integration-overview")).toContainText("Not verified");
  await expect(page.getByText("Saved credentials have expired.")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Manage Microsoft 365 AI Agents" })).toHaveAttribute("href", "/settings/integrations/ai-agents");
  await expect(page.getByTestId("one-click-deploy")).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  await page.getByRole("link", { name: "Manage Microsoft 365 Reporting" }).click();
  await expect(page).toHaveURL(/\/settings\/integrations\/reporting$/);
  await expect(page.getByText("Saved credentials have expired.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Test Connection" })).toBeVisible();
  await expect(page.getByTestId("deploy-azure-btn")).toHaveCount(0);
  await expect(page.getByTestId("sender-mailbox-panel")).toBeHidden();
  await page.getByText("Advanced settings", { exact: true }).click();
  await expect(page.getByTestId("sender-mailbox-panel")).toBeVisible();
  await page.getByRole("link", { name: "All integrations" }).click();
  await page.getByRole("link", { name: "Set up Microsoft 365 Automation" }).click();
  await expect(page).toHaveURL(/\/settings\/integrations\/automation$/);
  await expect(page.getByTestId("deploy-automation-azure-btn")).toBeVisible();
  await expect(page.getByTestId("automation-scope-active")).toBeChecked();
});

test("old settings links still route to the right integration", async ({ page }) => {
  await page.goto("/settings/integrations#integrations-section-agents");
  await expect(page.getByRole("heading", { name: "Microsoft 365 AI Agents" })).toBeVisible();
  await expect(page).toHaveURL(/\/settings\/integrations\/ai-agents$/);

  await page.goto("/settings/integrations?authorized=err&reason=Consent+declined");
  await expect(page).toHaveURL(/\/settings\/integrations\/reporting/);
  await expect(page.getByTestId("consent-banner")).toContainText("Consent declined");

  await page.goto("/settings/integrations?admin_consent=True&state=microsoft365-automation");
  await expect(page).toHaveURL(/\/settings\/integrations\/automation/);
  await expect(page.getByTestId("dedicated-consent-result")).toContainText("Test the connection");
});
