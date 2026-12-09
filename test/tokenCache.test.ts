import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { TokenCacheContext } from "@azure/msal-node";
import { DpapiProtector, EncryptedFileCachePlugin, type Protector } from "../src/providers/m365/tokenCache.js";
import { openSignInUrl } from "../src/providers/m365/browser.js";

/** Reversible stand-in for DPAPI that counts calls. */
class FakeProtector implements Protector {
  protects = 0;
  unprotects = 0;
  async protect(b: Buffer) {
    this.protects++;
    return Buffer.from(b.map((x) => x ^ 0x5a));
  }
  async unprotect(b: Buffer) {
    this.unprotects++;
    return Buffer.from(b.map((x) => x ^ 0x5a));
  }
}

function ctx(state: { data: string }, changed: boolean): TokenCacheContext {
  return {
    cacheHasChanged: changed,
    tokenCache: {
      serialize: () => state.data,
      deserialize: (d: string) => {
        state.data = d;
      },
    },
  } as unknown as TokenCacheContext;
}

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "smm-cache-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("EncryptedFileCachePlugin", () => {
  it("does nothing when no cache file exists yet", async () => {
    const prot = new FakeProtector();
    const state = { data: "" };
    await new EncryptedFileCachePlugin(join(dir, "c.bin"), prot).beforeCacheAccess(ctx(state, false));
    expect(state.data).toBe("");
    expect(prot.unprotects).toBe(0);
  });

  it("writes encrypted, reads back, and only writes when changed", async () => {
    const path = join(dir, "c.bin");
    const prot = new FakeProtector();
    const plugin = new EncryptedFileCachePlugin(path, prot);
    await plugin.afterCacheAccess(ctx({ data: "unchanged" }, false));
    expect(prot.protects).toBe(0);

    await plugin.afterCacheAccess(ctx({ data: '{"secret":"refresh-token"}' }, true));
    const onDisk = await readFile(path, "utf8");
    expect(onDisk).not.toContain("refresh-token");

    const fresh = new EncryptedFileCachePlugin(path, new FakeProtector());
    const state = { data: "" };
    await fresh.beforeCacheAccess(ctx(state, false));
    expect(state.data).toBe('{"secret":"refresh-token"}');
  });

  it("decrypts once and serves later reads from memory", async () => {
    const path = join(dir, "c.bin");
    const prot = new FakeProtector();
    const plugin = new EncryptedFileCachePlugin(path, prot);
    await plugin.afterCacheAccess(ctx({ data: "v1" }, true));
    for (let i = 0; i < 5; i++) await plugin.beforeCacheAccess(ctx({ data: "" }, false));
    expect(prot.unprotects).toBe(0); // the write already populated memory
  });

  it("reloads when another process rewrites the file", async () => {
    const path = join(dir, "c.bin");
    const server = new EncryptedFileCachePlugin(path, new FakeProtector());
    await server.afterCacheAccess(ctx({ data: "old" }, true));
    await new Promise((r) => setTimeout(r, 20)); // ensure a different mtime
    await new EncryptedFileCachePlugin(path, new FakeProtector()).afterCacheAccess(ctx({ data: "new" }, true));
    const state = { data: "" };
    await server.beforeCacheAccess(ctx(state, false));
    expect(state.data).toBe("new");
  });
});

describe.runIf(process.platform === "win32")("DpapiProtector (Windows only)", () => {
  it("round-trips and does not store plaintext", async () => {
    const p = new DpapiProtector();
    const plain = Buffer.from("refresh-token-value");
    const blob = await p.protect(plain);
    expect(blob.includes(plain)).toBe(false);
    expect((await p.unprotect(blob)).toString()).toBe("refresh-token-value");
  });
});

describe("openSignInUrl", () => {
  it("refuses anything but Microsoft's login host", () => {
    expect(() => openSignInUrl("https://evil.example.com/login")).toThrow(/unexpected/);
    expect(() => openSignInUrl("http://login.microsoftonline.com/x")).toThrow(/unexpected/);
    expect(() => openSignInUrl("https://login.microsoftonline.com.evil.com/x")).toThrow(/unexpected/);
  });
});
