# 00 — Design

Status: v0.1 implemented (M365) · 2026-12-08 (rev 3)

## Goal

MSP clients want to use Claude / ChatGPT on their mailbox without handing the model
their entire mail history. This server runs **on the client's own computer** and lets
the assistant see and act on **allowlisted folders and their subfolders** only
(e.g. `Inbox/AI`; one or more roots). Enforcement happens in this server, never in the prompt.

## What it does and doesn't promise

- **Does:** mail outside the allowed folder tree is never fetched, so it never reaches
  Anthropic/OpenAI. No third-party host sits in the data path:
  `Microsoft 365 ─▶ local server on client PC ─▶ Claude/ChatGPT app ─▶ model provider`.
- **Doesn't:** messages *inside* the allowed tree that the model reads are sent to the
  model provider as normal conversation content. Clients choose what goes in the folder.

## Decisions

| Decision | Choice |
|---|---|
| Repo layout | One repo: shared core + `providers/m365`, `providers/google` (later) |
| Language | TypeScript (official MCP TS SDK) |
| Deployment | **Local only**, stdio transport. No hosted component. (Hosting for clients may come later.) |
| Client OS | **Windows** only for now |
| Customers | MSP client tenants; **one Entra app registration per client tenant** |
| Root folder | Set by the MSP at install time in an admin-only config file; not chosen at runtime |
| Install | PowerShell scripts + written guide (`docs/setup/`), run by the MSP |
| Scope unit | One allowed root folder **including all descendants** |
| v1 capability | Read, create drafts, organize within the tree (never send, never delete) |

## Supported clients

| Client | Local stdio MCP | Notes |
|---|---|---|
| Claude Desktop | Yes | Primary target. Package later as a desktop extension for one-click install. |
| Claude Code / Cowork | Yes | See "Agent clients with shell access" — weaker guarantee. |
| ChatGPT desktop app | Yes (reported) | Shares MCP config with Codex CLI. Open bug reports of local tools not exposed in chat — verify before promising. |
| ChatGPT web / Claude web | No | Remote-only; out of scope by design. |

## Scope enforcement (core — security-critical)

Graph's `Mail.ReadWrite` is mailbox-wide; **this server is the only folder boundary.**

