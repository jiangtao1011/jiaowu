// AI 助手「校验 / 反馈」数据源：只查库、只算结论，不含任何 AI 逻辑。
// 复用 stats.js 的课酬口径（queryRows / buildFinancial / computePay）与 dashboard 的聚合思路，
// 产出统一 diagnosis 结构：{ kind:'diagnosis', title, summary, items:[{level,msg}], html }。
// 供 agent.js 在「校验 / 待办问答」类工具分发时调用；数据只进前端、不进大模型。
import { db } from '../db.js';
import { loadContext, computePay, parsePayStandard } from '../context.js';
import { queryRows, buildFinancial, NON_REGULAR_TERMS } from '../routes/stats.js';
import { autoGroups, manualGroups } from '../groups.js';

const round1 = (v) => Math.round((Number(v) || 0) * 10) / 10;
const round2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// 本地日期 YYYY-MM-DD
function localDate() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

const LEVEL_LABEL = { error: '需修正', warn: '需关注', info: '提示' };
const LEVEL_BADGE = { error: 'badge danger', warn: 'badge warn', info: 'badge info' };

// 把 diagnosis 对象渲染成 HTML（卡片 + 结论 + 逐条带级别徽标）
function diagnosisHtml(d) {
  const summary = d.summary ? `<div class="diag-summary">${esc(d.summary)}</div>` : '';
  const list = (d.items || []).map((it) => {
    const lv = ['error', 'warn', 'info'].includes(it.level) ? it.level : 'info';
    const badge = LEVEL_BADGE[lv];
    const label = LEVEL_LABEL[lv];
    return `<li class="diag-item"><span class="diag-badge ${badge}">${label}</span><span class="diag-msg">${esc(it.msg)}</span></li>`;
  }).join('');
  return `<h3>${esc(d.title)}</h3>${summary}${list ? `<ul class="diag-list">${list}</ul>` : ''}`;
}

function makeDiagnosis({ title, summary, items = [] }) {
  const errors = items.filter((i) => i.level === 'error').length;
  const warns = items.filter((i) => i.level === 'warn').length;
  const autoSummary = items.length
    ? `${summary || ''}${summary ? ' ' : ''}共 ${items.length} 项（${errors} 项需修正、${warns} 项需关注）。`.trim()
    : (summary || '未发现明显异常。');
  return { kind: 'diagnosis', title, summary: autoSummary, items, html: diagnosisHtml({ title, summary: autoSummary, items }) };
}

