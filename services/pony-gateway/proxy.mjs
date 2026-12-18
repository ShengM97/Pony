import http from "node:http";
import net from "node:net";

/**
 * Proxies an authenticated HTTP request to the user's isolated Pony container,
 * injecting the container-internal Bearer password server-side and stripping gateway cookies.
 */
export function proxyHttpToContainer(req, res, target) {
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
      res.writeHead(upRes.statusCode || 502, upRes.headers);
      upRes.pipe(res);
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
