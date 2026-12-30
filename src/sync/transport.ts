import { z } from "zod";
import { base64ToBytes, bytesToBase64, invoke, isTauri } from "../ipc";
import { sha256Hex } from "./blob";

export type OutlineMemberRole = "owner" | "editor" | "viewer";

export interface RemoteOutline {
  id: string;
  role: OutlineMemberRole;
  ownerId: string;
  ownerName: string;
  cursor: number;
  updatedAt: number;
  deletedAt: number | null;
}

export interface OutlineMember {
  userId: string;
  username: string;
  role: OutlineMemberRole;
  addedAt: number;
}

export interface LiveTicket {
  ticket: string;
  expiresAt: number;
  role: OutlineMemberRole;
}

export interface PublicShareInfo {
  nodeId: string;
  token: string;
  updatedAt: number;
}

export interface PeopleDocInfo {
  id: string;
  cursor: number;
  createdAt: number;
  updatedAt: number;
}

export interface RemoteUpdate {
  cursor: number;
  sha256: string;
  size: number;
}

export interface RemoteSnapshot {
  cursor: number;
  sha256: string;
  size: number;
}

export interface ChangesPage {
  cursor: number;
  snapshot: RemoteSnapshot | null;
  updates: RemoteUpdate[];
  nextCursor: number;
}

export interface PutResult {
  cursor: number;
  sha256: string;
  size: number;
}

export interface DeleteResult {
  deleted: boolean;
  deletedAt: number | null;
}

export interface WaitResult {
  cursor: number;
  deletedAt: number | null;
  changed: boolean;
}

export interface SyncApi {
  listOutlines(): Promise<RemoteOutline[]>;
  putUpdate(outlineId: string, deviceId: string, seq: number, bytes: Uint8Array): Promise<PutResult>;
  getChanges(outlineId: string, since: number, limit?: number): Promise<ChangesPage>;
  getUpdate(outlineId: string, cursor: number, expectedSha256: string): Promise<Uint8Array | null>;
  /** Batch download for a contiguous cursor range; older servers return 404 and callers fall back. */
  getUpdates?(outlineId: string, updates: readonly RemoteUpdate[]): Promise<Uint8Array[]>;
  getSnapshot(outlineId: string, expectedSha256: string): Promise<Uint8Array | null>;
  putSnapshot(outlineId: string, coversCursor: number, bytes: Uint8Array): Promise<PutResult>;
  deleteOutline(outlineId: string): Promise<DeleteResult>;
  /** Optional long-poll for remote cursor changes (HTTP server provides this). */
  waitForChanges?(outlineId: string, since: number, timeoutMs: number): Promise<WaitResult>;
  listMembers(outlineId: string): Promise<OutlineMember[]>;
  addMember(outlineId: string, username: string, role: Exclude<OutlineMemberRole, "owner">): Promise<OutlineMember>;
  updateMember(outlineId: string, userId: string, role: Exclude<OutlineMemberRole, "owner">): Promise<OutlineMember>;
  removeMember(outlineId: string, userId: string): Promise<void>;
  createLiveTicket(outlineId: string): Promise<LiveTicket>;
  listPublicShares(outlineId: string): Promise<PublicShareInfo[]>;
  putPublicShare(outlineId: string, nodeId: string, payload: Uint8Array): Promise<PublicShareInfo>;
  deletePublicShare(outlineId: string, nodeId: string): Promise<void>;
  /** Account-scoped singleton people document; never an outline or membership resource. */
  ensurePeople(): Promise<PeopleDocInfo>;
  putPeopleUpdate(deviceId: string, seq: number, bytes: Uint8Array): Promise<PutResult>;
  getPeopleChanges(since: number, limit?: number): Promise<ChangesPage>;
  getPeopleUpdate(cursor: number, expectedSha256: string): Promise<Uint8Array | null>;
  getPeopleUpdates?(updates: readonly RemoteUpdate[]): Promise<Uint8Array[]>;
  getPeopleSnapshot(expectedSha256: string): Promise<Uint8Array | null>;
  putPeopleSnapshot(coversCursor: number, bytes: Uint8Array): Promise<PutResult>;
  waitForPeopleChanges?(since: number, timeoutMs: number): Promise<WaitResult>;
}

export interface SyncHttpRequest {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  url: string;
  token: string;
  ifNoneMatch?: string;
  body?: Uint8Array;
  contentType?: string;
}

export interface SyncHttpResponse {
  status: number;
  etag?: string | null;
  body?: Uint8Array | null;
}

export type SyncHttpFn = (request: SyncHttpRequest) => Promise<SyncHttpResponse>;

interface TauriHttpResponse {
  status: number;
  etag?: string | null;
  bodyB64?: string | null;
}

