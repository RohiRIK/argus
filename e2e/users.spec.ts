import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test, expect } from "@playwright/test";

/** Newest account email sent to `to` (the test server writes them to ARGUS_MAIL_OUTBOX). */
function lastMailTo(to: string): { subject: string; html: string } {
  const dir = process.env.ARGUS_MAIL_OUTBOX ?? "";
  const mails = readdirSync(dir)
    .sort()
    .map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")) as { to: string[]; subject: string; html: string })
    .filter((m) => m.to.includes(to));
  if (mails.length === 0) throw new Error(`no email to ${to}`);
  return mails[mails.length - 1]!;
}

const otpFrom = (html: string) => /One-time password<\/td><td[^>]*><strong>([^<]+)<\/strong>/.exec(html)?.[1] ?? "";

// Runs after auth.spec (workers: 1, alphabetical), so the first-run admin already exists.
test.describe("Users & roles", () => {
  test("admin adds a Viewer; the Viewer signs in read-only and writes get 403", async ({ page, browser, baseURL }) => {
    await page.goto("/users");
    await expect(page.getByTestId("users-admin")).toBeVisible();

    await page.getByTestId("user-add-toggle").click();
    await page.getByTestId("user-add-seg-local").click();
    await page.getByLabel("Email").fill("e2e-viewer@example.com");
    await page.locator("#new-role").selectOption("viewer");
    await page.getByTestId("user-add-submit").click();
    // The one-time password is emailed, never shown on the page.
    await expect(page.getByTestId("users-notice")).toContainText("emailed them a one-time password");
    await expect(page.getByTestId("users-notice")).not.toContainText(/[A-Za-z0-9]{14}/);
    await expect(page.getByTestId("user-row-e2e-viewer@example.com")).toContainText("Viewer");
    const otp = otpFrom(lastMailTo("e2e-viewer@example.com").html);
    expect(otp).toHaveLength(14);

    // A clean browser context: no suite-wide bearer key, so this is a real sign-in.
    const ctx = await browser.newContext({ baseURL, extraHTTPHeaders: {} });
    const viewer = await ctx.newPage();
    await viewer.goto("/login");
    await viewer.getByLabel("Username").fill("e2e-viewer@example.com");
    await viewer.getByLabel("Password", { exact: true }).fill(otp);
    await viewer.getByRole("button", { name: "Sign in" }).click();
    // One-time password → must choose their own before anything else.
    await expect(viewer).toHaveURL(/\/change-password\?next=%2Fdashboard$/);
    expect((await viewer.request.get("/api/jobs")).status()).toBe(403);
    await viewer.getByLabel("One-time password").fill(otp);
    await viewer.getByLabel("New password", { exact: true }).fill("viewer own password");
    await viewer.getByLabel("Confirm new password").fill("viewer own password");
    await viewer.getByRole("button", { name: "Set password and continue" }).click();
    await expect(viewer).toHaveURL(/\/dashboard$/);
    await expect(viewer.getByTestId("view-only-badge")).toBeVisible();
    await expect(viewer.locator("[data-testid=account-role-label]:visible")).toHaveText("Viewer");
    await expect(viewer.locator("aside").first().getByTestId("nav-users")).toHaveCount(0);

    expect((await viewer.request.get("/api/jobs")).status()).toBe(200);
    const write = await viewer.request.post("/api/jobs", { data: {} });
    expect(write.status()).toBe(403);
    expect((await write.json()).error.message).toContain("Viewer");
    expect((await viewer.request.get("/api/users")).status()).toBe(403);

    await viewer.goto("/users");
    await expect(viewer.getByTestId("users-not-admin")).toBeVisible();

    // Admin disables the viewer → their next request is signed out.
    await page.getByTestId("user-open-e2e-viewer@example.com").click();
    await expect(page.getByTestId("user-role-e2e-viewer@example.com")).toHaveValue("viewer");
    await page.getByTestId("user-toggle-e2e-viewer@example.com").click();
    await expect(page.getByTestId("users-notice")).toContainText("disabled");
    expect((await viewer.request.get("/api/jobs")).status()).toBe(401);
    await ctx.close();
  });

  test("an admin allows self-service reset; the user resets a forgotten password by emailed code", async ({
    page,
    browser,
    baseURL,
  }) => {
    const email = "e2e-reset@example.com";
    expect((await page.request.post("/api/users", { data: { source: "local", email, role: "viewer" } })).ok()).toBe(true);
    await page.goto("/users");
    await page.getByTestId(`user-open-${email}`).click();
    await expect(page.getByTestId("user-panel")).toBeVisible();
    const toggle = page.getByTestId(`user-self-reset-${email}`);
    await expect(toggle).not.toBeChecked();
    await toggle.click();
    await expect(page.getByTestId("users-notice")).toContainText("turned on");
    await expect(toggle).toBeChecked();

    // A recovery email is shown on the page and receives the code instead of the main one.
    const recovery = "e2e-recovery@example.net";
    await page.getByLabel("Recovery email").fill(recovery);
    await page.getByTestId("user-email-save").click();
    await expect(page.getByTestId("users-notice")).toContainText("saved");
    // Esc closes the panel; the table shows the new address in its Email column.
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("user-panel")).toHaveCount(0);
    await expect(page.getByTestId(`user-recovery-${email}`)).toContainText(recovery);

    const ctx = await browser.newContext({ baseURL, extraHTTPHeaders: {} });
    const user = await ctx.newPage();
    await user.goto("/login");
    await user.getByTestId("forgot-password-link").click();
    await user.getByLabel("Username").fill(email);
    await user.getByRole("button", { name: "Email me a code" }).click();
    // No password fields until the code is accepted.
    await expect(user.getByLabel("Code from the email")).toBeVisible();
    await expect(user.getByLabel("New password", { exact: true })).toHaveCount(0);
    const codeFrom = () => /<strong>(\d{8})<\/strong>/.exec(lastMailTo(recovery).html)?.[1] ?? "";
    await expect.poll(codeFrom).toMatch(/^\d{8}$/);
    const code = codeFrom();
    await user.getByLabel("Code from the email").fill(code === "00000000" ? "00000001" : "00000000");
    await user.getByRole("button", { name: "Check code" }).click();
    await expect(user.getByTestId("forgot-form").getByRole("alert")).toContainText("not right");
    await user.getByLabel("Code from the email").fill(code);
    await user.getByRole("button", { name: "Check code" }).click();
    await user.getByLabel("New password", { exact: true }).fill("a freshly reset password");
    await user.getByLabel("Confirm new password").fill("a freshly reset password");
    await user.getByRole("button", { name: "Set new password" }).click();
    await expect(user.getByText("Your password was changed.")).toBeVisible();
    await user.getByLabel("Password", { exact: true }).fill("a freshly reset password");
    await user.getByRole("button", { name: "Sign in" }).click();
    // The one-time password flag is cleared: straight to the dashboard.
    await expect(user).toHaveURL(/\/dashboard$/);
    await expect.poll(() => lastMailTo(email).subject).toContain("password was changed");
    await ctx.close();
  });

  test("Add user offers Entra ID (invite) first, with password as the fallback", async ({ page }) => {
    await page.goto("/users");
    await page.getByTestId("user-add-toggle").click();
    await expect(page.getByTestId("user-add-seg-entra")).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("entra-person-search")).toBeVisible();
    await expect(page.getByTestId("user-add-send-email")).toBeChecked();
    // Nobody picked yet → the Invite button stays disabled.
    await expect(page.getByTestId("user-add-submit")).toHaveText("Invite");
    await expect(page.getByTestId("user-add-submit")).toBeDisabled();
    // No group-mapping card any more: one table only.
    await expect(page.getByTestId("entra-sign-in-card")).toHaveCount(0);
    await expect(page.getByTestId("users-table")).toHaveCount(1);
    // The sign-in page offers Microsoft only once someone is invited from Entra ID.
    expect((await (await page.request.get("/api/auth/providers")).json()).data.microsoft).toBe(false);
  });
});

test("old Settings URLs redirect to the new Users and My account pages", async ({ page }) => {
  await page.goto("/settings/users");
  await expect(page).toHaveURL(/\/users$/);
  await page.goto("/settings/account");
  await expect(page).toHaveURL(/\/account$/);
});
