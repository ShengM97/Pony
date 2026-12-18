# Pony Architecture, Decisions & Gotchas

Project memory for human contributors and AI agents collaborating on **Pony**.

## 1. Product Positioning & Core Decisions

- **Consumer-first AI Assistant on Paseo's core**: Keep Paseo's daemon, protocol, and Expo Web/Mobile/Desktop runtime intact so future `upstream/main` releases stay mergeable, while defaulting logged-in users into a non-technical **Consumer Mode** (`PONY_CONSUMER_MODE=true`) centered on a Main Assistant chat (`Claude` / `Antigravity` / `Codex` switchable with shared memory). Power users can toggle to Paseo's Developer View and return in one click.
- **No `gh` CLI; assistant installs tools on demand**: `deploy/pony/Dockerfile.agents` excludes GitHub CLI (`gh`) and grants passwordless `sudo` to the non-root `pony` user inside each isolated container so the Main Assistant can install software/tools requested in plain language.
- **Internal Account + Many-to-One OIDC Identity Linking**: `services/pony-gateway` separates internal accounts (`users`) from external identity bindings (`user_identities`). Local registration stores an `scrypt` hash; OIDC-first users have `password_hash = NULL` (never a random plaintext password). All login methods bound to a `user_id` route to the exact same isolated container and personal memory.
- **Multi-Tenant Isolation + Team Sharing**: Each logged-in user gets one isolated container (`pony-user-<slug>`) with a private `/home/pony` volume (all Pony & runtime state unified under `/home/pony/.pony/`), plus a shared team volume mounted at `/home/pony/.pony/team` (`PONY_TEAM_DATA_DIR`) for **Team Shared Memory** and the **Team Shared Bot Catalog**.

## 2. System Topology & Security Invariants

```text
Browser (HttpOnly HMAC-signed pony_session cookie)
  │  HTTP + WebSocket (/ws)
  ▼
services/pony-gateway (Node 22+, zero external deps, node:sqlite)
  ├─ /login, /register, /account (local scrypt auth + multi-OIDC PKCE S256 linking)
  ├─ Container Driver: PodmanDockerDriver (local/VM) | KubernetesContainerDriver (AKS/K8s skeleton)
  └─ Reverse Proxy: strips gateway cookie, injects per-user `Authorization: Bearer <daemonPassword>`
        │
        ▼
Isolated User Container (`pony-server:agents`, non-root user `pony`, `PONY_CONSUMER_MODE=true`)
  ├─ Private volume: `pony-user-<slug>-home`  -> `/home/pony` (`PASEO_HOME=/home/pony/.pony/runtime`)
  ├─ Shared volume:  `pony-team-<teamId>-shared` -> `/home/pony/.pony/team`
  └─ Built-in plugin `plugins/pony/` (4-tier memory, Orca guardrails, Bots, Scheduler, Consumer UI)
```

Security invariants that must remain intact:

- **Browser never sees container secrets**: `daemon_password` stays server-side in `pony-gateway` and is injected into proxied HTTP and `/ws` Upgrade headers.
- **No silent pre-account takeover**: Unlinked OIDC login whose email matches an existing local account is rejected with guidance to sign in and link explicitly at `/account` (opt-in override: `PONY_OIDC_AUTO_LINK_VERIFIED_EMAIL=true` only when `email_verified === true`).
- **Lockout guard**: `unlinkIdentity` rejects removing a user's sole external identity while `password_hash` is `NULL`.
- **Same-origin POST guard**: Gateway form endpoints reject cross-origin `Origin` headers.
- **Safe Bot sharing**: Publishing/exporting a Bot (`publishBotToTeam` / `exportBotPackage`) redacts secrets, strips privileged skill frontmatter, and imports automations in paused state.

## 3. Hard-Won Technical Gotchas

1. **`localhost` vs `127.0.0.1` WebSocket cookie domain mismatch**:
   - `packages/protocol/src/daemon-endpoints.ts` (`normalizeLoopbackToLocalhost`) rewrites `127.0.0.1:<port>` to `localhost:<port>` when opening `/ws`.
   - If the browser authenticates on `127.0.0.1`, cookies are scoped to `127.0.0.1` and omitted on `ws://localhost:<port>/ws`.
   - `services/pony-gateway/server.mjs` canonicalizes `127.0.0.1` HTML requests to `localhost` by default so HTTP and `/ws` always share the same cookie origin.
2. **`/api/health` 200 vs `/ws` 503 startup race**:
   - Paseo answers `GET /api/health` with `200` before `websocket-server.ts` finishes loading built-in plugins and enters `connectionLifecycle === "accepting"` (returning `503 Server not ready` on `/ws` in the interim).
   - `PodmanDockerDriver.waitForHealth` probes `GET /ws` with `Upgrade: websocket` and `Authorization: Bearer` until `HTTP/1.1 101` before `/provisioning` redirects to `/`.
3. **Paseo `defineRpc` method naming**:
   - `packages/plugin/src/rpc.ts` enforces `/^[a-z][a-z0-9._-]*$/`. Never use camelCase in RPC or subscription names (use lowercase `snake_case`, e.g. `pony.assistant.set_engine`).