export class SyncApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function tauriHttp(request: SyncHttpRequest): Promise<SyncHttpResponse> {
  const res = await invoke<TauriHttpResponse>("sync_http", {
    method: request.method,
    url: request.url,
    token: request.token,
    etag: request.ifNoneMatch ?? null,
    bodyB64: request.body ? bytesToBase64(request.body) : null,
    contentType: request.contentType ?? null,
  });
  return {
    status: res.status,
    etag: res.etag ?? null,
    body: res.bodyB64 ? base64ToBytes(res.bodyB64) : null,
  };
}

async function browserHttp(request: SyncHttpRequest): Promise<SyncHttpResponse> {
  const headers: Record<string, string> = {};
  if (request.token) headers.Authorization = `Bearer ${request.token}`;
  if (request.ifNoneMatch) headers["If-None-Match"] = request.ifNoneMatch;
  if (request.body) headers["Content-Type"] = request.contentType ?? "application/octet-stream";
  const requestBody = request.body ? new Uint8Array(request.body).buffer : undefined;
  const res = await fetch(request.url, {
    method: request.method,
    headers,
    credentials: "include",
    body: requestBody,
  });
  const etag = res.headers.get("etag");
  if (res.status === 304 || res.status === 404 || res.status === 204) {
    return { status: res.status, etag, body: null };
  }
  const responseBody = new Uint8Array(await res.arrayBuffer());
  return { status: res.status, etag, body: responseBody };
}

/** Validate and normalise a sync server base URL (blank = sync off). */
export function normalizeSyncUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("sync server URL is invalid");
  }
  const localHttp =
    parsed.protocol === "http:" &&
    ["localhost", "127.0.0.1", "::1", "[::1]"].includes(parsed.hostname);
  if (parsed.protocol !== "https:" && !localHttp) {
    throw new Error("sync URL must use https (http is allowed only for localhost)");
  }
  if (parsed.username || parsed.password) {
    throw new Error("sync URL must not contain credentials");
  }
  if (parsed.search || parsed.hash) {
    throw new Error("sync URL must not contain a query or fragment");
  }
  return trimmed;
}

/** Raw sync HTTP request routed through Rust in Tauri or fetch (with cookie) in web. */
export const defaultSyncHttp: SyncHttpFn = (request) =>
  isTauri ? tauriHttp(request) : browserHttp(request);

