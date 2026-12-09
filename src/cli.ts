#!/usr/bin/env node
/**
 * scoped-mail-mcp <command> [--config <path>]
 *
 *   serve   Run the MCP server on stdio (what Claude Desktop / ChatGPT desktop launch)
 *   login   Sign in the configured mailbox user in the browser
 *   check   Verify config, sign-in and folder access; print the allowed tree
 *   logout  Remove cached sign-in
 */
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { join } from "node:path";
import { FileAuditLog } from "./core/audit.js";
import { ScopePolicy } from "./core/policy.js";
import { chooseConfigPath, loadConfig, type Config } from "./config.js";
import { M365Auth } from "./providers/m365/auth.js";
import { GraphClient } from "./providers/m365/graph.js";
import { GraphFolderSource, M365Mail, resolveFolderPath } from "./providers/m365/mail.js";
import { buildServer } from "./server.js";
import type { MailProvider } from "./core/mail.js";

declare const __SMM_VERSION__: string | undefined;
const VERSION = typeof __SMM_VERSION__ === "string" ? __SMM_VERSION__ : "dev";

function parseArgs(argv: string[]): { command: string; configPath: string } {
  let command = "serve";
  let requested = process.env.SCOPED_MAIL_CONFIG;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--config") requested = argv[++i] ?? requested;
    else if (a === "--help" || a === "-h") command = "help";
    else if (!a.startsWith("-")) command = a;
  }
  return { command, configPath: chooseConfigPath(requested) };
}


async function setup(cfg: Config, command: string) {
  const auth = await M365Auth.create(cfg);
  const onDemand = command === "serve" && cfg.signInOnDemand;
  const graph = new GraphClient(() => (onDemand ? auth.getTokenWithSignIn() : auth.getToken()));
  return { auth, graph };
}

async function openMailbox(cfg: Config, graph: GraphClient) {
  const root = await resolveFolderPath(graph, cfg.rootFolder);
  const policy = new ScopePolicy(new GraphFolderSource(graph), root.id, cfg.rootFolder);
  const mail = new M365Mail(graph, policy, cfg.limits);
  return { root, policy, mail };
}

function lazyMailbox(open: () => Promise<MailProvider>): MailProvider {
  let pending: Promise<MailProvider> | null = null;
  const get = () => {
    pending ??= open().catch((err) => {
      pending = null; // retry on the next call
      throw err;
    });
    return pending;
  };
  return new Proxy({} as MailProvider, {
    get: (_t, prop: keyof MailProvider | "then") =>
      prop === "then"
        ? undefined // not a thenable
        : async (...args: unknown[]) => {
        const m = await get();
        return (m[prop] as (...a: unknown[]) => unknown).apply(m, args);
      },
  });
}

async function main(): Promise<void> {
  const { command, configPath } = parseArgs(process.argv.slice(2));
  if (command === "help") {
    process.stdout.write("Usage: scoped-mail-mcp <serve|login|check|logout> [--config <path>]\n");
    return;
  }
  const cfg = await loadConfig(configPath);
  const { auth, graph } = await setup(cfg, command);

  switch (command) {
    case "serve": {
      // stdout belongs to the MCP protocol: all logging goes to stderr.
      // Open the mailbox lazily so the server still starts (and can explain the
      // problem to the user) when sign-in is missing or the root folder is gone.
      const mail = lazyMailbox(() => openMailbox(cfg, graph).then((m) => m.mail));
      const audit = new FileAuditLog(join(cfg.dataDir, "audit.log"));
      const server = buildServer(mail, audit, {
        version: VERSION,
        rootLabel: cfg.rootFolder,
        capabilities: cfg.capabilities,
      });
      await server.connect(new StdioServerTransport());
      // When the AI app quits it closes our stdin. Exit then, even if a browser
      // sign-in is still pending (its local listener would otherwise keep us alive).
      process.stdin.on("end", () => process.exit(0));
      process.stdin.on("close", () => process.exit(0));
      process.stderr.write(`scoped-mail-mcp ${VERSION} serving ${cfg.account} → ${cfg.rootFolder}\n`);
      return;
    }
    case "login": {
      console.log(`Opening browser to sign in ${cfg.account} ...`);
      const account = await auth.login();
      console.log(`Signed in as ${account.username}.`);
      return;
    }
    case "check": {
      console.log(`Config:  ${cfg.configPath}`);
      console.log(`Account: ${cfg.account}`);
      await auth.getToken();
      console.log("Sign-in: OK");
      const { mail } = await openMailbox(cfg, graph);
      const folders = await mail.listFolders();
      console.log(`Allowed folders (${folders.length}):`);
      for (const f of folders) console.log(`  ${f.path}  (${f.totalCount ?? "?"} messages)`);
      return;
    }
    case "logout": {
      const n = await auth.logout();
      console.log(`Removed ${n} cached account(s).`);
      return;
    }
    default:
      throw new Error(`Unknown command "${command}". Use serve, login, check or logout.`);
  }
}

main().catch((err) => {
  process.stderr.write(`scoped-mail-mcp: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
