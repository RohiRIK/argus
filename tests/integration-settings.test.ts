import { describe, expect, test } from "bun:test";
import { adminConsentUrl } from "@/services/graph/permissions-grant";
import { dedicatedConsentMessage, dedicatedConsentPath, integrationStatus } from "@/lib/integration-settings";

describe("integration cards", () => {
  test("configuration determines the action independently of registry health", () => {
    expect(integrationStatus(false, "error")).toMatchObject({ label: "Not set up", action: "Set up" });
    expect(integrationStatus(true, "disconnected")).toMatchObject({ label: "Not verified", action: "Manage" });
    expect(integrationStatus(true, "error")).toMatchObject({ label: "Needs attention", action: "Manage" });
    expect(integrationStatus(true, "connected")).toMatchObject({ label: "Connected", action: "Manage" });
  });
});

describe("integration settings consent navigation", () => {
  test("keeps the registered URI and only allows known app page targets", () => {
    const registeredUri = "https://argus.local/settings/integrations";
    const result = new URL(adminConsentUrl("tenant", "client", registeredUri, "microsoft365-agents"));
    expect(result.searchParams.get("redirect_uri")).toBe(registeredUri);
    expect(dedicatedConsentPath(result.searchParams.get("state") ?? undefined)).toBe("/settings/integrations/ai-agents");
    expect(dedicatedConsentPath("https://elsewhere.example")).toBeNull();
  });

  test("a successful consent callback isn't a verified connection", () => {
    expect(dedicatedConsentMessage({ admin_consent: "True" })).toEqual({
      ok: true,
      text: "Microsoft returned consent. Test the connection to verify its permissions.",
    });
    expect(dedicatedConsentMessage({ error: "access_denied", error_description: "Consent declined" })).toEqual({
      ok: false, text: "Consent declined",
    });
  });
});
