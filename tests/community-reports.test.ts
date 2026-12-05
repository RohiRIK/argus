import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildGraphRequest,
  communityReportSchema,
  loadCommunityReports,
  materializeFixture,
  resolveTokens,
} from "@/plugins/community";
import { createFixtureTransport } from "@/services/reports/plugin-contract";
import { getCommunityEntry, getReport } from "@/services/reports/registry";

const READ_LIST = new Set(["User.Read.All", "AuditLog.Read.All"]);
const NOW = new Date("2026-12-05T12:00:00Z");

const DOC = "# X\n\n## What it finds\n\na\n\n## Why it matters\n\nb\n\n## How to fix\n\nc\n";

function baseYaml(overrides = ""): string {
  return `id: test-report
title: Test report
summary: A report used by the unit tests only.
author: "@octocat"
product: Entra ID
category: identity
severity: low
license: Microsoft Entra ID Free
permissions: [User.Read.All]
graph:
  path: /users
  filter: "createdDateTime ge {{daysAgo:7}}"
  select: [id, displayName, createdDateTime]
where:
  - field: createdDateTime
    withinDays: 7
columns:
  - field: displayName
    label: User
  - id
rowKey: id
fixture:
  value:
    - { id: "1", displayName: New, createdDateTime: "{{daysAgo:1}}" }
    - { id: "2", displayName: Old, createdDateTime: "{{daysAgo:30}}" }
${overrides}`;
}

function dirWith(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "argus-community-"));
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body);
  return dir;
}

