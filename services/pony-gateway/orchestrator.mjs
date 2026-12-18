import { execFile } from "node:child_process";
import crypto from "node:crypto";
import { existsSync } from "node:fs";
import net from "node:net";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

function resolveContainerCli() {
  if (process.env.PONY_CONTAINER_BIN) return process.env.PONY_CONTAINER_BIN;
  if (existsSync("/opt/homebrew/bin/podman")) return "/opt/homebrew/bin/podman";
  if (existsSync("/usr/local/bin/docker")) return "/usr/local/bin/docker";
  if (existsSync("/usr/bin/docker")) return "/usr/bin/docker";
  return "podman";
}

/**
 * Local / single-host Docker or Podman driver that provisions one isolated container per logged-in user
 * and mounts a shared team volume into `/home/pony/.pony/team`.
 */
export class PodmanDockerDriver {
  constructor(options = {}) {
    this.bin = options.bin || resolveContainerCli();
    this.image = options.image || process.env.PONY_USER_IMAGE || "localhost/pony-server:agents";
    this.publicBaseUrl = (options.publicBaseUrl || "http://localhost:18080").replace(/\/+$/, "");
    this.teamMemoryWritable =
      options.teamMemoryWritable ?? process.env.PONY_TEAM_MEMORY_WRITABLE !== "false";
    this.inFlight = new Map();
  }

  async runCli(args, timeout = 30_000) {
    const { stdout, stderr } = await execFileAsync(this.bin, args, {
      timeout,
      maxBuffer: 1024 * 1024,
    });
    return `${stdout}${stderr}`.trim();
  }

  async inspectState(containerName) {
    try {
      const status = await this.runCli(["inspect", "--format", "{{.State.Status}}", containerName]);
      return status.trim();
    } catch {
      return null;
    }
  }

  probeWebSocketReady(port, daemonPassword) {
    return new Promise((resolve) => {
      let settled = false;
      const done = (ok) => {
        if (settled) return;
        settled = true;
        socket.destroy();
        resolve(ok);
      };
      const socket = net.connect(port, "127.0.0.1", () => {
        const wsKey = crypto.randomBytes(16).toString("base64");
        const req = [
          "GET /ws HTTP/1.1",
          `Host: localhost:${port}`,
          "Upgrade: websocket",
          "Connection: Upgrade",
          `Sec-WebSocket-Key: ${wsKey}`,
          "Sec-WebSocket-Version: 13",
          `Authorization: Bearer ${daemonPassword}`,
          "",
          "",
        ].join("\r\n");
        socket.write(req);
      });
      socket.setTimeout(2500, () => done(false));
      socket.once("data", (buf) => {
        const line = buf.toString("utf8").split("\r\n")[0] || "";
        done(line.includes(" 101 "));
      });
      socket.once("error", () => done(false));
      socket.once("close", () => done(false));
    });
  }

  async waitForHealth(port, daemonPassword, timeoutMs = 45_000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/api/health`);
        if (res.ok && (await this.probeWebSocketReady(port, daemonPassword))) {
          return true;
        }
      } catch {
        // retry
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    throw new Error(`Timed out waiting for user container on port ${port} to become ready.`);
  }

  async ensureUserContainer(user) {
    const existingPromise = this.inFlight.get(user.userId);
    if (existingPromise) return existingPromise;

    const promise = this.provisionInternal(user).finally(() => {
      this.inFlight.delete(user.userId);
    });
    this.inFlight.set(user.userId, promise);
    return promise;
  }

  async provisionInternal(user) {
    const state = await this.inspectState(user.containerName);
    if (state === "running") {
      await this.waitForHealth(user.containerPort, user.daemonPassword, 15_000);
      return {
        host: "127.0.0.1",
        port: user.containerPort,
        containerName: user.containerName,
        daemonPassword: user.daemonPassword,
      };
    }

    if (state) {
      await this.runCli(["start", user.containerName]);
      await this.waitForHealth(user.containerPort, user.daemonPassword);
      return {
        host: "127.0.0.1",
        port: user.containerPort,
        containerName: user.containerName,
        daemonPassword: user.daemonPassword,
      };
    }

    const userVolume = `pony-user-${user.slug}-home`;
    const teamVolume = `pony-team-${user.teamId}-shared`;

    // Ensure shared team volume exists with permissive ownership so any user container in the team can access it
    await this.runCli(["volume", "create", userVolume]).catch(() => undefined);
    await this.runCli(["volume", "create", teamVolume]).catch(() => undefined);

    const args = [
      "run",
      "-d",
      "--name",
      user.containerName,
      "--label",
      "pony.managed=true",
      "--label",
      `pony.user_id=${user.slug}`,
      "--label",
      `pony.team_id=${user.teamId}`,
      "-p",
      `127.0.0.1:${user.containerPort}:6767`,
      "-e",
      `PASEO_PASSWORD=${user.daemonPassword}`,
      "-e",
      "PASEO_LOG_LEVEL=info",
      "-e",
      "HOME=/home/pony",
      "-e",
      "PONY_DATA_DIR=/home/pony/.pony",
      "-e",
      "PASEO_HOME=/home/pony/.pony/runtime",
      "-e",
      "PONY_CONSUMER_MODE=true",
      "-e",
      `PONY_USER_ID=${user.userId}`,
      "-e",
      `PONY_USER_NAME=${user.displayName}`,
      "-e",
      `PONY_USER_EMAIL=${user.email}`,
      "-e",
      `PONY_TEAM_ID=${user.teamId}`,
      "-e",
      "PONY_TEAM_DATA_DIR=/home/pony/.pony/team",
      "-e",
      `PONY_TEAM_MEMORY_WRITABLE=${this.teamMemoryWritable ? "true" : "false"}`,
      "-e",
      `PONY_ACCOUNT_URL=${this.publicBaseUrl}/account`,
      "-e",
      `PONY_LOGOUT_URL=${this.publicBaseUrl}/auth/logout`,
      "-v",
      `${userVolume}:/home/pony`,
      "-v",
      `${teamVolume}:/home/pony/.pony/team`,
    ];

    // Forward optional shared LLM gateway credentials configured on the Pony Gateway host
    for (const envKey of [
      "ANTHROPIC_API_KEY",
      "ANTHROPIC_BASE_URL",
      "OPENAI_API_KEY",
      "OPENAI_BASE_URL",
    ]) {
      if (process.env[envKey]) {
        args.push("-e", `${envKey}=${process.env[envKey]}`);
      }
    }

    args.push(this.image);
    await this.runCli(args, 60_000);
    await this.waitForHealth(user.containerPort, user.daemonPassword);

    return {
      host: "127.0.0.1",
      port: user.containerPort,
      containerName: user.containerName,
      daemonPassword: user.daemonPassword,
    };
  }
}

/**
 * Reserved Kubernetes / AKS driver skeleton implementing the exact same `ensureUserContainer` contract.
 * Future deployment: 1 Pod + 1 RWO PVC per user + 1 shared RWX PVC (Azure Files / NFS) per team.
 */
export class KubernetesContainerDriver {
  constructor(options = {}) {
    this.namespace = options.namespace || process.env.PONY_K8S_NAMESPACE || "pony-users";
    this.image = options.image || process.env.PONY_USER_IMAGE || "pony-server:agents";
  }

  async ensureUserContainer(user) {
    throw new Error(
      `KubernetesContainerDriver is reserved for AKS/K8s cluster deployment (namespace=${this.namespace}, user=${user.slug}). Use PodmanDockerDriver for local/VM hosting.`,
    );
  }
}
