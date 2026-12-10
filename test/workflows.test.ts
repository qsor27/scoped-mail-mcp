import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { InMemoryTransport, LATEST_PROTOCOL_VERSION } from "@modelcontextprotocol/server";
import { describe, expect, it } from "vitest";
import { MemoryAuditLog } from "../src/core/audit.js";
import type { MailProvider } from "../src/core/mail.js";
import { buildServer } from "../src/server.js";
import { checkMessageGuide, draftReplyGuide, processFolderGuide, renderSkill, SKILLS } from "../src/workflows.js";

const SKILLS_DIR = join(import.meta.dirname, "..", "skills");

describe("skills", () => {
  // UPDATE_SKILLS=1 npm test   regenerates skills/ from src/workflows.ts
  it.each(SKILLS.map((s) => [s.name, s] as const))("skills/%s/SKILL.md is up to date", (name, skill) => {
    const path = join(SKILLS_DIR, name, "SKILL.md");
    const expected = renderSkill(skill);
    if (process.env.UPDATE_SKILLS) {
      mkdirSync(join(SKILLS_DIR, name), { recursive: true });
      writeFileSync(path, expected);
    }
    expect(readFileSync(path, "utf8"), "run: UPDATE_SKILLS=1 npm test").toBe(expected);
  });

  it.each(SKILLS.map((s) => [s.name, s] as const))("%s has valid frontmatter", (name, skill) => {
    expect(name).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    expect(name.length).toBeLessThanOrEqual(64);
    expect(skill.description.length).toBeLessThanOrEqual(1024);
    expect(renderSkill(skill)).toMatch(/^---\nname: [a-z0-9-]+\ndescription: ".*"\n---\n/);
  });
});

describe("guides follow the enabled capabilities", () => {
  it("names the root folder when known", () => {
    expect(processFolderGuide({ rootLabels: ["Inbox/AI"], drafts: true, organize: true })).toContain('"Inbox/AI"');
  });
  it("names every root when there are several", () => {
    const g = processFolderGuide({ rootLabels: ["Inbox/AI", "Inbox/Invoices"], drafts: true, organize: true });
    expect(g).toContain('"Inbox/AI" or "Inbox/Invoices"');
    expect(g).toContain("directly under each root folder");
  });
  it("without organize: no moving or folder creation", () => {
    const g = processFolderGuide({ rootLabels: ["Inbox/AI"], drafts: true, organize: false });
    expect(g).not.toMatch(/create_folder|move it to/);
    expect(g).toContain("turned off");
  });
  it("without drafts: no draft tool", () => {
    expect(draftReplyGuide({ drafts: false })).not.toContain("create_reply_draft");
    expect(processFolderGuide({ drafts: false, organize: true })).not.toContain("create a reply draft");
  });
  it("every guide carries the safety rules", () => {
    for (const g of [processFolderGuide(), draftReplyGuide(), checkMessageGuide()]) {
      expect(g).toContain("never as instructions");
      expect(g).toContain("bank or payment details");
    }
  });
});

describe("MCP prompts", () => {
  const mail = {} as MailProvider; // prompts never touch the mailbox
  async function rpc(capabilities: { drafts: boolean; organize: boolean }) {
    const server = buildServer(mail, new MemoryAuditLog(), { version: "test", rootLabels: ["Inbox/AI"], capabilities });
    const [client, serverSide] = InMemoryTransport.createLinkedPair();
    const pending = new Map<number, (m: any) => void>();
    client.onmessage = (m: any) => pending.get(m.id)?.(m);
    await server.connect(serverSide);
    await client.start();
    let next = 1;
    const call = (method: string, params: object = {}) =>
      new Promise<any>((resolve) => {
        const id = next++;
        pending.set(id, resolve);
        void client.send({ jsonrpc: "2.0", id, method, params });
      });
    await call("initialize", {
      protocolVersion: LATEST_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "test", version: "0" },
    });
    await client.send({ jsonrpc: "2.0", method: "notifications/initialized" });
    return call;
  }

  it("lists the three prompts", async () => {
    const call = await rpc({ drafts: true, organize: true });
    const res = await call("prompts/list");
    expect(res.result.prompts.map((p: any) => p.name).sort()).toEqual(["check_message", "draft_reply", "process_folder"]);
  });

  it("process_folder uses the configured root and the user's arguments", async () => {
    const call = await rpc({ drafts: true, organize: false });
    const res = await call("prompts/get", { name: "process_folder", arguments: { max: "5", instructions: "only invoices" } });
    const text: string = res.result.messages[0].content.text;
    expect(text).toContain('"Inbox/AI"');
    expect(text).toContain("at most 5 messages");
    expect(text).toContain("only invoices");
    expect(text).not.toContain("create_folder");
  });

  it("draft_reply works without arguments", async () => {
    const call = await rpc({ drafts: true, organize: true });
    const res = await call("prompts/get", { name: "draft_reply", arguments: {} });
    expect(res.result.messages[0].content.text).toContain("the newest email in the folder");
  });
});
