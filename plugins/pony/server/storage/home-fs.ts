import { mkdir, readdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import crypto from "node:crypto";
import path from "node:path";

/**
 * Abstract filesystem contract modeled after Orca's `BotHomeFilesystem`.
 * Local implementation backs `~/.pony`, while future team shared VM / SSH / remote adapters
 * can implement this exact interface without touching Bot or Memory domain logic.
 */
export interface BotHomeFilesystem {
  readonly hostKind: "local" | "connected-host" | "remote-vm";
  ensureDir(dirPath: string): Promise<void>;
  exists(targetPath: string): Promise<boolean>;
  readText(filePath: string): Promise<string | null>;
  /** Writes only when the file does not exist (`wx` exclusive semantics). Returns true if created. */
  writeExclusive(filePath: string, content: string): Promise<boolean>;
  /** Atomic write via temporary sibling file + rename. */
  writeAtomic(filePath: string, content: string): Promise<void>;
  /**
   * Optimistic CAS replacement: writes `nextContent` only if current file matches `expectedContent`.
   * Returns false if a concurrent writer modified the file.
   */
  replaceTextCas(
    filePath: string,
    expectedContent: string | null,
    nextContent: string,
  ): Promise<boolean>;
  /** Appends text to a file (creating parent directories if needed). */
  appendText(filePath: string, chunk: string): Promise<void>;
  listFiles(dirPath: string): Promise<string[]>;
  removeRecursive(targetPath: string): Promise<void>;
  /** Confines a relative path inside `rootDir` and blocks symlink escape / path traversal. */
  confinePath(rootDir: string, relativePath: string): Promise<string>;
}

export class LocalBotHomeFilesystem implements BotHomeFilesystem {
  readonly hostKind = "local" as const;

  async ensureDir(dirPath: string): Promise<void> {
    await mkdir(dirPath, { recursive: true });
  }

  async exists(targetPath: string): Promise<boolean> {
    try {
      await stat(targetPath);
      return true;
    } catch {
      return false;
    }
  }

  async readText(filePath: string): Promise<string | null> {
    try {
      return await readFile(filePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
        return null;
      }
      throw error;
    }
  }

  async writeExclusive(filePath: string, content: string): Promise<boolean> {
    await mkdir(path.dirname(filePath), { recursive: true });
    try {
      await writeFile(filePath, content, { encoding: "utf8", flag: "wx" });
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === "EEXIST") {
        return false;
      }
      throw error;
    }
  }

  async writeAtomic(filePath: string, content: string): Promise<void> {
    const dir = path.dirname(filePath);
    await mkdir(dir, { recursive: true });
    const tmpName = `.${path.basename(filePath)}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
    const tmpPath = path.join(dir, tmpName);
    try {
      await writeFile(tmpPath, content, { encoding: "utf8", mode: 0o600 });
      await rename(tmpPath, filePath);
    } catch (error) {
      await rm(tmpPath, { force: true }).catch(() => undefined);
      throw error;
    }
  }

  async replaceTextCas(
    filePath: string,
    expectedContent: string | null,
    nextContent: string,
  ): Promise<boolean> {
    const current = await this.readText(filePath);
    if (current !== expectedContent) {
      return false;
    }
    await this.writeAtomic(filePath, nextContent);
    return true;
  }

  async appendText(filePath: string, chunk: string): Promise<void> {
    const existing = (await this.readText(filePath)) ?? "";
    const separator = existing.length > 0 && !existing.endsWith("\n") ? "\n" : "";
    await this.writeAtomic(filePath, `${existing}${separator}${chunk}`);
  }

  async listFiles(dirPath: string): Promise<string[]> {
    try {
      const entries = await readdir(dirPath, { withFileTypes: true });
      return entries
        .filter((entry) => entry.isFile())
        .map((entry) => entry.name)
        .sort();
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
        return [];
      }
      throw error;
    }
  }

  async removeRecursive(targetPath: string): Promise<void> {
    await rm(targetPath, { recursive: true, force: true });
  }

  async confinePath(rootDir: string, relativePath: string): Promise<string> {
    const normalizedRoot = path.resolve(rootDir);
    const candidate = path.resolve(normalizedRoot, relativePath);
    const rel = path.relative(normalizedRoot, candidate);
    if (rel.startsWith("..") || path.isAbsolute(rel)) {
      throw new Error(`Path escapes confined root: ${relativePath}`);
    }
    const realRoot = await realpath(normalizedRoot).catch(() => normalizedRoot);
    if (await this.exists(candidate)) {
      const realCandidate = await realpath(candidate);
      const realRel = path.relative(realRoot, realCandidate);
      if (realRel.startsWith("..") || path.isAbsolute(realRel)) {
        throw new Error(`Symlink escapes confined root: ${relativePath}`);
      }
      return realCandidate;
    }
    return candidate;
  }
}
