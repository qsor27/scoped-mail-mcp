import { beforeEach, describe, expect, it } from "vitest";
import { ScopeError, ScopePolicy } from "../src/core/policy.js";
import { GraphClient } from "../src/providers/m365/graph.js";
import { GraphFolderSource, M365Mail, resolveFolderPath } from "../src/providers/m365/mail.js";
import { FakeMailbox } from "./fakeGraph.js";

const NOT_IN_SCOPE = "Message not found in the allowed folders.";

let box: FakeMailbox;
let graph: GraphClient;
let mail: M365Mail;

beforeEach(async () => {
  box = new FakeMailbox();
  graph = new GraphClient(async () => "token", box.fetch, "https://graph.test/v1.0");
  const root = await resolveFolderPath(graph, "Inbox/AI");
  const policy = new ScopePolicy(new GraphFolderSource(graph), root.id, "Inbox/AI");
  mail = new M365Mail(graph, policy, { maxAttachmentBytes: 1024, maxBodyChars: 10_000 });
  box.requests = [];
});

describe("root resolution", () => {
  it("resolves Inbox/AI", async () => {
    expect((await resolveFolderPath(graph, "Inbox/AI")).id).toBe("AI");
    expect((await resolveFolderPath(graph, "inbox/ai/errors")).id).toBe("ERR");
  });
  it("refuses a whole system folder as root", async () => {
    await expect(resolveFolderPath(graph, "Inbox")).rejects.toThrow(/dedicated subfolder/);
    await expect(resolveFolderPath(graph, "Deleted Items")).rejects.toThrow(/dedicated subfolder/);
  });
  it("errors on missing folders", async () => {
    await expect(resolveFolderPath(graph, "Inbox/Nope")).rejects.toThrow(/not found/);
  });
});

describe("reading", () => {
  it("lists only the allowed tree", async () => {
    const paths = (await mail.listFolders()).map((f) => f.path);
    expect(paths).toEqual(["Inbox/AI", "Inbox/AI/Done", "Inbox/AI/Errors"]);
  });

  it("reads an in-scope message", async () => {
    const m = await mail.getMessage("mErr");
    expect(m.subject).toBe("failed invoice");
    expect(m.body).toBe("body of failed invoice");
  });

  it("denies out-of-scope messages without fetching their content", async () => {
    await expect(mail.getMessage("mSecret")).rejects.toThrow(NOT_IN_SCOPE);
    await expect(mail.getMessage("mInbox")).rejects.toThrow(NOT_IN_SCOPE);
    expect(box.contentRequestsFor("mSecret")).toEqual([]);
    expect(box.contentRequestsFor("mInbox")).toEqual([]);
  });

  it("gives the same answer for missing and out-of-scope messages", async () => {
    await expect(mail.getMessage("doesNotExist")).rejects.toThrow(NOT_IN_SCOPE);
  });

  it("rejects path-traversal IDs before any request is made", async () => {
    for (const evil of ["../../users/ceo@x.com/messages/1", "a/b", "mAI?$select=body", "..", "mAI#x", ""]) {
      await expect(mail.getMessage(evil)).rejects.toBeInstanceOf(ScopeError);
    }
    expect(box.requests).toEqual([]);
  });

  it("re-checks the folder on the full fetch (message moved out mid-request)", async () => {
    box.afterRequest = (r) => {
      if (r.query.get("$select") === "parentFolderId") box.messages.get("mAI")!.parentFolderId = "SECRET";
    };
    await expect(mail.getMessage("mAI")).rejects.toThrow(NOT_IN_SCOPE);
  });

  it("refuses to list or search folders outside the tree", async () => {
    await expect(mail.listMessages("INBOX", { top: 10, skip: 0, unreadOnly: false })).rejects.toBeInstanceOf(ScopeError);
    await expect(mail.searchMessages("invoice", { folderId: "SECRET", top: 10 })).rejects.toBeInstanceOf(ScopeError);
  });

  it("searches only allowed folders", async () => {
    const hits = await mail.searchMessages("invoice", { top: 10 });
    expect(hits.map((h) => h.id).sort()).toEqual(["mAI", "mErr"]);
    const searched = box.requests.filter((r) => r.query.get("$search")).map((r) => r.path);
    expect(searched.every((p) => /mailFolders\/(AI|ERR|DONE)\/messages/.test(p))).toBe(true);
  });

  it("drops leaked out-of-folder results from Graph", async () => {
    box.leakMessageId = "mSecret";
    const list = await mail.listMessages("AI", { top: 10, skip: 0, unreadOnly: false });
    expect(list.map((m) => m.id)).toEqual(["mAI"]);
  });

  it("reads small text attachments, refuses large ones", async () => {
    const a = await mail.getAttachment("mAI", "att1");
    expect(a).toMatchObject({ kind: "text", text: "hello" });
    box.messages.get("mAI")!.attachments[0]!.size = 5000;
    expect((await mail.getAttachment("mAI", "att1")).kind).toBe("unsupported");
  });

  it("denies attachments of out-of-scope messages", async () => {
    box.messages.get("mSecret")!.attachments.push({ id: "s1", name: "a.txt", contentType: "text/plain", size: 1, content: "" });
    await expect(mail.getAttachment("mSecret", "s1")).rejects.toThrow(NOT_IN_SCOPE);
    expect(box.contentRequestsFor("mSecret")).toEqual([]);
  });
});

