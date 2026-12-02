import { uuidv7 } from "../../api/src/ids.js";

const reconciliationRows = `SELECT id,storage_key,storage_version_id,size_bytes,sha256 FROM (
  SELECT id,storage_key,storage_version_id,size_bytes,sha256 FROM question_evidence_attachments
  WHERE status='active' AND size_bytes IS NOT NULL AND sha256 IS NOT NULL
  UNION ALL
  SELECT id,storage_key,storage_version_id,size_bytes,sha256 FROM receipt_attachments
  WHERE status='ready' AND size_bytes IS NOT NULL AND sha256 IS NOT NULL
  UNION ALL
  SELECT id,storage_key,storage_version_id,size_bytes,sha256 FROM other_record_highlight_photos
  WHERE status='ready' AND size_bytes IS NOT NULL AND sha256 IS NOT NULL
) objects ORDER BY md5(objects.id::text || current_date::text) LIMIT $1`;

// COS 冷归档对象 HEAD 可读、GET 直读会报 InvalidObjectState；这是预期状态而不是损坏。
const COLD_ARCHIVE_CODES = new Set(["InvalidObjectState", "InvalidObjectStateError"]);
// 瞬时错误（网络/凭证）不得计入 mismatch_count：否则一次抖动会把正常对象标记为损坏并触发告警。
const TRANSIENT_ERROR_CODES = new Set([
  "ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "ESOCKETTIMEDOUT", "EAI_AGAIN", "ENOTFOUND", "EPIPE",
  "SlowDown", "ServiceUnavailable", "InternalError", "RequestTimeout",
  "COS_NOT_CONFIGURED", "COS_CREDENTIALS_NOT_READY", "COS_CREDENTIALS_EXPIRED", "COS_CREDENTIAL_REFRESH_FAILED", "COS_CREDENTIAL_REFRESH_TIMEOUT",
]);
function classifyVerificationError(error) {
  // cos-nodejs-sdk-v5 的部分错误码挂在 error.error.Code（COS 服务端返回体），不只 error.code。
  const code = String(error?.code || error?.error?.Code || "");
  if (COLD_ARCHIVE_CODES.has(code)) return "cold";
  if (TRANSIENT_ERROR_CODES.has(code)) return "transient";
  if (Number(error?.statusCode) >= 500) return "transient";
  if (/^5\d\d$/.test(code)) return "transient";
  return "mismatch";
}

export async function runObjectReconciliation({ pool, cos, policyVersion, sampleSize, leaseSeconds = 900 }) {
  const workerId = uuidv7();
  const client = await pool.connect();
  let advisoryHeld = false;
  let destroyConnection = false;
  let run;
  try {
    // 先取会话级 advisory lock 再开事务，避免锁与事务边界耦合导致泄漏。
    const lock = await client.query("SELECT pg_try_advisory_lock(hashtext('junde-object-reconciliation-run')) acquired");
    advisoryHeld = lock.rows[0].acquired;
    if (!advisoryHeld) return { skipped: "locked" };
    await client.query("BEGIN");
    const done = await client.query("SELECT 1 FROM object_reconciliation_runs WHERE policy_version=$1 AND status='succeeded' AND started_at>=date_trunc('day',now()) LIMIT 1", [policyVersion]);
    if (done.rowCount) { await client.query("COMMIT"); return { skipped: "already_completed" }; }
    // 当日失败冷却 1 小时：避免每分钟重复下载 100 个对象造成带宽放大。
    const cooling = await client.query("SELECT 1 FROM object_reconciliation_runs WHERE policy_version=$1 AND status='failed' AND completed_at>now()-INTERVAL '1 hour' LIMIT 1", [policyVersion]);
    if (cooling.rowCount) { await client.query("COMMIT"); return { skipped: "cooldown" }; }
    const stale = await client.query("SELECT id FROM object_reconciliation_runs WHERE status='running' AND lease_expires_at<=now() ORDER BY started_at FOR UPDATE SKIP LOCKED LIMIT 1");
    run = stale.rowCount
      ? (await client.query("UPDATE object_reconciliation_runs SET policy_version=$2,locked_by=$3,lease_expires_at=now()+($4::text || ' seconds')::interval,started_at=now(),completed_at=NULL,sampled_count=0,matched_count=0,mismatch_count=0,error_code=NULL WHERE id=$1 RETURNING *", [stale.rows[0].id, policyVersion, workerId, leaseSeconds])).rows[0]
      : (await client.query("INSERT INTO object_reconciliation_runs (id,policy_version,status,locked_by,lease_expires_at) VALUES ($1,$2,'running',$3,now()+($4::text || ' seconds')::interval) RETURNING *", [uuidv7(), policyVersion, workerId, leaseSeconds])).rows[0];
    await client.query("COMMIT");
    const objects = await pool.query(reconciliationRows, [sampleSize]);
    let matched = 0;
    let mismatches = 0;
    let coldSkipped = 0;
    let transientErrors = 0;
    for (const object of objects.rows) {
      try {
        await cos.verifyStoredObject({ key: object.storage_key, storageVersionId: object.storage_version_id, expectedSizeBytes: Number(object.size_bytes), expectedSha256: object.sha256 });
        matched += 1;
      } catch (error) {
        const kind = classifyVerificationError(error);
        if (kind === "cold") coldSkipped += 1;
        else if (kind === "transient") transientErrors += 1;
        else mismatches += 1;
      }
    }
    const status = mismatches || transientErrors ? "failed" : "succeeded";
    const errorCode = mismatches ? "OBJECT_RECONCILIATION_MISMATCH" : transientErrors ? "OBJECT_RECONCILIATION_TRANSIENT_ERROR" : null;
    await pool.query(`UPDATE object_reconciliation_runs SET status=$3,completed_at=now(),lease_expires_at=now(),sampled_count=$4,matched_count=$5,mismatch_count=$6,error_code=$7
      WHERE id=$1 AND status='running' AND locked_by=$2`, [run.id, workerId, status, objects.rowCount, matched, mismatches, errorCode]);
    return { sampled: objects.rowCount, matched, mismatches, coldSkipped, transientErrors, status };
  } catch (error) {
    destroyConnection = true;
    await client.query("ROLLBACK").catch(() => {});
    if (run) await pool.query("UPDATE object_reconciliation_runs SET status='failed',completed_at=now(),lease_expires_at=now(),error_code=$3 WHERE id=$1 AND status='running' AND locked_by=$2", [run.id, workerId, String(error?.code || "OBJECT_RECONCILIATION_FAILED").slice(0, 100)]).catch(() => {});
    throw error;
  } finally {
    if (advisoryHeld) await client.query("SELECT pg_advisory_unlock(hashtext('junde-object-reconciliation-run'))").catch(() => { destroyConnection = true; });
    client.release(destroyConnection);
  }
}
