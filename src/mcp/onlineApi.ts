import { defaultSyncHttp, normalizeSyncUrl } from "../sync/transport";

export interface McpTokenInfo {
  id: string;
  name: string;
  createdAt: number;
  lastUsedAt: number | null;
  revokedAt: number | null;
}

export class OnlineMcpApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "OnlineMcpApiError";
    this.status = status;
  }
}

function decodeJson(body: Uint8Array | null | undefined): unknown {
  if (!body || body.length === 0) return null;
  try {
    return JSON.parse(new TextDecoder().decode(body));
  } catch {
    return null;
  }
}

function errorDetail(body: Uint8Array | null | undefined): string {
  const parsed = decodeJson(body);
  if (typeof parsed === "object" && parsed !== null && "error" in parsed && typeof parsed.error === "string") {
    return `: ${parsed.error}`;
  }
  return "";
}

async function request(
  baseUrl: string,
  token: string,
  method: "GET" | "POST" | "DELETE",
  path: string,
  body?: unknown,
): Promise<unknown> {
  const base = normalizeSyncUrl(baseUrl);
  if (!base) throw new Error("sync server URL is missing");
  const res = await defaultSyncHttp({
    method,
    url: `${base}${path}`,
    token,
    body: body === undefined ? undefined : new TextEncoder().encode(JSON.stringify(body)),
    contentType: body === undefined ? undefined : "application/json",
  });
  if (res.status < 200 || res.status >= 300) {
    throw new OnlineMcpApiError(res.status, `online MCP request failed (HTTP ${res.status})${errorDetail(res.body)}`);
  }
  return decodeJson(res.body);
}

export function onlineMcpUrl(baseUrl: string): string {
  const base = normalizeSyncUrl(baseUrl);
  if (!base) return "";
  return `${base}/api/mcp`;
}

export function onlineMcpHostWebSocketUrl(baseUrl: string, ticket: string): string {
  const base = normalizeSyncUrl(baseUrl);
  if (!base) throw new Error("sync server URL is empty");
  const url = new URL(base);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/api/mcp/host`;
  url.search = `?ticket=${encodeURIComponent(ticket)}`;
  url.hash = "";
  return url.toString();
}

export async function createMcpHostTicket(
  baseUrl: string,
  token: string,
): Promise<{ ticket: string; expiresAt: number }> {
  const data = (await request(baseUrl, token, "POST", "/api/mcp/host-ticket")) as Record<string, unknown> | null;
  if (!data || typeof data.ticket !== "string" || typeof data.expiresAt !== "number") {
    throw new Error("invalid host ticket response");
  }
  return { ticket: data.ticket, expiresAt: data.expiresAt };
}

function asToken(value: unknown): McpTokenInfo {
  const raw = (value ?? {}) as Record<string, unknown>;
  return {
    id: typeof raw.id === "string" ? raw.id : "",
    name: typeof raw.name === "string" ? raw.name : "",
    createdAt: typeof raw.createdAt === "number" ? raw.createdAt : 0,
    lastUsedAt: typeof raw.lastUsedAt === "number" ? raw.lastUsedAt : null,
    revokedAt: typeof raw.revokedAt === "number" ? raw.revokedAt : null,
  };
}

export async function listMcpTokens(baseUrl: string, token: string): Promise<McpTokenInfo[]> {
  const data = (await request(baseUrl, token, "GET", "/api/mcp/tokens")) as Record<string, unknown> | null;
  if (!data || !Array.isArray(data.tokens)) return [];
  return data.tokens.map(asToken);
}

export async function createMcpToken(
  baseUrl: string,
  token: string,
  name: string,
): Promise<{ token: McpTokenInfo; value: string }> {
  const data = (await request(baseUrl, token, "POST", "/api/mcp/tokens", { name })) as Record<string, unknown> | null;
  if (!data || typeof data.value !== "string") throw new Error("invalid MCP token response");
  return { token: asToken(data.token), value: data.value };
}

export async function revokeMcpToken(baseUrl: string, token: string, id: string): Promise<void> {
  await request(baseUrl, token, "DELETE", `/api/mcp/tokens/${encodeURIComponent(id)}`);
}

export interface OAuthClientInfo {
  id: string;
  name: string;
  redirectUris: string[];
  hasSecret: boolean;
  createdAt: number;
}

function asOAuthClient(value: unknown): OAuthClientInfo {
  const raw = (value ?? {}) as Record<string, unknown>;
  return {
    id: typeof raw.id === "string" ? raw.id : "",
    name: typeof raw.name === "string" ? raw.name : "",
    redirectUris: Array.isArray(raw.redirectUris) ? raw.redirectUris.filter((u): u is string => typeof u === "string") : [],
    hasSecret: raw.hasSecret === true,
    createdAt: typeof raw.createdAt === "number" ? raw.createdAt : 0,
  };
}

export async function listOAuthClients(baseUrl: string, token: string): Promise<OAuthClientInfo[]> {
  const data = (await request(baseUrl, token, "GET", "/api/mcp/oauth-clients")) as Record<string, unknown> | null;
  if (!data || !Array.isArray(data.clients)) return [];
  return data.clients.map(asOAuthClient);
}

export async function createOAuthClient(
  baseUrl: string,
  token: string,
  name: string,
  redirectUris?: string[],
): Promise<{ client: OAuthClientInfo; secret: string }> {
  const data = (await request(baseUrl, token, "POST", "/api/mcp/oauth-clients", {
    name,
    ...(redirectUris && redirectUris.length > 0 ? { redirectUris } : {}),
  })) as Record<string, unknown> | null;
  if (!data || typeof data.secret !== "string") throw new Error("invalid OAuth client response");
  return { client: asOAuthClient(data.client), secret: data.secret };
}

export async function revokeOAuthClient(baseUrl: string, token: string, id: string): Promise<void> {
  await request(baseUrl, token, "DELETE", `/api/mcp/oauth-clients/${encodeURIComponent(id)}`);
}
