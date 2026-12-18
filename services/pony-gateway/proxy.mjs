import http from "node:http";
import net from "node:net";

const MAX_HTML_INJECT_BYTES = 2 * 1024 * 1024;

function injectHeadScript(html, script) {
  const headOpen = /<head(\s[^>]*)?>/i;
  if (headOpen.test(html)) {
    return html.replace(headOpen, (match) => `${match}${script}`);
  }
  return `${script}${html}`;
}

/**
 * Proxies an authenticated HTTP request to the user's isolated Pony container,
 * injecting the container-internal Bearer password server-side and stripping gateway cookies.
 */
export function proxyHttpToContainer(req, res, target, options = {}) {
  const headers = { ...req.headers };
  delete headers.cookie;
  headers.authorization = `Bearer ${target.daemonPassword}`;
  // Preserve browser Host so Paseo web-ui.ts injects the Gateway's public origin into __PASEO_INITIAL_DAEMON_CONNECTION__
  if (!headers["x-forwarded-proto"]) {
    headers["x-forwarded-proto"] = req.socket.encrypted ? "https" : "http";
  }

  const upstream = http.request(
    {
      hostname: target.host,
      port: target.port,
      method: req.method,
      path: req.url,
      headers,
    },
    (upRes) => {
      const contentType = String(upRes.headers["content-type"] || "").toLowerCase();
      const shouldInjectHtml =
        Boolean(options.headInjectScript) &&
        req.method === "GET" &&
        (upRes.statusCode || 0) === 200 &&
        contentType.includes("text/html") &&
        !upRes.headers["content-encoding"];

      if (!shouldInjectHtml) {
        res.writeHead(upRes.statusCode || 502, upRes.headers);
        upRes.pipe(res);
        return;
      }

      const chunks = [];
      let totalBytes = 0;
      let bypassed = false;

      upRes.on("data", (chunk) => {
        if (bypassed) {
          res.write(chunk);
          return;
        }
        totalBytes += chunk.length;
        if (totalBytes > MAX_HTML_INJECT_BYTES) {
          bypassed = true;
          res.writeHead(upRes.statusCode || 200, upRes.headers);
          for (const prev of chunks) res.write(prev);
          chunks.length = 0;
          res.write(chunk);
          return;
        }
        chunks.push(chunk);
      });

      upRes.on("end", () => {
        if (bypassed) {
          res.end();
          return;
        }
        const rawHtml = Buffer.concat(chunks).toString("utf8");
        const injectedHtml = injectHeadScript(rawHtml, options.headInjectScript);
        const body = Buffer.from(injectedHtml, "utf8");
        const responseHeaders = { ...upRes.headers };
        delete responseHeaders["transfer-encoding"];
        responseHeaders["content-length"] = String(body.length);
        responseHeaders["cache-control"] = "no-store, no-cache, must-revalidate, proxy-revalidate";
        res.writeHead(upRes.statusCode || 200, responseHeaders);
        res.end(body);
      });

      upRes.on("error", (err) => {
        if (!res.headersSent) {
          res.writeHead(502, { "Content-Type": "text/plain; charset=utf-8" });
        }
        res.end(`Pony container proxy error: ${err.message}`);
      });
    },
  );

  upstream.on("error", (err) => {
    if (!res.headersSent) {
      res.writeHead(502, { "Content-Type": "text/plain; charset=utf-8" });
    }
    res.end(`Pony container proxy error: ${err.message}`);
  });

  req.pipe(upstream);
}

/**
 * Proxies a WebSocket Upgrade (`/ws`) directly to the user's isolated Pony container over raw TCP,
 * injecting `Authorization: Bearer <daemonPassword>` so Paseo authenticates without exposing the secret to the browser.
 */
export function proxyWsToContainer(req, clientSocket, head, target) {
  const upstreamSocket = net.connect(target.port, target.host, () => {
    const headerLines = [`${req.method || "GET"} ${req.url || "/ws"} HTTP/1.1`];
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      const name = req.rawHeaders[i];
      const value = req.rawHeaders[i + 1];
      const lower = name.toLowerCase();
      if (lower === "cookie" || lower === "authorization") continue;
      headerLines.push(`${name}: ${value}`);
    }
    headerLines.push(`Authorization: Bearer ${target.daemonPassword}`);
    headerLines.push("", "");

    upstreamSocket.write(headerLines.join("\r\n"));
    if (head && head.length > 0) {
      upstreamSocket.write(head);
    }

    upstreamSocket.pipe(clientSocket);
    clientSocket.pipe(upstreamSocket);
  });

  const teardown = () => {
    upstreamSocket.destroy();
    clientSocket.destroy();
  };
  upstreamSocket.on("error", teardown);
  clientSocket.on("error", teardown);
}
