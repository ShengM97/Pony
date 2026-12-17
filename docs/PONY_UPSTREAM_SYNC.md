# Pony Upstream Sync Guide (Tracking Paseo)

Pony is maintained as a clean fork of [Paseo](https://github.com/getpaseo/paseo) (`upstream` remote: `https://github.com/getpaseo/paseo.git`).

To keep merges from future Paseo releases nearly conflict-free:

- **All Pony business logic** (4-tier shared memory, Orca guardrails, Memory Tidy-up, Bot Homes, Work Items, Scheduler, Cross-Agent Tools, and Client UI) lives inside **`plugins/pony/`**.
- **Internal workspace package names** (`@getpaseo/*`) remain unchanged.
- **Host code changes** are limited to branding assets + 4 minimal host hook lines.

## Exact Host Touchpoints Outside `plugins/pony/`

### 1. Minimal Host Plugin Hooks (4 files)

- `packages/plugin/src/server/contracts.ts`: exposed `readonly paseo: PaseoApi` on `PluginServerContext` so Pony's background scheduler can reuse Paseo's daemon API handle.
- `packages/server/src/server/plugins/plugin-process.ts`: passed `paseo` into `contribute({ ..., paseo })`.
- `packages/server/src/server/plugins/builtin/index.ts`: registered `"pony"` in `builtinPlugins`.
- `packages/app/src/plugins/registry.ts` & `packages/app/src/plugins/catalog-sync-model.ts`: auto-approved the built-in `"pony"` plugin client bundle so Web/Desktop/Mobile load Pony UI seamlessly without blocking on a third-party consent prompt.

### 2. Branding & Icons

- `scripts/apply-pony-icons.mjs` + `assets/brand/pony-icon-source.png`: reusable icon pipeline (run `node scripts/apply-pony-icons.mjs <path-to-image>` whenever you want to swap in a new Pony logo).
- `assets/brand/marks/*`, `assets/brand/lockups/*`, `packages/app/public/favicon*.png`, `packages/app/public/pwa-icon-*.png`, `packages/app/assets/images/*`, `packages/desktop/assets/*`.
- `packages/app/src/components/icons/paseo-logo.tsx`, `packages/app/src/screens/startup-splash-screen.tsx`.
- `packages/app/app.config.js`, `packages/app/public/manifest.json`, `packages/app/public/index.html`, `packages/desktop/electron-builder.yml`.
- `packages/app/src/i18n/resources/en.ts`, `packages/app/src/i18n/resources/zh-CN.ts` (visible brand strings -> `Pony`).

### 3. Container Runtime Environment

- `docker/base/Dockerfile`: added `PONY_DATA_DIR=/home/paseo/.pony` and pre-created `/home/paseo/.pony`.
- `deploy/pony/docker-compose.yml`: standalone Docker / Podman Compose deployment template.

## Syncing Future Paseo Releases

```bash
git fetch upstream
git checkout -b sync/paseo-vX.Y.Z
git merge upstream/main
```

If merge conflicts occur:

1. Accept upstream changes everywhere in `packages/server`, `packages/app`, `packages/client`, `packages/protocol`, and `packages/plugin`.
2. Re-verify the 4 minimal host hook lines listed above.
3. Re-apply Pony icons if upstream changed icon files: `node scripts/apply-pony-icons.mjs assets/brand/pony-icon-source.png`.
4. Verify before merging to `main`:
   ```bash
   npm run build:server-deps
   npm run typecheck --workspace=@getpaseo/builtin-plugins
   npm run test --workspace=@getpaseo/builtin-plugins -- pony
   npm run test --workspace=@getpaseo/server -- src/server/plugins/builtin/index.test.ts
   npm run build:server && npm run build:daemon-web-ui
   ```
