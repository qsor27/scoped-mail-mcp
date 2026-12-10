import type {
  AttachmentContent,
  AttachmentInfo,
  DraftResult,
  MailProvider,
  MessageDetail,
  MessageSummary,
  MessageUpdate,
} from "../../core/mail.js";
import {
  ScopeError,
  ScopePolicy,
  type AllowedFolder,
  type Folder,
  type FolderSource,
  type RootFolder,
} from "../../core/policy.js";
import { assertGraphId, GraphClient, GraphError } from "./graph.js";
import { prependToHtmlBody, textToHtml } from "../../core/textToHtml.js";

/* ---------- Graph shapes (only the fields we select) ---------- */

interface GFolder {
  id: string;
  displayName: string;
  parentFolderId?: string;
  totalItemCount?: number;
  unreadItemCount?: number;
}
interface GAddress {
  emailAddress?: { name?: string; address?: string };
}
interface GMessage {
  id: string;
  parentFolderId: string;
  subject?: string;
  from?: GAddress;
  toRecipients?: GAddress[];
  ccRecipients?: GAddress[];
  receivedDateTime?: string;
  isRead?: boolean;
  hasAttachments?: boolean;
  bodyPreview?: string;
  body?: { contentType: string; content: string };
  conversationId?: string;
  flag?: { flagStatus?: string };
  categories?: string[];
  webLink?: string;
}
interface GAttachment {
  "@odata.type": string;
  id: string;
  name?: string;
  contentType?: string;
  size?: number;
  isInline?: boolean;
  contentBytes?: string;
}

const FOLDER_SELECT = "id,displayName,parentFolderId,totalItemCount,unreadItemCount";
const SUMMARY_SELECT =
  "id,parentFolderId,subject,from,receivedDateTime,isRead,hasAttachments,bodyPreview,flag,categories";
const DETAIL_SELECT = `${SUMMARY_SELECT},toRecipients,ccRecipients,body,conversationId`;

/** Folders that must never be the root: allowing them would defeat the purpose. */
const WELL_KNOWN = new Set([
  "inbox", "archive", "drafts", "sentitems", "deleteditems", "junkemail", "outbox",
  "msgfolderroot", "clutter", "conversationhistory", "recoverableitemsdeletions",
  "scheduled", "searchfolders", "syncissues",
]);

/** Same wording whether a message is missing or out of scope: no existence oracle. */
const NOT_IN_SCOPE = "Message not found in the allowed folders.";

export interface M365MailOptions {
  maxAttachmentBytes: number;
  maxBodyChars: number;
}

/* ---------- FolderSource for the policy ---------- */

export class GraphFolderSource implements FolderSource {
  constructor(private readonly graph: GraphClient) {}

  async getFolder(id: string): Promise<Folder | null> {
    try {
      const f = await this.graph.request<GFolder>("GET", `/me/mailFolders/${assertGraphId(id, "folder id")}`, {
        query: { $select: FOLDER_SELECT },
      });
      return toFolder(f);
    } catch (err) {
      if (err instanceof GraphError && err.isNotFound) return null;
      throw err;
    }
  }

  async listChildFolders(id: string): Promise<Folder[]> {
    const items = await this.graph.getAll<GFolder>(
      `/me/mailFolders/${assertGraphId(id, "folder id")}/childFolders`,
      { $select: FOLDER_SELECT, $top: 100 },
    );
    return items.map(toFolder);
  }
}

/**
 * Split a configured path into folder names. Levels are separated by / or \ (as Outlook
 * shows them), and Outlook's "\\mailbox\Inbox\AI" form is accepted: the mailbox part is
 * dropped. A folder whose own name contains / or \ can't be named here.
 */
export function splitFolderPath(path: string): string[] {
  let p = path.trim();
  if (p.startsWith("\\\\")) {
    const rest = p.slice(2);
    const i = rest.search(/[\\/]/);
    p = i < 0 ? "" : rest.slice(i + 1);
  }
  return p.split(/[\\/]/).map((s) => s.trim()).filter(Boolean);
}

const sameName = (a: string, b: string) => a.normalize("NFC").toLowerCase() === b.normalize("NFC").toLowerCase();
const compact = (s: string) => s.toLowerCase().replace(/\s+/g, "");

/**
 * Resolve a configured path like "Inbox/AI", "Inbox\AI" or "Projects/AI" to a folder.
 * The first segment may be a well-known name (Inbox, Sent Items, ...) or a top-level
 * folder's name, in the mailbox's own language ("Postvak IN/AI" works too).
 * Refuses a path that resolves to a system folder itself, whatever it is called.
 */
