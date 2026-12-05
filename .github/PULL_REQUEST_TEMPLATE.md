## Target Branch
- [ ] Feature / bugfix targeting **`dev`**
- [ ] Promotion from **`dev` → `main`**

## Summary
<!-- Concise description of changes and affected subsystems -->

## Verification
- [ ] `bun run typecheck`
- [ ] `bun run lint`
- [ ] `bun test tests/`
- [ ] `bun run build`
- [ ] `bun run e2e:app`

## Community report (only if you added one)
- [ ] Two files: `community-reports/<id>.yaml` and `community-reports/<id>.md`
- [ ] `bun run report:test <id>` passes (paste the output or a screenshot of `.report-test/<id>.html`)
- [ ] `bun run plugin:validate`
- [ ] The fixture uses made-up data only
