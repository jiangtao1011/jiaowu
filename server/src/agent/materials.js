// 材料生成：把结构化参数转成 HTML 预览 + xlsx。复用 stats.js 的课酬口径与 schedules 查询。
// 只做「查询 → 表格」，不含任何 AI 逻辑。
import * as XLSX from 'xlsx';
import { db } from '../db.js';
import { loadContext, computePay } from '../context.js';
import { queryRows, buildFinancial } from '../routes/stats.js';
import { autoGroups, manualGroups } from '../groups.js';

const round2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// 教师姓名 → 唯一教师。三级匹配（精确→包含→姓氏）。
// 返回 { teacher }（唯一）、{ candidates }（歧义，多个候选）、{ error }（未找到）。
function resolveTeacher(raw) {
  const name = String(raw || '').trim().replace(/老师|教师$/, '');
  if (!name) return { error: '未识别出老师姓名，请明确说明是哪位老师' };
  let matches = db.prepare('SELECT id, name, subject FROM teachers WHERE name = ?').all(name);
  if (!matches.length) matches = db.prepare('SELECT id, name, subject FROM teachers WHERE name LIKE ?').all(`%${name}%`);
  if (!matches.length && name.length >= 1) matches = db.prepare('SELECT id, name, subject FROM teachers WHERE name LIKE ?').all(`${name}%`);
  if (!matches.length) return { error: `未找到老师「${raw}」，请确认姓名` };
  if (matches.length > 1) return { candidates: matches.map((m) => m.name) };
  return { teacher: matches[0] };
}