1. Config names one or more root folders by path (`rootFolders: ["Inbox/AI"]`; the
   older single `rootFolder` still works). Levels are separated by `/` or `\`; names
   match case-insensitively (Unicode-normalized); the first level may be a well-known
   name (`Inbox`) or a top-level folder's display name in any language. On start each
   is resolved to a folder **ID**; roots are identified by ID thereafter (rename-safe).
   A root that *is* a system folder (compared by ID, so localized names are caught) is
   refused. Any root missing → server refuses all mail tools (fail closed).
2. The allowed set = every root ID + all their descendant IDs, walked via `childFolders`
   (nested or duplicate roots collapse). Rebuilt on
   each tool call or with a short TTL (≤30 s) so a folder moved out of the tree loses
   access promptly.
3. Any tool taking a message ID first fetches its `parentFolderId` from Graph and
   rejects unless it is in the allowed set. IDs supplied by the model are never trusted.
4. List/search run against `/me/mailFolders/{id}/messages` for allowed folders only —
   never `/me/messages`.
5. Moves require **both** source and destination in the allowed set. No path out.
6. Folder creation only under an allowed folder. Folder rename/delete: not in v1.
7. Drafts: reply drafts only for allowed messages. Draft location is Graph's Drafts
   folder (outside the tree, but write-only to the model — it can't list Drafts).
8. Attachments only via an allowed parent message; size cap.
9. Local audit log of every call (tool, folder ID, message ID, allow/deny) — no bodies.
10. Message content is untrusted (prompt injection). With no send, no delete and no
    access outside the tree, the worst case is a bad draft or a misfiled message
    inside the tree.

Enforcement lives in one module (`core/policy`) with exhaustive unit tests, including
adversarial cases (foreign IDs, folders moved out mid-session, renamed root, deleted root).

## v1 tools

| Tool | Notes |
|---|---|
| `list_folders` | The allowed tree only |
| `list_messages` | folder, paging, unread filter |
| `search_messages` | `$search` per allowed folder |
| `get_message` | parent-folder check; body as text |
| `get_attachment` | parent check; size cap |
| `create_reply_draft` | parent check; never sends |
| `move_message` | source + destination both in tree (e.g. `AI/Errors`, `AI/Done`) |
| `create_folder` | under an allowed folder |
| `set_flag` / `set_categories` | optional — useful for status tracking |

## Authentication & tenancy (M365)

- **One single-tenant public-client Entra app per client tenant**, registered by the MSP
  in the client's tenant ([setup guide](../setup/01-entra-app.md)). Clients are isolated
  from each other and from the MSP tenant; revoke per client. Delegated permissions:
  `Mail.ReadWrite`, `User.Read`, `offline_access`. No secret (PKCE).
- "Assignment required" on the enterprise app limits sign-in to named users.
- Sign-in: either the `login` command during setup, or on demand: when not signed in,
  the server opens the Microsoft sign-in page in the user's browser (one at a time,
  10 min timeout, 30 s back-off after a failure) and tools tell the model to ask again.
  On-demand sign-in is what makes RMM deployment (SYSTEM + no interaction) possible.
  Disable with `signInOnDemand: false`. Only `login.microsoftonline.com` URLs are opened.
- The signed-in account must match `account` + `tenantId` in config; otherwise the
  sign-in is discarded.
- Token cache: DPAPI (CurrentUser scope, app-specific entropy) at
  `%LOCALAPPDATA%\ScopedMailMcp\msal-cache.bin`. Implemented in-house
  (`tokenCache.ts`) by calling .NET `ProtectedData` through Windows PowerShell 5.1, with
  data passed over stdin. Decrypted cache is held in memory; PowerShell runs only when
  the file or cache changes.

## Configuration & tamper resistance

- `C:\ProgramData\ScopedMailMcp\config.json`, written by `install.ps1` with ACLs
  Administrators/SYSTEM full, Users read-only. Program files in `C:\Program Files`.
  Neither the end user nor a chat app can widen the scope.
- Schema is strict (unknown keys rejected); see `config.example.json`.

### Agent clients with shell access

Claude Code, Cowork and Codex can run commands as the user. Such an agent could, in
principle, read the local token cache or edit a user-writable config and call Graph
directly, bypassing this server. For those clients the folder limit is only a
convenience guard, not a guarantee. Mitigations to evaluate:
- Recommend Claude Desktop / ChatGPT desktop chat for clients wanting the guarantee.
- Run the server under a separate OS account / service and connect over a local socket.
- **Dedicated-mailbox mode:** a shared mailbox (`ai@client`) with Exchange RBAC for
  Applications restricting the app to that mailbox, so Microsoft enforces the limit.

## Google Workspace (later)

Gmail labels are many-to-many. Equivalent policy: a message is allowed while it carries
the allowed label or a nested label (`AI/…`). Same core, different adapter.

## Implementation notes (v0.1)

- Graph via plain `fetch`, no Graph SDK. All requests use `Prefer: IdType="ImmutableId"`
  so message IDs survive moves.
- Model-supplied IDs must match `^[A-Za-z0-9_\-=+]{1,1024}$` before they're put into a
  URL path (blocks `../` path tricks).
- Message access: first fetch only `parentFolderId`, check scope, then fetch content and
  check `parentFolderId` again on the response (covers a move between the two calls).
- Missing and out-of-scope messages return the same error (no existence oracle).
- List/search results are filtered again to allowed folder IDs.
- Attachments: text and images only in v0.1, 5 MB cap. PDFs/Office files are listed
  but not returned yet.

## Hardening (from the pre-release security review, 2026-12-09)

- install.ps1 refuses a pre-existing ProgramData folder that is a junction or isn't
  owned by Administrators/SYSTEM (a standard user could have created it and kept
  owner rights), takes ownership recursively, and writes the config as a new file.
- Release files are copied into Program Files first and verified there (no swap
  between check and copy); the bundle is never executed elevated; only Node.js under
  Program Files is run; `NODE_OPTIONS` is cleared. Authenticity comes from the pinned
  zip SHA-256 (RMM deploy) or `-ExpectedSumsSha256`; SHA256SUMS alone only detects
  damage.
- On Windows, `--config` / `SCOPED_MAIL_CONFIG` are refused once the machine config
  exists (both come from user-writable places).
- Folder re-checked after `update_message`, `move_message` and attachment fetches;
  every 4xx from the scope lookup maps to the same not-found answer.
- `create_folder` refuses when the tree nears the 500-folder / 20-level fail-closed
  limits, so a prompt-injected model can't lock the user out.
- Accepted: URLs in draft *text* stay clickable in Outlook (no markup is allowed, but
  mail clients auto-link plain URLs). A prompt-injected reply could carry data from the
  allowed tree to the original sender. The draft is never sent automatically.

## Dependencies & distribution

- Runtime dependencies: `@modelcontextprotocol/server`, `@azure/msal-node`, `zod`
  (21 packages in total, all pure JavaScript, no native code, no install scripts).
- `@azure/msal-node-extensions` was dropped: it pulled in ~45 MB of native binaries
  (WAM broker, unmaintained `keytar`) and downloaded a binary from GitHub at install
  time. `open` was replaced by a few lines that launch only the Microsoft login URL.
- Releases are a single esbuild bundle built from the lockfile, shipped as a zip with
  `SHA256SUMS`. Client PCs need Node.js only; no npm, no internet at install.

## Later

- Claude Desktop extension (`.mcpb`) packaging for one-click install.
- PDF/Office attachment text extraction.
- Gmail adapter.
- Optional hosted mode for clients who want it.