// ===== 1) 课酬勾稽校验 =====
// 复用 financial-check 的口径：明细课酬之和 vs 汇总课酬合计，外加无价类型/缺课酬标准/代课不对成/单人偏高。
export function checkFinancial({ from_date, to_date, term }) {
  if (!from_date || !to_date) return { error: '请提供统计区间（from_date/to_date）' };
  const ctx = loadContext();
  const rows = queryRows(from_date, to_date, term, null, true); // 含停课，用于代课成对校验
  const items = [];

  if (!rows.length) {
    return makeDiagnosis({
      title: `课酬勾稽校验（${from_date} ~ ${to_date}${term ? ` · ${term}` : ''}）`,
      summary: `区间内没有任何上课记录。若这是正常计酬月份，请先到「统计中心」按校历生成上课记录。`,
      items: [{ level: 'info', msg: '该区间无上课记录，请先执行「生成上课记录」再核对。' }],
    });
  }

  // 1) 金额勾稽
  let detailPay = 0;
  for (const r of rows) {
    if (r.cancelled) continue;
    detailPay += computePay(ctx, { ...r, count: r.unit_count ?? 1 }).pay;
  }
  detailPay = round2(detailPay);
  const fin = buildFinancial(rows, ctx);
  const summaryPay = round2(fin.totals.pay_total);
  if (detailPay !== summaryPay) {
    items.push({ level: 'error', msg: `明细逐条课酬合计 ${detailPay} 元 ≠ 汇总课酬合计 ${summaryPay} 元，差额 ${round2(summaryPay - detailPay)} 元。请用「导出课酬明细」逐条核对。` });
  } else {
    items.push({ level: 'info', msg: `金额勾稽通过：明细与汇总一致，均为 ${summaryPay} 元。` });
  }

  // 2) 无价类型
  const untyped = new Set();
  for (const r of rows) {
    if (r.cancelled) continue;
    if (r.period_type !== '正课' && !ctx.periodTypeCoefs.has(r.period_type) && !ctx.periodTypePays.has(r.period_type) && r.term === '常规') {
      untyped.add(r.period_type);
    }
  }
  for (const t of [...untyped]) {
    items.push({ level: 'error', msg: `类型「${t}」不在计酬字典里，按常规正课处理（不计钱）。若应计酬，请到「统计配置」添加该类型。` });
  }

  // 3) 非规时段缺课酬标准
  const missStd = new Map();
  for (const r of rows) {
    if (r.cancelled) continue;
    if (NON_REGULAR_TERMS.includes(r.term) && r.term !== '节假补课') {
      const p = parsePayStandard(r.pay_standard);
      if (!Number(p[r.term])) {
        const key = `${r.teacher_id}|${r.term}`;
        if (!missStd.has(key)) missStd.set(key, { teacher_name: r.teacher_name, term: r.term });
      }
    }
  }
  for (const v of missStd.values()) {
    items.push({ level: 'warn', msg: `教师「${v.teacher_name}」在「${v.term}」时段缺少课酬标准，该时段课酬按 0 计。请到教师信息补标准。` });
  }

  // 4) 代课不对成
  const activeKey = (r) => `${r.date}|${r.class_id}|${r.period_no}`;
  const cancelledKeys = new Set();
  const adjustKeys = new Set();
  for (const r of rows) {
    const k = activeKey(r);
    if (r.cancelled) cancelledKeys.add(k);
    if (r.source === 'adjust') adjustKeys.add(k);
  }
  const orphanAdjust = [...adjustKeys].filter((k) => !cancelledKeys.has(k));
  const orphanCancel = [...cancelledKeys].filter((k) => !adjustKeys.has(k));
  if (orphanAdjust.length) items.push({ level: 'warn', msg: `${orphanAdjust.length} 处代课记录找不到对应停课原记录，可能是手工加课时直接记了代课。请核对明细表。` });
  if (orphanCancel.length) items.push({ level: 'warn', msg: `${orphanCancel.length} 处停课记录找不到对应代课记录，可能漏记了代课教师。请核对明细表。` });

  // 5) 单人偏高
  const teacherPays = fin.teachers.map((e) => ({ name: e.teacher_name, pay: round2(e.pay_total) }));
  const positive = teacherPays.filter((e) => e.pay > 0);
  if (positive.length >= 2) {
    const avg = positive.reduce((s, e) => s + e.pay, 0) / positive.length;
    for (const e of positive) {
      if (e.pay > avg * 2 && e.pay >= 200) {
        items.push({ level: 'warn', msg: `教师「${e.name}」课酬 ${e.pay} 元，高于整体均值(${round2(avg)}元)的 2 倍，请复核是否有重复计酬。` });
      }
    }
  }

  // 结论
  const errs = items.filter((i) => i.level === 'error').length;
  const warnings = items.filter((i) => i.level === 'warn').length;
  const conclusion = errs
    ? `发现 ${errs} 项需修正的问题，建议先处理再归档。`
    : warnings
      ? `金额勾稽通过，但有 ${warnings} 项需关注。`
      : '全部校验通过，可放心归档。';

  return makeDiagnosis({
    title: `课酬勾稽校验（${from_date} ~ ${to_date}${term ? ` · ${term}` : ''}）`,
    summary: conclusion,
    items,
  });
}

