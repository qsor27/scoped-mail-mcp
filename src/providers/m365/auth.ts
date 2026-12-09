import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import {
  InteractionRequiredAuthError,
  PublicClientApplication,
  type AccountInfo,
  type ICachePlugin,
} from "@azure/msal-node";
import type { Config } from "../../config.js";
import { openSignInUrl } from "./browser.js";
import { DpapiProtector, EncryptedFileCachePlugin, PlaintextProtector } from "./tokenCache.js";

export const GRAPH_SCOPES = ["https://graph.microsoft.com/Mail.ReadWrite", "https://graph.microsoft.com/User.Read"];

export class NotSignedInError extends Error {
  constructor(account: string) {
    super(
      `Not signed in as ${account}. On this computer, run "scoped-mail-mcp login" (see the install guide), then try again.`,
    );
    this.name = "NotSignedInError";
  }
}

/** Shown to the model (and so the user) while on-demand sign-in is pending or failed. */
export class SignInRequiredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SignInRequiredError";
  }
}

const SIGN_IN_TIMEOUT_MS = 10 * 60_000;
const SIGN_IN_RETRY_AFTER_MS = 30_000;

/**
 * Delegated sign-in for one configured user. Tokens are cached on disk encrypted
 * with the OS credential store (DPAPI on Windows, scoped to the current user).
 */
export class M365Auth {
  private pendingSignIn: Promise<void> | null = null;
  private lastSignInFailure: { at: number; message: string } | null = null;

  private constructor(
    private readonly pca: PublicClientApplication,
    private readonly cfg: Config,
  ) {}

  static async create(cfg: Config): Promise<M365Auth> {
    await mkdir(cfg.dataDir, { recursive: true });
    const pca = new PublicClientApplication({
      auth: {
        clientId: cfg.clientId,
        authority: `https://login.microsoftonline.com/${cfg.tenantId}`,
      },
      cache: { cachePlugin: await createCachePlugin(cfg) },
    });
    return new M365Auth(pca, cfg);
  }

  private async findAccount(): Promise<AccountInfo | undefined> {
    const accounts = await this.pca.getTokenCache().getAllAccounts();
    return accounts.find((a) => this.isConfiguredAccount(a));
  }

  private isConfiguredAccount(a: AccountInfo): boolean {
    return (
      a.username.toLowerCase() === this.cfg.account.toLowerCase() &&
      a.tenantId.toLowerCase() === this.cfg.tenantId.toLowerCase()
    );
  }

  /** Silent only: never opens a browser. Used by the CLI commands. */
  async getToken(): Promise<string> {
    const account = await this.findAccount();
    if (!account) throw new NotSignedInError(this.cfg.account);
    try {
      const res = await this.pca.acquireTokenSilent({ account, scopes: GRAPH_SCOPES });
      return res.accessToken;
    } catch (err) {
      if (err instanceof InteractionRequiredAuthError) throw new NotSignedInError(this.cfg.account);
      throw err;
    }
  }

  /**
   * For the MCP server: silent if possible; otherwise opens the Microsoft sign-in page in
   * the user's browser (once at a time) and tells the model to ask again afterwards.
   * This is what lets RMM tools deploy without anyone running a sign-in script: the
   * user signs in the first time Claude uses the mailbox.
   */
  async getTokenWithSignIn(): Promise<string> {
    try {
      return await this.getToken();
    } catch (err) {
      if (!(err instanceof NotSignedInError)) throw err;
    }
    const who = this.cfg.account;
    if (this.pendingSignIn) {
      throw new SignInRequiredError(
        `Waiting for ${who} to finish signing in to Microsoft 365 in the browser window that opened. After signing in, ask again.`,
      );
    }
    const failed = this.lastSignInFailure;
    if (failed && Date.now() - failed.at < SIGN_IN_RETRY_AFTER_MS) {
      throw new SignInRequiredError(`Microsoft 365 sign-in did not complete: ${failed.message} Ask again in a moment to retry.`);
    }
    this.startSignIn();
    throw new SignInRequiredError(
      `A Microsoft 365 sign-in page has opened in the browser. Sign in as ${who}, then ask again.`,
    );
  }

  private startSignIn(): void {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("Sign-in timed out.")), SIGN_IN_TIMEOUT_MS);
    });
    // stdout carries the MCP protocol in server mode, so progress goes to stderr.
    const log = (line: string) => process.stderr.write(line + "\n");
    this.pendingSignIn = Promise.race([this.login(log, "Signed in. You can close this window and return to Claude."), timeout])
      .then(() => {
        this.lastSignInFailure = null;
      })
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        this.lastSignInFailure = { at: Date.now(), message: message.endsWith(".") ? message : `${message}.` };
        log(`sign-in failed: ${message}`);
      })
      .finally(() => {
        clearTimeout(timer);
        this.pendingSignIn = null;
      });
  }

  /** Interactive browser sign-in. */
  async login(
    log: (line: string) => void = (line) => console.log(line),
    successText = "Signed in. You can close this window and return to the installer.",
  ): Promise<AccountInfo> {
    const res = await this.pca.acquireTokenInteractive({
      scopes: GRAPH_SCOPES,
      loginHint: this.cfg.account,
      prompt: "select_account",
      openBrowser: async (url) => {
        log(`If the browser does not open, paste this address into it:\n${url}\n`);
        openSignInUrl(url);
      },
      successTemplate: successText,
      errorTemplate: "Sign-in failed: {error}. Close this window and try again.",
    });
    const account = res.account;
    if (!account || !this.isConfiguredAccount(account)) {
      if (account) await this.pca.getTokenCache().removeAccount(account);
      throw new Error(
        `Signed in as ${account?.username ?? "unknown"}, but this install is configured for ${this.cfg.account}. Sign-in discarded.`,
      );
    }
    return account;
  }

  async logout(): Promise<number> {
    const cache = this.pca.getTokenCache();
    const accounts = await cache.getAllAccounts();
    for (const a of accounts) await cache.removeAccount(a);
    return accounts.length;
  }
}

/**
 * Windows: DPAPI-encrypted file. Linux dev boxes may opt in to an unencrypted file.
 * Anything else is refused rather than silently storing tokens in the clear.
 */
async function createCachePlugin(cfg: Config): Promise<ICachePlugin> {
  const path = join(cfg.dataDir, "msal-cache.bin");
  if (process.platform === "win32") return new EncryptedFileCachePlugin(path, new DpapiProtector());
  if (process.platform === "linux" && cfg.allowPlaintextTokenCacheOnLinux) {
    return new EncryptedFileCachePlugin(path, new PlaintextProtector());
  }
  throw new Error("Token storage is only supported on Windows (set allowPlaintextTokenCacheOnLinux for development).");
}
