/**
 * Minimal Microsoft Graph REST client (plain fetch; no Graph SDK dependency).
 *
 * Every request asks for immutable IDs so message IDs survive moves between folders.
 */

const GRAPH_BASE = "https://graph.microsoft.com/v1.0";

export class GraphError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "GraphError";
  }
  get isNotFound(): boolean {
    return (
      this.status === 404 ||
      this.code === "ErrorItemNotFound" ||
      this.code === "ErrorInvalidIdMalformed" ||
      this.code === "ErrorInvalidId"
    );
  }
}

/**
 * IDs from the model are inserted into URL paths. Graph IDs are URL-safe base64, so
 * anything else (slashes, dots, query characters) is rejected to prevent path tricks
 * such as "../../users/someone-else".
 */
const ID_PATTERN = /^[A-Za-z0-9_\-=+]{1,1024}$/;
export function assertGraphId(id: string, what = "id"): string {
  if (typeof id !== "string" || !ID_PATTERN.test(id)) {
    throw new GraphError(400, "InvalidIdFormat", `Invalid ${what}.`);
  }
  return encodeURIComponent(id);
}

export interface RequestOptions {
  query?: Record<string, string | number | undefined>;
  body?: unknown;
  /** Return message bodies as plain text instead of HTML. */
  textBody?: boolean;
}

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export class GraphClient {
  constructor(
    private readonly getToken: () => Promise<string>,
    private readonly fetchImpl: FetchLike = (url, init) => fetch(url, init),
    private readonly base = GRAPH_BASE,
  ) {}

  async request<T>(method: string, path: string, opts: RequestOptions = {}): Promise<T> {
    if (!path.startsWith("/")) throw new Error("Graph path must start with /");
    const url = new URL(this.base + path);
    for (const [k, v] of Object.entries(opts.query ?? {})) {
      if (v !== undefined) url.searchParams.set(k, String(v));
    }
    return this.send<T>(method, url.toString(), opts);
  }

  /** Follows @odata.nextLink up to `maxItems`. */
  async getAll<T>(path: string, query: RequestOptions["query"] = {}, maxItems = 1000): Promise<T[]> {
    const out: T[] = [];
    let page = await this.request<{ value: T[]; "@odata.nextLink"?: string }>("GET", path, { query });
    out.push(...page.value);
    while (page["@odata.nextLink"] && out.length < maxItems) {
      const next = page["@odata.nextLink"];
      if (!next.startsWith(this.base + "/")) throw new Error("Unexpected nextLink host");
      page = await this.send("GET", next, {});
      out.push(...page.value);
    }
    return out.slice(0, maxItems);
  }

  private async send<T>(method: string, url: string, opts: RequestOptions): Promise<T> {
    const prefer = ['IdType="ImmutableId"'];
    if (opts.textBody) prefer.push('outlook.body-content-type="text"');

    for (let attempt = 0; ; attempt++) {
      const token = await this.getToken();
      const headers: Record<string, string> = {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
        Prefer: prefer.join(", "),
      };
      let body: string | undefined;
      if (opts.body !== undefined) {
        headers["Content-Type"] = "application/json";
        body = JSON.stringify(opts.body);
      }
      const res = await this.fetchImpl(url, { method, headers, body });

      if ((res.status === 429 || res.status === 503) && attempt < 3) {
        const retryAfter = Math.min(Number(res.headers.get("Retry-After") ?? "2") || 2, 10);
        await new Promise((r) => setTimeout(r, retryAfter * 1000));
        continue;
      }
      if (res.status === 204) return undefined as T;

      const text = await res.text();
      const json = text ? safeJson(text) : undefined;
      if (!res.ok) {
        const err = (json as { error?: { code?: string; message?: string } } | undefined)?.error;
        throw new GraphError(res.status, err?.code ?? "Unknown", err?.message ?? `Graph returned ${res.status}`);
      }
      return json as T;
    }
  }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
