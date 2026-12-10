# scoped-mail-mcp

An MCP server that gives AI assistants (Claude, ChatGPT) access to **only the mailbox
folders a user explicitly approves** — e.g. `Inbox/ClaudeProcessing`, or several such
folders — instead of the whole mailbox.

**Status: pre-release (v0.2).** Microsoft 365 on Windows. The core (install, sign-in,
Claude Desktop, folder-scoped reading and drafts) has been tested against a real
tenant; the RMM scripts (Syncro, Tactical RMM) are new and not yet field-tested.
Design and threat model: [docs/specs/00-design.md](docs/specs/00-design.md).

Setup guides (MSP):
1. [Register the Entra app in the client tenant](docs/setup/01-entra-app.md)
2. [Install on a client Windows PC](docs/setup/02-windows-install.md) (manual)
3. [Deploy with an RMM: Syncro, Tactical RMM](docs/setup/03-rmm-deployment.md)
4. [Workflows: Claude skills and MCP prompts](docs/setup/04-skills-and-prompts.md) (optional)

## Why

Microsoft Graph (`Mail.Read`, `Mail.ReadWrite`) and the Gmail API scopes are
mailbox-wide. Exchange RBAC for Applications can restrict an app to specific
*mailboxes*, but not to *folders*. Existing connectors therefore expose the entire
mailbox to the model.

This server holds the provider token itself and exposes only tools that operate inside
an allowlist of folders (M365) or labels (Google). Every request is checked server-side;
the model never sees the token.

## Providers

| Provider | Status | Scope unit |
|---|---|---|
| Microsoft 365 (Graph) | v1 target | Mail folder (by ID, resolved from path) |
| Google Workspace (Gmail) | later | Label |

## v1 capabilities (inside the allowed folder tree only)

- List folders and messages, search, read messages and attachments
- Create reply **drafts** — never send
- Move messages and create subfolders within the tree (e.g. `AI/Errors`, `AI/Done`)
- Never delete; never reach mail outside the tree
- Ready-made workflows as MCP prompts and Claude skills: process the folder, draft a
  reply in the house style, check an email for phishing and payment fraud

## Deployment

Runs locally on the client's computer (stdio MCP). No hosted component — mail goes
straight from Microsoft 365 to the local server to the desktop AI app.

## Clients

- **Claude Desktop** — primary target
- **ChatGPT desktop app** — local MCP supported (verify)
- Claude Code / Cowork / Codex — work, but have shell access, so the limit is weaker
  there (see design spec)

## Development

```bash
npm ci
npm test            # policy + M365 scope tests against an in-memory fake Graph
npm run release     # typecheck + tests + single-file bundle zip in release/
```

The scope-enforcement code is `src/core/policy.ts` and the `assert*` helpers in
`src/providers/m365/mail.ts`. Changes there need matching tests.

This GitHub repository is a public mirror: development happens in a private upstream
repository, and each release is published here as one commit plus a GitHub release
with the same zip. Issues and pull requests are welcome here; accepted changes are
merged upstream (with credit) and arrive with the next release. Maintainers release
with `scripts/release.sh`, which publishes upstream first, then here.

## Security

See [SECURITY.md](SECURITY.md) for how to report a vulnerability and the known limits.

## License

[Apache License 2.0](LICENSE)
