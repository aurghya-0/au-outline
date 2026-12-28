import type { BlobStore } from "./blobs";
import type { Db } from "./db";

export async function purgeExpired(
  db: Db,
  blobs: BlobStore,
  now = Date.now(),
): Promise<{ outlines: number; blobs: number }> {
  const expired = await db.query<{ user_id: string; id: string }>(
    `SELECT user_id, id FROM outlines
     WHERE deleted_at IS NOT NULL AND purge_after IS NOT NULL AND purge_after <= $1`,
    [now],
  );
  let outlines = 0;
  let removedBlobs = 0;
  for (const row of expired.rows) {
    const refs = await db.tx(async (tx) => {
      const snapshots = await tx.query<{ sha256: string }>(
        "SELECT sha256 FROM snapshots WHERE user_id = $1 AND outline_id = $2",
        [row.user_id, row.id],
      );
      const updates = await tx.query<{ sha256: string }>(
        "SELECT sha256 FROM outline_updates WHERE user_id = $1 AND outline_id = $2",
        [row.user_id, row.id],
      );
      await tx.query("DELETE FROM outlines WHERE user_id = $1 AND id = $2", [row.user_id, row.id]);
      return [...new Set([...snapshots.rows, ...updates.rows].map((item) => item.sha256))];
    });
    outlines++;
    for (const sha256 of refs) {
      const remaining = await db.query<{ count: string | number }>(
        `SELECT
          (SELECT COUNT(*) FROM outline_updates WHERE sha256 = $1) +
          (SELECT COUNT(*) FROM snapshots WHERE sha256 = $1) AS count`,
        [sha256],
      );
      if (Number(remaining.rows[0]?.count ?? 0) === 0) {
        await blobs.remove(sha256).catch(() => {});
        removedBlobs++;
      }
    }
  }
  return { outlines, blobs: removedBlobs };
}