describe("community YAML reports", () => {
  test("a valid report loads, filters with `where`, and maps columns", async () => {
    const dir = dirWith({ "test-report.yaml": baseYaml(), "test-report.md": DOC });
    const { entries, quarantined } = loadCommunityReports(READ_LIST, dir, { now: () => NOW });
    expect(quarantined).toEqual([]);
    expect(entries).toHaveLength(1);
    const e = entries[0];
    expect(e.plugin.source).toBe("community");
    expect(e.plugin.author).toBe("@octocat");
    expect(e.plugin.recommendedRule).toEqual({ mode: "count_gt", threshold: 0 });

    const rows = materializeFixture(e.spec, NOW);
    const fetched = await e.plugin.fetch(createFixtureTransport({ params: {}, rows }), {});
    const summary = e.plugin.summarize(fetched);
    expect(summary.count).toBe(1);
    expect(summary.rows).toEqual([{ User: "New", id: "1" }]);
    expect(e.plugin.rowKey?.(summary.rows![0])).toBe("1");
  });

  test("the Graph request resolves date tokens and query options", () => {
    const spec = communityReportSchema.parse(Bun.YAML.parse(baseYaml()));
    expect(buildGraphRequest(spec, NOW)).toBe(
      "/users?$filter=createdDateTime ge 2026-11-28T12:00:00Z&$select=id,displayName,createdDateTime",
    );
    expect(resolveTokens("{{ daysAgo:1 }}", NOW)).toBe("2026-12-04T12:00:00Z");
  });

  test("a missing .md quarantines the report", () => {
    const dir = dirWith({ "test-report.yaml": baseYaml() });
    const { entries, quarantined } = loadCommunityReports(READ_LIST, dir);
    expect(entries).toHaveLength(0);
    expect(quarantined[0].errors.join(" ")).toContain("missing test-report.md");
  });

  test("a .md without the required headings quarantines the report", () => {
    const dir = dirWith({ "test-report.yaml": baseYaml(), "test-report.md": "# X\n\n## What it finds\n" });
    const { quarantined } = loadCommunityReports(READ_LIST, dir);
    expect(quarantined[0].errors.join(" ")).toContain('"## How to fix"');
  });

  test("permissions outside the Reporting app's read list are rejected", () => {
    const yaml = baseYaml().replace("permissions: [User.Read.All]", "permissions: [Sites.Read.All]");
    const { quarantined } = loadCommunityReports(READ_LIST, dirWith({ "test-report.yaml": yaml, "test-report.md": DOC }));
    expect(quarantined[0].errors.join(" ")).toContain("not in the Reporting app's read list");
  });

  test("write permissions are rejected", () => {
    const yaml = baseYaml().replace("permissions: [User.Read.All]", "permissions: [User.ReadWrite.All]");
    const { quarantined } = loadCommunityReports(
      new Set(["User.ReadWrite.All"]),
      dirWith({ "test-report.yaml": yaml, "test-report.md": DOC }),
    );
    expect(quarantined[0].errors.join(" ")).toContain("is not allowed");
  });

  test("YAML can never define an automation", () => {
    const yaml = baseYaml("automation:\n  action: disable-user\n");
    const { entries, quarantined } = loadCommunityReports(READ_LIST, dirWith({ "test-report.yaml": yaml, "test-report.md": DOC }));
    expect(entries).toHaveLength(0);
    expect(quarantined[0].errors.join(" ")).toContain("can never define an automation");
  });

  test("required fields and a fixture are enforced", () => {
    const yaml = baseYaml()
      .replace(/^severity: low\n/m, "")
      .replace(/^fixture:[\s\S]*$/m, "");
    const { quarantined } = loadCommunityReports(READ_LIST, dirWith({ "test-report.yaml": yaml, "test-report.md": DOC }));
    const msg = quarantined[0].errors.join(" ");
    expect(msg).toContain("severity");
    expect(msg).toContain("fixture");
  });

  test("query strings, external URLs and a mismatched file name are rejected", () => {
    const yaml = baseYaml().replace("path: /users", "path: /users?$top=5");
    const q1 = loadCommunityReports(READ_LIST, dirWith({ "test-report.yaml": yaml, "test-report.md": DOC })).quarantined;
    expect(q1[0].errors.join(" ")).toContain("filter/select");

    const q2 = loadCommunityReports(READ_LIST, dirWith({ "other-name.yaml": baseYaml(), "other-name.md": DOC })).quarantined;
    expect(q2[0].errors.join(" ")).toContain("file name must be test-report.yaml");
  });

  test("the Graph path must match a listed permission", () => {
    const wrongScope = baseYaml().replace("permissions: [User.Read.All]", "permissions: [AuditLog.Read.All]");
    const q1 = loadCommunityReports(READ_LIST, dirWith({ "test-report.yaml": wrongScope, "test-report.md": DOC })).quarantined;
    expect(q1[0].errors.join(" ")).toContain("needs one of these permissions: User.Read.All, Directory.Read.All");

    const unknownPath = baseYaml().replace("path: /users", "path: /sites");
    const q2 = loadCommunityReports(READ_LIST, dirWith({ "test-report.yaml": unknownPath, "test-report.md": DOC })).quarantined;
    expect(q2[0].errors.join(" ")).toContain("not in the list of supported Graph paths");

    const nested = baseYaml().replace("path: /users", "path: /auditLogs/signIns").replace("permissions: [User.Read.All]", "permissions: [AuditLog.Read.All]");
    const ok = loadCommunityReports(READ_LIST, dirWith({ "test-report.yaml": nested, "test-report.md": DOC }));
    expect(ok.quarantined).toEqual([]);
  });

  test("a URL inside a filter is rejected with a clear message", () => {
    const yaml = baseYaml().replace(
      'filter: "createdDateTime ge {{daysAgo:7}}"',
      "filter: \"mail eq 'https://x.example'\"",
    );
    const { quarantined } = loadCommunityReports(READ_LIST, dirWith({ "test-report.yaml": yaml, "test-report.md": DOC }));
    expect(quarantined[0].errors.join(" ")).toContain("filter can't contain a URL");
  });

  test("path tricks, query injection and a bad rowKey are rejected", () => {
    const load = (yaml: string) =>
      loadCommunityReports(READ_LIST, dirWith({ "test-report.yaml": yaml, "test-report.md": DOC })).quarantined[0]?.errors.join(" ") ?? "";
    expect(load(baseYaml().replace("path: /users", "path: /users/%2e%2e/security/incidents"))).toContain("no %-encoding");
    expect(load(baseYaml().replace("path: /users", "path: /users/./x"))).toContain("no . or .. segments");
    expect(
      load(baseYaml().replace('filter: "createdDateTime ge {{daysAgo:7}}"', 'filter: "true&$search=x"')),
    ).toContain("can't contain & # or ?");
    expect(load(baseYaml().replace("rowKey: id", "rowKey: mail"))).toContain("rowKey must be one of the columns");
    expect(load(baseYaml().replace("rowKey: id\n", "") + "rule:\n  when: new_items\n")).toContain("needs a rowKey");
  });

  test("the shipped community reports are in the catalog", () => {
    for (const id of ["guests-invited-last-7-days", "users-without-manager"]) {
      expect(getReport(id)?.source).toBe("community");
      expect(getCommunityEntry(id)?.docFile).toEndWith(`${id}.md`);
    }
  });
});
