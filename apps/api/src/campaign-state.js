export async function lockCampaignAndAssignments(client, campaignId) {
  const campaign = await client.query("SELECT * FROM audit_campaigns WHERE id=$1 FOR UPDATE", [campaignId]);
  if (!campaign.rows[0]) return { campaign: null, assignments: [] };
  const assignments = await client.query("SELECT * FROM audit_assignments WHERE campaign_id=$1 ORDER BY id FOR UPDATE", [campaignId]);
  return { campaign: campaign.rows[0], assignments: assignments.rows };
}

// 逾期待推进 campaign 的批量选择（worker 轮询用；谓词必须与 advanceCampaignOverdue 的逾期判定一致：
// assigned 看探店截止 due_at，in_progress 看问卷最终截止 questionnaire_deadline_at（回退 due_at），
// 避免"命中选择却无状态可推进"的 campaign 长期占满 LIMIT 名额、饿死真正需推进的 campaign）。
export async function selectOverdueCampaigns(client, limit = 100) {
  const campaigns = await client.query(`SELECT c.id FROM audit_campaigns c
    WHERE c.status IN ('published','in_progress') AND EXISTS (
      SELECT 1 FROM audit_assignments a WHERE a.campaign_id=c.id AND (
        (a.status='assigned' AND a.due_at<=now())
        OR (a.status='in_progress' AND COALESCE(a.questionnaire_deadline_at,a.due_at)<=now())
      )
    ) ORDER BY c.id FOR UPDATE SKIP LOCKED LIMIT $1`, [limit]);
  return campaigns.rows.map((row) => row.id);
}

// 父任务聚合口径（worker 逾期推进与逐条指派变更共用，避免两处再次分叉）：
// 全部终结时，有 submitted 才是 completed；全部被取消（0 条 submitted，且指派非空）判为 cancelled，
// 避免把"逐条取消"误报成完成，进而堵死整体取消/清理流程。其余组合按既有规则映射。
export function campaignStatusForAssignments(assignments) {
  const statuses = assignments.map((assignment) => assignment.status);
  if (statuses.every((status) => ["submitted", "cancelled"].includes(status))) return statuses.length > 0 && statuses.every((status) => status === "cancelled") ? "cancelled" : "completed";
  return statuses.every((status) => status === "assigned") ? "published" : "in_progress";
}

export async function advanceCampaignOverdue(client, campaignId) {
  const locked = await lockCampaignAndAssignments(client, campaignId);
  if (!locked.campaign || ["draft", "completed", "cancelled"].includes(locked.campaign.status)) return locked;
  // 逾期判定取数据库时钟（同一事务内），与 selectOverdueCampaigns 的 now() 谓词保持一致；Node 时钟漂移会造成
  // "worker 选中但这里不判定逾期" 的空转。
  const databaseNow = (await client.query("SELECT now() AS now")).rows[0].now;
  // 逾期判定：未开始探店的按探店截止（due_at）；已开始的按问卷最终截止（deadline，兼容旧数据回退 due_at）
  const overdue = locked.assignments.filter((assignment) => {
    if (!["assigned", "in_progress"].includes(assignment.status)) return false;
    if (assignment.status === "assigned") return new Date(assignment.due_at) <= databaseNow;
    const deadline = assignment.questionnaire_deadline_at || assignment.due_at;
    return new Date(deadline) <= databaseNow;
  });
  for (const assignment of overdue) await client.query("UPDATE audit_assignments SET status='overdue',revision=revision+1,updated_at=now() WHERE id=$1", [assignment.id]);
  const statuses = locked.assignments.map((assignment) => overdue.some((item) => item.id === assignment.id) ? "overdue" : assignment.status);
  const nextStatus = campaignStatusForAssignments(statuses.map((status) => ({ status })));
  // audit_campaigns 的 CHECK 要求 cancelled 与 cancelled_at/by/reason 同时非空；聚合取消没有会话上下文，
  // 沿用最近一次指派取消的操作者与原因（指派取消 CHECK 保证两者非空）。
  const lastCancelled = nextStatus === "cancelled"
    ? locked.assignments.filter((assignment) => assignment.status === "cancelled").sort((a, b) => new Date(b.cancelled_at) - new Date(a.cancelled_at))[0]
    : null;
  const campaignChanged = overdue.length > 0 || nextStatus !== locked.campaign.status;
  if (campaignChanged) await client.query(`UPDATE audit_campaigns SET status=$2,completed_at=CASE WHEN $2='completed' THEN now() ELSE completed_at END,
    cancelled_at=CASE WHEN $2='cancelled' THEN now() ELSE cancelled_at END,
    cancelled_by=CASE WHEN $2='cancelled' THEN $3 ELSE cancelled_by END,
    cancel_reason=CASE WHEN $2='cancelled' THEN $4 ELSE cancel_reason END,
    revision=revision+1,updated_at=now() WHERE id=$1`, [campaignId, nextStatus, lastCancelled?.cancelled_by ?? null, lastCancelled?.cancel_reason ?? null]);
  return {
    campaign: { ...locked.campaign, status: nextStatus, revision: Number(locked.campaign.revision) + (campaignChanged ? 1 : 0) },
    assignments: locked.assignments.map((assignment) => {
      const changed = overdue.some((item) => item.id === assignment.id);
      return { ...assignment, status: changed ? "overdue" : assignment.status, revision: Number(assignment.revision) + (changed ? 1 : 0), overdueAdvanced: changed };
    }),
  };
}
