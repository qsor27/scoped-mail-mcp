import { describe, expect, it } from "vitest";
import type { AccountInfo } from "@azure/msal-node";
import { M365Auth, SignInRequiredError } from "../src/providers/m365/auth.js";
import type { Config } from "../src/config.js";

const cfg = {
  tenantId: "11111111-1111-1111-1111-111111111111",
  clientId: "22222222-2222-2222-2222-222222222222",
  account: "user@client.com",
} as Config;

const acct = (username: string, tenantId = cfg.tenantId) => ({ username, tenantId, homeAccountId: username }) as AccountInfo;

/** Minimal stand-in for MSAL's PublicClientApplication. */
function fakePca() {
  const state = { accounts: [] as AccountInfo[], interactiveCalls: 0, finish: (_a: AccountInfo) => {} };
  const pca = {
    getTokenCache: () => ({
      getAllAccounts: async () => state.accounts,
      removeAccount: async (a: AccountInfo) => {
        state.accounts = state.accounts.filter((x) => x !== a);
      },
    }),
    acquireTokenSilent: async () => ({ accessToken: "token-123" }),
    acquireTokenInteractive: () => {
      state.interactiveCalls++;
      return new Promise((resolve) => {
        state.finish = (a: AccountInfo) => {
          state.accounts.push(a);
          resolve({ account: a });
        };
      });
    },
  };
  // The constructor is private in TypeScript; tests build the object directly.
  const auth = new (M365Auth as unknown as new (p: unknown, c: Config) => M365Auth)(pca, cfg);
  return { auth, state };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("on-demand sign-in (server mode)", () => {
  it("opens one sign-in at a time and succeeds once the user signs in", async () => {
    const { auth, state } = fakePca();
    await expect(auth.getTokenWithSignIn()).rejects.toThrow(/sign-in page has opened.*user@client\.com/);
    await expect(auth.getTokenWithSignIn()).rejects.toThrow(/Waiting for user@client\.com/);
    await expect(auth.getTokenWithSignIn()).rejects.toBeInstanceOf(SignInRequiredError);
    expect(state.interactiveCalls).toBe(1);

    state.finish(acct("user@client.com"));
    await flush();
    await expect(auth.getTokenWithSignIn()).resolves.toBe("token-123");
    expect(state.interactiveCalls).toBe(1);
  });

  it("discards a sign-in as the wrong account and reports it", async () => {
    const { auth, state } = fakePca();
    await expect(auth.getTokenWithSignIn()).rejects.toThrow(/has opened/);
    state.finish(acct("someone.else@client.com"));
    await flush();
    await expect(auth.getTokenWithSignIn()).rejects.toThrow(/did not complete: Signed in as someone\.else@client\.com/);
    expect(state.accounts).toEqual([]); // wrong account removed from the cache
    expect(state.interactiveCalls).toBe(1); // no new browser within the retry delay
  });

  it("refuses the right username in the wrong tenant", async () => {
    const { auth, state } = fakePca();
    await expect(auth.getTokenWithSignIn()).rejects.toThrow(/has opened/);
    state.finish(acct("user@client.com", "99999999-9999-9999-9999-999999999999"));
    await flush();
    await expect(auth.getTokenWithSignIn()).rejects.toThrow(/did not complete/);
  });

  it("CLI getToken never starts a sign-in", async () => {
    const { auth, state } = fakePca();
    await expect(auth.getToken()).rejects.toThrow(/Not signed in/);
    expect(state.interactiveCalls).toBe(0);
  });
});
