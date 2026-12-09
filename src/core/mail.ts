/**
 * Provider-neutral mail operations exposed as MCP tools. Each provider (M365 now,
 * Gmail later) implements this interface and MUST apply ScopePolicy to every call.
 */

import type { AllowedFolder } from "./policy.js";

export interface MessageSummary {
  id: string;
  folderId: string;
  subject: string;
  from: string;
  receivedAt: string;
  isRead: boolean;
  hasAttachments: boolean;
  preview: string;
  flag?: string;
  categories?: string[];
}

export interface AttachmentInfo {
  id: string;
  name: string;
  contentType: string;
  size: number;
  isInline: boolean;
}

export interface MessageDetail extends MessageSummary {
  to: string[];
  cc: string[];
  conversationId?: string;
  body: string;
  attachments: AttachmentInfo[];
}

export type AttachmentContent =
  | { kind: "text"; info: AttachmentInfo; text: string }
  | { kind: "image"; info: AttachmentInfo; base64: string }
  | { kind: "unsupported"; info: AttachmentInfo; reason: string };

export interface DraftResult {
  draftId: string;
  subject: string;
  webLink?: string;
}

export interface MessageUpdate {
  isRead?: boolean;
  flag?: "flagged" | "complete" | "notFlagged";
  categories?: string[];
}

export interface MailProvider {
  listFolders(): Promise<AllowedFolder[]>;
  listMessages(folderId: string, opts: { top: number; skip: number; unreadOnly: boolean }): Promise<MessageSummary[]>;
  searchMessages(query: string, opts: { folderId?: string; top: number }): Promise<MessageSummary[]>;
  getMessage(messageId: string): Promise<MessageDetail>;
  getAttachment(messageId: string, attachmentId: string): Promise<AttachmentContent>;
  createReplyDraft(messageId: string, comment: string, replyAll: boolean): Promise<DraftResult>;
  moveMessage(messageId: string, destinationFolderId: string): Promise<MessageSummary>;
  createFolder(parentFolderId: string, name: string): Promise<AllowedFolder>;
  updateMessage(messageId: string, update: MessageUpdate): Promise<MessageSummary>;
}
