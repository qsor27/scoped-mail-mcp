/**
 * MSAL token cache persisted to disk, encrypted with Windows DPAPI (CurrentUser scope).
 *
 * Replaces @azure/msal-node-extensions, which pulled in ~45 MB of native binaries and
 * an unmaintained keychain module we don't use on Windows. DPAPI is reached through
 * .NET's ProtectedData class in Windows PowerShell 5.1 (built into every Windows 10/11).
 *
 * Data goes to PowerShell over stdin, never on the command line (command lines are
 * visible to other processes). Decrypted cache is kept in memory and PowerShell only runs
 * when the file changes on disk or MSAL changes the cache.
 */
import { execFile } from "node:child_process";
import { readFile, rename, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ICachePlugin, TokenCacheContext } from "@azure/msal-node";

export interface Protector {
  protect(plain: Buffer): Promise<Buffer>;
  unprotect(blob: Buffer): Promise<Buffer>;
}

/** Extra DPAPI input; other DPAPI users on the account can't decrypt by accident. */
const ENTROPY = "scoped-mail-mcp/token-cache/v1";

const PS_SCRIPT = (op: "Protect" | "Unprotect") => `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$in = [Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())
$entropy = [Text.Encoding]::UTF8.GetBytes('${ENTROPY}')
$out = [Security.Cryptography.ProtectedData]::${op}($in, $entropy, [Security.Cryptography.DataProtectionScope]::CurrentUser)
[Console]::Out.Write([Convert]::ToBase64String($out))
`;

export class DpapiProtector implements Protector {
  private readonly powershell: string;
  constructor() {
    if (process.platform !== "win32") throw new Error("DPAPI is only available on Windows.");
    // Full path: don't let a powershell.exe earlier on PATH receive the token.
    const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
    this.powershell = join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  }
  protect(plain: Buffer): Promise<Buffer> {
    return this.run("Protect", plain);
  }
  unprotect(blob: Buffer): Promise<Buffer> {
    return this.run("Unprotect", blob);
  }
  private run(op: "Protect" | "Unprotect", data: Buffer): Promise<Buffer> {
    const encoded = Buffer.from(PS_SCRIPT(op), "utf16le").toString("base64");
    return new Promise((resolve, reject) => {
      const child = execFile(
        this.powershell,
        ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded],
        { windowsHide: true, maxBuffer: 16 * 1024 * 1024, timeout: 30_000 },
        (err, stdout, stderr) => {
          if (err) return reject(new Error(`DPAPI ${op} failed: ${stderr.trim() || err.message}`));
          resolve(Buffer.from(stdout.trim(), "base64"));
        },
      );
      child.stdin!.end(data.toString("base64"));
    });
  }
}

/** Dev only (Linux without Windows): no encryption. Enabled by an explicit config flag. */
export class PlaintextProtector implements Protector {
  async protect(plain: Buffer) {
    return plain;
  }
  async unprotect(blob: Buffer) {
    return blob;
  }
}

export class EncryptedFileCachePlugin implements ICachePlugin {
  private memory: string | null = null;
  private loadedMtimeMs = -1;

  constructor(
    private readonly path: string,
    private readonly protector: Protector,
  ) {}

  async beforeCacheAccess(ctx: TokenCacheContext): Promise<void> {
    let mtimeMs: number;
    try {
      mtimeMs = (await stat(this.path)).mtimeMs;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return; // nothing cached yet
      throw err;
    }
    if (this.memory === null || mtimeMs !== this.loadedMtimeMs) {
      // First use, or another process (e.g. "login") rewrote the file.
      const blob = await readFile(this.path);
      this.memory = (await this.protector.unprotect(blob)).toString("utf8");
      this.loadedMtimeMs = mtimeMs;
    }
    ctx.tokenCache.deserialize(this.memory);
  }

  async afterCacheAccess(ctx: TokenCacheContext): Promise<void> {
    if (!ctx.cacheHasChanged) return;
    const json = ctx.tokenCache.serialize();
    const blob = await this.protector.protect(Buffer.from(json, "utf8"));
    const tmp = `${this.path}.${process.pid}.tmp`;
    await writeFile(tmp, blob, { mode: 0o600 });
    await rename(tmp, this.path); // atomic replace: readers never see half a file
    this.memory = json;
    this.loadedMtimeMs = (await stat(this.path)).mtimeMs;
  }
}
