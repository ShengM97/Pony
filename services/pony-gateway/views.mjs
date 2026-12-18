function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function serializeInlineScriptJson(value) {
  return JSON.stringify(value)
    .replace(/</g, "\\u003C")
    .replace(/>/g, "\\u003E")
    .replace(/&/g, "\\u0026");
}

export const CLIENT_SESSION_KEY_STORAGE = "pony:active-session-key";

const KNOWN_PASEO_IDB_NAMES = [
  "paseo-replica-row-store",
  "paseo-plugin-client-bundles",
  "paseo-project-icon-cache",
  "paseo-replica-cache",
];

export function formatClientSessionKey(user) {
  return `${user.userId}:${user.containerName}`;
}

/**
 * Synchronous <head> guard injected into proxied SPA HTML.
 * Detects stale browser state left behind by a previous account/container on the same origin
 * before Paseo's JS bundle boots, preventing serverId mismatch deadlocks.
 */
export function renderClientStorageGuardScript(sessionKey) {
  const keyJson = serializeInlineScriptJson(CLIENT_SESSION_KEY_STORAGE);
  const curJson = serializeInlineScriptJson(String(sessionKey || ""));
  return `<script>(function(){var k=${keyJson},cur=${curJson};try{var prev=localStorage.getItem(k);if(prev===cur)return;if(prev!==null||localStorage.length>0){localStorage.clear();sessionStorage.clear();document.documentElement.style.display="none";window.location.replace("/auth/reset-client");return;}localStorage.setItem(k,cur);}catch(e){}})();</script>`;
}

function renderClientStorageCleanupSnippet(sessionKey) {
  const keyJson = serializeInlineScriptJson(CLIENT_SESSION_KEY_STORAGE);
  const curJson = serializeInlineScriptJson(String(sessionKey || ""));
  const dbsJson = serializeInlineScriptJson(KNOWN_PASEO_IDB_NAMES);
  return `async function resetPonyClientStorage() {
        const storageKey = ${keyJson};
        const currentKey = ${curJson};
        try {
          if (localStorage.getItem(storageKey) === currentKey) return;
          localStorage.clear();
          sessionStorage.clear();
        } catch {}
        try {
          if (typeof indexedDB !== 'undefined') {
            const names = new Set(${dbsJson});
            if (typeof indexedDB.databases === 'function') {
              try {
                const existing = await indexedDB.databases();
                for (const info of existing || []) {
                  if (info && info.name) names.add(info.name);
                }
              } catch {}
            }
            await Promise.all(
              Array.from(names).map(
                (name) =>
                  new Promise((resolve) => {
                    let done = false;
                    const finish = () => {
                      if (done) return;
                      done = true;
                      resolve();
                    };
                    const timer = setTimeout(finish, 1500);
                    try {
                      const req = indexedDB.deleteDatabase(name);
                      req.onsuccess = () => { clearTimeout(timer); finish(); };
                      req.onerror = () => { clearTimeout(timer); finish(); };
                      req.onblocked = () => { clearTimeout(timer); finish(); };
                    } catch {
                      clearTimeout(timer);
                      finish();
                    }
                  }),
              ),
            );
          }
        } catch {}
        try {
          localStorage.setItem(storageKey, currentKey);
        } catch {}
      }`;
}

const PONY_SVG = `<svg width="44" height="44" viewBox="0 0 144 144" fill="none" xmlns="http://www.w3.org/2000/svg">
  <path d="M52 110 L58 78 L46 66 L58 58 L74 34 L84 48 L102 64 L96 76 L80 76 L76 110 M62 56 L48 48" stroke="#34d399" stroke-width="11" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`;

