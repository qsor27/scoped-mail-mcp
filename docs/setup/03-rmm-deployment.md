# 3 — Deploy with an RMM (Syncro or Tactical RMM)

This guide sets up three reusable RMM scripts once, then deploys a client PC with two
clicks. It produces exactly the same result as the [manual install](02-windows-install.md)
(the RMM scripts call the same `install.ps1` / `setup-user.ps1`), so the two can be mixed.

Tactical RMM labels are from its current script editor; Syncro labels are from
Syncro's documentation (December 2026, links at the end).

---

## Part A — What you need

### A1. Files from the release

Download the release zip and extract it on your own PC. You will paste three files from
its `rmm\` folder into your RMM:

| File | Runs as | What it does |
|---|---|---|
| `rmm\Deploy-ScopedMailMcp.ps1` | **SYSTEM** | Gets the zip, checks its SHA-256, installs the program and the locked config. Can install Node.js. |
| `rmm\Connect-ClaudeDesktop.ps1` | **Logged-in user** | Adds the server to that user's Claude Desktop. |
| `rmm\Uninstall-ScopedMailMcp.ps1` | **SYSTEM** | Removes everything, from every user profile. |

Write down the two hashes from the release notes:

- **Zip SHA-256** (for `ZipSha256`)
- the zip's **download URL**, if the PCs will download it (for `ZipUrl`)

### A2. Values per client and per PC

Fill this in for each client before you start. These are the only values that differ
between deployments.

| Value | Level | Where it comes from | Example |
|---|---|---|---|
| Tenant ID | per client | Entra app registration → Overview → **Directory (tenant) ID** ([guide 01](01-entra-app.md)) | `11111111-2222-3333-4444-555555555555` |
| Client ID | per client | Same page → **Application (client) ID** | `66666666-7777-8888-9999-000000000000` |
| Account | per PC | The mailbox address of the person using that PC | `jane@client.com` |
| Root folder | usually fixed | The mailbox folder(s) Claude may use, with their subfolders. Several: separate with `;`. Levels with `/` or `\`. | `Inbox/AI` or `Inbox/AI;Inbox/Invoices` |

Tenant ID and Client ID are different GUIDs. If they're the same, one was copied twice
(the deploy refuses that).

### A3. On every target PC

- Windows 10 or 11, with **Claude Desktop** installed for the user **and opened at least
  once** (current builds create their settings folder on first start; Connect adds the
  server there).
- The **root folder exists** in the user's mailbox (create `AI` under Inbox in Outlook);
  with several roots, all of them.
  Subfolders such as `Errors` and `Done` are optional and can be added any time.
- **Node.js 22+ in `C:\Program Files\nodejs\`**, or let the deploy install it
  (`InstallNode=true`, downloads the current LTS from nodejs.org and checks its
  SHA-256). If you already push software with Chocolatey, package `nodejs-lts` works too.
- Outbound HTTPS to `login.microsoftonline.com` and `graph.microsoft.com` (always), and
  to `nodejs.org` (only if `InstallNode=true`) and your zip URL (only if using `ZipUrl`).

### A4. Where the PCs get the zip

| Option | Syncro | Tactical RMM |
|---|---|---|
| **Public URL** (GitHub release download link) | ✓ `ZipUrl` | ✓ `ZipUrl` |
| **Script file attached to the script** | ✓ `ZipPath` (Part B) | — (no file attachments) |
| **File share** readable by the *computer* accounts (`Domain Computers`), e.g. `\\fs01\deploy\scoped-mail-mcp-0.4.0.zip` | ✓ `ZipPath` | ✓ `ZipPath` |

Whichever you use, the deploy checks the file against `ZipSha256` and refuses anything
else, so a swapped or damaged zip never installs.

### A5. Settings the scripts understand

| Setting | Script | Required | Value |
|---|---|---|---|
| `ZipUrl` *or* `ZipPath` | Deploy | one of them | `https://...zip` / `C:\...\file.zip` / `\\server\share\file.zip` |
| `ZipSha256` | Deploy | yes | 64 hex characters from the release notes |
| `TenantId` | Deploy | yes | per client |
| `ClientId` | Deploy | yes | per client |
| `Account` | Deploy | yes | per PC |
| `RootFolder` | Deploy | yes | e.g. `Inbox/AI`, or several: `Inbox/AI;Inbox/Invoices` |
| `InstallNode` | Deploy | no | `true` to install Node.js if missing |
| `NoDrafts` | Deploy | no | `true`: Claude can't create reply drafts |
| `NoOrganize` | Deploy | no | `true`: Claude can't move/flag messages or create folders |
| `Remove` | Connect | no | `true`: remove from Claude Desktop instead of adding |
| `KeepUserData` | Uninstall | no | `true`: keep each user's sign-in and audit log |

