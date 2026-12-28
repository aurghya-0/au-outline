package store

import (
	"context"
	"time"

	"au-outline-sync/internal/blobs"

	"github.com/jackc/pgx/v5"
)

// BlobReferencedByAny reports whether any outline_updates or snapshots row (for any user) references sha.
func BlobReferencedByAny(ctx context.Context, q Querier, sha string) (bool, error) {
	var count int64
	err := q.QueryRow(ctx, `SELECT
		(SELECT COUNT(*) FROM outline_updates WHERE sha256 = $1) +
		(SELECT COUNT(*) FROM snapshots WHERE sha256 = $1)`, sha).Scan(&count)
	if err != nil {
		return false, err
	}
	return count > 0, nil
}

// RemoveBlobIfUnreferenced removes a blob file when no DB row references it anymore.
func RemoveBlobIfUnreferenced(ctx context.Context, s *Store, b *blobs.Store, sha string) (bool, error) {
	ref, err := BlobReferencedByAny(ctx, s.Pool, sha)
	if err != nil {
		return false, err
	}
	if ref {
		return false, nil
	}
	if err := b.Remove(sha); err != nil {
		return false, err
	}
	return true, nil
}

// PurgeExpired deletes outlines whose tombstone retention elapsed and removes unreferenced blobs.
func PurgeExpired(ctx context.Context, s *Store, b *blobs.Store, now time.Time) (outlines int, removedBlobs int, err error) {
	rows, err := s.Pool.Query(ctx, `SELECT user_id, id FROM outlines
		WHERE deleted_at IS NOT NULL AND purge_after IS NOT NULL AND purge_after <= $1`, now.UnixMilli())
	if err != nil {
		return 0, 0, err
	}
	type ref struct{ userID, id string }
	var expired []ref
	for rows.Next() {
		var r ref
		if err := rows.Scan(&r.userID, &r.id); err != nil {
			rows.Close()
			return 0, 0, err
		}
		expired = append(expired, r)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return 0, 0, err
	}
	rows.Close()

	for _, r := range expired {
		var shas []string
		txErr := s.Tx(ctx, func(tx pgx.Tx) error {
			collect := func(sql string) error {
				rs, err := tx.Query(ctx, sql, r.userID, r.id)
				if err != nil {
					return err
				}
				defer rs.Close()
				for rs.Next() {
					var sha string
					if err := rs.Scan(&sha); err != nil {
						return err
					}
					shas = append(shas, sha)
				}
				return rs.Err()
			}
			if err := collect("SELECT sha256 FROM outline_updates WHERE user_id = $1 AND outline_id = $2"); err != nil {
				return err
			}
			if err := collect("SELECT sha256 FROM snapshots WHERE user_id = $1 AND outline_id = $2"); err != nil {
				return err
			}
			_, err := tx.Exec(ctx, "DELETE FROM outlines WHERE user_id = $1 AND id = $2", r.userID, r.id)
			return err
		})
		if txErr != nil {
			return outlines, removedBlobs, txErr
		}
		outlines++
		for _, sha := range shas {
			removed, err := RemoveBlobIfUnreferenced(ctx, s, b, sha)
			if err != nil {
				return outlines, removedBlobs, err
			}
			if removed {
				removedBlobs++
			}
		}
	}

	// Sweep orphaned blobs and stale temp uploads older than one hour.
	cutoff := now.Add(-time.Hour)
	swept, err := b.RemoveUnreferencedOlderThan(cutoff, func(sha string) (bool, error) {
		return BlobReferencedByAny(ctx, s.Pool, sha)
	})
	if err != nil {
		return outlines, removedBlobs, err
	}
	return outlines, removedBlobs + swept, nil
}