export async function resolveFolderPath(graph: GraphClient, path: string): Promise<GFolder & { path: string }> {
  const segments = splitFolderPath(path);
  if (segments.length === 0) throw new Error(`Root folder "${path}" is empty`);

  const first = segments[0]!;
  let current: GFolder | null = null;
  if (WELL_KNOWN.has(compact(first))) {
    current = await getFolderOrNull(graph, compact(first)); // null: e.g. no Archive folder
  }
  if (!current) {
    const top = await graph.getAll<GFolder>("/me/mailFolders", { $select: FOLDER_SELECT, $top: 100 });
    current = pickOne(top, first, "the top of the mailbox");
  }
  const names = [current.displayName];
  for (const seg of segments.slice(1)) {
    const kids = await graph.getAll<GFolder>(`/me/mailFolders/${assertGraphId(current.id)}/childFolders`, {
      $select: FOLDER_SELECT,
      $top: 100,
    });
    current = pickOne(kids, seg, names.join("/"));
    names.push(current.displayName);
  }

  const system = await systemFolderIds(graph);
  if (system.has(current.id)) {
    throw new Error(
      `Root folder "${path}" is a whole system folder (${current.displayName}). Use a dedicated subfolder such as "Inbox/AI".`,
    );
  }
  return { ...current, path: names.join("/") };
}

/** Resolve every configured root. Fails if any is missing: never start with fewer roots. */
export async function resolveRoots(graph: GraphClient, paths: readonly string[]): Promise<RootFolder[]> {
  const out: RootFolder[] = [];
  for (const p of paths) {
    const f = await resolveFolderPath(graph, p);
    if (!out.some((r) => r.id === f.id)) out.push({ id: f.id, label: f.path });
  }
  return out;
}

async function getFolderOrNull(graph: GraphClient, idOrName: string): Promise<GFolder | null> {
  try {
    return await graph.request<GFolder>("GET", `/me/mailFolders/${idOrName}`, { query: { $select: FOLDER_SELECT } });
  } catch (err) {
    if (err instanceof GraphError && (err.isNotFound || err.status === 400)) return null;
    throw err;
  }
}

/** IDs of the well-known folders that exist in this mailbox. */
async function systemFolderIds(graph: GraphClient): Promise<Set<string>> {
  const found = await Promise.all([...WELL_KNOWN].map((name) => getFolderOrNull(graph, name)));
  return new Set(found.filter((f): f is GFolder => f !== null).map((f) => f.id));
}

function pickOne(folders: GFolder[], name: string, parentName: string): GFolder {
  const matches = folders.filter((f) => sameName(f.displayName, name));
  if (matches.length === 0) throw new Error(`Folder "${name}" not found under ${parentName}`);
  if (matches.length > 1) throw new Error(`More than one folder named "${name}" under ${parentName}`);
  return matches[0]!;
}

/* ---------- Mail provider ---------- */

export class M365Mail implements MailProvider {
  constructor(
    private readonly graph: GraphClient,
    private readonly policy: ScopePolicy,
    private readonly opts: M365MailOptions,
  ) {}

  async listFolders(): Promise<AllowedFolder[]> {
    const folders = await this.policy.allowedFolders();
    return [...folders.values()].sort((a, b) => a.path.localeCompare(b.path));
  }

  async listMessages(
    folderId: string,
    { top, skip, unreadOnly }: { top: number; skip: number; unreadOnly: boolean },
  ): Promise<MessageSummary[]> {
    const folder = await this.policy.assertFolder(folderId);
    const res = await this.graph.request<{ value: GMessage[] }>(
      "GET",
      `/me/mailFolders/${assertGraphId(folder.id)}/messages`,
      {
        query: {
          $select: SUMMARY_SELECT,
          $top: top,
          $skip: skip || undefined,
          $orderby: "receivedDateTime desc",
          $filter: unreadOnly ? "isRead eq false" : undefined,
        },
      },
    );
    return this.keepInScope(res.value, new Set([folder.id])).map(toSummary);
  }

