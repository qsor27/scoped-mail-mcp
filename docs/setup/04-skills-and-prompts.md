# 4 — Workflows: Claude skills and MCP prompts

The server comes with three ready-made workflows. Each one is available two ways:

| Workflow | Claude skill (`skills\`) | MCP prompt (built into the server) |
|---|---|---|
| Process the AI folder: read new mail, draft replies, file into Done / Needs review / Errors | `process-mail-folder` | `process_folder` |
| Draft a reply in the house style, with placeholders instead of guesses | `draft-mail-reply` | `draft_reply` |
| Check an email for phishing, fraud or payment-change scams | `mail-safety-check` | `check_message` |

- **MCP prompts** need no setup: they are served by the MCP server, so every client
  that supports MCP prompts gets them once the server is connected. They already know
  the configured root folder and which tools are turned on (drafts, organize).
- **Claude skills** let Claude pick the workflow by itself when the user just says
  *"go through my AI folder"* or *"is this email legit?"*. They must be added to
  Claude once (below), and are where you customize the house style.

These are instructions for Claude, not security controls. The folder boundary is
enforced by the server whether or not the skills are installed.

## Install the skills

The release zip contains `skills\process-mail-folder.zip`, `skills\draft-mail-reply.zip`
and `skills\mail-safety-check.zip`, each ready to upload, plus the same skills as
folders for editing.

**Team / Enterprise (recommended for clients):** an owner adds them once for everyone.

1. **Organization settings** → **Policy**: make sure **Skills** and **Code execution
   and file creation** are turned on.
2. **Organization settings** → **Plugins & skills** → **Add** → **Upload a skill** →
   choose one of the skill zips. Repeat for the other two.
3. Users see them under **Customize** → **Skills**.

**Individual plans (Pro, Max):** each user uploads the zips under
**Customize** → **Skills**, with **Code execution and file creation** turned on in
**Settings** → **Capabilities**.

Claude's settings move around; if these menu names don't match, see Anthropic's
[Use skills in Claude](https://support.claude.com/en/articles/12512180-use-skills-in-claude)
and [Provision and manage skills for your organization](https://support.claude.com/en/articles/13119606-provision-and-manage-skills-for-your-organization).

## Customize the house style (per client)

1. Open `skills\draft-mail-reply\SKILL.md` from the release in a text editor.
2. Edit the **House style** section: organization name, tone, greeting and sign-off,
   anything to avoid.
3. Zip the folder so the zip contains `draft-mail-reply\SKILL.md`
   (Explorer: right-click the `draft-mail-reply` folder → **Send to** →
   **Compressed (zipped) folder**) and upload that zip instead of the stock one.

Keep the `name:` line unchanged. Changing the description changes when Claude
decides to use the skill.

The MCP prompts use the generic house style. A per-client house style for the
prompts (set in `config.json`) is planned.

## Use them

- **With skills installed:** just ask, e.g. *"Process my AI folder"*,
  *"Draft a reply to the email from Sam saying we can deliver on Friday"*,
  *"Is the invoice email from Northwind legit?"*.
- **With prompts:** in Claude Desktop, pick `scoped-mail` → **Process my AI mail
  folder** / **Draft a reply** / **Is this email safe?** from the prompts and
  connectors menu in the message box, fill in the optional fields, and send.

## Folder layout the workflows use

```
Inbox/AI                 new mail for Claude (you move or rule mail here)
Inbox/AI/Done            handled: replied (draft created) or no action needed
Inbox/AI/Needs review    needs a person: a decision, missing info, or suspicious
Inbox/AI/Errors          couldn't be processed; "retry the Errors folder" reprocesses
```

The process workflow creates missing subfolders itself (if organize is turned on).
