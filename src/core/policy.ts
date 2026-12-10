/**
 * Folder-scope policy: the ONLY thing standing between the model and the rest of the
 * mailbox. Provider permissions (Graph Mail.ReadWrite, Gmail scopes) are mailbox-wide.
 *
 * Rules:
 *  - The allowed set is each configured root folder plus every descendant, walked live from the
 *    provider (cached for a short TTL). A folder moved out of the tree drops out on the
 *    next refresh.
 *  - Anything not in the set is denied. Errors while building the set deny everything
 *    (fail closed); a partial tree is never used.
 */

export interface Folder {
  id: string;
  name: string;
  parentId: string | null;
  totalCount?: number;
  unreadCount?: number;
}

export interface FolderSource {
  /** Returns null if the folder does not exist. */
  getFolder(id: string): Promise<Folder | null>;
  listChildFolders(id: string): Promise<Folder[]>;
}

export interface RootFolder {
  id: string;
  /** Display path of the root as configured, e.g. "Inbox/AI". */
  label: string;
}

export interface AllowedFolder extends Folder {
  /** Display path starting at the configured root, e.g. "Inbox/AI/Errors". */
  path: string;
  depth: number;
}

/** Raised when a request falls outside the allowed scope. Safe to show the model. */
export class ScopeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ScopeError";
  }
}

export interface ScopePolicyOptions {
  /** How long a computed tree is trusted. Default 15 s. */
  ttlMs?: number;
  /** Minimum gap between refresh-on-miss rebuilds (limits load from bogus IDs). Default 2 s. */
  missRefreshMs?: number;
  /** Refuse to operate on trees larger than this (fail closed). Default 500. */
  maxFolders?: number;
  /** Refuse trees deeper than this (fail closed). Default 20. */
  maxDepth?: number;
  now?: () => number;
}

export class ScopePolicy {
  private cache: { at: number; folders: Map<string, AllowedFolder> } | null = null;
  private inflight: Promise<Map<string, AllowedFolder>> | null = null;
  private readonly ttlMs: number;
  private readonly maxFolders: number;
  private readonly missRefreshMs: number;
  private readonly maxDepth: number;
  private readonly now: () => number;

  readonly roots: readonly RootFolder[];

  constructor(
    private readonly source: FolderSource,
    roots: RootFolder | readonly RootFolder[],
    opts: ScopePolicyOptions = {},
  ) {
    const list = Array.isArray(roots) ? [...roots] : [roots as RootFolder];
    if (list.length === 0 || list.some((r) => !r.id)) throw new Error("ScopePolicy requires root folder ids");
    this.roots = list;
    this.ttlMs = opts.ttlMs ?? 15_000;
    this.maxFolders = opts.maxFolders ?? 500;
    this.missRefreshMs = opts.missRefreshMs ?? 2_000;
    this.maxDepth = opts.maxDepth ?? 20;
    this.now = opts.now ?? Date.now;
  }

  /**
   * Whether one more subfolder under `parent` keeps the tree safely inside the limits.
   * Returns true, or a reason to show the model. Leaves headroom for folders users
   * create in Outlook.
   */
  async roomForChild(parent: AllowedFolder): Promise<true | string> {
    const folders = await this.allowedFolders();
    if (folders.size >= this.maxFolders - 10) {
      return `The allowed folder tree already has ${folders.size} folders; not creating more.`;
    }
    if (parent.depth + 1 >= this.maxDepth - 1) return "Folders can't be nested that deep.";
    return true;
  }

  /** Drop the cached tree, e.g. after creating a folder. */
  invalidate(): void {
    this.cache = null;
  }

  async allowedFolders(): Promise<Map<string, AllowedFolder>> {
    if (this.cache && this.now() - this.cache.at < this.ttlMs) return this.cache.folders;
    return this.refresh();
  }

  /**
   * Throws ScopeError unless `folderId` is a root or a descendant of one.
   * On a cache miss the tree is rebuilt once before denying (at most every
   * missRefreshMs), so folders created in Outlook a moment ago are found.
   */
  async assertFolder(folderId: string | null | undefined): Promise<AllowedFolder> {
    if (!folderId) throw new ScopeError("Folder is outside the allowed folders.");
    let folders = await this.allowedFolders();
    let hit = folders.get(folderId);
    if (!hit && (!this.cache || this.now() - this.cache.at >= this.missRefreshMs)) {
      folders = await this.refresh();
      hit = folders.get(folderId);
    }
    if (!hit) throw new ScopeError("Folder is outside the allowed folders.");
    return hit;
  }

  private refresh(): Promise<Map<string, AllowedFolder>> {
    if (!this.inflight) {
      this.inflight = this.build()
        .then((folders) => {
          this.cache = { at: this.now(), folders };
          return folders;
        })
        .catch((err) => {
          this.cache = null; // fail closed: never keep a stale tree after an error
          throw err;
        })
        .finally(() => {
          this.inflight = null;
        });
    }
    return this.inflight;
  }

  private async build(): Promise<Map<string, AllowedFolder>> {
    const out = new Map<string, AllowedFolder>();
    // Every root must exist: a missing one fails the whole tree (closed), never a partial set.
    for (const { id, label } of this.roots) {
      const root = await this.source.getFolder(id);
      if (!root) {
        throw new ScopeError(
          `The allowed folder "${label}" no longer exists. Ask your IT provider to check the configuration.`,
        );
      }
      if (root.id !== id) {
        throw new ScopeError("Root folder id mismatch; refusing to continue.");
      }
      // A root that lies inside an earlier root's tree is already allowed. Never a widening:
      // only folders under a configured root are ever added.
      if (out.has(root.id)) continue;
      const entry: AllowedFolder = { ...root, path: label, depth: 0 };
      out.set(root.id, entry);
      await this.walk(entry, out);
    }
    return out;
  }

  private async walk(start: AllowedFolder, out: Map<string, AllowedFolder>): Promise<void> {
    const queue: AllowedFolder[] = [start];
    while (queue.length > 0) {
      const parent = queue.shift()!;
      const children = await this.source.listChildFolders(parent.id);
      for (const child of children) {
        // Already taken in (nested roots, or a loop): keep the first entry, never walk twice.
        if (out.has(child.id)) continue;
        if (child.parentId !== null && child.parentId !== parent.id) {
          // Provider returned a folder that does not claim this parent. Don't trust it.
          continue;
        }
        const depth = parent.depth + 1;
        if (depth > this.maxDepth) {
          throw new ScopeError(`Allowed folder tree is deeper than ${this.maxDepth} levels.`);
        }
        const entry: AllowedFolder = { ...child, path: `${parent.path}/${child.name}`, depth };
        out.set(child.id, entry);
        if (out.size > this.maxFolders) {
          throw new ScopeError(`Allowed folder tree has more than ${this.maxFolders} folders.`);
        }
        queue.push(entry);
      }
    }
  }
}
