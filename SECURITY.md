# Security policy

scoped-mail-mcp exists to keep AI assistants inside one mailbox folder tree, so bugs
that weaken that boundary are treated as security issues.

## Reporting a vulnerability

Please report privately via GitHub: **Security → Report a vulnerability** on this
repository. Don't open a public issue for anything that could let an assistant read,
change or learn about mail outside the allowed folders, leak tokens, or raise
privileges during install.

Include the version (`scoped-mail-mcp.mjs` prints it on start), steps to reproduce,
and the relevant `audit.log` lines (they contain no mail content). You should get a
first response within a week.

## In scope

- Access to, or inference about, mail outside the configured folder tree through any
  MCP tool (including via prompt injection in email content).
- Use of model-supplied input to reach other Graph endpoints or mailboxes.
- Markup, links or attributes getting into reply drafts beyond the documented allowlist.
- Token exposure (logs, errors, files, command lines) or weak token storage.
- Privilege escalation or scope widening through the install/RMM scripts.
- Fail-open behaviour: any error path that allows instead of denies.

## Known, accepted limits

These are documented design limits, not vulnerabilities:

- Microsoft Graph's `Mail.ReadWrite` grant is mailbox-wide; this server is the folder
  boundary. A process running as the same Windows user (e.g. an agent with shell
  access such as Claude Code) can read the user's DPAPI-protected token and call Graph
  directly.
- Content the assistant reads inside the allowed tree is sent to the model provider.
- Plain-text URLs in reply drafts are auto-linked by mail clients. Drafts are never
  sent automatically.

See [docs/specs/00-design.md](docs/specs/00-design.md) for the threat model.
