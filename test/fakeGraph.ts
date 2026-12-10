/**
 * In-memory fake of the Graph endpoints we use. Mailbox:
 *
 *   (root)
 *   ├── Inbox
 *   │   ├── AI            <- allowed root
 *   │   │   ├── Errors
 *   │   │   └── Done
 *   │   └── Secret
 *   └── Other
 *
 * Messages: mAI (AI), mErr (AI/Errors), mSecret (Inbox/Secret), mInbox (Inbox)
 */
import type { FetchLike } from "../src/providers/m365/graph.js";

/** Well-known folder names Graph accepts in place of an ID. */
const WELL_KNOWN: Record<string, string> = {
  inbox: "INBOX", drafts: "DRAFTS", deleteditems: "DELETED", msgfolderroot: "ROOT",
};

export interface FakeFolder {
  id: string;
  displayName: string;
  parentFolderId: string;
}
export interface FakeMessage {
  id: string;
  parentFolderId: string;
  subject: string;
  body: string;
  bodyType?: "text" | "html";
  isRead: boolean;
  categories: string[];
  attachments: Array<{ id: string; name: string; contentType: string; size: number; content: string; kind?: string }>;
}
export interface LoggedRequest {
  method: string;
  path: string;
  query: URLSearchParams;
  body?: unknown;
}

export class FakeMailbox {
  folders = new Map<string, FakeFolder>();
  messages = new Map<string, FakeMessage>();
  requests: LoggedRequest[] = [];
  /** Called after each request, to simulate concurrent changes. */
  afterRequest?: (r: LoggedRequest) => void;
  /** Make message listings include an out-of-folder message (misbehaving server). */
  leakMessageId?: string;
  private seq = 0;

  constructor() {
    const f = (id: string, displayName: string, parentFolderId: string) =>
      this.folders.set(id, { id, displayName, parentFolderId });
    f("ROOT", "Top of Information Store", "");
    f("INBOX", "Inbox", "ROOT");
    f("AI", "AI", "INBOX");
    f("ERR", "Errors", "AI");
    f("DONE", "Done", "AI");
    f("SECRET", "Secret", "INBOX");
    f("OTHER", "Other", "ROOT");
    f("DRAFTS", "Drafts", "ROOT");
    f("DELETED", "Deleted Items", "ROOT");
    const m = (id: string, parentFolderId: string, subject: string) =>
      this.messages.set(id, { id, parentFolderId, subject, body: `body of ${subject}`, isRead: false, categories: [], attachments: [] });
    m("mAI", "AI", "invoice 42");
    m("mErr", "ERR", "failed invoice");
    m("mSecret", "SECRET", "secret invoice");
    m("mInbox", "INBOX", "lunch");
    this.messages.get("mAI")!.attachments.push(
      { id: "att1", name: "notes.txt", contentType: "text/plain", size: 5, content: Buffer.from("hello").toString("base64") },
    );
  }

  fetch: FetchLike = async (url, init) => {
    const u = new URL(url);
    const path = u.pathname.replace(/^\/v1\.0/, "");
    const req: LoggedRequest = {
      method: init.method ?? "GET",
      path,
      query: u.searchParams,
      body: init.body ? JSON.parse(String(init.body)) : undefined,
    };
    this.requests.push(req);
    try {
      return this.route(req);
    } finally {
      this.afterRequest?.(req);
    }
  };

