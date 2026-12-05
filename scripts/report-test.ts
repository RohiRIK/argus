/**
 * Try a community report without a tenant:
 *
 *   bun run report:test <id>            # community-reports/<id>.yaml
 *   bun run report:test path/to/x.yaml  # a report file anywhere
 *
 * Validates the YAML and its .md, replays the report's `fixture` (fake Graph
 * response) through the same fetch → summarize → email render the executor
 * uses, prints the result, and writes the email to .report-test/<id>.html.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { COMMUNITY_REPORTS_DIR, buildGraphRequest, loadCommunityReports, materializeFixture } from "@/plugins/community";
import { createFixtureTransport } from "@/services/reports/plugin-contract";
import { listReports } from "@/services/reports/registry";
import { renderReport, renderSubject, renderText, type RenderInput } from "@/services/report-engine/default-template";

const arg = process.argv[2];
if (!arg) {
  console.error("usage: bun run report:test <report-id | path/to/report.yaml>");
  process.exit(1);
}

const isPath = /\.ya?ml$/i.test(arg);
const dir = isPath ? dirname(resolve(arg)) : COMMUNITY_REPORTS_DIR;
const id = isPath ? basename(arg).replace(/\.ya?ml$/i, "") : arg;

// The Reporting app's read list = scopes the built-in reports already use.
const readList = new Set(
  listReports()
    .filter((r) => (r.source ?? "builtin") === "builtin")
    .flatMap((r) => r.requiredPermissions),
);
const { entries, quarantined } = loadCommunityReports(readList, dir);

const bad = quarantined.find((q) => q.id === id || q.file?.endsWith(`/${id}.yaml`) || q.file?.endsWith(`/${id}.yml`));
if (bad) {
  console.error(`✗ ${id} is not valid yet:`);
  for (const e of bad.errors) console.error(`  - ${e}`);
  process.exit(1);
}
const entry = entries.find((e) => e.spec.id === id);
if (!entry) {
  console.error(`✗ no report "${id}" in ${dir}`);
  process.exit(1);
}

const now = new Date();
const rows = materializeFixture(entry.spec, now);
const fetched = await entry.plugin.fetch(createFixtureTransport({ params: {}, rows }), {});
const summary = entry.plugin.summarize(fetched);

const input: RenderInput = {
  reportName: entry.plugin.name,
  organizationName: "Contoso (fixture)",
  category: entry.plugin.category,
  executionId: `report-test-${id}`,
  count: summary.count,
  executiveSummary: `${summary.count} of ${rows.length} item(s) in the fake Graph response match this report.`,
  trendPercent: 0,
  trendDirection: "flat",
  isAnomaly: false,
  baselineMean: 0,
  variables: summary.variables,
  rows: summary.rows,
  isFirstRun: true,
};

const outDir = join(process.cwd(), ".report-test");
mkdirSync(outDir, { recursive: true });
const outFile = join(outDir, `${id}.html`);
writeFileSync(outFile, renderReport(input), "utf8");

const rule = entry.plugin.recommendedRule;
console.log(`✓ ${entry.spec.id} v${entry.spec.version} — ${entry.spec.title} (by ${entry.spec.author})`);
console.log(`  product: ${entry.spec.product} · severity: ${entry.spec.severity} · licence: ${entry.spec.license}`);
console.log(`  permissions: ${entry.spec.permissions.join(", ")} (all in the Reporting app's read list)`);
console.log(`  Graph call: GET ${buildGraphRequest(entry.spec, now)}`);
console.log(`  default rule: ${rule?.mode}${rule?.threshold !== undefined ? ` > ${rule.threshold}` : ""} · schedule: ${entry.spec.schedule}`);
console.log(`  fake response: ${rows.length} row(s) → ${summary.count} finding(s)`);
console.log("");
console.log(`Subject: ${renderSubject(input)}`);
console.log("");
console.log(renderText(input));
console.log("");
console.log(`Email preview written to ${outFile}`);
