# Argus website (`website` branch)

Static product page for [Argus](https://github.com/griffin31-public/argus), the self-hosted Microsoft 365 reporting app.
This orphan branch contains only the site, no application code.

- Plain HTML, CSS and a small JS file. No build step, no framework, no third-party requests.
- Deployed to Azure Static Web Apps at https://argus.griffin31.com by `.github/workflows/website-deploy.yml`: a push to `website` goes live, and each pull request gets a preview address. Security headers, caching and extensionless URLs live in `staticwebapp.config.json`.
- Screenshots in `assets/` come from a local run of argus 085ea2b (`dev`, the v0.6.0 release state) with seed data and a throwaway local admin (no tenant data). Page claims track the v0.6.0 release. Rebuild the changelog page with `python3 tools/build-changelog.py <argus>/CHANGELOG.md` (needs python-markdown).
- `disclaimer.html` is the legal disclaimer. The app's Settings → AI notice links to `/disclaimer#ai`, so keep that anchor.
- Fonts: Inter (SIL OFL 1.1, see `fonts/OFL-LICENSE.txt`), self-hosted.

## Preview locally

```bash
python3 -m http.server -b 127.0.0.1 -d . 8090
# open http://127.0.0.1:8090
```

## Regenerate the Open Graph image

`tools/og.html` is the source for `og.png` (1200x630). Render it with any headless Chromium at 1200x630, for example with Playwright (`tools/og.mjs <abs path to tools/>`).

## Editing rules

Every claim on the page must be traceable to the Argus repository (README, INSTALL, docs, source). No invented metrics, customers or testimonials.

## Website changes and branch protection

Open website changes from a short-lived branch into `website`, not into the application's `dev` branch. Run `python3 tools/check-site.py` to check the shipped pages for duplicate IDs, broken local links and anchors, and missing assets. It runs offline and does not check third-party URLs. Review the pull request's preview address for visual changes.

After a PR targeting `website` reports **Website checks** successfully, a repository admin can import `tools/protect-website.json` from **Settings → Rulesets → New ruleset → Import a ruleset**. Review the target (`website` only), the required check, and the repository-admin bypass (**For pull requests only**) before creating it. A file in Git does not activate the ruleset. If configuring it before the first successful CI run, require a PR and block deletion and force pushes first, then add **Website checks** separately once GitHub lists it as available.