// ===== 2) 课表冲突体检 =====
// 检测：教师同节次撞课、班级同节次排多课、缺教师、缺科目。
export function checkScheduleConflicts({ grade, term = '常规' }) {
  const where = [`s.effective_to IS NULL`, `s.term = ?`];
  const params = [term];
  if (grade) { where.push(`c.grade = ?`); params.push(grade); }
  const all = db.prepare(`
    SELECT s.id, s.class_id, s.teacher_id, s.subject, s.day_of_week, s.period_no,
           c.name AS class_name, c.grade, t.name AS teacher_name
    FROM schedules s
    JOIN classes c ON c.id = s.class_id
    LEFT JOIN teachers t ON t.id = s.teacher_id
    WHERE ${where.join(' AND ')}
    ORDER BY s.day_of_week, s.period_no`).all(...params);

  const items = [];
  if (!all.length) {
    return makeDiagnosis({
      title: `课表冲突体检${grade ? `（${grade}）` : ''}${term !== '常规' ? ` · ${term}` : ''}`,
      summary: '未找到该时段课表，无法体检。',
      items: [{ level: 'info', msg: '当前没有有效课表，请先导入课表。' }],
    });
  }

  // 教师同节次撞课（同一时段同一天同一节次出现在多个班级）
  const byTeacher = new Map();
  for (const r of all) {
    if (!r.teacher_id) continue;
    const k = `${r.teacher_id}|${r.day_of_week}|${r.period_no}`;
    if (!byTeacher.has(k)) byTeacher.set(k, []);
    byTeacher.get(k).push(r);
  }
  for (const [k, list] of byTeacher) {
    if (list.length <= 1) continue;
    const t = list[0];
    const classes = list.map((r) => `${r.class_name}·${r.subject || '未填科目'}`).join('、');
    items.push({ level: 'error', msg: `教师「${t.teacher_name}」周${'一二三四五六日'[t.day_of_week - 1]}第${t.period_no}节同时在 ${classes} 撞课。` });
  }

  // 班级同节次排多课（同一时段同一天同一节次排了不同老师/科目）
  const byClass = new Map();
  for (const r of all) {
    const k = `${r.class_id}|${r.day_of_week}|${r.period_no}`;
    if (!byClass.has(k)) byClass.set(k, []);
    byClass.get(k).push(r);
  }
  for (const [k, list] of byClass) {
    if (list.length <= 1) continue;
    const c = list[0];
    const lessons = list.map((r) => `${r.subject || '未填科目'}·${r.teacher_name || '缺教师'}`).join('、');
    items.push({ level: 'error', msg: `班级「${c.class_name}」周${'一二三四五六日'[c.day_of_week - 1]}第${c.period_no}节排了 ${lessons}，同节次冲突。` });
  }

  // 缺教师
  const noTeacher = all.filter((r) => !r.teacher_id);
  if (noTeacher.length) {
    const sample = [...new Set(noTeacher.map((r) => `${r.class_name} 周${'一二三四五六日'[r.day_of_week - 1]}第${r.period_no}节 ${r.subject || ''}`.trim()))].slice(0, 5);
    items.push({ level: 'warn', msg: `有 ${noTeacher.length} 节课未安排教师${sample.length ? `，如：${sample.join('；')}` : ''}。` });
  }

  // 缺科目
  const noSubject = all.filter((r) => !r.subject || !r.subject.trim());
  if (noSubject.length) {
    items.push({ level: 'warn', msg: `有 ${noSubject.length} 节课未填课程名称，可能影响课酬折算（按学科系数查不到会用默认系数）。` });
  }

  const errs = items.filter((i) => i.level === 'error').length;
  const summary = errs
    ? `发现 ${errs} 处同节次冲突，建议调整课表。`
    : items.length
      ? `无同节次冲突，但有 ${items.length} 项需完善。`
      : '课表无冲突，状态良好。';

  return makeDiagnosis({
    title: `课表冲突体检${grade ? `（${grade}）` : ''}${term !== '常规' ? ` · ${term}` : ''}`,
    summary,
    items,
  });
}

