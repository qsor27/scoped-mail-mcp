import { appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";

/**
 * Append-only JSON-lines audit log. Records which tool touched which folder/message
 * and whether it was allowed. Never records message bodies, draft text or search text.
 */
export interface AuditEntry {
  tool: string;
  outcome: "allow" | "deny" | "error";
  folderId?: string;
  messageId?: string;
  detail?: string;
}

export interface AuditLog {
  write(entry: AuditEntry): Promise<void>;
}

export class FileAuditLog implements AuditLog {
  private ready: Promise<unknown>;
  constructor(private readonly path: string) {
    this.ready = mkdir(dirname(path), { recursive: true });
  }
  async write(entry: AuditEntry): Promise<void> {
    try {
      await this.ready;
      await appendFile(this.path, JSON.stringify({ ts: new Date().toISOString(), ...entry }) + "\n");
    } catch (err) {
      // Auditing must not break the server, but must not be silent either.
      process.stderr.write(`audit log write failed: ${String(err)}\n`);
    }
  }
}

export class MemoryAuditLog implements AuditLog {
  readonly entries: AuditEntry[] = [];
  async write(entry: AuditEntry): Promise<void> {
    this.entries.push(entry);
  }
}
