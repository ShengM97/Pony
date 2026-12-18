# Pony Upstream Sync Guide (Tracking Paseo)

Pony is maintained as a clean fork of [Paseo](https://github.com/getpaseo/paseo) (`upstream` remote: `https://github.com/getpaseo/paseo.git`).

To keep merges from future Paseo releases nearly conflict-free:

- **All Pony business logic** (4-tier shared memory, Orca guardrails, Memory Tidy-up, Bot Homes, Team Shared Bots, Main Assistant Consumer Mode, Work Items, Scheduler, Cross-Agent Tools, and Client UI) lives inside **`plugins/pony/`** and **`services/pony-gateway/`**.
- **Internal workspace package names** (`@getpaseo/*`) remain unchanged.
- **Host code changes** are limited to branding assets + 7 minimal host hook touchpoints (4 plugin hooks + 3 consumer-mode/reverse-proxy hooks).

## Exact Host Touchpoints Outside `plugins/pony/`

### 1. Minimal Host Plugin Hooks (4 files)

- `packages/plugin/src/server/contracts.ts`: exposed `readonly paseo: PaseoApi` on `PluginServerContext` so Pony's background scheduler can reuse Paseo's daemon API handle.
- `packages/server/src/server/plugins/plugin-process.ts`: passed `paseo` into `contribute({ ..., paseo })`.
- `packages/server/src/server/plugins/builtin/index.ts`: registered `"pony"` in `builtinPlugins`.
- `packages/app/src/plugins/registry.ts` & `packages/app/src/plugins/catalog-sync-model.ts`: auto-approved the built-in `"pony"` plugin client bundle so Web/Desktop/Mobile load Pony UI seamlessly without blocking on a third-party consent prompt.

### 1b. Minimal Consumer-Mode & Reverse-Proxy Hooks (3 files)

- `packages/server/src/server/web-ui.ts`: respects `X-Forwarded-Proto` for `useTls` behind `services/pony-gateway` and injects `window.__PONY_CONSUMER_MODE__ = true` when `PONY_CONSUMER_MODE=true`.
- `packages/app/src/onboarding/onboarding-host.tsx`: skips the developer CLI/Project onboarding wizard when `globalThis.__PONY_CONSUMER_MODE__ === true`.
- `packages/app/src/components/left-sidebar.tsx`: hides developer-only sidebar buttons (`+` New Workspace, Add Project, Hosts, Schedules, Archived, Help, Usage) when `globalThis.__PONY_CONSUMER_MODE__ === true` and Pony's `pony-consumer` sidebar view is active, while preserving plugin `<SidebarFooterRows pluginOnly>` so Pony renders native `<SidebarRow>` account/mode controls (full developer controls restore automatically in Developer View).

### 2. Branding, Copy & Icons

- `scripts/apply-pony-icons.mjs` + `assets/brand/pony-icon-source.png`: reusable icon pipeline (run `node scripts/apply-pony-icons.mjs <path-to-image>` whenever you want to swap in a new Pony logo).
- `scripts/apply-pony-branding.mjs`: reusable, idempotent UI text branding script (replaces user-visible `"Paseo"` strings across `packages/app/src/i18n/resources/*.ts` and UI copy while preserving internal keys, package names, and URLs).
- `assets/brand/marks/*`, `assets/brand/lockups/*`, `packages/app/public/favicon*.png`, `packages/app/public/pwa-icon-*.png`, `packages/app/assets/images/*`, `packages/desktop/assets/*`.
- `packages/app/src/components/icons/paseo-logo.tsx`, `packages/app/src/screens/startup-splash-screen.tsx`.
- `packages/app/app.config.js`, `packages/app/public/manifest.json`, `packages/app/public/index.html`, `packages/desktop/electron-builder.yml`.
- `packages/app/src/i18n/resources/*.ts`, `packages/app/src/screens/settings/host-page.tsx`, `packages/app/src/screens/workspace/workspace-route-state.ts` (visible brand strings -> `Pony`, regenerated cleanly via `node scripts/apply-pony-branding.mjs`).

### 3. Container Runtime Environment

- `deploy/pony/Dockerfile.prebuilt`, `deploy/pony/Dockerfile.agents`, `deploy/pony/rootfs/usr/local/bin/pony-docker-entrypoint`, `deploy/pony/docker-compose.yml`: standalone Pony container images running as non-root user `pony` (`/home/pony`, `PONY_DATA_DIR=/home/pony/.pony`, `PASEO_HOME=/home/pony/.pony/runtime`, `PONY_TEAM_DATA_DIR=/home/pony/.pony/team`), preinstalled with `claude`, `codex`, `agy`, passwordless `sudo`, and without `gh`.
- `services/pony-gateway/`: standalone zero-dependency OIDC multi-tenant gateway & per-user container orchestrator.

## Syncing Future Paseo Releases

```bash
git fetch upstream
git checkout -b sync/paseo-vX.Y.Z
git merge upstream/main
```

If merge conflicts occur:

1. Accept upstream changes everywhere in `packages/server`, `packages/app`, `packages/client`, `packages/protocol`, and `packages/plugin`.
2. Re-verify the 4 minimal host hook lines listed above.
3. Re-apply Pony UI branding and icons after accepting upstream changes:
   ```bash
   node scripts/apply-pony-branding.mjs
   node scripts/apply-pony-icons.mjs assets/brand/pony-icon-source.png
   ```
4. Verify before merging to `main`:
   ```bash
   npm run build:server-deps
   npm run typecheck --workspace=@getpaseo/builtin-plugins
   npm run test --workspace=@getpaseo/builtin-plugins -- pony
   npm run test --workspace=@getpaseo/server -- src/server/plugins/builtin/index.test.ts
   npm run build:server && npm run build:daemon-web-ui
   ```
