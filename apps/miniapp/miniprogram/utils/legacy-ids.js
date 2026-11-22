// legacy 全零 ID 修复：secureUuid 修复前（旧版本）生成的本地草稿里存在全零 UUID（ZERO）
// 闪光点 id / 待传照片 clientFileId / OCR 应用幂等键，服务端唯一键冲突导致保存 404/409、
// 同草稿多条 ZERO 互相覆盖。纯函数：不访问 wx、不读写存储，newId 由调用方注入；
// 只替换「本地有、服务端本 attempt 没有」的 ID，服务端返回的 ID 永不改。
// 失败文案逐字复用 dishes 页现有失败文案，不新增用户可见文案。
export const LEGACY_ZERO_UUID = "00000000-0000-4000-8000-000000000000";

const RECEIPT_PENDING_FAIL_MESSAGE = "暂时无法上传小票，请重试";
const HIGHLIGHT_PENDING_FAIL_MESSAGE = "暂时无法上传照片，请重试";

// 待传项通用规则（小票与闪光点待传照片共用）：有 attachmentId（服务端行已存在，重放 complete
// 需原 id）原样保留；clientFileId 与 attachmentId 都相同的重复项只留第一项；无 attachmentId 且
// clientFileId 是 ZERO 或已出现过的项换 newId 并置失败态，其余字段保留。
function repairPendingItems(items, newId, failMessage) {
  if (!Array.isArray(items)) return { items: [], changed: false };
  const seen = new Set();
  const seenPairs = new Set();
  let changed = false;
  const next = [];
  for (const item of items) {
    const clientFileId = item?.clientFileId;
    if (item?.attachmentId) {
      const pair = `${clientFileId}\u0000${item.attachmentId}`;
      if (seenPairs.has(pair)) { changed = true; continue; }
      seenPairs.add(pair);
      next.push(item);
    } else if (clientFileId === LEGACY_ZERO_UUID || seen.has(clientFileId)) {
      changed = true;
      next.push({ ...item, clientFileId: newId(), status: "failed", progressPercent: 0, message: failMessage });
    } else {
      next.push(item);
    }
    seen.add(clientFileId);
  }
  return { items: next, changed };
}

// 被换 id 闪光点的待传照片重置：旧 id 下的服务端状态（attachmentId/uploadTarget/initReadyPhoto
// 及其他服务端返回字段）不可能挂在本 attempt 的新行上，按本地字段白名单重建。
function resetPendingPhoto(item, newId) {
  return {
    clientFileId: newId(),
    localPath: item?.localPath,
    sizeBytes: item?.sizeBytes,
    mimeType: item?.mimeType,
    fileName: item?.fileName,
    status: "failed",
    progressPercent: 0,
    message: HIGHLIGHT_PENDING_FAIL_MESSAGE,
  };
}

// serverIds：本 attempt 服务端已有闪光点 id 集合（getDraft 结果 otherRecords.highlights[].id）。
// 保留原 id：非 ZERO、列表内首次出现、且（在 serverIds 里，含服务端真有一条 ZERO 的情况，或
// 本就是 persisted:false 的新条目）。换 id：ZERO 且不在 serverIds，或列表内重复；换 id 时
// photos 清空、persisted=false、text 保留，pending 全部重置；未换 id 的条目其 pending 在条目
// 内部按待传小票同一套规则修复。
export function repairLegacyHighlights(highlights, serverIds, newId) {
  if (!Array.isArray(highlights)) return { highlights: [], changed: false };
  const servers = serverIds instanceof Set ? serverIds : new Set(Array.isArray(serverIds) ? serverIds : []);
  const seen = new Set();
  let changed = false;
  const next = highlights.map((entry) => {
    const id = entry?.id;
    const duplicate = seen.has(id);
    seen.add(id);
    if (duplicate || (id === LEGACY_ZERO_UUID && !servers.has(id))) {
      changed = true;
      return {
        id: newId(),
        text: entry?.text || "",
        persisted: false,
        photos: [],
        pending: (Array.isArray(entry?.pending) ? entry.pending : []).map((item) => resetPendingPhoto(item, newId)),
      };
    }
    const pending = repairPendingItems(Array.isArray(entry?.pending) ? entry.pending : [], newId, HIGHLIGHT_PENDING_FAIL_MESSAGE);
    if (!pending.changed) return entry;
    changed = true;
    return { ...entry, pending: pending.items };
  });
  return { highlights: next, changed };
}

export function repairLegacyPendingReceipts(items, newId) {
  return repairPendingItems(items, newId, RECEIPT_PENDING_FAIL_MESSAGE);
}

// OCR 应用幂等键：同 attempt 第二个任务拿 ZERO 会被服务端 409 IDEMPOTENCY_CONFLICT；已应用
// 候选标 appliedJobId 不会二次应用，换新键安全。仅 ZERO 且未应用时换新，其余原样返回。
export function repairLegacyApplyKey(recovery, newId) {
  if (!recovery || typeof recovery !== "object") return { recovery, changed: false };
  if (recovery.applyKey === LEGACY_ZERO_UUID && !recovery.appliedJobId) {
    return { recovery: { ...recovery, applyKey: newId() }, changed: true };
  }
  return { recovery, changed: false };
}