const BASE_CSS = `
  * { box-sizing: border-box; }
  body {
    margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center;
    background: #121214; color: #f4f4f5; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    padding: 20px;
  }
  .card {
    width: 100%; max-width: 440px; background: #18181b; border: 1px solid #27272a;
    border-radius: 12px; padding: 24px; box-shadow: 0 20px 50px rgba(0,0,0,0.4);
  }
  .card-wide { max-width: 620px; }
  .brand { display: flex; flex-direction: column; align-items: center; gap: 8px; margin-bottom: 20px; text-align: center; }
  .brand h1 { margin: 0; font-size: 21px; font-weight: 700; }
  .brand p { margin: 0; font-size: 13px; color: #9ca3af; line-height: 1.5; }
  .btn {
    display: inline-block; width: 100%; text-align: center; text-decoration: none; cursor: pointer;
    padding: 10px 14px; border-radius: 10px; font-size: 14px; font-weight: 600; border: 1px solid transparent;
    transition: opacity 0.15s;
  }
  .btn:hover { opacity: 0.9; }
  .btn-sm { width: auto; padding: 6px 12px; font-size: 12px; border-radius: 8px; }
  .btn-primary { background: #1f8a5b; color: #fff; }
  .btn-secondary { background: #262a2e; color: #e5e7eb; border-color: #363c42; margin-top: 8px; }
  .btn-danger { background: rgba(220, 38, 38, 0.16); color: #fca5a5; border-color: rgba(220, 38, 38, 0.45); }
  .divider { margin: 16px 0; text-align: center; font-size: 12px; color: #6b7280; }
  .field { margin-bottom: 12px; }
  .field label { display: block; font-size: 12px; color: #9ca3af; margin-bottom: 5px; }
  .field input {
    width: 100%; padding: 10px 12px; border-radius: 8px; border: 1px solid #363c42;
    background: #121314; color: #f3f4f6; font-size: 14px;
  }
  .error {
    background: rgba(220, 38, 38, 0.14); border: 1px solid rgba(220, 38, 38, 0.4);
    color: #fca5a5; border-radius: 8px; padding: 10px 12px; font-size: 13px; margin-bottom: 14px;
  }
  .notice {
    background: rgba(31, 138, 91, 0.16); border: 1px solid rgba(52, 211, 153, 0.4);
    color: #6ee7b7; border-radius: 8px; padding: 10px 12px; font-size: 13px; margin-bottom: 14px;
  }
  .pill { display: inline-block; font-size: 11px; color: #34d399; background: rgba(52,211,153,0.12); padding: 3px 8px; border-radius: 999px; }
  .pill-muted { color: #9ca3af; background: #262a2e; }
  .footer-link { margin-top: 14px; text-align: center; font-size: 13px; color: #9ca3af; }
  .footer-link a { color: #34d399; text-decoration: none; }
  .section { margin-top: 18px; padding-top: 16px; border-top: 1px solid #2d3136; }
  .section h2 { margin: 0 0 10px; font-size: 15px; font-weight: 700; }
  .row { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 10px 12px; background: #141618; border: 1px solid #2a2e33; border-radius: 10px; margin-bottom: 8px; }
  .row-meta { font-size: 12px; color: #9ca3af; margin-top: 2px; }
  .top-actions { display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-bottom: 14px; }
  .meta-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; font-size: 13px; background: #141618; border: 1px solid #2a2e33; border-radius: 10px; padding: 12px; }
  .meta-k { font-size: 11px; color: #9ca3af; }
`;

function renderShell(title, bodyHtml, wide = false) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)}</title>
  <style>${BASE_CSS}</style>
</head>
<body>
  <div class="card${wide ? " card-wide" : ""}">
    ${bodyHtml}
  </div>
