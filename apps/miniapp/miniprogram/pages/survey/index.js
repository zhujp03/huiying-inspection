import { getQuestionnaire, saveAnswer } from "../../services/api.js";
import { advanceDraftRevision, markDraftSynced, peekDraft, saveDraft as saveLocalDraft } from "../../store/survey.js";
import { mergeSurveyAnswers } from "../../store/survey-merge.js";
import { sanitizeSource } from "../../utils/navigation.js";
import { firstIncompleteQuestion } from "../../utils/business.js";

// 分类由服务端动态下发（管理员可扩展）；此处仅作接口异常时的兜底展示。
const FALLBACK_CATEGORIES = [
  { id: "environment", label: "环境卫生" }, { id: "service", label: "为客服务" }, { id: "product", label: "产品品质" },
];

// 补发顺序：pendingResync 按题号升序；找不到题号的排最后。
const pendingQuestionOrder = (pendingIds, questions) => {
  const numbers = new Map((questions || []).map((question) => [question.id, question.number]));
  return [...pendingIds].sort((a, b) => {
    const left = numbers.get(a);
    const right = numbers.get(b);
    if (left === undefined && right === undefined) return 0;
    if (left === undefined) return 1;
    if (right === undefined) return -1;
    return left - right;
  });
};

Page({
  data: { categories: FALLBACK_CATEGORIES, category: FALLBACK_CATEGORIES[0].id, isLastCategory: false, meta: null, questions: [], visible: [], answers: {}, expanded: {}, answeredCount: 0, loading: true, error: "", syncMessage: "" },
  async onLoad(options) {
    if (!options.assignmentId || !options.attemptId || !options.questionnaireVersionId) { this.setData({ loading: false, error: "未找到问卷，请从任务详情重新进入" }); return; }
    this.routeMeta = { assignmentId: options.assignmentId, attemptId: options.attemptId, questionnaireVersionId: options.questionnaireVersionId, revision: Number(options.revision || 0) };
    // 任务链来源（任务详情写入）：只读回跳任务详情时原样带回，任务页再按来源返回首页/日程。
    this.source = sanitizeSource(options.source);
    // 路由指定的分类要等服务端分类列表返回后再校验（分类可由管理员扩展）
    this.pendingCategory = options.category || "";
    // 草稿同步时序：尚未补发到服务端的 scored 题；补发成功前草稿不得整体置已同步。
    this.pendingResync = new Set();
    // 网络恢复自动补发：重新走 load()（拉取+合并+补发），并发由 load 互斥兜底。
    this.pageVisible = true;
    this.networkListener = (result) => {
      if (this.unloaded || !this.pageVisible || !result.isConnected) return;
      this.load();
    };
    if (typeof wx.onNetworkStatusChange === "function") wx.onNetworkStatusChange(this.networkListener);
    await this.load();
  },
  async onShow() { this.pageVisible = true; if (this.routeMeta && !this.data.loading) await this.load(); },
  onHide() { this.pageVisible = false; },
  onUnload() {
    this.unloaded = true;
    if (typeof wx.offNetworkStatusChange === "function") wx.offNetworkStatusChange(this.networkListener);
  },
  // 用服务端分类列表替换兜底：路由指定的分类有效则优先，否则落在当前有效分类或第一个分类上。
  applyCategories(result) {
    const categories = Array.isArray(result.categories) && result.categories.length ? result.categories : FALLBACK_CATEGORIES;
    let category = this.data.category;
    if (this.pendingCategory && categories.some((item) => item.id === this.pendingCategory)) category = this.pendingCategory;
    if (!categories.some((item) => item.id === category)) category = categories[0].id;
    this.pendingCategory = "";
    return { categories, category };
  },
  async load() {
    if (this.loadInProgress) return; // 进行中互斥：防网络恢复/初始加载/重试并发同题双发
    this.loadInProgress = true;
    try {
      this.setData({ loading: true, error: "" });
      const result = await getQuestionnaire(this.routeMeta.assignmentId);
      if (result.attempt.status === "submitted") { wx.showToast({ title: "该任务已提交，不能回看问卷内容", icon: "none" }); wx.redirectTo({ url: `/pages/task/index?assignmentId=${encodeURIComponent(this.routeMeta.assignmentId)}&source=${this.source}` }); return; }
      if (result.attempt.id !== this.routeMeta.attemptId || result.questionnaireVersion.id !== this.routeMeta.questionnaireVersionId) throw new Error("问卷信息已更新，请从任务详情重新进入");
      const meta = { ...this.routeMeta, revision: result.attempt.revision };
      const serverAnswers = result.answers || {};
      const rawLocal = peekDraft(meta);
      const merged = mergeSurveyAnswers({ serverAnswers, serverRevision: meta.revision, rawLocal });
      const answers = merged.answers;
      const conflict = merged.conflict;
      this.routeMeta = meta;
      const dishes = result.dishes || [];
      const highlight = result.otherRecords?.highlight || "";
      const suggestion = result.otherRecords?.suggestion || "";
      const categoryState = this.applyCategories(result);
      if (conflict) {
        // 冲突时不覆盖本地待同步草稿；保留本地值供用户重试，只更新页面视图。
        this.setData({ meta, questions: result.questions, answers, ...categoryState, conflict: true, loading: false, syncMessage: "内容已更新，请刷新后重试" });
        this.project();
        return;
      }
      saveLocalDraft(meta, { answers, dishes, highlight, suggestion });
      // 补发成功前不得标记已同步——仍有待补发题时草稿保持 synced:false（刷新后可续补）。
      this.pendingResync = new Set(merged.pendingResync);
      if (this.pendingResync.size === 0) markDraftSynced(meta, meta.revision);
      this.setData({ meta, questions: result.questions, answers, ...categoryState, conflict: false, loading: false, syncMessage: "" });
      this.project();
      // 逐项补发：同 revision 合并后仍有本地未同步的得分答案时，按题号升序重新保存到服务端。
      if (merged.pendingResync.length > 0) {
        let conflictDuringResync = false;
        for (const questionId of pendingQuestionOrder(merged.pendingResync, result.questions)) {
          try {
            const saved = await saveAnswer(meta.attemptId, questionId, { answer: "scored", revision: this.routeMeta.revision });
            this.routeMeta = { ...this.routeMeta, revision: saved.revision };
            this.pendingResync.delete(questionId);
            if (this.pendingResync.size === 0) markDraftSynced(this.routeMeta, saved.revision); // 全部补发完成才整体置已同步
            else advanceDraftRevision(this.routeMeta, saved.revision); // 部分成功：仅推进已知 revision
            this.setData({ meta: this.routeMeta, syncMessage: "正在恢复未保存的答案…" });
          } catch (resyncError) {
            if (resyncError?.kind === "conflict") {
              // revision 冲突不得继续用旧 revision 硬发：转既有冲突横幅链路（retry() 重新 load）。
              conflictDuringResync = true;
              this.setData({ conflict: true, syncMessage: "内容已更新，请刷新后重试" });
              break;
            }
            /* 其他失败保留本地草稿（synced:false），下次进入或网络恢复再补发 */
          }
        }
        if (!conflictDuringResync) this.setData({ syncMessage: "" });
      }
    } catch (error) { this.setData({ loading: false, error: error.message }); } finally { this.loadInProgress = false; }
  },
  retry() { this.setData({ conflict: false }); this.load(); },
  project() {
    const visible = this.data.questions.filter((item) => item.category === this.data.category).map((item) => ({ ...item, isScoreWipe: Boolean(item.isScoreWipe), current: this.data.answers[item.id] || null, expanded: Boolean(this.data.expanded[item.id]) }));
    const lastCategory = this.data.categories[this.data.categories.length - 1];
    // 只统计当前题目集合内的答案：题目被管理员停用/删除后，遗留答案不再虚增完成数
    const questionIds = new Set(this.data.questions.map((item) => item.id));
    this.setData({ visible, answeredCount: Object.keys(this.data.answers).filter((id) => questionIds.has(id)).length, isLastCategory: Boolean(lastCategory) && this.data.category === lastCategory.id });
  },
  selectCategory(event) { this.setData({ category: event.currentTarget.dataset.id }); this.project(); },
  toggleExpand(event) { const id = event.currentTarget.dataset.id; this.setData({ expanded: { ...this.data.expanded, [id]: !this.data.expanded[id] } }); this.project(); },
  async score(event) {
    const id = event.currentTarget.dataset.id;
    const current = this.data.answers[id];
    if (current?.answer === "unscored") { this.openIssue(id, "scored"); return; }
    const previous = current;
    const answers = { ...this.data.answers, [id]: { answer: "scored", remark: "", attachments: [] } };
    this.setData({ answers, syncMessage: "正在保存…" }); saveLocalDraft(this.routeMeta, { answers }); this.project();
    // 未落库前也算「待补发」：连点时前一题先成功也不得把含后一题乐观答案的草稿整体置已同步。
    this.pendingResync.add(id);
    await this.queueSave(id, previous);
  },
  // 串行保存队列：快速连点多题时逐个发送，后一次必须携带前一次返回的最新 revision，
  // 否则并发携带同一旧 revision 必被服务端 409 拒绝并回滚掉其他题刚选的答案。
  queueSave(id, previous) {
    const save = () => this.persistAnswer(id, previous);
    this.saveQueue = (this.saveQueue || Promise.resolve()).then(save, save);
    return this.saveQueue;
  },
  async persistAnswer(id, previous) {
    // 页面已卸载：本地草稿已先行保存（synced:false），重进问卷页会自动补发；
    // 排队中的后续题不再发请求，避免卸载后回调继续 setData/toast。
    if (this.unloaded) return;
    try {
      const result = await saveAnswer(this.routeMeta.attemptId, id, { answer: "scored", revision: this.routeMeta.revision });
      this.routeMeta = { ...this.routeMeta, revision: result.revision };
      this.pendingResync.delete(id);
      // 无遗留待补发题才整体置已同步；有遗留仅推进已知 revision。
      if (this.pendingResync.size === 0) markDraftSynced(this.routeMeta, result.revision);
      else advanceDraftRevision(this.routeMeta, result.revision);
      if (this.unloaded) return;
      this.setData({ meta: this.routeMeta, syncMessage: "已保存" });
    } catch (error) {
      this.pendingResync.add(id);
      if (this.unloaded) return;
      // 只回滚失败题：基于失败时的最新 answers，不用点击时的旧快照覆盖其他题。
      const reverted = { ...this.data.answers };
      if (previous) reverted[id] = previous;
      else delete reverted[id];
      this.setData({ answers: reverted, syncMessage: "保存失败，请重试" });
      this.project();
      wx.showToast({ title: error.message, icon: "none" });
    }
  },
  issue(event) {
    const id = event.currentTarget.dataset.id;
    const question = this.data.questions.find((item) => item.id === id);
    if (!question?.isScoreWipe) { this.openIssue(id, "unscored"); return; }
    wx.showModal({ title: "分数清零确认", content: "确认存在该严重问题？确认后本类目全部题目不得分。", confirmText: "确认", success: (result) => { if (result.confirm) this.openIssue(id, "unscored"); } });
  },
  // 进问题页带来源与当前分类：原生返回时问卄件仍存活上下文不丢；异常路径（父页缺失）
  // redirectTo 重建问卷时以 source/category 参数还原来源链与选中分类。均为路由参数，不进草稿身份。
  openIssue(questionId, target) { const meta = this.routeMeta; wx.navigateTo({ url: `/pages/issue/index?assignmentId=${encodeURIComponent(meta.assignmentId)}&attemptId=${encodeURIComponent(meta.attemptId)}&questionnaireVersionId=${encodeURIComponent(meta.questionnaireVersionId)}&revision=${meta.revision}&questionId=${encodeURIComponent(questionId)}&target=${target}&source=${this.source}&category=${encodeURIComponent(this.data.category)}` }); },
  dishes() {
    const missing = firstIncompleteQuestion(this.data.questions, this.data.answers);
    if (missing) { this.setData({ category: missing.category }); this.project(); wx.showToast({ title: `请先完成第 ${missing.number} 题`, icon: "none" }); return; }
    const meta = this.routeMeta;
    wx.navigateTo({ url: `/pages/dishes/index?assignmentId=${encodeURIComponent(meta.assignmentId)}&attemptId=${encodeURIComponent(meta.attemptId)}&questionnaireVersionId=${encodeURIComponent(meta.questionnaireVersionId)}&revision=${meta.revision}&source=${this.source}` });
  },
});
