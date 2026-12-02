import { describe, expect, it } from "vitest";
import { advanceCampaignOverdue, campaignStatusForAssignments } from "../../apps/api/src/campaign-state.js";

// 无数据库单测：用最小 fake client 固定「全取消→cancelled / 有 submitted→completed」聚合规则，
// 以及「逾期判定取库时钟（SELECT now()）」的契约。
function fakeClient({ campaign, assignments, databaseNow }) {
  const calls = { nowQueried: false, assignmentUpdates: [], campaignUpdates: [] };
  const client = {
    calls,
    async query(sql, params) {
      if (sql.startsWith("SELECT * FROM audit_campaigns")) return { rows: [campaign] };
      if (sql.startsWith("SELECT * FROM audit_assignments")) return { rows: assignments };
      if (sql.startsWith("SELECT now()")) {
        calls.nowQueried = true;
        return { rows: [{ now: new Date(databaseNow) }] };
      }
      if (sql.startsWith("UPDATE audit_assignments")) {
        calls.assignmentUpdates.push({ sql, params });
        return { rows: [] };
      }
      if (sql.startsWith("UPDATE audit_campaigns")) {
        calls.campaignUpdates.push({ sql, params });
        return { rows: [] };
      }
      throw new Error(`unexpected query: ${sql}`);
    },
  };
  return client;
}

const campaign = (status = "in_progress") => ({ id: "c-1", status, revision: "3", name: "聚合任务" });
const assignment = (id, status, overrides = {}) => ({ id, status, revision: "0", due_at: "2026-01-01T00:00:00.000Z", questionnaire_deadline_at: null, ...overrides });

describe("campaignStatusForAssignments aggregation", () => {
  it("maps an all-cancelled non-empty assignment set to cancelled", () => {
    expect(campaignStatusForAssignments([{ status: "cancelled" }, { status: "cancelled" }])).toBe("cancelled");
  });

  it("keeps completed when at least one assignment is submitted", () => {
    expect(campaignStatusForAssignments([{ status: "cancelled" }, { status: "submitted" }])).toBe("completed");
    expect(campaignStatusForAssignments([{ status: "submitted" }])).toBe("completed");
  });

  it("preserves the existing mapping for empty and non-terminal sets", () => {
    expect(campaignStatusForAssignments([])).toBe("completed");
    expect(campaignStatusForAssignments([{ status: "assigned" }])).toBe("published");
    expect(campaignStatusForAssignments([{ status: "assigned" }, { status: "in_progress" }])).toBe("in_progress");
    expect(campaignStatusForAssignments([{ status: "overdue" }])).toBe("in_progress");
  });
});

describe("advanceCampaignOverdue aggregation", () => {
  it("marks a campaign with only cancelled assignments as cancelled", async () => {
    const client = fakeClient({ campaign: campaign(), assignments: [assignment("a-1", "cancelled"), assignment("a-2", "cancelled")], databaseNow: "2026-12-01T00:00:00.000Z" });
    const result = await advanceCampaignOverdue(client, "c-1");
    expect(result.campaign.status).toBe("cancelled");
    expect(client.calls.campaignUpdates.at(-1).params[1]).toBe("cancelled");
  });

  it("keeps a campaign with at least one submitted assignment completed", async () => {
    const client = fakeClient({ campaign: campaign(), assignments: [assignment("a-1", "cancelled"), assignment("a-2", "submitted")], databaseNow: "2026-12-01T00:00:00.000Z" });
    const result = await advanceCampaignOverdue(client, "c-1");
    expect(result.campaign.status).toBe("completed");
    expect(client.calls.campaignUpdates.at(-1).params[1]).toBe("completed");
  });

  it("compares due_at against the database now() instead of the node clock", async () => {
    // 库时钟尚未到 due_at（Node 真实时间已远超）——不得误推进为 overdue。
    const client = fakeClient({ campaign: campaign("published"), assignments: [assignment("a-1", "assigned")], databaseNow: "2025-12-31T23:00:00.000Z" });
    const result = await advanceCampaignOverdue(client, "c-1");
    expect(client.calls.nowQueried).toBe(true);
    expect(client.calls.assignmentUpdates).toHaveLength(0);
    expect(result.assignments[0].status).toBe("assigned");
    expect(result.campaign.status).toBe("published");
  });
});