describe("re-checks after the action", () => {
  it("update_message returns nothing if the message left the tree meanwhile", async () => {
    box.afterRequest = (r) => {
      if (r.method === "PATCH") box.messages.get("mAI")!.parentFolderId = "SECRET";
    };
    await expect(mail.updateMessage("mAI", { isRead: true })).rejects.toThrow(NOT_IN_SCOPE);
  });

  it("get_attachment withholds content if the message left the tree meanwhile", async () => {
    box.afterRequest = (r) => {
      if (r.path.endsWith("/attachments/att1") && !r.query.get("$select")) box.messages.get("mAI")!.parentFolderId = "SECRET";
    };
    await expect(mail.getAttachment("mAI", "att1")).rejects.toThrow(NOT_IN_SCOPE);
  });

  it("maps other client errors from the scope lookup to the same not-found answer", async () => {
    const orig = box.fetch;
    box.fetch = async (url, init) =>
      url.includes("/messages/weird")
        ? new Response(JSON.stringify({ error: { code: "ErrorAccessDenied", message: "Access is denied." } }), { status: 403 })
        : orig(url, init);
    const g = new GraphClient(async () => "token", box.fetch, "https://graph.test/v1.0");
    const policy = new ScopePolicy(new GraphFolderSource(g), "AI", "Inbox/AI");
    const m = new M365Mail(g, policy, { maxAttachmentBytes: 1024, maxBodyChars: 10_000 });
    await expect(m.getMessage("weird")).rejects.toThrow(NOT_IN_SCOPE);
  });
});

describe("writing", () => {
  it("creates reply drafts only for in-scope messages", async () => {
    const d = await mail.createReplyDraft("mAI", "Hi,\n\nThanks <a href=x>!</a>\nQ", false);
    expect(d.subject).toBe("RE: invoice 42");
    const draft = box.messages.get(d.draftId)!;
    expect(draft.bodyType).toBe("html");
    expect(draft.body).toBe(
      '<html><head></head><body><div><p>Hi,</p>\n<p>Thanks !<br>Q</p></div><div id="quoted">body of invoice 42</div></body></html>',
    );
    await expect(mail.createReplyDraft("mSecret", "x", false)).rejects.toThrow(NOT_IN_SCOPE);
    expect(box.requests.some((r) => r.path.includes("mSecret/createReply"))).toBe(false);
  });

  it("moves within the tree", async () => {
    await mail.moveMessage("mAI", "DONE");
    expect(box.messages.get("mAI")!.parentFolderId).toBe("DONE");
  });

  it("never moves a message out of the tree", async () => {
    await expect(mail.moveMessage("mAI", "INBOX")).rejects.toBeInstanceOf(ScopeError);
    await expect(mail.moveMessage("mAI", "OTHER")).rejects.toBeInstanceOf(ScopeError);
    expect(box.messages.get("mAI")!.parentFolderId).toBe("AI");
  });

  it("never moves a message into the tree from outside", async () => {
    await expect(mail.moveMessage("mSecret", "AI")).rejects.toThrow(NOT_IN_SCOPE);
    expect(box.messages.get("mSecret")!.parentFolderId).toBe("SECRET");
  });

  it("creates folders only inside the tree, and they are usable at once", async () => {
    const f = await mail.createFolder("ERR", "Reprocess");
    expect(f.path).toBe("Inbox/AI/Errors/Reprocess");
    await mail.moveMessage("mErr", f.id);
    await expect(mail.createFolder("INBOX", "Sneaky")).rejects.toBeInstanceOf(ScopeError);
    await expect(mail.createFolder("AI", "a/b")).rejects.toBeInstanceOf(ScopeError);
    expect([...box.folders.values()].some((x) => x.displayName === "Sneaky")).toBe(false);
  });

  it("updates only in-scope messages", async () => {
    const m = await mail.updateMessage("mAI", { isRead: true, categories: ["Processed"] });
    expect(m.isRead).toBe(true);
    expect(m.categories).toEqual(["Processed"]);
    await expect(mail.updateMessage("mInbox", { isRead: true })).rejects.toThrow(NOT_IN_SCOPE);
    expect(box.messages.get("mInbox")!.isRead).toBe(false);
  });
});