  async searchMessages(query: string, { folderId, top }: { folderId?: string; top: number }): Promise<MessageSummary[]> {
    const cleaned = query.replace(/["\\]/g, " ").trim();
    if (!cleaned) return [];
    const allowed = await this.policy.allowedFolders();
    const targets = folderId ? [await this.policy.assertFolder(folderId)] : [...allowed.values()];

    const results: GMessage[] = [];
    for (const f of targets) {
      const res = await this.graph.request<{ value: GMessage[] }>(
        "GET",
        `/me/mailFolders/${assertGraphId(f.id)}/messages`,
        { query: { $select: SUMMARY_SELECT, $top: top, $search: `"${cleaned}"` } },
      );
      results.push(...res.value);
    }
    return this.keepInScope(results, new Set(allowed.keys()))
      .sort((a, b) => (b.receivedDateTime ?? "").localeCompare(a.receivedDateTime ?? ""))
      .slice(0, top)
      .map(toSummary);
  }

  async getMessage(messageId: string): Promise<MessageDetail> {
    await this.assertMessage(messageId);
    const msg = await this.graph.request<GMessage>("GET", `/me/messages/${assertGraphId(messageId, "message id")}`, {
      query: { $select: DETAIL_SELECT },
      textBody: true,
    });
    // Re-check on the response itself: the message may have moved since the first check.
    await this.assertFolderOrHide(msg.parentFolderId);

    let attachments: AttachmentInfo[] = [];
    if (msg.hasAttachments) attachments = await this.listAttachments(messageId);

    let body = msg.body?.content ?? "";
    if (body.length > this.opts.maxBodyChars) {
      body = body.slice(0, this.opts.maxBodyChars) + `\n\n[truncated at ${this.opts.maxBodyChars} characters]`;
    }
    return {
      ...toSummary(msg),
      to: (msg.toRecipients ?? []).map(formatAddress),
      cc: (msg.ccRecipients ?? []).map(formatAddress),
      conversationId: msg.conversationId,
      body,
      attachments,
    };
  }

  async getAttachment(messageId: string, attachmentId: string): Promise<AttachmentContent> {
    await this.assertMessage(messageId);
    const base = `/me/messages/${assertGraphId(messageId, "message id")}/attachments/${assertGraphId(attachmentId, "attachment id")}`;
    const meta = await this.graph.request<GAttachment>("GET", base, {
      query: { $select: "id,name,contentType,size,isInline" },
    });
    const info = toAttachmentInfo(meta);
    if (meta["@odata.type"] !== "#microsoft.graph.fileAttachment") {
      return { kind: "unsupported", info, reason: "Only file attachments are supported (not attached emails or links)." };
    }
    if (info.size > this.opts.maxAttachmentBytes) {
      return { kind: "unsupported", info, reason: `Attachment is larger than ${this.opts.maxAttachmentBytes} bytes.` };
    }
    const ct = info.contentType.toLowerCase();
    const isText = ct.startsWith("text/") || /json|xml|csv/.test(ct) || /\.(txt|csv|json|xml|md|log)$/i.test(info.name);
    const isImage = /^image\/(png|jpeg|gif|webp)$/.test(ct);
    if (!isText && !isImage) {
      return { kind: "unsupported", info, reason: `Content type ${info.contentType} is not supported yet.` };
    }
    const full = await this.graph.request<GAttachment>("GET", base);
    // Attachments don't carry a folder: re-check the parent message before returning content.
    await this.assertMessage(messageId);
    const bytes = full.contentBytes ?? "";
    if (isImage) return { kind: "image", info, base64: bytes };
    return { kind: "text", info, text: Buffer.from(bytes, "base64").toString("utf8") };
  }

  async createReplyDraft(messageId: string, comment: string, replyAll: boolean): Promise<DraftResult> {
    await this.assertMessage(messageId);
    const action = replyAll ? "createReplyAll" : "createReply";
    // Graph treats a createReply "comment" as plain text inside an HTML body, so line
    // breaks collapse into one paragraph. Instead: create the empty reply (it already
    // holds the quoted original), then write our HTML above the quote.
    const draft = await this.graph.request<GMessage>(
      "POST",
      `/me/messages/${assertGraphId(messageId, "message id")}/${action}`,
    );
    // The draft lives in Drafts, outside the allowed tree. This server created it a
    // moment ago and only writes to it; the model can never read Drafts.
    const draftPath = `/me/messages/${assertGraphId(draft.id, "draft id")}`;
    const current = await this.graph.request<GMessage>("GET", draftPath, { query: { $select: "body" } });
    const existing = current.body?.contentType?.toLowerCase() === "html" ? current.body.content : "";
    await this.graph.request("PATCH", draftPath, {
      body: { body: { contentType: "html", content: prependToHtmlBody(existing, textToHtml(comment)) } },
    });
    return { draftId: draft.id, subject: draft.subject ?? "", webLink: draft.webLink };
  }

  async moveMessage(messageId: string, destinationFolderId: string): Promise<MessageSummary> {
    await this.assertMessage(messageId);
    const dest = await this.policy.assertFolder(destinationFolderId);
    const moved = await this.graph.request<GMessage>("POST", `/me/messages/${assertGraphId(messageId, "message id")}/move`, {
      body: { destinationId: dest.id },
    });
    await this.assertFolderOrHide(moved.parentFolderId);
    return toSummary(moved);
  }

  async createFolder(parentFolderId: string, name: string): Promise<AllowedFolder> {
    const parent = await this.policy.assertFolder(parentFolderId);
    // Don't let the model grow the tree to the point where the policy fails closed
    // and locks everyone out.
    const room = await this.policy.roomForChild(parent);
    if (room !== true) throw new ScopeError(room);
    const displayName = name.trim();
    if (!displayName || displayName.length > 255 || /[\/\\]/.test(displayName)) {
      throw new ScopeError("Folder name must be 1-255 characters and must not contain / or \\.");
    }
    const created = await this.graph.request<GFolder>(
      "POST",
      `/me/mailFolders/${assertGraphId(parent.id)}/childFolders`,
      { body: { displayName } },
    );
    this.policy.invalidate();
    return this.policy.assertFolder(created.id);
  }

  async updateMessage(messageId: string, update: MessageUpdate): Promise<MessageSummary> {
    await this.assertMessage(messageId);
    const patch: Record<string, unknown> = {};
    if (update.isRead !== undefined) patch.isRead = update.isRead;
    if (update.flag !== undefined) patch.flag = { flagStatus: update.flag };
    if (update.categories !== undefined) patch.categories = update.categories;
    if (Object.keys(patch).length === 0) throw new ScopeError("Nothing to update.");
    await this.graph.request("PATCH", `/me/messages/${assertGraphId(messageId, "message id")}`, { body: patch });
    const msg = await this.graph.request<GMessage>("GET", `/me/messages/${assertGraphId(messageId, "message id")}`, {
      query: { $select: SUMMARY_SELECT },
    });
    await this.assertFolderOrHide(msg.parentFolderId); // moved out meanwhile: return nothing
    return toSummary(msg);
  }

  /* ---------- scope helpers ---------- */

  /** Looks up only the message's folder, then checks it. Bodies are never fetched before this passes. */
  private async assertMessage(messageId: string): Promise<AllowedFolder> {
    let parentFolderId: string;
    try {
      const meta = await this.graph.request<{ parentFolderId: string }>(
        "GET",
        `/me/messages/${assertGraphId(messageId, "message id")}`,
        { query: { $select: "parentFolderId" } },
      );
      parentFolderId = meta.parentFolderId;
    } catch (err) {
      // Any client error (not found, malformed, access denied, wrong item type, ...)
      // gets the same answer, so error codes can't reveal what an ID points to.
      // 401 (auth) and 429 (throttling) say nothing about the item and pass through.
      if (err instanceof GraphError && err.status >= 400 && err.status < 500 && err.status !== 401 && err.status !== 429) {
        throw new ScopeError(NOT_IN_SCOPE);
      }
      throw err;
    }
    return this.assertFolderOrHide(parentFolderId);
  }

  private async assertFolderOrHide(folderId: string | undefined): Promise<AllowedFolder> {
    try {
      return await this.policy.assertFolder(folderId);
    } catch (err) {
      if (err instanceof ScopeError) throw new ScopeError(NOT_IN_SCOPE);
      throw err;
    }
  }

  private keepInScope(messages: GMessage[], allowed: Set<string>): GMessage[] {
    // Defense in depth: drop anything Graph returns from outside the requested folders.
    return messages.filter((m) => allowed.has(m.parentFolderId));
  }

  private async listAttachments(messageId: string): Promise<AttachmentInfo[]> {
    const items = await this.graph.getAll<GAttachment>(
      `/me/messages/${assertGraphId(messageId, "message id")}/attachments`,
      { $select: "id,name,contentType,size,isInline" },
      100,
    );
    return items.map(toAttachmentInfo);
  }
}

/* ---------- mapping ---------- */

function toFolder(f: GFolder): Folder {
  return {
    id: f.id,
    name: f.displayName,
    parentId: f.parentFolderId ?? null,
    totalCount: f.totalItemCount,
    unreadCount: f.unreadItemCount,
  };
}

function formatAddress(a: GAddress | undefined): string {
  const name = a?.emailAddress?.name;
  const addr = a?.emailAddress?.address ?? "";
  return name && name !== addr ? `${name} <${addr}>` : addr;
}

function toSummary(m: GMessage): MessageSummary {
  return {
    id: m.id,
    folderId: m.parentFolderId,
    subject: m.subject ?? "",
    from: formatAddress(m.from),
    receivedAt: m.receivedDateTime ?? "",
    isRead: m.isRead ?? false,
    hasAttachments: m.hasAttachments ?? false,
    preview: m.bodyPreview ?? "",
    flag: m.flag?.flagStatus,
    categories: m.categories,
  };
}

function toAttachmentInfo(a: GAttachment): AttachmentInfo {
  return {
    id: a.id,
    name: a.name ?? "",
    contentType: a.contentType ?? "application/octet-stream",
    size: a.size ?? 0,
    isInline: a.isInline ?? false,
  };
}
