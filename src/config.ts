import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import * as z from "zod/v4";

const guid = z.string().regex(/^[0-9a-fA-F-]{36}$/, "must be a GUID");

export const ConfigSchema = z
  .object({
    /** Entra tenant ID of the client organization. */
    tenantId: guid,
    /** Application (client) ID of the Entra app registration. */
    clientId: guid,
    /** The mailbox user this install is for. Sign-in as anyone else is refused. */
    account: z.email(),
    /**
     * Roots of the allowed tree, e.g. ["Inbox/AI", "Inbox/Invoices"]. All subfolders of
     * each are included. Separate levels with / or \\. Use this or rootFolder, not both.
     */
    rootFolders: z.array(z.string().trim().min(1).max(1024)).min(1).max(20).optional(),
    /** A single root, e.g. "Inbox/AI". Same as rootFolders with one entry. */
    rootFolder: z.string().trim().min(1).max(1024).optional(),
    capabilities: z
      .object({
        /** create_reply_draft */
        drafts: z.boolean().default(true),
        /** move_message, create_folder, update_message */
        organize: z.boolean().default(true),
      })
      .strict()
      .default({ drafts: true, organize: true }),
    limits: z
      .object({
        maxAttachmentBytes: z.number().int().positive().default(5 * 1024 * 1024),
        maxBodyChars: z.number().int().positive().default(100_000),
      })
      .strict()
      .default({ maxAttachmentBytes: 5 * 1024 * 1024, maxBodyChars: 100_000 }),
    /**
     * When not signed in, the server opens the Microsoft sign-in page itself the first
     * time a tool is used (needed for RMM deployment). Set false to require "login".
     */
    signInOnDemand: z.boolean().default(true),
    /** Where the encrypted token cache and audit log live. Default: per-user app data. */
    dataDir: z.string().optional(),
    /** Dev only (Linux without a keyring). Never set on client machines. */
    allowPlaintextTokenCacheOnLinux: z.boolean().default(false),
  })
  .strict()
  .superRefine((c, ctx) => {
    if ((c.rootFolder === undefined) === (c.rootFolders === undefined)) {
      ctx.addIssue({ code: "custom", path: ["rootFolders"], message: "set rootFolders (or rootFolder), not both and not neither" });
    }
  });

type ParsedConfig = z.infer<typeof ConfigSchema>;
export type Config = Omit<ParsedConfig, "rootFolder" | "rootFolders"> & {
  /** The configured roots, at least one, duplicates removed. */
  rootFolders: string[];
  dataDir: string;
  configPath: string;
};

/** Normalize a parsed config: one list of roots, defaults filled in. */
export function finishConfig(parsed: ParsedConfig, configPath: string): Config {
  const { rootFolder, rootFolders, ...rest } = parsed;
  const roots = [...new Set(rootFolders ?? [rootFolder!])];
  return { ...rest, rootFolders: roots, dataDir: parsed.dataDir ?? defaultDataDir(), configPath };
}

export function defaultConfigPath(): string {
  if (process.platform === "win32") {
    const programData = process.env.ProgramData ?? "C:\\ProgramData";
    return join(programData, "ScopedMailMcp", "config.json");
  }
  return join(homedir(), ".config", "scoped-mail-mcp", "config.json");
}

export function defaultDataDir(): string {
  if (process.platform === "win32") {
    const local = process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local");
    return join(local, "ScopedMailMcp");
  }
  return join(homedir(), ".local", "share", "scoped-mail-mcp");
}

export async function loadConfig(path = defaultConfigPath()): Promise<Config> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (err) {
    throw new Error(`Cannot read config file ${path}: ${(err as Error).message}`);
  }
  let json: unknown;
  try {
    json = JSON.parse(raw.replace(/^\uFEFF/, "")); // tolerate BOM from Windows editors
  } catch (err) {
    throw new Error(`Config file ${path} is not valid JSON: ${(err as Error).message}`);
  }
  const parsed = ConfigSchema.safeParse(json);
  if (!parsed.success) {
    throw new Error(`Config file ${path} is invalid:\n${z.prettifyError(parsed.error)}`);
  }
  return finishConfig(parsed.data, path);
}

/**
 * On Windows, once the admin-protected machine config exists it is the only config.
 * --config / SCOPED_MAIL_CONFIG come from user-writable places (the AI app's own
 * config, the user's environment), so they must not be able to swap in a wider scope.
 */
export function chooseConfigPath(
  requested: string | undefined,
  machinePath = defaultConfigPath(),
  isWindows = process.platform === "win32",
  exists: (p: string) => boolean = existsSync,
): string {
  if (!requested) return machinePath;
  if (isWindows && exists(machinePath) && resolve(requested).toLowerCase() !== resolve(machinePath).toLowerCase()) {
    throw new Error(`The machine config ${machinePath} is installed; other config files are not allowed.`);
  }
  return requested;
}
