# 1 — Register the Entra app (once per client tenant)

Done by the MSP in the **client's** Microsoft 365 tenant, as a Global Admin or
Application Administrator. One app per client tenant keeps clients isolated: each can
be revoked on its own and nothing depends on the MSP's tenant.

> Microsoft's admin portal changes often. If a menu name below differs, search
> for it in the portal; the settings themselves are standard.

## Register

1. Go to **Microsoft Entra admin center** → **Identity** → **Applications** →
   **App registrations** → **New registration**.
2. **Name:** `Scoped Mail MCP` (users see this name at sign-in).
3. **Supported account types:** *Accounts in this organizational directory only*.
4. **Redirect URI:** platform **Public client/native (mobile & desktop)**,
   value `http://localhost`
5. **Register.** On the Overview page, copy:
   - **Application (client) ID** → `clientId`
   - **Directory (tenant) ID** → `tenantId`

No client secret or certificate is needed (desktop sign-in with PKCE).

## Permissions

1. **API permissions** → **Add a permission** → **Microsoft Graph** →
   **Delegated permissions**. Add:
   - `Mail.ReadWrite` (read mail, create drafts, move/flag messages)
   - `User.Read` (usually present already)
   - `offline_access` (stay signed in)
2. **Grant admin consent for <tenant>** → Yes.

`Mail.ReadWrite` is mailbox-wide on Microsoft's side. Limiting to one folder is done by
this server (see the design spec). If the client config disables drafts and organize,
the server won't use write access, but the grant is the same.

## Limit who can use it (recommended)

1. **Enterprise applications** → `Scoped Mail MCP` → **Properties** →
   **Assignment required?** = **Yes** → Save.
2. **Users and groups** → **Add user/group** → add only the users who will use it.

Anyone not assigned is refused at sign-in.

## Troubleshooting sign-in

| Error | Fix |
|---|---|
| `AADSTS50011` redirect URI mismatch | Check the redirect URI is `http://localhost` under the *Public client/native* platform (not *Web*). |
| `AADSTS7000218` client assertion required | App registration → **Authentication** → **Allow public client flows** = Yes. |
| `AADSTS50105` user not assigned | Add the user under Enterprise applications → Users and groups. |
| `AADSTS65001` consent required | Grant admin consent (Permissions step 2). |

## Revoking access

- One user: Enterprise applications → app → **Users and groups** → remove the user,
  then in Entra → Users → the user → **Revoke sessions**.
- Whole client: delete the Enterprise application (or disable "Enabled for users to
  sign in" in its Properties).
