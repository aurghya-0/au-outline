export interface ServerConfig {
  publicUrl: string | null;
  updateMaxBytes: number;
  snapshotMaxBytes: number;
  quotaBytes: number;
  tombstoneRetentionMs: number;
  sessionTtlMs: number;
  cookieName: string;
}

export const DEFAULT_CONFIG: ServerConfig = {
  publicUrl: null,
  updateMaxBytes: 8 * 1024 * 1024,
  snapshotMaxBytes: 20 * 1024 * 1024,
  quotaBytes: 1024 * 1024 * 1024,
  tombstoneRetentionMs: 30 * 24 * 60 * 60 * 1000,
  sessionTtlMs: 30 * 24 * 60 * 60 * 1000,
  cookieName: "au_session",
};

export function resolveConfig(partial: Partial<ServerConfig> = {}): ServerConfig {
  return { ...DEFAULT_CONFIG, ...partial };
}

function positiveInt(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

export function configFromEnv(env: Record<string, string | undefined> = process.env): ServerConfig {
  const publicUrl = env.AU_OUTLINE_PUBLIC_URL?.trim().replace(/\/+$/, "") || null;
  const days = env.AU_OUTLINE_TOMBSTONE_DAYS;
  const tombstoneDays = days && /^\d+$/.test(days) ? Number(days) : 30;
  return resolveConfig({
    publicUrl,
    updateMaxBytes: positiveInt(env.AU_OUTLINE_MAX_UPDATE_BYTES, DEFAULT_CONFIG.updateMaxBytes),
    snapshotMaxBytes: positiveInt(env.AU_OUTLINE_MAX_SNAPSHOT_BYTES, DEFAULT_CONFIG.snapshotMaxBytes),
    quotaBytes: positiveInt(env.AU_OUTLINE_QUOTA_BYTES, DEFAULT_CONFIG.quotaBytes),
    tombstoneRetentionMs: tombstoneDays * 24 * 60 * 60 * 1000,
  });
}