// 表格 HTML 片段（首行为表头）
function tableHtml(headers, rows) {
  const head = headers.map((h) => `<th>${esc(h)}</th>`).join('');
  const body = rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('');
  return `<table class="mat-table"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
}

// ===== 课酬/课时汇总表 =====
export function buildPayrollSummary({ from_date, to_date, group_by = 'teacher', term, teacher_name }) {
  const ctx = loadContext();
  // 单教师：先解析教师，过滤 rows 只留该教师
  let teacherId = null;
  let teacherLabel = null;
  if (teacher_name) {
    const r = resolveTeacher(teacher_name);
    if (r.error) return { error: r.error };
    if (r.candidates) return { candidates: r.candidates };
    teacherId = r.teacher.id;
    teacherLabel = r.teacher.name;
  }
  const rows = queryRows(from_date, to_date, term, teacherId, false);
  const fin = buildFinancial(rows, ctx);

  // 按维度聚合
  const groups = new Map();
  const add = (key, name, e) => {
    if (!groups.has(key)) groups.set(key, { name, core_count: 0, core_weighted: 0, weighted_total: 0, pay_total: 0, typePays: {} });
    const g = groups.get(key);
    g.core_count += e.core_count;
    g.core_weighted = round2(g.core_weighted + e.core_weighted);
    g.weighted_total = round2(g.weighted_total + e.weighted_total);
    g.pay_total = round2(g.pay_total + e.pay_total);
    for (const [t, p] of Object.entries(e.typePays)) g.typePays[t] = round2((g.typePays[t] || 0) + p);
    for (const [t, p] of Object.entries(e.termPays)) g.typePays[`时段·${t}`] = round2((g.typePays[t] || 0) + p);
  };

  const gradeOf = (teacherId) => {
    const g = db.prepare(`SELECT c.grade FROM schedules s JOIN classes c ON c.id = s.class_id WHERE s.teacher_id = ? AND c.grade IS NOT NULL AND c.grade != '' LIMIT 1`).get(teacherId);
    return g?.grade || '未分年级';
  };
  const subjectOf = (teacherId) => {
    const t = db.prepare('SELECT subject FROM teachers WHERE id = ?').get(teacherId);
    return t?.subject || '未设学科';
  };

  for (const e of fin.teachers) {
    if (group_by === 'grade') { const g = gradeOf(e.teacher_id); add(`g:${g}`, g, e); }
    else if (group_by === 'subject') { const s = subjectOf(e.teacher_id); add(`s:${s}`, s, e); }
    else add(`t:${e.teacher_id}`, e.teacher_name, e);
  }

  const typeCols = [...new Set([...groups.values()].flatMap((g) => Object.keys(g.typePays)))].sort();
  const headers = ['名称', '正课节数', '正课折算课时', ...typeCols, '折算课时合计', '课酬合计(元)'];
  const list = [...groups.values()].sort((a, b) => b.pay_total - a.pay_total);
  const aoa = [headers];
  for (const g of list) {
    aoa.push([
      g.name, g.core_count, round2(g.core_weighted),
      ...typeCols.map((t) => g.typePays[t] || 0),
      round2(g.weighted_total), round2(g.pay_total),
    ]);
  }

  const title = `${teacherLabel ? `${teacherLabel}老师的` : ''}课酬汇总（${from_date} ~ ${to_date}）· ${group_by === 'grade' ? '按年级' : group_by === 'subject' ? '按学科' : '按教师'}`;
  return {
    kind: 'payroll_summary',
    title,
    html: `<h3>${esc(title)}</h3>` + tableHtml(headers, aoa.slice(1)),
    xlsx: { name: '课酬汇总', aoa },
  };
}

// ===== 总课表 =====
export function buildScheduleTable({ grade, term = '常规' }) {
  const params = { term };
  if (grade) params.grade = grade;
  const all = db.prepare(`
    SELECT s.*, c.name AS class_name, c.type AS class_type, c.grade, t.name AS teacher_name
    FROM schedules s
    JOIN classes c ON c.id = s.class_id
    JOIN teachers t ON t.id = s.teacher_id
    WHERE s.term = ? AND s.effective_to IS NULL ${grade ? ' AND c.grade = ?' : ''}
    ORDER BY c.grade, c.name, s.day_of_week, s.period_no`).all(...(grade ? [term, grade] : [term]));

  const adminClasses = db.prepare(`SELECT id, name, grade FROM classes WHERE type = '行政班' ${grade ? ' AND grade = ?' : ''} ORDER BY grade, name`)
    .all(...(grade ? [grade] : []));
  const gradeSet = [...new Set(adminClasses.map((c) => c.grade).filter(Boolean))].sort();
  const maxPeriod = Math.max(1, ...all.map((r) => r.period_no));
  const DAYS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];

  // 每个行政班，其走班/分层子课也归进来（通过 class_members / parent）
  const memberOf = new Map();
  for (const r of db.prepare('SELECT class_id, member_class_id FROM class_members').all()) {
    if (!memberOf.has(r.class_id)) memberOf.set(r.class_id, new Set());
    memberOf.get(r.class_id).add(r.member_class_id);
  }
  const childOf = new Map();
  for (const c of db.prepare('SELECT id, parent_id FROM classes WHERE parent_id IS NOT NULL').all()) childOf.set(c.id, c.parent_id);

  const belongsTo = (row, acId) => {
    if (row.class_id === acId) return true;
    if (row.class_type === '行政班') return false;
    // 走班：成员含该行政班
    if (row.class_type === '走班' && memberOf.get(row.class_id)?.has(acId)) return true;
    // 分层：父班是该行政班，或父走班的成员含该行政班
    const parent = childOf.get(row.class_id);
    if (parent != null) {
      if (parent === acId) return true;
      if (memberOf.get(parent)?.has(acId)) return true;
    }
    return false;
  };

  // 行数据：每天 × 年级 × 班级 × 节次
  const sheets = [];
  const days = [1, 2, 3, 4, 5, 6, 7].filter((d) => all.some((r) => r.day_of_week === d));
  for (const d of days) {
    const blockRows = [];
    const blockHtml = [];
    for (const g of gradeSet) {
      const gClasses = adminClasses.filter((c) => c.grade === g);
      const aoa = [['班级', ...Array.from({ length: maxPeriod }, (_, i) => `第${i + 1}节`)]];
      for (const ac of gClasses) {
        const line = [ac.name];
        for (let p = 1; p <= maxPeriod; p++) {
          const cells = all.filter((r) => r.day_of_week === d && r.period_no === p && belongsTo(r, ac.id));
          line.push(cells.map((r) => `${r.subject}·${r.teacher_name}`).join('、'));
        }
        aoa.push(line);
      }
      blockRows.push({ grade: g, aoa });
      blockHtml.push(`<h4>${esc(g)}</h4>` + tableHtml(aoa[0], aoa.slice(1)));
    }
    sheets.push({ day: DAYS[d - 1], aoa: blockRows, html: blockHtml.join('') });
  }

  const title = `总课表${grade ? `（${grade}）` : ''}${term && term !== '常规' ? ` · ${term}` : ''}`;
  return {
    kind: 'schedule_table',
    title,
    html: `<h3>${esc(title)}</h3>` + sheets.map((s) => `<div class="mat-day"><h4 class="mat-day-title">${esc(s.day)}</h4>${s.html}</div>`).join(''),
    xlsx: { name: '总课表', sheets },
  };
}

// ===== 教师个人课表 =====
export function buildTeacherSchedule({ teacher_name, term = '常规' }) {
  const r = resolveTeacher(teacher_name);
  if (r.error) return { error: r.error };
  if (r.candidates) return { candidates: r.candidates };
  const t = r.teacher;

  const rows = db.prepare(`
    SELECT s.day_of_week, s.period_no, s.subject, s.period_type, c.name AS class_name
    FROM schedules s JOIN classes c ON c.id = s.class_id
    WHERE s.teacher_id = ? AND s.term = ? AND s.effective_to IS NULL
    ORDER BY s.day_of_week, s.period_no`).all(t.id, term);

  const maxPeriod = Math.max(1, ...rows.map((r) => r.period_no));
  const days = [1, 2, 3, 4, 5, 6, 7].filter((d) => rows.some((r) => r.day_of_week === d));
  const DAYS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];

  const aoa = [['节次', ...days.map((d) => DAYS[d - 1])]];
  for (let p = 1; p <= maxPeriod; p++) {
    const line = [`第${p}节`];
    for (const d of days) {
      const cells = rows.filter((r) => r.period_no === p && r.day_of_week === d);
      line.push(cells.map((r) => `${r.subject}·${r.class_name}`).join('、'));
    }
    aoa.push(line);
  }

  const title = `${t.name}老师课表${term && term !== '常规' ? ` · ${term}` : ''}`;
  return {
    kind: 'teacher_schedule',
    title,
    html: `<h3>${esc(title)}</h3>` + tableHtml(aoa[0], aoa.slice(1)),
    xlsx: { name: '教师课表', aoa },
  };
}

// ===== 课酬统计摘要（供写文字总结用，只含汇总数字，不含明细） =====
export function buildPayrollDigest({ from_date, to_date, term }) {
  const ctx = loadContext();
  const rows = queryRows(from_date, to_date, term, null, false);
  const fin = buildFinancial(rows, ctx);

  const teachers = fin.teachers;
  const totalPay = fin.totals.pay_total;
  const totalWeighted = fin.totals.weighted_total;
  const teacherCount = teachers.length;
  // 前 5 名（按课酬降序）
  const top5 = [...teachers].sort((a, b) => b.pay_total - a.pay_total).slice(0, 5)
    .map((t) => `${t.teacher_name}（${round2(t.pay_total)} 元，折算 ${round2(t.weighted_total)}）`);
  // 各类型金额
  const byType = [];
  for (const t of fin.typeColumns) if (fin.totals.typePays[t]) byType.push(`${t} ${round2(fin.totals.typePays[t])} 元`);
  for (const t of fin.termColumns) if (fin.totals.termPays[t]) byType.push(`${t} ${round2(fin.totals.termPays[t])} 元`);

  return [
    `统计区间：${from_date} ~ ${to_date}${term ? `（时段：${term}）` : ''}`,
    `参与计酬教师：${teacherCount} 人`,
    `课酬总额：${round2(totalPay)} 元`,
    `折算课时合计：${round2(totalWeighted)}`,
    byType.length ? `分类型金额：${byType.join('、')}` : '分类型金额：无',
    top5.length ? `课酬前 5 名：${top5.join('；')}` : '课酬前 5 名：无',
  ].join('\n');
}

// ===== 检查考核统计摘要（供写文字总结用） =====
export function buildInspectionDigest({ from_date, to_date }) {
  const passLine = Number(db.prepare("SELECT value FROM app_settings WHERE key = 'pass_line'").get()?.value) || 90;
  const rows = db.prepare(`
    SELECT i.teacher_id, COALESCE(SUM(i.score_total),0) AS st, COALESCE(SUM(i.score_max),0) AS sm
    FROM inspections i
    WHERE i.lesson_date >= ? AND i.lesson_date <= ?
    GROUP BY i.teacher_id`).all(from_date, to_date);

  const teacherScore = new Map();
  for (const r of rows) if (r.teacher_id != null) teacherScore.set(r.teacher_id, r.sm > 0 ? (r.st / r.sm) * 100 : null);

  const scores = [...teacherScore.values()].filter((v) => v != null && Number.isFinite(v));
  const checkedCount = scores.length;
  const passedCount = scores.filter((v) => v >= passLine).length;
  const passRate = checkedCount ? Math.round((passedCount / checkedCount) * 1000) / 10 : null;
  const avgScore = checkedCount ? Math.round((scores.reduce((a, b) => a + b, 0) / checkedCount) * 10) / 10 : null;

  // 各教研组达标率
  const groups = [...manualGroups(), ...autoGroups()];
  const byGroup = groups.map((g) => {
    const scored = (g.members || []).map((tid) => teacherScore.get(tid)).filter((v) => v != null && Number.isFinite(v));
    const passed = scored.filter((v) => v >= passLine).length;
    const pr = scored.length ? Math.round((passed / scored.length) * 1000) / 10 : null;
    const avg = scored.length ? Math.round((scored.reduce((a, b) => a + b, 0) / scored.length) * 10) / 10 : null;
    return { name: g.name, type: g.type, pass_rate: pr, avg: avg, checked: scored.length, total: (g.members || []).length };
  }).filter((g) => g.checked > 0);

  const lowGroups = byGroup.filter((g) => (g.pass_rate ?? 0) < passLine).sort((a, b) => (a.pass_rate ?? 0) - (b.pass_rate ?? 0)).slice(0, 5);
  const typeLines = ['教研组', '备课组'].map((tp) => {
    const arr = byGroup.filter((g) => g.type === tp);
    const cnt = arr.length;
    const ok = arr.filter((g) => (g.pass_rate ?? 0) >= passLine).length;
    return `${tp}：${cnt} 个，达标 ${ok} 个`;
  });

  return [
    `统计区间：${from_date} ~ ${to_date}`,
    `达标线：${passLine} 分`,
    `已检查教师：${checkedCount} 人`,
    `平均得分：${avgScore ?? '—'}`,
    `达标人数：${passedCount}，达标率 ${passRate ?? '—'}%`,
    typeLines.join('；'),
    lowGroups.length ? `未达标组（前 5）：${lowGroups.map((g) => `${g.name}（达标率 ${g.pass_rate}%）`).join('；')}` : '未达标组：无',
  ].join('\n');
}

// ===== 教师课酬/课时逐条明细 =====
export function buildTeacherDetail({ teacher_name, from_date, to_date }) {
  const r = resolveTeacher(teacher_name);
  if (r.error) return { error: r.error };
  if (r.candidates) return { candidates: r.candidates };
  const t = r.teacher;
  const ctx = loadContext();

  const rows = db.prepare(`
    SELECT li.*, c.name AS class_name
    FROM lesson_instances li LEFT JOIN classes c ON c.id = li.class_id
    WHERE li.teacher_id = ? AND li.date >= ? AND li.date <= ? AND li.cancelled = 0
    ORDER BY li.date, li.period_no`).all(t.id, from_date, to_date);

  const srcLabel = { schedule: '课表', adjust: '代课/调课', extra: '加课', qna: '申报', course: '课程', duty: '值日' };
  const aoa = [['日期', '科目', '类型', '节数', '折算课时', '课酬(元)', '来源']];
  for (const row of rows) {
    const { weighted, pay } = computePay(ctx, { ...row, count: row.unit_count ?? 1 });
    aoa.push([
      row.date, row.subject || '-', row.period_type,
      row.unit_count ?? 1, Math.round(weighted * 100) / 100, Math.round(pay * 100) / 100,
      srcLabel[row.source] || row.source,
    ]);
  }

  const title = `${t.name}老师课酬明细（${from_date} ~ ${to_date}）`;
  return {
    kind: 'teacher_detail',
    title,
    html: `<h3>${esc(title)}</h3>` + tableHtml(aoa[0], aoa.slice(1)),
    xlsx: { name: '课酬明细', aoa },
  };
}

// ===== 按日期区间 + 类型列出上课记录（信息反馈，非汇总） =====
// 用户要「列出/查看 某区间 某类型（早自习/晚自习/答疑等）的记录」时用。
// 返回逐条明细（日期/节次/班级/教师/科目/节数/来源），可导出 Excel。
export function buildLessonRecords({ from_date, to_date, period_type, teacher_name, grade }) {
  if (!from_date || !to_date) return { error: '请提供日期区间（from_date/to_date）' };
  const where = ['li.date >= ?', 'li.date <= ?'];
  const params = [from_date, to_date];

  if (period_type) { where.push('li.period_type = ?'); params.push(period_type); }

  let teacherId = null;
  let teacherLabel = null;
  if (teacher_name) {
    const r = resolveTeacher(teacher_name);
    if (r.error) return { error: r.error };
    if (r.candidates) return { candidates: r.candidates };
    teacherId = r.teacher.id;
    teacherLabel = r.teacher.name;
    where.push('li.teacher_id = ?'); params.push(teacherId);
  }

  if (grade) { where.push('c.grade = ?'); params.push(grade); }

  const rows = db.prepare(`
    SELECT li.date, li.period_no, li.period_type, li.subject, li.unit_count, li.source,
           c.name AS class_name, c.grade, t.name AS teacher_name
    FROM lesson_instances li
    JOIN classes c ON c.id = li.class_id
    JOIN teachers t ON t.id = li.teacher_id
    WHERE ${where.join(' AND ')} AND li.cancelled = 0
    ORDER BY li.date, li.period_no, li.teacher_id`).all(...params);

  const typeLabel = period_type || '全部类型';
  const scopeLabel = teacherLabel ? `${teacherLabel}老师` : (grade || '全部年级');
  const title = `${typeLabel}记录（${from_date} ~ ${to_date} · ${scopeLabel}）`;

  // 无记录：返回 chat 形式友好提示（不生成空表）
  if (!rows.length) {
    return { error: `${from_date} ~ ${to_date} 区间内没有${period_type ? `「${period_type}」` : ''}记录${teacherLabel ? `（${teacherLabel}老师）` : ''}。可能是该区间尚未生成上课记录，或确实没有这类课务。` };
  }

  const srcLabel = { schedule: '课表', adjust: '代课/调课', extra: '加课', qna: '申报', course: '课程', duty: '值日' };
  const aoa = [['日期', '节次', '班级', '教师', '科目', '节数', '来源']];
  for (const row of rows) {
    aoa.push([
      row.date, row.period_no === 0 ? '早读' : `第${row.period_no}节`, row.class_name, row.teacher_name,
      row.subject || '-', row.unit_count ?? 1, srcLabel[row.source] || row.source,
    ]);
  }

  return {
    kind: 'lesson_records',
    title,
    html: `<h3>${esc(title)}</h3><p class="muted">共 ${rows.length} 条记录</p>` + tableHtml(aoa[0], aoa.slice(1)),
    xlsx: { name: '上课记录', aoa },
  };
}

// ===== 年级教师名单 =====
export function buildGradeTeachers({ grade }) {
  const g = String(grade || '').trim();
  if (!g) return { error: '请说明是哪个年级' };
  const rows = db.prepare(`
    SELECT DISTINCT t.name, t.subject
    FROM schedules s
    JOIN classes c ON c.id = s.class_id
    JOIN teachers t ON t.id = s.teacher_id
    WHERE c.grade = ? AND t.active = 1
    ORDER BY t.subject, t.name`).all(g);

  if (!rows.length) return { error: `年级「${g}」暂未找到教师` };

  const aoa = [['姓名', '学科'], ...rows.map((r) => [r.name, r.subject || '-'])];
  const title = `${g}教师名单（${rows.length} 人）`;
  return {
    kind: 'grade_teachers',
    title,
    html: `<h3>${esc(title)}</h3>` + tableHtml(aoa[0], aoa.slice(1)),
    xlsx: { name: '年级教师名单', aoa },
  };
}

// ===== 教师综合概览（课时/课酬 + 检查 + 业绩） =====
export function buildTeacherOverview({ teacher_name, from_date, to_date }) {
  const r = resolveTeacher(teacher_name);
  if (r.error) return { error: r.error };
  if (r.candidates) return { candidates: r.candidates };
  const t = r.teacher;
  const ctx = loadContext();

  // 1) 课时/课酬汇总（复用 buildPayrollSummary 单教师）
  const payroll = buildPayrollSummary({ from_date, to_date, group_by: 'teacher', teacher_name: t.name });
  const payrollHtml = payroll.error ? '' : payroll.html;

  // 2) 检查得分
  const insp = db.prepare(`
    SELECT COALESCE(SUM(score_total),0) AS st, COALESCE(SUM(score_max),0) AS sm, COUNT(*) AS cnt
    FROM inspections WHERE teacher_id = ? AND lesson_date >= ? AND lesson_date <= ?`).get(t.id, from_date, to_date);
  const inspAvg = insp.sm > 0 ? Math.round((insp.st / insp.sm) * 1000) / 10 : null;
  const inspHtml = insp.cnt > 0
    ? `<h4>检查情况</h4><table class="mat-table"><thead><tr><th>检查次数</th><th>平均得分</th></tr></thead><tbody><tr><td>${insp.cnt}</td><td>${inspAvg ?? '-'}</td></tr></tbody></table>`
    : `<h4>检查情况</h4><p class="muted">该区间暂无检查记录</p>`;

  // 3) 教学业绩
  const assess = db.prepare(`
    SELECT * FROM teacher_assessment_records WHERE teacher_id = ? ORDER BY id DESC LIMIT 5`).all(t.id);
  const assessHtml = assess.length
    ? `<h4>教学业绩（最近 ${assess.length} 条）</h4>` + tableHtml(
        Object.keys(assess[0]).filter((k) => !['id', 'teacher_id', 'created_at', 'locked_by'].includes(k)),
        assess.map((a) => Object.keys(a).filter((k) => !['id', 'teacher_id', 'created_at', 'locked_by'].includes(k)).map((k) => a[k]))
      )
    : `<h4>教学业绩</h4><p class="muted">暂无业绩档案</p>`;

  const title = `${t.name}老师情况概览（${from_date} ~ ${to_date}）`;
  return {
    kind: 'teacher_overview',
    title,
    html: `<h3>${esc(title)}</h3>${payrollHtml}${inspHtml}${assessHtml}`,
    xlsx: null,
  };
}

// 把材料转成 xlsx buffer（返回 Buffer）
export function toXlsx(material) {
  const wb = XLSX.utils.book_new();
  const m = material.xlsx;
  if (!m) return null; // 无 xlsx（如总览），返回 null
  if (m.aoa) {
    const ws = XLSX.utils.aoa_to_sheet(m.aoa);
    wb.SheetNames.push(m.name);
    wb.Sheets[m.name] = ws;
  } else if (m.sheets) {
    for (const s of m.sheets) {
      // 每个 sheet 是一个「天」，含多个年级表 → 用空行分隔年级
      const merged = [];
      for (const b of s.aoa) {
        merged.push([`${s.day} · ${b.grade}`], ...b.aoa, []);
      }
      const ws = XLSX.utils.aoa_to_sheet(merged);
      wb.SheetNames.push(s.day);
      wb.Sheets[s.day] = ws;
    }
  }
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}
