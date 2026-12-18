# Pony Multi-Tenant Account & OIDC Gateway

Zero-dependency Node.js 22+ authentication gateway, internal account + multi-OIDC identity linking service, and per-user container orchestrator for Pony.

## Account Architecture (`users` + `user_identities`)

1. **Internal Account (`users` table)**:
   - Every user gets a canonical internal `user_id` (`usr_...`), email, display name, team ID, isolated container (`pony-user-<slug>`), and internal container Bearer secret (`daemon_password`).
   - `password_hash` (`scrypt` + per-user salt) is **optional (`NULL`)**:
     - Local registration (`/register`) stores a `scrypt` password hash.
     - First-time OIDC login creates an internal `users` row with `password_hash = NULL` (no random plaintext password) and binds the external identity. Users can optionally set a local password later at `/account`.
2. **External Identity Binding (`user_identities` table)**:
   - Many-to-one mapping `(issuer, subject) -> user_id`.
   - A single internal account can bind multiple OIDC providers (e.g., Google + Feishu + Keycloak) alongside a local email/password — all login methods land in the **exact same user container & personal memory**.
   - **Security guardrails**:
     - Unlinked OIDC login never silently hijacks an existing local email account unless `PONY_OIDC_AUTO_LINK_VERIFIED_EMAIL=true` and the IdP returns `email_verified: true`.
     - Lockout guard blocks unlinking a user's sole login method when no local password is set.
     - Same-origin validation on `POST` forms + `HttpOnly` HMAC-SHA256 signed `pony_session` cookie.
3. **Per-User Isolated Sandbox + Team Shared Volume (`orchestrator.mjs`)**:
   - Mounts isolated `pony-user-<slug>-home -> /home/pony` (`PASEO_HOME=/home/pony/.pony/runtime`) + shared `pony-team-<teamId>-shared -> /home/pony/.pony/team`.
   - Waits for both `/api/health` (`200`) and `/ws` (`101 Switching Protocols`) before redirecting from `/provisioning`.
   - Injects per-user `Authorization: Bearer <daemonPassword>` server-side on HTTP and `/ws` upgrades.

## Quick Start (Local Multi-IdP Dev Mode)

```bash
PONY_GATEWAY_PORT=18080 \
PONY_DEV_OIDC=true \
PONY_USER_IMAGE=localhost/pony-server:agents \
node services/pony-gateway/server.mjs
```

Open `http://localhost:18080` in your browser:

- Register with email + password (`/register`), or sign in directly via simulated **Google (Dev)** / **飞书 (Dev)** OIDC.
- Open `/account` (or click「🔑 账号与绑定」in Pony's sidebar) to bind/unlink external OIDC providers or set/change local password.

## Connecting Multiple External OIDC Providers (Google + Feishu + Keycloak)

```bash
PONY_GATEWAY_HOST=0.0.0.0 \
PONY_GATEWAY_PORT=18080 \
PONY_PUBLIC_BASE_URL=https://pony.example.com \
PONY_SESSION_SECRET="$(openssl rand -hex 32)" \
PONY_DEV_OIDC=false \
PONY_OIDC_PROVIDERS_JSON='[
  {
    "id": "google",
    "label": "Google",
    "issuer": "https://accounts.google.com",
    "clientId": "<google-client-id>",
    "clientSecret": "<google-client-secret>",
    "teamClaim": "hd"
  },
  {
    "id": "feishu",
    "label": "飞书",
    "issuer": "https://passport.feishu.cn/suite/passport/oauth",
    "clientId": "<feishu-app-id>",
    "clientSecret": "<feishu-app-secret>"
  }
]' \
PONY_USER_IMAGE=localhost/pony-server:agents \
node services/pony-gateway/server.mjs
```

Register each provider's callback URL on the IdP as:

```
https://pony.example.com/auth/callback/<provider-id>
```

## Key Environment Variables

| Variable                                   | Default                        | Description                                                                                                        |
| ------------------------------------------ | ------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| `PONY_GATEWAY_HOST` / `PONY_GATEWAY_PORT`  | `127.0.0.1` / `18080`          | Bind address & port                                                                                                |
| `PONY_PUBLIC_BASE_URL`                     | `http://localhost:<port>`      | Public URL for OIDC callbacks & account/logout links                                                               |
| `PONY_LOCAL_AUTH_ENABLED`                  | `true`                         | Enable local email + password registration & login                                                                 |
| `PONY_OIDC_PROVIDERS_JSON`                 | _(unset)_                      | JSON array of external OIDC providers (`id`, `label`, `issuer`, `clientId`, `clientSecret`, `scopes`, `teamClaim`) |
| `PONY_OIDC_ISSUER` / `PONY_OIDC_CLIENT_ID` | _(unset)_                      | Shorthand for configuring a single external OIDC provider                                                          |
| `PONY_OIDC_AUTO_LINK_VERIFIED_EMAIL`       | `false`                        | Opt-in auto-linking when IdP returns `email_verified: true` matching an existing email                             |
| `PONY_DEV_OIDC`                            | `true` (when no external IdP)  | Enables two built-in Dev OIDC IdPs (`dev-google` and `dev-feishu`) for local testing                               |
| `PONY_ALLOW_TEAM_SELECTION`                | `true` in dev, `false` in prod | Allow users to specify `team` on `/register`                                                                       |
| `PONY_DEFAULT_TEAM`                        | `default-team`                 | Fallback team ID                                                                                                   |
| `PONY_USER_IMAGE`                          | `localhost/pony-server:agents` | Per-user sandbox image                                                                                             |
| `PONY_CONTAINER_DRIVER`                    | `podman`                       | `podman` (Podman/Docker) or `kubernetes` (reserved AKS/K8s skeleton)                                               |