  private route({ method, path, query, body }: LoggedRequest): Response {
    const parts = path.split("/").filter(Boolean).map(decodeURIComponent); // ["me", ...]
    if (parts[0] !== "me") return err(404, "NotFound");
    const [, coll, id, sub, subId] = parts;

    if (coll === "mailFolders") {
      if (!id) return ok({ value: this.children("ROOT").map(folderJson) });
      const fid = WELL_KNOWN[id] ?? id;
      const folder = this.folders.get(fid);
      if (!folder) return err(404, "ErrorItemNotFound");
      if (!sub && method === "GET") return ok(folderJson(folder));
      if (sub === "childFolders" && method === "GET") return ok({ value: this.children(fid).map(folderJson) });
      if (sub === "childFolders" && method === "POST") {
        const nid = `F${++this.seq}`;
        const nf = { id: nid, displayName: (body as { displayName: string }).displayName, parentFolderId: fid };
        this.folders.set(nid, nf);
        return ok(folderJson(nf), 201);
      }
      if (sub === "messages" && method === "GET") {
        let list = [...this.messages.values()].filter((m) => m.parentFolderId === fid);
        const search = query.get("$search");
        if (search) list = list.filter((m) => m.subject.includes(search.replace(/"/g, "")));
        if (this.leakMessageId) list.push(this.messages.get(this.leakMessageId)!);
        return ok({ value: list.map(msgJson) });
      }
    }

    if (coll === "messages" && id) {
      const msg = this.messages.get(id);
      if (!msg) return err(404, "ErrorItemNotFound");
      if (!sub && method === "GET") return ok(msgJson(msg));
      if (!sub && method === "PATCH") {
        const b = body as { isRead?: boolean; categories?: string[]; body?: { contentType: string; content: string } };
        if (b.body) {
          msg.body = b.body.content;
          msg.bodyType = b.body.contentType as "html";
        }
        if (b.isRead !== undefined) msg.isRead = b.isRead;
        if (b.categories) msg.categories = b.categories;
        return new Response(null, { status: 204 });
      }
      if (sub === "move" && method === "POST") {
        const dest = (body as { destinationId: string }).destinationId;
        if (!this.folders.has(dest)) return err(404, "ErrorItemNotFound");
        msg.parentFolderId = dest;
        return ok(msgJson(msg), 201);
      }
      if ((sub === "createReply" || sub === "createReplyAll") && method === "POST") {
        const did = `D${++this.seq}`;
        const draft: FakeMessage = {
          id: did, parentFolderId: "DRAFTS", subject: `RE: ${msg.subject}`,
          body: `<html><head></head><body><div id="quoted">${msg.body}</div></body></html>`, bodyType: "html",
          isRead: true, categories: [], attachments: [],
        };
        this.messages.set(did, draft);
        return ok({ ...msgJson(draft), webLink: `https://outlook/${did}` }, 201);
      }
      if (sub === "attachments") {
        if (!subId) return ok({ value: msg.attachments.map((a) => attJson(a, false)) });
        const a = msg.attachments.find((x) => x.id === subId);
        if (!a) return err(404, "ErrorItemNotFound");
        return ok(attJson(a, !query.get("$select")));
      }
    }
    return err(400, "BadRequest");
  }

  private children(id: string): FakeFolder[] {
    return [...this.folders.values()].filter((f) => f.parentFolderId === id);
  }

  /** Requests that touched a given message ID in any way other than the scope lookup. */
  contentRequestsFor(messageId: string): LoggedRequest[] {
    return this.requests.filter(
      (r) => r.path.includes(`/messages/${messageId}`) && r.query.get("$select") !== "parentFolderId",
    );
  }
}

function folderJson(f: FakeFolder) {
  return { id: f.id, displayName: f.displayName, parentFolderId: f.parentFolderId, totalItemCount: 0, unreadItemCount: 0 };
}
function msgJson(m: FakeMessage) {
  return {
    id: m.id, parentFolderId: m.parentFolderId, subject: m.subject,
    from: { emailAddress: { name: "Sender", address: "sender@example.com" } },
    receivedDateTime: "2026-12-01T00:00:00Z", isRead: m.isRead, hasAttachments: m.attachments.length > 0,
    bodyPreview: m.body.slice(0, 20), body: { contentType: m.bodyType ?? "text", content: m.body }, categories: m.categories,
  };
}
function attJson(a: FakeMessage["attachments"][number], withContent: boolean) {
  return {
    "@odata.type": a.kind ?? "#microsoft.graph.fileAttachment",
    id: a.id, name: a.name, contentType: a.contentType, size: a.size, isInline: false,
    ...(withContent ? { contentBytes: a.content } : {}),
  };
}
function ok(v: unknown, status = 200): Response {
  return new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
}
function err(status: number, code: string): Response {
  return new Response(JSON.stringify({ error: { code, message: code } }), { status });
}