// ===== 3) 数据完整性体检 =====
// 检测：缺学科的教师、缺课酬标准的教师、缺年级的班级、区间无上课记录、无账号绑定的教师。
export function checkDataCompleteness({ from_date, to_date } = {}) {
  const items = [];

  const noSubject = db.prepare("SELECT name FROM teachers WHERE active = 1 AND (subject IS NULL OR subject = '')").all();
  if (noSubject.length) {
    const names = noSubject.map((r) => r.name).slice(0, 8).join('、');
    items.push({ level: 'warn', msg: `${noSubject.length} 位在职教师未设置学科${names ? `：${names}${noSubject.length > 8 ? ' 等' : ''}` : ''}。未设学科的正课无法查学科系数，折算会偏。` });
  }

  const noStd = db.prepare("SELECT name FROM teachers WHERE active = 1 AND (pay_standard IS NULL OR pay_standard = '' OR pay_standard = '{}')").all();
  if (noStd.length) {
    const names = noStd.map((r) => r.name).slice(0, 8).join('、');
    items.push({ level: 'warn', msg: `${noStd.length} 位在职教师未填写课酬标准${names ? `：${names}${noStd.length > 8 ? ' 等' : ''}` : ''}。非规时段（夏/冬令营等）课酬会按 0 计。` });
  }

  const noGrade = db.prepare("SELECT name FROM classes WHERE is_virtual = 0 AND (grade IS NULL OR grade = '')").all();
  if (noGrade.length) {
    const names = noGrade.map((r) => r.name).slice(0, 8).join('、');
    items.push({ level: 'warn', msg: `${noGrade.length} 个班级未设置年级${names ? `：${names}${noGrade.length > 8 ? ' 等' : ''}` : ''}。会影响按年级统计与校历展开。` });
  }

  const noBind = db.prepare("SELECT name FROM teachers WHERE active = 1 AND id NOT IN (SELECT DISTINCT teacher_id FROM users WHERE teacher_id IS NOT NULL)").all();
  if (noBind.length) {
    const names = noBind.map((r) => r.name).slice(0, 8).join('、');
    items.push({ level: 'info', msg: `${noBind.length} 位在职教师尚未绑定登录账号${names ? `：${names}${noBind.length > 8 ? ' 等' : ''}` : ''}，无法使用移动端申报。` });
  }

  if (from_date && to_date) {
    const n = db.prepare('SELECT COUNT(*) n FROM lesson_instances WHERE date >= ? AND date <= ?').get(from_date, to_date).n;
    if (!n) {
      items.push({ level: 'warn', msg: `区间 ${from_date} ~ ${to_date} 没有任何上课记录。统计课酬前请先到「统计中心」生成上课记录。` });
    }
  }

  const summary = items.length
    ? `整体有 ${items.length} 项基础数据待完善，建议逐个补齐。`
    : '基础数据完整，无需处理。';

  return makeDiagnosis({ title: '数据完整性体检', summary, items });
}

