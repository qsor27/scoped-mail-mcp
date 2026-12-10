import { describe, expect, it } from "vitest";
import { ScopeError, ScopePolicy, type Folder, type FolderSource } from "../src/core/policy.js";

class MapSource implements FolderSource {
  failNext = false;
  constructor(public folders: Map<string, Folder>) {}
  async getFolder(id: string) {
    return this.folders.get(id) ?? null;
  }
  async listChildFolders(id: string) {
    if (this.failNext) {
      this.failNext = false;
      throw new Error("network down");
    }
    return [...this.folders.values()].filter((f) => f.parentId === id);
  }
}

function tree() {
  const m = new Map<string, Folder>();
  const add = (id: string, parentId: string | null) => m.set(id, { id, name: id, parentId });
  add("inbox", null);
  add("ai", "inbox");
  add("errors", "ai");
  add("deep", "errors");
  add("secret", "inbox");
  return new MapSource(m);
}

describe("ScopePolicy", () => {
  it("allows the root and every descendant, nothing else", async () => {
    const p = new ScopePolicy(tree(), { id: "ai", label: "Inbox/AI" });
    const allowed = await p.allowedFolders();
    expect([...allowed.keys()].sort()).toEqual(["ai", "deep", "errors"]);
    expect((await p.assertFolder("deep")).path).toBe("Inbox/AI/errors/deep");
    await expect(p.assertFolder("secret")).rejects.toBeInstanceOf(ScopeError);
    await expect(p.assertFolder("inbox")).rejects.toBeInstanceOf(ScopeError);
    await expect(p.assertFolder(undefined)).rejects.toBeInstanceOf(ScopeError);
    await expect(p.assertFolder("")).rejects.toBeInstanceOf(ScopeError);
  });

  it("drops a folder moved out of the tree once the cache expires", async () => {
    let now = 0;
    const src = tree();
    const p = new ScopePolicy(src, { id: "ai", label: "AI" }, { ttlMs: 1000, now: () => now });
    await p.assertFolder("errors");
    src.folders.get("errors")!.parentId = "inbox"; // user drags Errors out of AI
    now = 1001;
    await expect(p.assertFolder("errors")).rejects.toBeInstanceOf(ScopeError);
    await expect(p.assertFolder("deep")).rejects.toBeInstanceOf(ScopeError);
  });

  it("finds a newly created subfolder by refreshing on a miss", async () => {
    let now = 0;
    const src = tree();
    const p = new ScopePolicy(src, { id: "ai", label: "AI" }, { ttlMs: 60_000, now: () => now });
    await p.allowedFolders();
    src.folders.set("new", { id: "new", name: "new", parentId: "ai" });
    now = 2_000;
    expect((await p.assertFolder("new")).path).toBe("AI/new");
  });

  it("rate-limits rebuilds triggered by unknown folder IDs", async () => {
    let now = 0;
    let walks = 0;
    const src = tree();
    const orig = src.listChildFolders.bind(src);
    src.listChildFolders = async (id) => {
      if (id === "ai") walks++;
      return orig(id);
    };
    const p = new ScopePolicy(src, { id: "ai", label: "AI" }, { ttlMs: 60_000, now: () => now });
    await p.allowedFolders();
    for (let i = 0; i < 20; i++) await expect(p.assertFolder(`bogus${i}`)).rejects.toBeInstanceOf(ScopeError);
    expect(walks).toBe(1);
    now = 2_000;
    await expect(p.assertFolder("bogus")).rejects.toBeInstanceOf(ScopeError);
    expect(walks).toBe(2);
  });

  it("fails closed when the root folder is gone", async () => {
    const src = tree();
    src.folders.delete("ai");
    const p = new ScopePolicy(src, { id: "ai", label: "AI" });
    await expect(p.assertFolder("ai")).rejects.toThrow(/no longer exists/);
  });

  it("fails closed on provider errors and does not keep a stale tree", async () => {
    let now = 0;
    const src = tree();
    const p = new ScopePolicy(src, { id: "ai", label: "AI" }, { ttlMs: 1000, now: () => now });
    await p.allowedFolders();
    now = 2000;
    src.failNext = true;
    await expect(p.assertFolder("ai")).rejects.toThrow(/network down/);
    // recovers on next call with a fresh tree
    expect((await p.assertFolder("ai")).id).toBe("ai");
  });

  it("refuses oversized and overly deep trees", async () => {
    const src = tree();
    for (let i = 0; i < 10; i++) src.folders.set(`x${i}`, { id: `x${i}`, name: `x${i}`, parentId: "ai" });
    await expect(new ScopePolicy(src, { id: "ai", label: "AI" }, { maxFolders: 5 }).allowedFolders()).rejects.toThrow(/more than 5/);
    await expect(new ScopePolicy(tree(), { id: "ai", label: "AI" }, { maxDepth: 1 }).allowedFolders()).rejects.toThrow(/deeper/);
  });

  it("ignores children whose parentId does not match the parent being walked", async () => {
    const src: FolderSource = {
      async getFolder(id) {
        return id === "ai" ? { id: "ai", name: "AI", parentId: "inbox" } : null;
      },
      async listChildFolders(id) {
        return id === "ai" ? [{ id: "secret", name: "Secret", parentId: "inbox" }] : [];
      },
    };
    const p = new ScopePolicy(src, { id: "ai", label: "AI" });
    await expect(p.assertFolder("secret")).rejects.toBeInstanceOf(ScopeError);
  });
});

describe("roomForChild", () => {
  it("refuses new folders near the size and depth limits", async () => {
    const src = tree();
    const p = new ScopePolicy(src, { id: "ai", label: "AI" }, { maxFolders: 14, maxDepth: 5 });
    const ai = await p.assertFolder("ai");
    expect(await p.roomForChild(ai)).toBe(true); // 3 folders, limit 14-10=4
    src.folders.set("x", { id: "x", name: "x", parentId: "ai" });
    p.invalidate();
    expect(await p.roomForChild(ai)).toMatch(/already has 4 folders/);
    const deep = await p.assertFolder("deep"); // depth 2; 2+1 >= 5-1? no
    const p2 = new ScopePolicy(tree(), { id: "ai", label: "AI" }, { maxDepth: 4 });
    expect(await p2.roomForChild(await p2.assertFolder("deep"))).toMatch(/nested/);
    expect(deep.depth).toBe(2);
  });
});