4. **`paseo.agents.create` requires `"provider/model"`**:
   - Passing a bare provider ID like `"claude"` throws `Expected config.provider in "provider/model" format`.
   - `PonyBotManager.resolveProviderModelSpec` queries `paseo.providers.listModels(provider, { cwd })` for the default model and falls back to `${provider}/default`.
5. **`SidebarRow` context restriction**:
   - Paseo's `<SidebarRow>` and `<SidebarSeparator>` throw `SidebarRow must render inside a sidebar item` if rendered inside `addSidebarView`.
   - Use `addSidebarHeaderItem` / `addSidebarFooterItem` for native `<SidebarRow>` navigation, and reserve `addSidebarView` for the middle list using `<Icon>` / `<ProviderIcon>` and Paseo's exact 32px row geometry.
6. **Named team volume ownership**:
   - Newly created Docker/Podman named volumes mount owned by `root:root`.
   - `deploy/pony/rootfs/usr/local/bin/pony-docker-entrypoint` ensures `PONY_DATA_DIR`, `PASEO_HOME`, `PONY_TEAM_DATA_DIR`, `bots/`, and `memory/` are owned by `pony:pony` on container start.
7. **Container image builds on macOS / memory-constrained VMs**:
   - Building Expo Web UI inside a container VM can OOM. Always build on the host (`npm run build:server && npm run build:daemon-web-ui`), then build `deploy/pony/Dockerfile.prebuilt` (`--ignorefile deploy/pony/.dockerignore.prebuilt`) and `deploy/pony/Dockerfile.agents`.
   - `Dockerfile.prebuilt` runs `rm -rf /root/.npm` after `npm ci` to keep build layers compact; `Dockerfile.agents` retries the `agy` installer 3 times for transient TLS hiccups.
8. **Same-origin multi-tenant browser storage & `serverId` mismatch**:
   - Every per-user container generates its own Paseo `serverId`, yet all users share the gateway origin (e.g. `http://localhost:18080`). Stale browser `localStorage` (`@paseo:daemon-registry`, `paseo:last-workspace-route-selection`, `sidebar.view`) and `IndexedDB` (`paseo-replica-row-store`, etc.) left by a previous or recreated account cause `HostRuntimeController` to reject the new container's `serverId` while staying stuck in `connecting` (infinite sidebar skeleton + blank cached workspace).
   - `services/pony-gateway` emits `Clear-Site-Data: "storage"` on logout/login/register/OIDC-callback, resets browser storage + Paseo IndexedDBs on `/provisioning` and `/auth/reset-client`, and injects a synchronous `<head>` session-key guard (`userId:containerName`) into proxied SPA HTML so stale tabs and plain-HTTP origins also recover automatically without modifying `packages/*`.

## 4. Local Development & Verification Workflow

```bash
# 1. Targeted format, lint, typecheck & unit tests (never run full server suite locally)
npm run format:files -- plugins/pony/ services/pony-gateway/
npm run lint -- plugins/pony/ services/pony-gateway/
npm run typecheck --workspace=@getpaseo/builtin-plugins
npm run typecheck --workspace=@getpaseo/server
npm run typecheck --workspace=@getpaseo/app
npm run test --workspace=@getpaseo/builtin-plugins -- pony
(cd packages/server && npx vitest run src/server/plugins/builtin/index.test.ts)
node --test services/pony-gateway/server.test.mjs

# 2. Rebuild server + bundled web UI + container images
npm run build:server && npm run build:daemon-web-ui
podman build --format docker -f deploy/pony/Dockerfile.prebuilt --ignorefile deploy/pony/.dockerignore.prebuilt -t pony-server:local .
podman build --format docker -f deploy/pony/Dockerfile.agents -t pony-server:agents deploy/pony

# 3. Run multi-tenant gateway locally (Dev OIDC provides simulated Google & Feishu IdPs)
PONY_GATEWAY_PORT=18080 PONY_DEV_OIDC=true PONY_USER_IMAGE=localhost/pony-server:agents \
  node services/pony-gateway/server.mjs
```

Open `http://localhost:18080` to verify local registration, OIDC linking (`/account`), per-user isolated containers, Team Shared Memory, Team Shared Bots, engine switching (`Claude` / `Antigravity` / `Codex`), and Consumer ↔ Developer view round-trip switching.

## 5. Backlog & Reserved Extension Points

- **Kubernetes / AKS multi-node orchestration**: Implement `KubernetesContainerDriver` in `services/pony-gateway/orchestrator.mjs` (1 Pod + 1 RWO PVC per user + 1 shared RWX PVC per team via Azure Files / NFS, same `ensureUserContainer` contract).
- **IM / Webhook channels**: Inbound/outbound bridges (Feishu / Slack / Telegram / Email) to trigger Bots and deliver notifications.
- **Brand icon replacement**: Swap in final artwork anytime via `node scripts/apply-pony-icons.mjs <path-to-icon-image>`.