// ===== 4) 今日 / 待办概览（信息反馈） =====
export function buildOverview() {
  const today = localDate();
  const monthStart = `${today.slice(0, 7)}-01`;
  const count = (sql, ...p) => Number(db.prepare(sql).get(...p).n);

  const classes = count('SELECT COUNT(*) n FROM classes WHERE is_virtual = 0');
  const teachers = count('SELECT COUNT(*) n FROM teachers WHERE active = 1');
  const users = count('SELECT COUNT(*) n FROM users WHERE active = 1 AND deleted = 0');
  const todayLessons = round1(db.prepare('SELECT COALESCE(SUM(unit_count),0) n FROM lesson_instances WHERE date = ? AND cancelled = 0').get(today).n);
  // 本月课酬总额：复用 computePay 口径（与统计中心/数据看板一致）
  let monthPay = 0;
  {
    const ctx = loadContext();
    const rows = db.prepare(`
      SELECT li.*, t.pay_standard
      FROM lesson_instances li JOIN teachers t ON t.id = li.teacher_id
      WHERE li.cancelled = 0 AND li.date >= ? AND li.date <= ?`).all(monthStart, today);
    for (const r of rows) monthPay += computePay(ctx, { ...r, count: r.unit_count ?? 1 }).pay;
    monthPay = round2(monthPay);
  }
  const pendingQna = count("SELECT COUNT(*) n FROM qna_lessons WHERE status IN ('pending','grade_approved')");
  const pendingApps = count("SELECT COUNT(*) n FROM applications WHERE status = 'pending'");
  const pendingReplies = count("SELECT COUNT(*) n FROM notice_replies WHERE status = 'pending'");
  const overdueUploads = count('SELECT COUNT(*) n FROM upload_tasks WHERE deadline IS NOT NULL AND deadline < ?', today);
  const reminders = db.prepare('SELECT title, date FROM work_plan WHERE remind = 1 AND done = 0 AND date >= ? ORDER BY date LIMIT 5').all(today);

  const items = [
    { level: 'info', msg: `当前系统共有 ${classes} 个班级、${teachers} 位在职教师、${users} 个在用账号。` },
    { level: 'info', msg: `今日有 ${todayLessons} 节课务（按节次合计）。` },
  ];
  if (pendingQna) items.push({ level: 'warn', msg: `待审核的按次计酬申报 ${pendingQna} 条。` });
  if (pendingApps) items.push({ level: 'warn', msg: `待审核的课程申报 ${pendingApps} 条。` });
  if (pendingReplies) items.push({ level: 'warn', msg: `待审核的通知回复 ${pendingReplies} 条。` });
  if (overdueUploads) items.push({ level: 'warn', msg: `已逾期的上传任务 ${overdueUploads} 个。` });
  reminders.forEach((r) => items.push({ level: 'info', msg: `待办提醒：${r.date}「${r.title}」` }));
  if (!pendingQna && !pendingApps && !pendingReplies && !overdueUploads && !reminders.length) {
    items.push({ level: 'info', msg: '当前没有待办事项，一切就绪。' });
  }

  const summary = `今日是 ${today}，系统运行概况如下。本月（${monthStart} ~ ${today}）课酬金额合计 ${monthPay} 元。`;

  return makeDiagnosis({ title: '今日待办与概览', summary, items });
}

// 组达标率（供未来「检查考核问答」扩展使用，暂未接入工具）
export function _groupPassRates(from_date, to_date) {
  const passLine = Number(db.prepare("SELECT value FROM app_settings WHERE key = 'pass_line'").get()?.value) || 90;
  const rows = db.prepare(`
    SELECT i.teacher_id, COALESCE(SUM(i.score_total),0) AS st, COALESCE(SUM(i.score_max),0) AS sm
    FROM inspections i WHERE i.lesson_date >= ? AND i.lesson_date <= ? GROUP BY i.teacher_id`).all(from_date, to_date);
  const teacherScore = new Map();
  for (const r of rows) if (r.teacher_id != null) teacherScore.set(r.teacher_id, r.sm > 0 ? (r.st / r.sm) * 100 : null);
  return [...manualGroups(), ...autoGroups()].map((g) => {
    const scored = (g.members || []).map((tid) => teacherScore.get(tid)).filter((v) => v != null && Number.isFinite(v));
    const passed = scored.filter((v) => v >= passLine).length;
    return {
      name: g.name, type: g.type, checked: scored.length, total: (g.members || []).length,
      avg: scored.length ? Math.round((scored.reduce((a, b) => a + b, 0) / scored.length) * 10) / 10 : null,
      pass_rate: scored.length ? Math.round((passed / scored.length) * 1000) / 10 : null,
    };
  }).filter((g) => g.checked > 0);
}