</body>
</html>`;
}

export function renderLoginPage({ providers, allowLocalAuth, error, notice }) {
  const providerButtons = providers
    .map(
      (p) =>
        `<a class="btn btn-secondary" href="/auth/login/${encodeURIComponent(p.id)}" data-testid="pony-oidc-${escapeHtml(p.id)}">使用 ${escapeHtml(p.label)} 登录</a>`,
    )
    .join("");

  const localForm = allowLocalAuth
    ? `<form method="POST" action="/auth/local/login" data-testid="pony-local-login-form">
        <div class="field">
          <label for="login-email">邮箱</label>
          <input id="login-email" name="email" type="email" autocomplete="email" placeholder="alice@example.com" required />
        </div>
        <div class="field">
          <label for="login-password">密码</label>
          <input id="login-password" name="password" type="password" autocomplete="current-password" placeholder="输入登录密码" required />
        </div>
        <button class="btn btn-primary" type="submit" data-testid="pony-local-login-submit">登录 Pony</button>
      </form>
      <div class="footer-link">还没有账号？<a href="/register" data-testid="pony-go-register">注册新账号</a></div>`
    : "";

  const oidcBlock = providers.length
    ? `${allowLocalAuth ? '<div class="divider">或使用外部统一账号一键登录（支持自动建号与账号绑定）</div>' : ""}${providerButtons}`
    : "";

  return renderShell(
    "登录 Pony 智能助理",
    `<div class="brand">
      ${PONY_SVG}
      <h1>欢迎使用 Pony</h1>
      <p>登录后将自动为你分配独立专属的个人 AI 沙盒与共享记忆空间</p>
    </div>
    ${error ? `<div class="error">${escapeHtml(error)}</div>` : ""}
    ${notice ? `<div class="notice">${escapeHtml(notice)}</div>` : ""}
    ${localForm}
    ${oidcBlock}`,
  );
}

export function renderRegisterPage({ defaultTeam, allowTeamSelection, error }) {
  const teamField = allowTeamSelection
    ? `<div class="field">
        <label for="reg-team">所属团队 ID（同团队共享团队记忆与助理库）</label>
        <input id="reg-team" name="team" value="${escapeHtml(defaultTeam)}" required />
      </div>`
    : "";

  return renderShell(
    "注册 Pony 智能助理账号",
    `<div class="brand">
      ${PONY_SVG}
      <h1>创建 Pony 账号</h1>
      <p>注册后可随时在「账号与绑定」中绑定 Google、飞书等第三方一键登录</p>
    </div>
    ${error ? `<div class="error">${escapeHtml(error)}</div>` : ""}
    <form method="POST" action="/auth/local/register" data-testid="pony-register-form">
      <div class="field">
        <label for="reg-name">昵称</label>
        <input id="reg-name" name="name" autocomplete="name" placeholder="例如 Alice" required />
      </div>
      <div class="field">
        <label for="reg-email">邮箱</label>
        <input id="reg-email" name="email" type="email" autocomplete="email" placeholder="alice@example.com" required />
      </div>
      <div class="field">
        <label for="reg-password">登录密码（至少 8 位）</label>
        <input id="reg-password" name="password" type="password" autocomplete="new-password" minlength="8" required />
      </div>
      ${teamField}
      <button class="btn btn-primary" type="submit" data-testid="pony-register-submit">创建账号并进入 Pony</button>
    </form>
    <div class="footer-link">已有账号？<a href="/login">返回登录</a></div>`,
  );
}

export function renderAccountPage({ user, identities, providers, error, notice }) {
  const boundIssuers = new Set(identities.map((i) => i.issuer));
  const identityRows =
    identities.length === 0
      ? `<div class="row-meta">当前尚未绑定任何外部 OIDC / OAuth 登录方式。</div>`
      : identities
          .map(
            (id) => `<div class="row" data-testid="bound-identity-${escapeHtml(id.providerId)}">
              <div>
                <div><strong>${escapeHtml(id.providerId)}</strong> · ${escapeHtml(id.email || id.subject)}</div>
                <div class="row-meta">Issuer: ${escapeHtml(id.issuer)} · Sub: ${escapeHtml(id.subject)}</div>
              </div>
              <form method="POST" action="/account/unlink" style="margin:0;">
                <input type="hidden" name="identity_id" value="${escapeHtml(id.id)}" />
                <button class="btn btn-sm btn-danger" type="submit" data-testid="unlink-${escapeHtml(id.providerId)}">解绑</button>
              </form>
            </div>`,
          )
          .join("");

  const availableLinks = providers
    .filter((p) => !boundIssuers.has(p.issuer))
    .map(
      (p) =>
        `<a class="btn btn-secondary" href="/auth/link/${encodeURIComponent(p.id)}" data-testid="link-provider-${escapeHtml(p.id)}">绑定 ${escapeHtml(p.label)}</a>`,
    )
    .join("");

  const currentPasswordField = user.hasPassword
    ? `<div class="field">
        <label for="cur-pwd">当前密码</label>
        <input id="cur-pwd" name="current_password" type="password" autocomplete="current-password" required />
      </div>`
    : "";

  const passwordPill = user.hasPassword
    ? `<span class="pill">已设置本站密码</span>`
    : `<span class="pill pill-muted">未设置密码（仅第三方登录）</span>`;

  return renderShell(
    "Pony 账号与外部身份绑定",
    `<div class="top-actions">
      <a class="btn btn-sm btn-secondary" style="margin:0;" href="/">← 返回 Pony 助理</a>
      <a class="btn btn-sm btn-danger" href="/auth/logout">退出登录</a>
    </div>
    <div class="brand" style="margin-bottom:14px;">
      ${PONY_SVG}
      <h1>账号与登录方式管理</h1>
      <p>所有绑定的第三方账号与本站密码均登录到同一内部账号、同一隔离沙盒与同一份个人记忆</p>
    </div>
    ${error ? `<div class="error" data-testid="account-error">${escapeHtml(error)}</div>` : ""}
    ${notice ? `<div class="notice" data-testid="account-notice">${escapeHtml(notice)}</div>` : ""}
    <div class="meta-grid">
      <div><div class="meta-k">内部账号 ID</div><div>${escapeHtml(user.userId)}</div></div>
      <div><div class="meta-k">昵称 / 邮箱</div><div>${escapeHtml(user.displayName)} (${escapeHtml(user.email)})</div></div>
      <div><div class="meta-k">所属团队</div><div>${escapeHtml(user.teamId)}</div></div>
      <div><div class="meta-k">专属隔离容器</div><div>${escapeHtml(user.containerName)}</div></div>
    </div>

    <div class="section">
      <h2>已绑定的外部登录方式 (${identities.length})</h2>
      ${identityRows}
      ${availableLinks ? `<div style="margin-top:10px;">${availableLinks}</div>` : ""}
    </div>

    <div class="section">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px;">
        <h2 style="margin:0;">${user.hasPassword ? "修改本站登录密码" : "设置本站登录密码"}</h2>
        ${passwordPill}
      </div>
      <form method="POST" action="/account/password" data-testid="account-password-form">
        ${currentPasswordField}
        <div class="field">
          <label for="new-pwd">新密码（至少 8 位）</label>
          <input id="new-pwd" name="new_password" type="password" autocomplete="new-password" minlength="8" required />
        </div>
        <button class="btn btn-primary" type="submit" data-testid="account-password-submit">${user.hasPassword ? "更新密码" : "设置密码"}</button>
      </form>
    </div>`,
    true,
  );
}

export function renderDevOidcConsentPage({
  providerSlug,
  providerLabel,
  redirectUri,
  state,
  nonce,
  codeChallenge,
  loginHint,
}) {
  const defaultEmail =
    loginHint || (providerSlug === "feishu" ? "bob@pony.local" : "alice@pony.local");
  const defaultName = defaultEmail.startsWith("bob") ? "Bob" : "Alice";

  return renderShell(
    `${providerLabel} 统一认证`,
    `<div class="brand">
      ${PONY_SVG}
      <h1>${escapeHtml(providerLabel)}</h1>
      <p>本地开发模拟外部 OIDC 授权页，可自定义外部账号信息测试「自动建号」与「多渠道绑定」</p>
    </div>
    <form method="POST" action="/dev-oidc/${encodeURIComponent(providerSlug)}/authorize">
      <input type="hidden" name="redirect_uri" value="${escapeHtml(redirectUri)}" />
      <input type="hidden" name="state" value="${escapeHtml(state)}" />
      <input type="hidden" name="nonce" value="${escapeHtml(nonce)}" />
      <input type="hidden" name="code_challenge" value="${escapeHtml(codeChallenge)}" />
      <div class="field">
        <label for="dev-sub">外部平台唯一 ID (sub)</label>
        <input id="dev-sub" name="sub" value="${escapeHtml(`${providerSlug}_${defaultEmail}`)}" required />
      </div>
      <div class="field">
        <label for="dev-name">用户姓名</label>
        <input id="dev-name" name="name" value="${escapeHtml(defaultName)}" required />
      </div>
      <div class="field">
        <label for="dev-email">外部平台邮箱</label>
        <input id="dev-email" name="email" type="email" value="${escapeHtml(defaultEmail)}" required />
      </div>
      <div class="field">
        <label for="dev-team">所属团队 ID（同团队共享团队记忆与团队助理库）</label>
        <input id="dev-team" name="team" value="default-team" required />
      </div>
      <button class="btn btn-primary" type="submit" data-testid="dev-oidc-approve-btn">
        授权并返回 Pony
      </button>
    </form>`,
  );
}

export function renderClientResetPage(user) {
  const sessionKey = formatClientSessionKey(user);
  return renderShell(
    "正在切换 Pony 空间...",
    `<div class="brand">
      ${PONY_SVG}
      <h1>正在为你切换专属空间</h1>
      <p>你好，${escapeHtml(user.displayName)}。正在清理上一账号的浏览器缓存，马上进入你的 Pony 助理...</p>
    </div>
    <div id="status" style="text-align:center;font-size:13px;color:#34d399;">正在重置本地缓存...</div>
    <script>
      ${renderClientStorageCleanupSnippet(sessionKey)}
      resetPonyClientStorage().finally(() => {
        window.location.replace('/');
      });
    </script>`,
  );
}

export function renderProvisioningPage(user) {
  const sessionKey = formatClientSessionKey(user);
  return renderShell(
    "正在准备你的 Pony 空间...",
    `<div class="brand">
      ${PONY_SVG}
      <h1>正在为你启动专属 AI 空间</h1>
      <p>你好，${escapeHtml(user.displayName)}（团队：${escapeHtml(user.teamId)}）。<br/>首次登录会自动拉起你的独立隔离容器并挂载共享记忆，通常需要 3–10 秒...</p>
    </div>
    <div id="status" style="text-align:center;font-size:13px;color:#34d399;">正在初始化环境...</div>
    <script>
      ${renderClientStorageCleanupSnippet(sessionKey)}
      const storageResetPromise = resetPonyClientStorage();
      async function poll() {
        try {
          const res = await fetch('/api/gateway/provision', { method: 'POST' });
          const data = await res.json();
          if (res.ok && data.ready) {
            await storageResetPromise;
            window.location.replace('/');
            return;
          }
          document.getElementById('status').textContent = data.error || '正在启动容器，请稍候...';
        } catch (err) {
          document.getElementById('status').textContent = '等待服务就绪...';
        }
        setTimeout(poll, 1500);
      }
      poll();
    </script>`,
  );
}
