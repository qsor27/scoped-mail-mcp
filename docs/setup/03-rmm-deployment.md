# 3 — Deploy with an RMM (Syncro, Tactical RMM)

The release zip contains three RMM scripts in `rmm\`. They wrap the same `install.ps1`
and `setup-user.ps1` used for manual installs, so the two methods produce identical
results and can be mixed.

| Script | Runs as | Does |
|---|---|---|
| `Deploy-ScopedMailMcp.ps1` | **SYSTEM** | Downloads the release zip, checks its SHA-256, installs program + locked config. Optionally installs Node.js. |
| `Connect-ClaudeDesktop.ps1` | **Logged-in user** | Adds the server to that user's Claude Desktop. No sign-in needed. |
| `Uninstall-ScopedMailMcp.ps1` | **SYSTEM** | Removes program, config, and the server/token/audit log from every local profile. |

**Sign-in:** none of the scripts sign the user in. The first time Claude uses the
mailbox, the Microsoft sign-in page opens in the user's browser; they sign in as the
configured account and ask Claude again. Signing in as anyone else is refused.

All three scripts are non-interactive and exit `0` on success, `1` on failure, with
`ERROR: <reason>` in the output.

## Before you start

1. **Entra app** registered in the client tenant ([01-entra-app.md](01-entra-app.md)).
2. **A place the PCs can download the zip from over HTTPS**, e.g. the public GitHub
   release URL, or your own file host. Alternatively give the scripts a local path
   (`ZipPath`), such as a Syncro script file.
3. **The zip's SHA-256** from the release notes (or the build output). The deploy
   refuses any other file, so a swapped or corrupted download never installs.
4. **The mailbox folder** (e.g. `Inbox/AI`) exists in the user's mailbox, or will
   before they use it. The server refuses to start without it.
5. **Node.js 22+ in `C:\Program Files\nodejs`**: deploy it with your RMM's software
   management (Chocolatey `nodejs-lts`), or set `InstallNode=true` and the deploy
   script installs the current LTS from nodejs.org (verified against nodejs.org's
   published SHA-256).

## Settings

The scripts read each setting from (first match wins):

1. a script argument: `-TenantId 1111...` (Tactical RMM)
2. a PowerShell variable of the same name defined above the script (Syncro script variables)
3. an environment variable `SMM_<Name>`, e.g. `SMM_TenantId`

| Setting | Deploy | Notes |
|---|---|---|
| `ZipUrl` | one of these | `https://` only |
| `ZipPath` | one of these | local or UNC path. SYSTEM accesses shares as the computer account. |
| `ZipSha256` | required | 64 hex characters |
| `TenantId` | required | per client: Directory (tenant) ID |
| `ClientId` | required | per client: Application (client) ID |
| `Account` | required | per PC/user: the mailbox address |
| `RootFolder` | required | e.g. `Inbox/AI` |
| `NoDrafts`, `NoOrganize` | optional | `true` for read-only setups |
| `InstallNode` | optional | `true` to install Node.js LTS if missing |

Connect: `Remove=true` takes the server out of Claude Desktop instead.
Uninstall: `KeepUserData=true` keeps each profile's token and audit log.

Store `TenantId`/`ClientId` once per client and `Account` per device, using your RMM's
custom fields, and map them into the script (below).

## Syncro

> Syncro's menus change over time; the steps describe the features, check names
> against your instance.

1. **Custom fields:** add customer fields *SMM Tenant ID* and *SMM Client ID*, and an
   asset field *SMM Account*.
2. **Scripts → New Script** `Scoped Mail MCP - Deploy`, language PowerShell,
   **Run as: System**. Paste `rmm\Deploy-ScopedMailMcp.ps1`.
   - Add **script variables** named exactly `TenantId`, `ClientId`, `Account`
     (platform variables mapped to the custom fields above), and `ZipUrl`, `ZipSha256`,
     `RootFolder` (fixed values for the release you're rolling out).
   - Optional: attach the release zip as a **script file** and set `ZipPath` to the
     path it is written to, instead of `ZipUrl`.
3. **New Script** `Scoped Mail MCP - Connect Claude`, **Run as: Logged in User**.
   Paste `rmm\Connect-ClaudeDesktop.ps1`. No variables needed.
4. **New Script** `Scoped Mail MCP - Uninstall`, **Run as: System**. Paste
   `rmm\Uninstall-ScopedMailMcp.ps1`.
5. Run *Deploy* on the asset, then *Connect Claude* while the user is logged in. Both
   can go in a policy/automation for new machines.

Syncro inserts script variables as `$Name = "value"` lines at the top of the script,
which is why the scripts have no `param()` block.

## Tactical RMM

> Check names against your Tactical version.

1. **Custom fields** (Settings → Global Settings → Custom Fields): client fields
   `SMM_TenantId` and `SMM_ClientId`, agent field `SMM_Account`.
2. **Script Manager → New Script** `Scoped Mail MCP - Deploy`, shell PowerShell.
   Paste `rmm\Deploy-ScopedMailMcp.ps1`. Default **script arguments** (one per line):
   ```
   -ZipUrl https://example.com/scoped-mail-mcp-0.2.0.zip
   -ZipSha256 <zip sha-256>
   -TenantId {{client.SMM_TenantId}}
   -ClientId {{client.SMM_ClientId}}
   -Account {{agent.SMM_Account}}
   -RootFolder Inbox/AI
   ```
   Add `-InstallNode true` if Node.js isn't deployed another way. Folder names with
   spaces must be quoted: `-RootFolder "Inbox/AI Work"`.
3. **New Script** `Scoped Mail MCP - Connect Claude`, shell PowerShell, enable
   **Run As User** (needs a logged-in user). Paste `rmm\Connect-ClaudeDesktop.ps1`.
4. **New Script** `Scoped Mail MCP - Uninstall` (SYSTEM). Paste
   `rmm\Uninstall-ScopedMailMcp.ps1`.
5. Run *Deploy*, then *Connect Claude*. Use an Automation Policy task to cover new
   agents.

## Rolling out an update

Change `ZipUrl`/`ZipSha256` to the new release and run *Deploy* again. The config is
rewritten with the same values, the sign-in is kept, and *Connect* doesn't need to run
again. Users restart Claude Desktop to pick up the new version.

## Checking a machine

- Program and config: `C:\Program Files\ScopedMailMcp\`, `C:\ProgramData\ScopedMailMcp\config.json`
- As the user: `"C:\Program Files\nodejs\node.exe" "C:\Program Files\ScopedMailMcp\scoped-mail-mcp.mjs" check`
- Activity: `%LOCALAPPDATA%\ScopedMailMcp\audit.log` (no mail content)

## Limits

- One mailbox user per PC (the machine config names one account).
- `Connect` needs the user logged in; schedule it for when they are, or run
  `setup-user.ps1` with them.
- Roaming or redirected `AppData` profiles aren't handled by *Uninstall*.
