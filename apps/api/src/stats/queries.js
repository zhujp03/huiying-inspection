// 数据看板统计查询：submission_versions × campaign × store × region 链路 + user_data_scopes 范围过滤。
// 月份按 Asia/Shanghai 自然月；得分/得分率 = SUM(awarded)/SUM(max) × 100（两位小数）。
// 该模块被 API 路由与 worker（xlsx 导出）共用，禁止引入 fastify/app 依赖。

const FROM_JOINS = `FROM submission_versions sv
  JOIN audit_campaigns c ON c.id = sv.campaign_id
  JOIN stores s ON s.id = c.store_id
  LEFT JOIN brands b ON b.id = s.brand_id
  JOIN regions r ON r.id = s.region_id
  LEFT JOIN regions cr ON cr.id = r.parent_id
  LEFT JOIN regions pr ON pr.id = cr.parent_id`;
const DETAIL_FROM_JOINS = `FROM submission_question_scores sqs
  JOIN submission_versions sv ON sv.id = sqs.submission_id
  JOIN audit_campaigns c ON c.id = sv.campaign_id
  JOIN stores s ON s.id = c.store_id
  LEFT JOIN brands b ON b.id = s.brand_id
  JOIN regions r ON r.id = s.region_id
  LEFT JOIN regions cr ON cr.id = r.parent_id`;
const MONTH_EXPR = "to_char(sv.submitted_at AT TIME ZONE 'Asia/Shanghai','YYYY-MM')";

const round2 = (value) => Math.round(value * 100) / 100;
const rateOf = (awarded, max) => (Number(max) > 0 ? round2((Number(awarded) / Number(max)) * 100) : 0);

// from/to（YYYY-MM-DD）之间的完整自然月列表（含首尾），最多 60 个月防御异常区间。
export function monthRange(from, to) {
  const months = [];
  const end = `${to.slice(0, 7)}-01`;
  let cursor = `${from.slice(0, 7)}-01`;
  while (cursor <= end && months.length < 60) {
    const [year, month] = cursor.split("-").map(Number);
    months.push(`${year}-${String(month).padStart(2, "0")}`);
    const next = month === 12 ? [year + 1, 1] : [year, month + 1];
    cursor = `${next[0]}-${String(next[1]).padStart(2, "0")}-01`;
  }
  return months;
}

function baseConditions(filter, userId, params, effectiveScopes) {
  params.push(filter.from, filter.to);
  // 显式按北京时间取自然日边界：依赖会话时区时，UTC 部署下北京时间 00:00-07:59 的提交会串到前一天/前一月。
  const conditions = ["sv.submitted_at >= ($1::date::timestamp AT TIME ZONE 'Asia/Shanghai')", "sv.submitted_at < (($2::date + 1)::timestamp AT TIME ZONE 'Asia/Shanghai')"];
  const optional = [["brandId", "s.brand_id"], ["cityRegionId", "r.parent_id"], ["regionId", "s.region_id"], ["storeId", "s.id"]];
  for (const [key, column] of optional) {
    if (filter[key]) {
      params.push(filter[key]);
      conditions.push(`${column} = $${params.length}::uuid`);
    }
  }
  // 范围条件：默认回查发起人当前 user_data_scopes（管理后台看板接口行为不变）；
  // worker 导出传入 effectiveScopes（创建时快照 ∩ 当前范围）时改按该数组过滤，空数组恒不命中（fail-closed），
  // 避免任务排队后被扩权时按「当前范围」导出快照之外的门店。
  if (effectiveScopes !== undefined) {
    params.push(JSON.stringify(effectiveScopes));
    conditions.push(`EXISTS (SELECT 1 FROM jsonb_to_recordset($${params.length}::jsonb) AS scope(scope_type text,region_id uuid,store_id uuid) WHERE
      scope.scope_type='all' OR (scope.scope_type='region' AND (scope.region_id=r.id OR scope.region_id=r.parent_id OR scope.region_id=(SELECT parent_id FROM regions WHERE id=r.parent_id))) OR (scope.scope_type='store' AND scope.store_id=s.id))`);
  } else {
    params.push(userId);
    conditions.push(`EXISTS (SELECT 1 FROM user_data_scopes scope WHERE scope.user_id = $${params.length} AND scope.revoked_at IS NULL AND
    (scope.scope_type='all' OR (scope.scope_type='region' AND (scope.region_id=r.id OR scope.region_id=r.parent_id OR scope.region_id=(SELECT parent_id FROM regions WHERE id=r.parent_id))) OR (scope.scope_type='store' AND scope.store_id=s.id)))`);
  }
  return conditions;
}

