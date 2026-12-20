import { PHOTO_HASH, PHOTO_UUID, photoKey, imageTypes, copyImage } from '../../study-log-worker/src/image-storage.js';

// The source is the dedicated image backup bucket. The caller supplies a fresh
// isolated destination, separate from either production bucket.
export async function restoreStudyImages(restored, source, isolatedDestination) {
  if (restored?.payload.service !== 'study-log' || restored.db.prepare("SELECT count(*) AS enabled FROM study_log_accounts WHERE is_active=1").get().enabled) {
    throw new Error('IsolatedStudyLogRestoreRequired');
  }
  let images = 0;
  const notebook = restored.db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='study_notebook_images'").get();
  for (const table of notebook ? ['study_log_images', 'study_notebook_images'] : ['study_log_images']) {
    for (const row of restored.db.prepare(`SELECT record_id AS record, id, content_type AS mime, byte_size AS bytes, sha256
      FROM ${table} WHERE removed_at IS NULL ORDER BY record_id,id`).iterate()) {
      if (!PHOTO_UUID.test(row.record) || !PHOTO_UUID.test(row.id) || !PHOTO_HASH.test(row.sha256)
        || !imageTypes.has(row.mime) || !Number.isSafeInteger(row.bytes) || row.bytes < 1) throw new Error('StudyImageReferenceInvalid');
      await copyImage(source, isolatedDestination, photoKey(row.record, row.id), row);
      images++;
    }
  }
  return { images };
}