const OutlineMemberRoleSchema = z.enum(["owner", "editor", "viewer"]);
const OutlineSchema = z.object({
  id: z.string(),
  role: OutlineMemberRoleSchema.default("owner"),
  ownerId: z.string().default(""),
  ownerName: z.string().default(""),
  cursor: z.number().int().nonnegative(),
  updatedAt: z.number(),
  deletedAt: z.number().nullable(),
});
const OutlineListSchema = z.object({ outlines: z.array(OutlineSchema) });
const MemberSchema = z.object({
  userId: z.string(),
  username: z.string(),
  role: OutlineMemberRoleSchema,
  addedAt: z.number(),
});
const MemberListSchema = z.object({ members: z.array(MemberSchema) });
const MemberResultSchema = z.object({ member: MemberSchema });
const LiveTicketSchema = z.object({
  ticket: z.string(),
  expiresAt: z.number(),
  role: OutlineMemberRoleSchema,
});
const PublicShareSchema = z.object({
  nodeId: z.string(),
  token: z.string(),
  updatedAt: z.number(),
});
const PublicShareListSchema = z.object({ shares: z.array(PublicShareSchema) });
const PublicShareResultSchema = z.object({ share: PublicShareSchema });
const PeopleDocSchema = z.object({
  id: z.string(),
  cursor: z.number().int().nonnegative(),
  createdAt: z.number(),
  updatedAt: z.number(),
});
const PeopleEnsureSchema = z.object({ people: PeopleDocSchema });
const UpdateSchema = z.object({
  cursor: z.number().int().nonnegative(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  size: z.number().int().nonnegative(),
});
const SnapshotSchema = UpdateSchema;
const ChangesSchema = z.object({
  cursor: z.number().int().nonnegative(),
  snapshot: SnapshotSchema.nullable(),
  updates: z.array(UpdateSchema),
  nextCursor: z.number().int().nonnegative(),
});
const PutSchema = z.object({
  cursor: z.number().int().nonnegative(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  size: z.number().int().nonnegative(),
});
const DeleteSchema = z.object({
  deleted: z.boolean(),
  deletedAt: z.number().nullable(),
});
const WaitSchema = z.object({
  cursor: z.number().int().nonnegative(),
  deletedAt: z.number().nullable(),
  changed: z.boolean(),
});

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

/** Build a WebSocket URL for the live channel from the HTTP sync server base URL. */
export function liveWebSocketUrl(baseUrl: string, outlineId: string, ticket: string): string {
  const base = normalizeSyncUrl(baseUrl);
  if (!base) throw new Error("sync server URL is empty");
  const url = new URL(base);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/api/outlines/${encodeURIComponent(outlineId)}/live`;
  url.search = `?ticket=${encodeURIComponent(ticket)}`;
  url.hash = "";
  return url.toString();
}

/** HTTP client for the first-party cursor sync API. Empty token = browser cookie auth. */
export function createHttpSyncApi(
  baseUrl: string,
  token = "",
  http: SyncHttpFn = defaultSyncHttp,
): SyncApi {
  const base = normalizeSyncUrl(baseUrl);
  if (!base) throw new Error("sync server URL is empty");
  const encode = (value: string) => encodeURIComponent(value);

  async function request(
    method: SyncHttpRequest["method"],
    path: string,
    init: { body?: Uint8Array; contentType?: string } = {},
  ): Promise<SyncHttpResponse> {
    return http({
      method,
      url: `${base}${path}`,
      token,
      body: init.body,
      contentType: init.contentType,
    });
  }

  function assertOk(res: SyncHttpResponse, what: string): void {
    if (res.status < 200 || res.status >= 300) {
      throw new SyncApiError(res.status, `${what} failed (HTTP ${res.status})${errorDetail(res.body)}`);
    }
  }

  async function fetchVerified(
    path: string,
    expectedSha256: string,
    what: string,
  ): Promise<Uint8Array | null> {
    const res = await request("GET", path);
    if (res.status === 404) return null;
    assertOk(res, what);
    const body = res.body ?? new Uint8Array(0);
    if ((await sha256Hex(body)) !== expectedSha256) {
      throw new SyncApiError(502, `${what} failed: hash mismatch`);
    }
    return body;
  }

  async function fetchUpdateRange(
    path: string,
    updates: readonly RemoteUpdate[],
  ): Promise<Uint8Array[]> {
    if (updates.length === 0) return [];
    const first = updates[0]!;
    for (let i = 0; i < updates.length; i++) {
      if (updates[i]!.cursor !== first.cursor + i) {
        throw new Error("update range must be contiguous");
      }
    }
    const last = updates[updates.length - 1]!;
    const res = await request("GET", `${path}?from=${first.cursor}&to=${last.cursor}`);
    assertOk(res, "download updates");
    const body = res.body ?? new Uint8Array(0);
    const expectedLength = updates.reduce((sum, update) => sum + update.size, 0);
    if (body.length !== expectedLength) {
      throw new SyncApiError(502, "download updates failed: size mismatch");
    }
    const blobs: Uint8Array[] = [];
    let offset = 0;
    for (const update of updates) {
      const bytes = body.subarray(offset, offset + update.size);
      offset += update.size;
      if ((await sha256Hex(bytes)) !== update.sha256) {
        throw new SyncApiError(502, "download update failed: hash mismatch");
      }
      blobs.push(bytes);
    }
    return blobs;
  }

  return {
    async listOutlines() {
      const res = await request("GET", "/api/outlines");
      assertOk(res, "list outlines");
      return OutlineListSchema.parse(decodeJson(res.body)).outlines;
    },

    async putUpdate(outlineId, deviceId, seq, payload) {
      const res = await request(
        "PUT",
        `/api/outlines/${encode(outlineId)}/updates/${encode(deviceId)}/${seq}`,
        { body: payload, contentType: "application/octet-stream" },
      );
      assertOk(res, "upload update");
      return PutSchema.parse(decodeJson(res.body));
    },

    async getChanges(outlineId, since, limit = 200) {
      const res = await request(
        "GET",
        `/api/outlines/${encode(outlineId)}/changes?since=${since}&limit=${limit}`,
      );
      assertOk(res, "fetch changes");
      return ChangesSchema.parse(decodeJson(res.body));
    },

    async getUpdate(outlineId, cursor, expectedSha256) {
      return fetchVerified(
        `/api/outlines/${encode(outlineId)}/updates/${cursor}`,
        expectedSha256,
        "download update",
      );
    },

    async getUpdates(outlineId, updates) {
      return fetchUpdateRange(`/api/outlines/${encode(outlineId)}/updates`, updates);
    },

    async getSnapshot(outlineId, expectedSha256) {
      return fetchVerified(
        `/api/outlines/${encode(outlineId)}/snapshot`,
        expectedSha256,
        "download snapshot",
      );
    },

    async putSnapshot(outlineId, coversCursor, payload) {
      const res = await request(
        "PUT",
        `/api/outlines/${encode(outlineId)}/snapshot?coversCursor=${coversCursor}`,
        { body: payload, contentType: "application/octet-stream" },
      );
      assertOk(res, "upload snapshot");
      return PutSchema.parse(decodeJson(res.body));
    },

    async deleteOutline(outlineId) {
      const res = await request("DELETE", `/api/outlines/${encode(outlineId)}`);
      assertOk(res, "delete outline");
      return DeleteSchema.parse(decodeJson(res.body));
    },

    async waitForChanges(outlineId, since, timeoutMs) {
      const res = await request(
        "GET",
        `/api/outlines/${encode(outlineId)}/wait?since=${since}&timeout=${Math.max(0, Math.floor(timeoutMs))}`,
      );
      if (res.status === 204) return { cursor: since, deletedAt: null, changed: false };
      assertOk(res, "wait for changes");
      return WaitSchema.parse(decodeJson(res.body));
    },

    async listMembers(outlineId) {
      const res = await request("GET", `/api/outlines/${encode(outlineId)}/members`);
      assertOk(res, "list members");
      return MemberListSchema.parse(decodeJson(res.body)).members;
    },

    async addMember(outlineId, username, role) {
      const res = await request(
        "POST",
        `/api/outlines/${encode(outlineId)}/members`,
        { body: new TextEncoder().encode(JSON.stringify({ username, role })), contentType: "application/json" },
      );
      assertOk(res, "add member");
      return MemberResultSchema.parse(decodeJson(res.body)).member;
    },

    async updateMember(outlineId, userId, role) {
      const res = await request(
        "PATCH",
        `/api/outlines/${encode(outlineId)}/members/${encode(userId)}`,
        { body: new TextEncoder().encode(JSON.stringify({ role })), contentType: "application/json" },
      );
      assertOk(res, "update member");
      return MemberResultSchema.parse(decodeJson(res.body)).member;
    },

    async removeMember(outlineId, userId) {
      const res = await request(
        "DELETE",
        `/api/outlines/${encode(outlineId)}/members/${encode(userId)}`,
      );
      assertOk(res, "remove member");
    },

    async createLiveTicket(outlineId) {
      const res = await request("POST", `/api/outlines/${encode(outlineId)}/live-ticket`);
      assertOk(res, "create live ticket");
      return LiveTicketSchema.parse(decodeJson(res.body));
    },

    async listPublicShares(outlineId) {
      const res = await request("GET", `/api/outlines/${encode(outlineId)}/public-shares`);
      assertOk(res, "list public shares");
      return PublicShareListSchema.parse(decodeJson(res.body)).shares;
    },

    async putPublicShare(outlineId, nodeId, payload) {
      const res = await request(
        "PUT",
        `/api/outlines/${encode(outlineId)}/public-shares/${encode(nodeId)}`,
        { body: payload, contentType: "application/json" },
      );
      assertOk(res, "save public share");
      return PublicShareResultSchema.parse(decodeJson(res.body)).share;
    },

    async deletePublicShare(outlineId, nodeId) {
      const res = await request(
        "DELETE",
        `/api/outlines/${encode(outlineId)}/public-shares/${encode(nodeId)}`,
      );
      assertOk(res, "revoke public share");
    },

    async ensurePeople() {
      const res = await request("POST", "/api/people/ensure");
      assertOk(res, "open people directory");
      return PeopleEnsureSchema.parse(decodeJson(res.body)).people;
    },

    async putPeopleUpdate(deviceId, seq, payload) {
      const res = await request(
        "PUT",
        `/api/people/updates/${encode(deviceId)}/${seq}`,
        { body: payload, contentType: "application/octet-stream" },
      );
      assertOk(res, "upload people update");
      return PutSchema.parse(decodeJson(res.body));
    },

    async getPeopleChanges(since, limit = 200) {
      const res = await request("GET", `/api/people/changes?since=${since}&limit=${limit}`);
      assertOk(res, "fetch people changes");
      return ChangesSchema.parse(decodeJson(res.body));
    },

    async getPeopleUpdate(cursor, expectedSha256) {
      return fetchVerified(
        `/api/people/updates/${cursor}`,
        expectedSha256,
        "download people update",
      );
    },

    async getPeopleUpdates(updates) {
      return fetchUpdateRange("/api/people/updates", updates);
    },

    async getPeopleSnapshot(expectedSha256) {
      return fetchVerified(
        "/api/people/snapshot",
        expectedSha256,
        "download people snapshot",
      );
    },

    async putPeopleSnapshot(coversCursor, payload) {
      const res = await request(
        "PUT",
        `/api/people/snapshot?coversCursor=${coversCursor}`,
        { body: payload, contentType: "application/octet-stream" },
      );
      assertOk(res, "upload people snapshot");
      return PutSchema.parse(decodeJson(res.body));
    },

    async waitForPeopleChanges(since, timeoutMs) {
      const res = await request(
        "GET",
        `/api/people/wait?since=${since}&timeout=${Math.max(0, Math.floor(timeoutMs))}`,
      );
      if (res.status === 204) return { cursor: since, deletedAt: null, changed: false };
      assertOk(res, "wait for people changes");
      return WaitSchema.parse(decodeJson(res.body));
    },
  };
}