Each script reads a setting from, in order: a script argument (`-TenantId value`), a
PowerShell variable `$TenantId` (how Syncro passes script variables), or an
environment variable `SMM_TenantId` (Tactical RMM's *Environment vars* field).

---

## Part B — Syncro

### B1. Custom fields (once)

Create three custom fields so the per-client and per-PC values live in Syncro, not in
the script. Use exactly these names; Syncro turns the name into the variable
(lower-case, spaces → `_`):

| Field type | Name | Becomes |
|---|---|---|
| Customer custom field (Text) | `SMM Tenant ID` | `{{customer_custom_field_smm_tenant_id}}` |
| Customer custom field (Text) | `SMM Client ID` | `{{customer_custom_field_smm_client_id}}` |
| Asset custom field (Text) on the **Syncro Device** asset type | `SMM Account` | `{{asset_custom_field_smm_account}}` |

Then fill them in: on each **customer**, the two IDs from A2; on each **asset** that
gets the tool, the user's mailbox address.

### B2. Upload the zip (only if using a script file instead of a URL)

1. **Scripts** tab → **Add New File** (upper right).
2. Choose `scoped-mail-mcp-0.4.0.zip` → **Upload** → **OK**.

### B3. Script 1: Deploy

1. **Scripts** tab → **+New Script**.
2. Fill in:

   | Field | Value |
   |---|---|
   | Name | `Scoped Mail MCP - Deploy` |
   | Description | `Installs scoped-mail-mcp (SYSTEM). See docs/setup/03-rmm-deployment.md` |
   | File Type | **PowerShell** |
   | Run As | **System** |
   | Max Script Run Time (minutes) | `15` |

3. Click **Add Script Variable** once per row:

   | Name | Type | Value |
   |---|---|---|
   | `TenantId` | Platform | `{{customer_custom_field_smm_tenant_id}}` |
   | `ClientId` | Platform | `{{customer_custom_field_smm_client_id}}` |
   | `Account` | Platform | `{{asset_custom_field_smm_account}}` |
   | `RootFolder` | Dropdown | one value, `Inbox/AI`, set as default |
   | `ZipSha256` | Dropdown | one value: the zip SHA-256, set as default |
   | `ZipUrl` | Dropdown | one value: the zip URL, set as default (skip if using B2) |
   | `InstallNode` | Dropdown | values `true` / `false`, default `true` |

   Names must match exactly (they become `$TenantId`, `$ClientId`, …).
   Using Dropdowns with one default value keeps the release values in one visible
   place; update them when you roll out a new release.

4. **Only if you uploaded the zip (B2):** click **+Add A Required File**, select the
   zip, and set **Destination File Name** to the full path including the file name:
   `%ProgramData%\ScopedMailMcpDeploy\scoped-mail-mcp-0.4.0.zip`.
   Then add one more variable: `ZipPath`, Dropdown, default
   `C:\ProgramData\ScopedMailMcpDeploy\scoped-mail-mcp-0.4.0.zip`.
5. Paste the entire contents of `rmm\Deploy-ScopedMailMcp.ps1` into the **Script** box.
   Don't add anything above it.
6. **Create Script**.

### B4. Script 2: Connect Claude Desktop

1. **Scripts** → **+New Script**.

   | Field | Value |
   |---|---|
   | Name | `Scoped Mail MCP - Connect Claude` |
   | File Type | **PowerShell** |
   | Run As | **Logged In User** |
   | Max Script Run Time (minutes) | `5` |

2. No variables.
3. Paste `rmm\Connect-ClaudeDesktop.ps1` → **Create Script**.

Syncro: *"Logged In User only works if a user is currently logged in."*

### B5. Script 3: Uninstall

1. **Scripts** → **+New Script**: Name `Scoped Mail MCP - Uninstall`, File Type
   **PowerShell**, Run As **System**, Max run time `10`.
2. Optional variable `KeepUserData`, Dropdown, values `false` / `true`, default `false`.
3. Paste `rmm\Uninstall-ScopedMailMcp.ps1` → **Create Script**.

### B6. Deploy one PC

1. Check the asset's **SMM Account** field and the customer's two ID fields are filled in.
2. **Assets & RMM** → the asset → **Scripts** subtab → **+Add to Queue**.
3. In **Run Script**: Script `Scoped Mail MCP - Deploy`, Run As **System**,
   **Run Once**, **Run Now** → **Run**.
4. When it finishes, open **Script History** → **…** → **Script Output**. A good run ends:
   ```
   Machine install complete.
     Program: C:\Program Files\ScopedMailMcp\scoped-mail-mcp.mjs
     Config:  C:\ProgramData\ScopedMailMcp\config.json
     Account: jane@client.com  Root: Inbox/AI  Drafts: True  Organize: True
   Deploy complete. Next: run Connect-ClaudeDesktop.ps1 as the logged-in user.
   ```
   Status **Success** (green) = exit 0. **Error** (red) = exit 1; the output's
   `ERROR:` line says why (see Part D).
5. With the user logged in: **+Add to Queue** → `Scoped Mail MCP - Connect Claude`,
   Run As **Logged In User** → **Run**. Output ends with
   one or two `Added 'scoped-mail' to ...claude_desktop_config.json` lines (current
   Claude builds read `AppData\Local\Claude-Data\claude_<id>\`, older ones
   `AppData\Roaming\Claude\`; Connect updates whichever exist).
6. Have the user do the first use (Part E).

### B7. Many PCs

- **One-off:** select the assets → **Bulk Actions** → **Run Script…** → Deploy, then
  later the same with Connect.
- **New machines:** in a policy, **Policy Builder** → **Scripting** → **Setup Scripts**
  → add *Deploy*. Add *Connect* as a scheduled script (it needs a logged-in user).
  Only apply the policy to assets whose **SMM Account** field is filled in; otherwise
  the deploy fails with `Missing setting 'Account'` (harmless, but noisy).

---

## Part C — Tactical RMM

All settings go in the script's **Environment vars** (not *Script Arguments*):
environment variables aren't logged, and each one is a single `key=value` chip, so
values can't be split or mis-quoted. The scripts read them as `SMM_<Name>`.

### C1. Custom fields (once)

1. **Settings** → **Global Settings** → **Custom Fields**.
2. On the **Clients** tab → **ADD CUSTOM FIELD**, twice:

   | Name | Field Type | Default Value |
   |---|---|---|
   | `SMM_TenantId` | Text | *(leave empty)* |
   | `SMM_ClientId` | Text | *(leave empty)* |

3. On the **Agents** tab → **ADD CUSTOM FIELD**:

   | Name | Field Type | Default Value |
   |---|---|---|
   | `SMM_Account` | Text | *(leave empty)* |

> **Leave Default Value empty.** A default applies to every client/agent that has no
> value of its own, so one client's tenant or one user's address would be used for
> everyone else. With no default, a missing value stops the deploy with an `ERROR:`
> line instead.

`SMM_Account` must be on the **Agents** tab: each PC has its own user.
Names are case-sensitive and are used exactly as typed: `{{client.SMM_TenantId}}`,
`{{client.SMM_ClientId}}`, `{{agent.SMM_Account}}`.

4. Fill in the values:
   - Each client: right-click the client → **Edit** → custom fields → the two IDs from A2.
   - Each PC: right-click the agent → **Edit** → custom fields → the user's mailbox address.

### C2. Script 1: Deploy

1. **Settings** → **Scripts Manager** → **New** → **New Script**.
2. Fill in the form:

   | Field | Value |
   |---|---|
   | Name | `Scoped Mail MCP - Deploy` |
   | Shell Type | **Powershell** |
   | Supported Platforms | **Windows** |
   | Script Arguments | *(leave empty: no chips)* |
   | Timeout (seconds) | `900` |
   | Run As User (Windows only) | **unchecked** |

3. **Environment vars (press Enter after typing each key=value pair)**: type each line
   below and press **Enter** after each one, so you end up with seven chips. Replace
   the last two values with the release's zip SHA-256 and URL.
   ```
   SMM_TenantId={{client.SMM_TenantId}}
   SMM_ClientId={{client.SMM_ClientId}}
   SMM_Account={{agent.SMM_Account}}
   SMM_RootFolder=Inbox/AI
   SMM_InstallNode=true
   SMM_ZipSha256=<zip sha-256>
   SMM_ZipUrl=<zip url>
   ```
   Using a file share instead of a URL: replace the `SMM_ZipUrl` chip with
   `SMM_ZipPath=\\fs01\deploy\scoped-mail-mcp-0.4.0.zip` (the share must be
   readable by the computer account). Optional chips: `SMM_NoDrafts=true`,
   `SMM_NoOrganize=true`.
4. Paste the entire contents of `rmm\Deploy-ScopedMailMcp.ps1` into the editor on the
   right. Don't add anything above it.
5. Optional test before saving: pick a test PC in **Agent to run test script on** →
   **TEST SCRIPT**. Output appears below.
6. **SAVE**.

### C3. Script 2: Connect Claude Desktop

1. **Scripts Manager** → **New** → **New Script**:

   | Field | Value |
   |---|---|
   | Name | `Scoped Mail MCP - Connect Claude` |
   | Shell Type | **Powershell** |
   | Supported Platforms | **Windows** |
   | Script Arguments / Environment vars | *(empty)* |
   | Timeout (seconds) | `120` |
   | Run As User (Windows only) | **checked** |

2. Paste `rmm\Connect-ClaudeDesktop.ps1` → **SAVE**.

Run As User works on workstations (not RDP/terminal servers) and needs a user logged
in. If that user is a local admin it runs elevated and prints
`Note: running elevated as PC\user`; that's fine, it still writes to that user's profile.

### C4. Script 3: Uninstall

**Scripts Manager** → **New** → **New Script**: Name `Scoped Mail MCP - Uninstall`,
Shell Type **Powershell**, Supported Platforms **Windows**, Timeout `300`,
Run As User **unchecked**, paste `rmm\Uninstall-ScopedMailMcp.ps1`, **SAVE**.
To keep users' sign-in and audit logs, add the Environment var chip `SMM_KeepUserData=true`.

### C5. Deploy one PC

1. Check the agent's `SMM_Account` and the client's two IDs are filled in (C1 step 4).
2. Right-click the agent → **Run Script** → `Scoped Mail MCP - Deploy` →
   **Wait for Output** → **Run**. A good run ends with:
   ```
   Machine install complete.
     Program: C:\Program Files\ScopedMailMcp\scoped-mail-mcp.mjs
     Config:  C:\ProgramData\ScopedMailMcp\config.json
     Account: jane@client.com  Root: Inbox/AI  Drafts: True  Organize: True
   Deploy complete. Next: run Connect-ClaudeDesktop.ps1 as the logged-in user.
   ```
   On failure the last line starts with `ERROR:` (Part D).
3. With the user logged in: right-click → **Run Script** →
   `Scoped Mail MCP - Connect Claude` → **Wait for Output** → **Run**. Output ends with
   one or two `Added 'scoped-mail' to ...claude_desktop_config.json` lines (current
   Claude builds read `AppData\Local\Claude-Data\claude_<id>\`, older ones
   `AppData\Roaming\Claude\`; Connect updates whichever exist).
4. Have the user do the first use (Part E).

### C6. Many PCs

- **One-off:** **Tools** → **Bulk Script** → target a Client/Site/selected agents,
  Workstations → `Scoped Mail MCP - Deploy`.
- **New machines:** in an Automation Policy, add an **Automated Task** with trigger
  **Onboarding** that runs *Deploy*. Schedule *Connect* separately (it needs a
  logged-in user).
- Only target agents whose `SMM_Account` is filled in.

## Part D — Errors and what to do

Every failure ends with one `ERROR:` line and exit code 1.

| `ERROR:` message | Cause | Fix |
|---|---|---|
| `Missing setting 'Account' (...)` | Variable/field empty or misnamed | Fill in the custom field; check the variable name |
| `TenantId must be a GUID.` | Field empty (Tactical passes `{{client...}}` literally) or wrong value | Fill in / correct the client field |
| `Account '{{agent.SMM_Account}}' is not an email address.` | Tactical: agent field empty, or created on the Clients tab instead of Agents | Create `SMM_Account` on the **Agents** tab; fill it in on the agent |
| `TenantId and ClientId are the same.` | Same GUID pasted twice | Copy both from the app registration Overview |
| `ZipSha256 must be a 64-character hex SHA-256.` | Hash missing or truncated | Copy the full hash from the release notes |
| `Zip SHA-256 is ..., expected ...` | Wrong file, partial download, or tampered | Check URL/share and hash; re-download |
| `ZipUrl must be https://.` | `http://` URL | Use HTTPS or `ZipPath` |
| `Node.js 22 or newer not found.` | No Node.js in `C:\Program Files\nodejs` | Set `InstallNode` to `true`, or deploy Node.js |
| `Ignoring C:\Users\...\node.exe` (info line) | Per-user Node.js install | Normal; it isn't used for security reasons |
| `Access to the path is denied.` while writing config (0.2.0–0.2.1 re-deploys) | Bug in those versions stripped file permissions | Deploy 0.2.2 or later repairs it automatically |
| `C:\ProgramData\ScopedMailMcp exists and is owned by ...` | Folder created by a standard user | Delete the folder, run Deploy again |
| `Running as SYSTEM. This step must run as the logged-in user` | Connect was run as System | Run Connect as Logged In User / RunAsUser |
| `Not installed: ...setup-user.ps1 not found` | Connect before Deploy | Run Deploy first |
| Connect succeeded but Claude shows no `scoped-mail` tools | Claude Desktop wasn't opened before Connect, or was updated and moved its settings | Open Claude Desktop once, run Connect again, then quit and reopen Claude |

To see the installed state on a PC, run as the user:
```
"C:\Program Files\nodejs\node.exe" "C:\Program Files\ScopedMailMcp\scoped-mail-mcp.mjs" check
```

## Part E — First use on the PC (the user, ~1 minute)

1. Fully quit Claude Desktop (system tray icon → **Quit**) and open it again.
2. Ask Claude: *"List my allowed mail folders."*
3. A Microsoft sign-in page opens in the browser. Sign in as the configured address.
   Claude replies that sign-in is needed; after signing in, ask again.
4. Claude lists `Inbox/AI` and its subfolders. Done.

Signing in as any other account is refused and discarded. If the browser doesn't
open, the sign-in link is in Claude Desktop → **Settings** → **Developer** →
`scoped-mail` → **Open logs**.

## Part F — Updates and removal

- **Update:** change `ZipSha256` and `ZipUrl` (or the attached file and `ZipPath`) to
  the new release, run **Deploy** again. The sign-in is kept; Connect doesn't need to
  run again. Users restart Claude Desktop.
- **Change a user's folder or turn off drafts:** change the values and run Deploy again.
- **Remove from one user only:** run Connect with `Remove=true` (Syncro: add a Dropdown
  variable `Remove`; Tactical: Environment var `SMM_Remove=true`).
- **Remove completely:** run **Uninstall** as System.

## Limits

- One mailbox user per PC (the machine config names one account).
- Connect needs the user logged in.
- Uninstall doesn't handle roaming or redirected `AppData`.

## Sources

- Syncro: [Manage Scripts](https://docs.syncrosecure.com/scripting-apis/manage-scripts),
  [Use Scripts](https://docs.syncrosecure.com/scripting-apis/run-scripts),
  [Script Platform Variables](https://docs.syncrosecure.com/scripting-apis/script-platform-variables)
- Tactical RMM: [Scripting](https://docs.tacticalrmm.com/functions/scripting/),
  [Custom Fields](https://docs.tacticalrmm.com/functions/custom_fields/),
  [Script Variables](https://docs.tacticalrmm.com/script_variables/),
  [How It All Works](https://docs.tacticalrmm.com/howitallworks/)
