export async function recoverStaleSubmissions({ pool, limit = 100 }) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // 加锁顺序与提交接口阶段 3 对齐：先 survey_attempts 行锁、再 idempotency_keys。
    // API 阶段 3 是 campaign→assignment→attempt→key，worker 若先锁 key 再锁 attempt 会 AB-BA 死锁。
    const stale = await client.query(`SELECT key.id,key.attempt_id,key.idempotency_key FROM idempotency_keys key
      WHERE key.scope='questionnaire_submit' AND key.status='processing' AND key.lease_expires_at<=now()
      ORDER BY key.attempt_id,key.id LIMIT $1`, [limit]);
    let recovered = 0;
    for (const key of stale.rows) {
      // 接口正在处理同一 attempt 时直接跳过，不阻塞也不提前推进 key 状态，等下一轮再恢复。
      const attempt = await client.query(`SELECT id,status,submit_token,submitting_since,submitting_since<=now()-INTERVAL '60 seconds' expired
        FROM survey_attempts WHERE id=$1 FOR UPDATE SKIP LOCKED`, [key.attempt_id]);
      if (!attempt.rows[0]) continue;
      const lockedKey = await client.query("SELECT id,status,lease_expires_at<=now() expired FROM idempotency_keys WHERE id=$1 FOR UPDATE", [key.id]);
      // 无锁扫描到加锁之间 key 可能已被 API 阶段 1 原地续租（status 仍 processing）：必须复核租约仍过期。
      if (!lockedKey.rows[0] || lockedKey.rows[0].status !== "processing" || !lockedKey.rows[0].expired) continue;
      const attemptRow = attempt.rows[0];
      const tokenMatches = String(attemptRow.submit_token || "") === String(key.idempotency_key);
      const submission = await client.query("SELECT submitted_at FROM submission_versions WHERE attempt_id=$1", [key.attempt_id]);
      if (submission.rows[0]) {
        const response = { status: "submitted", submittedAt: submission.rows[0].submitted_at.toISOString() };
        await client.query(`UPDATE idempotency_keys SET status='succeeded',response_status=200,response_body_json=$2,
          locked_by=NULL,locked_at=NULL,lease_expires_at=NULL,updated_at=now() WHERE id=$1`, [key.id, JSON.stringify(response)]);
        recovered += 1;
        continue;
      }
      if (attemptRow.status === "submitting" && !attemptRow.expired) {
        if (tokenMatches) {
          // key 租约（30s）先于 attempt 的 60s 恢复窗口到期：只把 key 租约延后到窗口结束，
          // 绝不提前推进 retryable_failed（否则 API 拒绝 submitting、worker 也不再扫，问卷永久卡死）。
          await client.query(`UPDATE idempotency_keys SET lease_expires_at=$2::timestamptz+INTERVAL '60 seconds',updated_at=now()
            WHERE id=$1 AND status='processing'`, [key.id, attemptRow.submitting_since]);
          continue;
        }
        // attempt 正被另一个提交凭据处理：这张旧 key 不可能再完成，标可重试即可。
      } else if (attemptRow.status === "submitting") {
        // 已过 60s 恢复窗口：若同一个 attempt 还有别的活跃 processing key，说明新提交仍在途，不能抢占重置。
        const otherActive = await client.query(`SELECT 1 FROM idempotency_keys
          WHERE attempt_id=$1 AND status='processing' AND lease_expires_at>now() AND id<>$2 LIMIT 1`, [key.attempt_id, key.id]);
        if (!otherActive.rows[0]) {
          await client.query(`UPDATE survey_attempts SET status='failed',submit_token=NULL,submitting_since=NULL
            WHERE id=$1 AND status='submitting'`, [key.attempt_id]);
        }
      }
      await client.query(`UPDATE idempotency_keys SET status='retryable_failed',locked_by=NULL,locked_at=NULL,
        lease_expires_at=NULL,failure_code='SUBMIT_RECOVERY_REQUIRED',updated_at=now() WHERE id=$1`, [key.id]);
      recovered += 1;
    }
    // 兜底：没有活跃 processing key 的孤立超时 submitting attempt（API 崩溃在阶段 2 之前/之后都可能留下）。
    const orphaned = await client.query(`UPDATE survey_attempts attempt SET status='failed',submit_token=NULL,submitting_since=NULL
      WHERE attempt.id IN (
        SELECT candidate.id FROM survey_attempts candidate
        WHERE candidate.status='submitting' AND candidate.submitting_since<=now()-INTERVAL '60 seconds'
          AND NOT EXISTS (
            SELECT 1 FROM idempotency_keys key WHERE key.attempt_id=candidate.id AND key.scope='questionnaire_submit'
              AND key.status='processing' AND key.lease_expires_at>now()
          )
        ORDER BY candidate.id FOR UPDATE SKIP LOCKED LIMIT $1
      ) RETURNING attempt.id`, [limit]);
    recovered += orphaned.rowCount;
    await client.query("COMMIT");
    return recovered;
  } catch (error) { await client.query("ROLLBACK"); throw error; }
  finally { client.release(); }
}
