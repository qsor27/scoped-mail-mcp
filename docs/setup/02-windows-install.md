# 2 — Install on a client PC (Windows)

Two steps: a **machine install** (admin) and a **user setup** (the mailbox user,
signed in to Windows as themselves).

## Before you start

- The client tenant has an app registration ([01-entra-app.md](01-entra-app.md)).
  You need its **tenant ID** and **client ID**.
- The mailbox user's address and the root folder path, e.g. `Inbox/AI`. Any folder
  name works, in the mailbox's own language too (`Postvak IN/AI`). Separate levels
  with `/` or `\` (`Inbox\AI` is the same as `Inbox/AI`; case doesn't matter). More
  than one root is allowed: separate them with `;`, e.g. `Inbox/AI;Inbox/Invoices`.
  The only names that can't be used are folders whose own name contains `/`, `\` or
  `;` — rename those in Outlook.
- In Outlook, **create the root folder(s)** (e.g. a folder `AI` under Inbox). Subfolders
  such as `Errors` or `Done` can be made now or later; anything under a root is
  automatically allowed.
- The release zip, e.g. `scoped-mail-mcp-0.1.0.zip` (see *Building a release*).
- Claude Desktop installed for the user.

The PC needs **no npm and no internet during install**. At runtime it talks only to
`login.microsoftonline.com` and `graph.microsoft.com`.

A root can't be a whole system folder (`Inbox`, `Sent Items`, …, whatever they're
called in the mailbox's language): the server refuses to start with one. It also
refuses to start if any configured root doesn't exist, and stops serving mail if one
is later deleted (renaming or moving a root is fine: it is tracked by ID).

## Step A — Machine install (admin)

1. Install Node.js 22 or newer machine-wide (once per machine), or add `-InstallNode`
   in step 3:
   ```powershell
   winget install OpenJS.NodeJS.LTS
   ```
   It must end up in `C:\Program Files\nodejs\`. For security the installer ignores
   Node.js anywhere else (per-user installs, nvm).
2. Copy the release zip to the PC and extract it (e.g. to `C:\Temp\scoped-mail-mcp-0.1.0\`).
3. Open **PowerShell as administrator**:
   ```powershell
   cd C:\Temp\scoped-mail-mcp-0.1.0
   powershell -ExecutionPolicy Bypass -File .\install.ps1 `
     -TenantId <tenant-guid> -ClientId <client-guid> `
     -Account jane@client.com -RootFolder "Inbox/AI"
   ```
   The script first checks every file against `SHA256SUMS` and stops if anything was
   changed.
   Several roots: `-RootFolder "Inbox/AI;Inbox/Invoices"`.
   Optional switches:
   - `-NoDrafts`, `-NoOrganize`: read-only setups
   - `-InstallNode`: install the current Node.js LTS if it's missing
   - `-ExpectedSumsSha256 <hash>`: also pin the release's `SHA256SUMS` (printed by the
     build and listed in the release notes), so a modified zip is refused

This copies the program (one file, `scoped-mail-mcp.mjs`) to
`C:\Program Files\ScopedMailMcp` and writes
`C:\ProgramData\ScopedMailMcp\config.json` (users can read it but not change it).

## Step B — User setup (as the mailbox user, not elevated)

Sign in to Windows as the user (or have them do this with you on a remote session).
This step is optional for sign-in: if it's skipped, the Microsoft sign-in page opens in
the user's browser the first time Claude uses the mailbox. It's still the easiest way
to connect Claude Desktop and confirm access.

```powershell
powershell -ExecutionPolicy Bypass -File "C:\Program Files\ScopedMailMcp\setup-user.ps1"
```

It will:
1. Open the browser for Microsoft sign-in. The user signs in as the configured address.
   Signing in as anyone else is refused.
2. Print the allowed folders, for example:
   ```
   Sign-in: OK
   Allowed folders (3):
     Inbox/AI  (12 messages)
     Inbox/AI/Done  (40 messages)
     Inbox/AI/Errors  (0 messages)
   ```
3. Add the server to Claude Desktop's config (a backup of the old config is kept next
   to it).

Then **fully quit Claude Desktop** (system tray icon → Quit) and reopen it.

## Step C — Verify in Claude

In a new chat, ask: *"List my allowed mail folders."* Claude should call
`list_folders` and show only the AI tree. Then try: *"Read the newest email in my
Inbox"* — it should be unable to.

Claude Desktop → Settings → Developer shows the server's status and logs if
something's wrong.

## ChatGPT desktop (unverified)

The ChatGPT desktop app reportedly reads local MCP servers from Codex's config at
`%USERPROFILE%\.codex\config.toml`. Not yet tested; there are open reports of local
tools not appearing in chats.

```toml
[mcp_servers.scoped-mail]
command = 'C:\Program Files\nodejs\node.exe'
args = ['C:\Program Files\ScopedMailMcp\scoped-mail-mcp.mjs', 'serve', '--config', 'C:\ProgramData\ScopedMailMcp\config.json']
```

## Where things live

| What | Path | Who can write |
|---|---|---|
| Program | `C:\Program Files\ScopedMailMcp\` | Admins |
| Config | `C:\ProgramData\ScopedMailMcp\config.json` | Admins |
| Sign-in token (DPAPI-encrypted) | `%LOCALAPPDATA%\ScopedMailMcp\msal-cache.bin` | User |
| Audit log (no mail content) | `%LOCALAPPDATA%\ScopedMailMcp\audit.log` | User |
| Claude Desktop config | `%LOCALAPPDATA%\Claude-Data\claude_<id>\claude_desktop_config.json` (current Store/MSIX builds) and `%APPDATA%\Claude\claude_desktop_config.json` (older builds); setup updates both | User |

## Changing things later

- **Different root folder / turn off drafts:** as admin, edit
  `C:\ProgramData\ScopedMailMcp\config.json`, then restart Claude Desktop.
- **Check status:** `node "C:\Program Files\ScopedMailMcp\scoped-mail-mcp.mjs" check`
- **Update:** extract the new release zip and run its `install.ps1` again with the same
  parameters, then restart Claude Desktop. Sign-in is kept.
- **Sign out:** same command with `logout`.
- **Uninstall:** remove the `scoped-mail` entry from the Claude config, then delete the
  three folders above.

## Building a release (MSP side)

On any machine with Node 22+ and Python 3 (used to write the zip on Linux/macOS):
```bash
npm ci
npm run release
```
This typechecks, runs the tests, and writes `release/scoped-mail-mcp-<version>.zip`
containing:

| File | Purpose |
|---|---|
| `scoped-mail-mcp.mjs` | The whole server in one readable JavaScript file (all dependencies inlined, versions from `package-lock.json`) |
| `install.ps1`, `setup-user.ps1` | Install scripts |
| `config.example.json`, `docs/` | Reference |
| `BUNDLED-PACKAGES.txt` | Every third-party package and version inside the bundle |
| `SHA256SUMS` | Checksums, verified by `install.ps1` |

The build prints the zip's SHA-256. Record it per release to confirm that the zip
deployed to a client is the one you built.