export async function fetchDashboardStats(pool, filter, userId, options = {}) {
  const params = [];
  const whereSql = `WHERE ${baseConditions(filter, userId, params, options.effectiveScopes).join(" AND ")}`;

  const trendRows = await pool.query(`SELECT ${MONTH_EXPR} AS month, count(*)::int submissions, SUM(sv.total_score) awarded, SUM(sv.max_score) max_score
    ${FROM_JOINS} ${whereSql} GROUP BY 1 ORDER BY 1`, params);

  // 直辖市的地级节点是「市辖区/县」占位，展示回退省名；无城市层（门店直挂省级）时取门店区域名，避免空城市。
  const storeRows = await pool.query(`SELECT s.id store_id, s.name store_name, b.name brand_name,
      COALESCE(CASE WHEN cr.name IN ('市辖区','县') THEN pr.name ELSE cr.name END, r.name) city_name, ${MONTH_EXPR} AS month,
      count(*)::int submissions, SUM(sv.total_score) awarded, SUM(sv.max_score) max_score
    ${FROM_JOINS} ${whereSql} GROUP BY s.id, s.name, b.name, cr.name, pr.name, r.name, ${MONTH_EXPR} ORDER BY s.name`, params);

  const categoryRows = await pool.query(`SELECT s.id store_id, s.name store_name, sqs.category,
      SUM(sqs.awarded_score) awarded, SUM(sqs.max_score) max_score
    ${DETAIL_FROM_JOINS} ${whereSql} GROUP BY s.id, s.name, sqs.category`, params);

  // 按 question_key（跨版本稳定标识）聚合：题号只是展示顺序，会被重排；同一题号在不同版本可能是不同的题。
  const questionRows = await pool.query(`SELECT sqs.question_key, MIN(sqs.question_number) question_number, MIN(sqs.question_text) question_text, ${MONTH_EXPR} AS month,
      SUM(sqs.awarded_score) awarded, SUM(sqs.max_score) max_score
    ${DETAIL_FROM_JOINS} ${whereSql} GROUP BY sqs.question_key, ${MONTH_EXPR} ORDER BY MIN(sqs.question_number), sqs.question_key`, params);

  const categoryList = await pool.query("SELECT code, name FROM question_categories ORDER BY sort_order, created_at");

  const months = monthRange(filter.from, filter.to);

  const trend = trendRows.rows.map((row) => ({ month: row.month, submissions: Number(row.submissions), score: rateOf(row.awarded, row.max_score) }));

  const storeMap = new Map();
  for (const row of storeRows.rows) {
    let entry = storeMap.get(row.store_id);
    if (!entry) {
      entry = { storeId: row.store_id, storeName: row.store_name, brandName: row.brand_name, cityName: row.city_name, awarded: 0, maxScore: 0, submissions: 0, monthMap: new Map(months.map((month) => [month, null])) };
      storeMap.set(row.store_id, entry);
    }
    entry.awarded += Number(row.awarded);
    entry.maxScore += Number(row.max_score);
    entry.submissions += Number(row.submissions);
    entry.monthMap.set(row.month, rateOf(row.awarded, row.max_score));
  }
  const stores = [...storeMap.values()]
    .map((entry) => ({ storeId: entry.storeId, storeName: entry.storeName, brandName: entry.brandName, cityName: entry.cityName, overall: rateOf(entry.awarded, entry.maxScore), submissions: entry.submissions, monthly: months.map((month) => ({ month, score: entry.monthMap.get(month) })) }))
    .sort((left, right) => right.overall - left.overall);

  const storeCategoryMap = new Map();
  for (const row of categoryRows.rows) {
    let entry = storeCategoryMap.get(row.store_id);
    if (!entry) {
      entry = { storeId: row.store_id, storeName: row.store_name, awarded: 0, maxScore: 0, rates: new Map() };
      storeCategoryMap.set(row.store_id, entry);
    }
    entry.awarded += Number(row.awarded);
    entry.maxScore += Number(row.max_score);
    entry.rates.set(row.category, { awarded: Number(row.awarded), max: Number(row.max_score) });
  }
  const storeCategories = [...storeCategoryMap.values()]
    .map((entry) => ({
      storeId: entry.storeId, storeName: entry.storeName, overallRate: rateOf(entry.awarded, entry.maxScore),
      rates: categoryList.rows.map((category) => {
        const cell = entry.rates.get(category.code);
        return { category: category.code, rate: cell ? rateOf(cell.awarded, cell.max) : null };
      }),
    }))
    .sort((left, right) => right.overallRate - left.overallRate);

  const questionMap = new Map();
  for (const row of questionRows.rows) {
    // 以 question_key 作为考核点身份：同题号的不同题不会被合并，同题跨版本的月度值也不会互相覆盖。
    // 展示值沿用基线格式 k{题号}（题号取聚合组内最小值），不把内部随机 key 暴露给后台/导出。
    let entry = questionMap.get(row.question_key);
    if (!entry) {
      entry = { key: `k${row.question_number}`, number: row.question_number, text: row.question_text, awarded: 0, maxScore: 0, monthMap: new Map(months.map((month) => [month, null])) };
      questionMap.set(row.question_key, entry);
    }
    entry.awarded += Number(row.awarded);
    entry.maxScore += Number(row.max_score);
    entry.monthMap.set(row.month, rateOf(row.awarded, row.max_score));
  }
  const questions = [...questionMap.values()]
    .map((entry) => {
      const monthly = months.map((month) => ({ month, rate: entry.monthMap.get(month) }));
      const present = monthly.filter((point) => point.rate !== null).map((point) => point.rate);
      const delta = present.length >= 2 ? round2(present[present.length - 1] - present[present.length - 2]) : null;
      return { key: entry.key, number: entry.number, text: entry.text, overallRate: rateOf(entry.awarded, entry.maxScore), monthly, delta };
    })
    .sort((left, right) => left.overallRate - right.overallRate);

  return {
    range: { from: filter.from, to: filter.to },
    months,
    categories: categoryList.rows.map((row) => ({ code: row.code, name: row.name })),
    trend,
    stores,
    storeCategories,
    questions,
  };
}
