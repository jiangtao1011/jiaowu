import { Router } from 'express';
import { db, logAudit } from '../db.js';
import { authRequired, roleRequired, DIRECTOR_ROLES, RESULT_VIEW_ROLES } from '../auth.js';

const router = Router();
router.use(authRequired);

// 本地日期 YYYY-MM-DD
function localDate() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// Date -> YYYY-MM-DD
function fmtDate(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// 某日期是周几（1=周一 … 7=周日）
function dowOf(dateStr) {
  const d = new Date(`${dateStr}T00:00:00`);
  return d.getDay() === 0 ? 7 : d.getDay();
}

// 四舍五入到 1 位小数（节数累加用）
const round1 = (v) => Math.round((Number(v) || 0) * 10) / 10;

// 年级排序权重：高一=1、高二=2、高三=3 …，非标准年级排后
const GRADE_NUMS = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6 };
function gradeRank(g) {
  const m = String(g ?? '').match(/高([一二三四五六])/);
  return m ? GRADE_NUMS[m[1]] : 99;
}

// 年级枚举：行政班的年级（排除年级虚班/个人课务），按年级排序
function grades() {
  return db.prepare(`
    SELECT DISTINCT grade FROM classes
    WHERE type = '行政班' AND grade IS NOT NULL AND grade != ''`)
    .all().map((r) => r.grade)
    .sort((a, b) => (gradeRank(a) - gradeRank(b)) || a.localeCompare(b, 'zh'));
}

// 可监控的课务类型：按次计酬字典 + 折算字典（去重，保持字典序稳定）
function periodTypes() {
  const names = new Set();
  for (const r of db.prepare('SELECT name FROM period_type_pays ORDER BY name').all()) names.add(r.name);
  for (const r of db.prepare('SELECT name FROM period_type_coefficients ORDER BY name').all()) names.add(r.name);
  return [...names];
}

// 校历行（当日，可能多行：全校 + 各年级）。返回 { rows, skipAll }
function calendarFor(date) {
  const rows = db.prepare('SELECT date, grade, type, note FROM school_calendar WHERE date = ? ORDER BY COALESCE(grade, \'\')').all(date);
  // 放假 = 全停（正课 + 申报类都停）；停课 = 只停正课，申报类照常
  const skipAll = rows.some((r) => r.type === '放假');
  return { rows, skipAll };
}

// 解析 counts JSON → Map<day_of_week(1-7), count>，容错
function parseCounts(raw) {
  const out = new Map();
  if (!raw) return out;
  try {
    const p = JSON.parse(raw);
    if (p && typeof p === 'object') {
      for (const [k, v] of Object.entries(p)) {
        const d = Number(k);
        const c = Number(v);
        if (Number.isInteger(d) && d >= 1 && d <= 7 && Number.isFinite(c) && c > 0) out.set(d, round1(c));
      }
    }
  } catch { /* 非法 JSON 视为空 */ }
  return out;
}

// 监控项目列表：每个「年级 × 类型」一行，含 enabled + counts(Map)
function monitorItems() {
  return db.prepare('SELECT id, grade, period_type, enabled, counts FROM monitor_items').all()
    .map((r) => ({ id: r.id, grade: r.grade, period_type: r.period_type, enabled: !!r.enabled, counts: parseCounts(r.counts) }));
}

// ===== 单日聚合（供 /daily 与 /trend 共用）=====
// 返回该日的完整监控结果：matrix（含异常判定）+ unconfigured + summary。
// 判定逻辑与旧 /daily 完全一致，只是抽出来复用。
function computeDayAgg(date) {
  const dow = dowOf(date);
  const { rows: calRows, skipAll } = calendarFor(date);

  const rows = db.prepare(`
    SELECT grade, period_type, status, SUM(period_count) AS cnt
    FROM qna_lessons
    WHERE date = ?
    GROUP BY grade, period_type, status`).all(date);

  const agg = new Map();
  const key = (g, t) => `${g}|${t}`;
  for (const r of rows) {
    const k = key(r.grade ?? '', r.period_type);
    if (!agg.has(k)) {
      agg.set(k, { grade: r.grade ?? '', period_type: r.period_type, pending: 0, grade_approved: 0, approved: 0, rejected: 0, withdrawn: 0 });
    }
    const e = agg.get(k);
    const c = round1(r.cnt);
    if (e[r.status] != null) e[r.status] = round1(e[r.status] + c);
  }

  const items = monitorItems();
  const matrix = [];
  const unconfigured = [];
  let missingCount = 0, overCount = 0, pendingItems = 0, rejectedItems = 0;

  for (const it of items) {
    const k = key(it.grade, it.period_type);
    const expected = it.enabled ? (it.counts.get(dow) ?? 0) : 0;
    const a = agg.get(k);
    const actual = a ? round1(a.pending + a.grade_approved + a.approved) : 0;

    if (!it.enabled) {
      if (a && (a.pending || a.grade_approved || a.approved || a.rejected || a.withdrawn)) {
        matrix.push({
          grade: it.grade, period_type: it.period_type,
          expected: 0, actual,
          pending: a.pending, grade_approved: a.grade_approved, approved: a.approved,
          rejected: a.rejected, withdrawn: a.withdrawn,
          diff: 0, status: 'disabled',
        });
        if (a) { pendingItems += Math.round(a.pending) + Math.round(a.grade_approved); rejectedItems += Math.round(a.rejected); }
      }
      continue;
    }

    if (expected > 0 || (a && (a.pending || a.grade_approved || a.approved || a.rejected || a.withdrawn))) {
      let status = 'normal';
      let diff = 0;
      if (expected > 0) {
        diff = round1(actual - expected);
        if (skipAll) {
          status = 'holiday';
        } else if (diff < 0) {
          status = 'missing';
          missingCount++;
        } else if (diff > 0) {
          status = 'over';
          overCount++;
        }
      } else if (actual > 0) {
        status = 'unconfigured';
        overCount++;
      }
      if (a) { pendingItems += Math.round(a.pending) + Math.round(a.grade_approved); rejectedItems += Math.round(a.rejected); }
      matrix.push({
        grade: it.grade, period_type: it.period_type,
        expected: round1(expected), actual,
        pending: a ? round1(a.pending) : 0,
        grade_approved: a ? round1(a.grade_approved) : 0,
        approved: a ? round1(a.approved) : 0,
        rejected: a ? round1(a.rejected) : 0,
        withdrawn: a ? round1(a.withdrawn) : 0,
        diff, status,
      });
    }
  }

  const configuredKeys = new Set(items.map((it) => key(it.grade, it.period_type)));
  for (const [k, a] of agg) {
    const [g, t] = k.split('|');
    if (!configuredKeys.has(k)) {
      unconfigured.push({ grade: g, period_type: t, actual: round1(a.pending + a.grade_approved + a.approved), pending: round1(a.pending), grade_approved: round1(a.grade_approved), approved: round1(a.approved), rejected: round1(a.rejected), withdrawn: round1(a.withdrawn) });
    }
  }

  matrix.sort((x, y) => (x.grade === y.grade ? x.period_type.localeCompare(y.period_type, 'zh') : (gradeRank(x.grade) - gradeRank(y.grade)) || x.grade.localeCompare(y.grade, 'zh')));
  unconfigured.sort((x, y) => (x.grade === y.grade ? x.period_type.localeCompare(y.period_type, 'zh') : (gradeRank(x.grade) - gradeRank(y.grade)) || x.grade.localeCompare(y.grade, 'zh')));

  return {
    date, day_of_week: dow,
    calendar: calRows,
    skip_all: skipAll,
    matrix,
    unconfigured,
    summary: {
      expected_items: matrix.filter((m) => m.expected > 0).length,
      missing: missingCount,
      over: overCount,
      pending: pendingItems,
      rejected: rejectedItems,
    },
  };
}

// ===== 元数据：年级 + 可监控类型 =====
router.get('/meta', (req, res) => {
  return res.json({ ok: true, data: { grades: grades(), period_types: periodTypes() } });
});

// 应报模板读取：返回「监控项目」行（含开关），供前端画列表
router.get('/templates', (req, res) => {
  return res.json({
    ok: true,
    data: monitorItems().map((m) => ({
      id: m.id, grade: m.grade, period_type: m.period_type, enabled: m.enabled,
      counts: Object.fromEntries([...m.counts].map(([d, c]) => [String(d), c])),
    })),
  });
});

// ===== 应报模板保存（全量替换） =====
// 前端回传 [{ grade, period_type, enabled, counts:{ "1":3, "2":3, ... } }]。
// 语义为全量替换：先清空 monitor_items，再写入合法项（enabled=0 也保留行，仅停用）。
router.put('/templates', roleRequired(...DIRECTOR_ROLES), (req, res) => {
  const items = Array.isArray(req.body?.items) ? req.body.items : [];
  const validGrades = new Set(grades());
  const validTypes = new Set(periodTypes());

  // 解析、校验、去重
  const clean = new Map(); // key -> { grade, periodType, enabled, counts: Map }
  for (const it of items) {
    const grade = String(it?.grade ?? '').trim();
    const periodType = String(it?.period_type ?? '').trim();
    if (!grade || !periodType) continue;
    if (!validGrades.has(grade)) continue;
    if (!validTypes.has(periodType)) continue;
    const key = `${grade}|${periodType}`;
    const enabled = it?.enabled !== false; // 缺省启用
    // 周几节数：合法项（1-7 且 > 0）才保留
    const counts = new Map();
    const raw = it?.counts;
    if (raw && typeof raw === 'object') {
      for (const [k, v] of Object.entries(raw)) {
        const d = Number(k);
        const c = Number(v);
        if (Number.isInteger(d) && d >= 1 && d <= 7 && Number.isFinite(c) && c > 0) counts.set(d, round1(c));
      }
    }
    clean.set(key, { grade, periodType, enabled, counts });
  }

  // 全量替换（事务内：清空 → 重写）
  db.exec('BEGIN');
  try {
    db.prepare('DELETE FROM monitor_items').run();
    const ins = db.prepare('INSERT INTO monitor_items (grade, period_type, enabled, counts, updated_at) VALUES (?,?,?,?,datetime(\'now\',\'localtime\'))');
    for (const v of clean.values()) {
      ins.run(v.grade, v.periodType, v.enabled ? 1 : 0, v.counts.size ? JSON.stringify(Object.fromEntries(v.counts)) : null);
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }

  const enabledCount = [...clean.values()].filter((v) => v.enabled).length;
  logAudit(req.user.id, 'save_monitor_templates', 'monitor_items', `保存课务监控应报模板：共 ${clean.size} 项（启用 ${enabledCount}）`);
  return res.json({ ok: true, data: { saved: clean.size, enabled: enabledCount } });
});

// ===== 当日监控视图 =====
router.get('/daily', roleRequired(...RESULT_VIEW_ROLES), (req, res) => {
  const raw = typeof req.query.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date) ? req.query.date : localDate();
  return res.json({ ok: true, data: computeDayAgg(raw) });
});

// ===== 范围趋势：一段时间内的漏报/多报排行 + 逐日时间线 =====
// 供「倒查问题」：选起止日期，看每个「年级×类型」累计漏报/多报了多少，点开看逐日分布。
router.get('/trend', roleRequired(...RESULT_VIEW_ROLES), (req, res) => {
  const from = typeof req.query.from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.from) ? req.query.from : localDate();
  const to = typeof req.query.to === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.to) ? req.query.to : from;
  if (from > to) return res.status(400).json({ ok: false, error: '起始日期不能晚于结束日期' });

  // 逐日聚合（仅工作日/有数据的天），累积每个「年级|类型」的漏报/多报天数与节数
  const days = [];
  const byKey = new Map(); // key -> { grade, period_type, missingDays, missingUnits, overDays, overUnits }
  const key = (g, t) => `${g}|${t}`;

  const cursor = new Date(`${from}T00:00:00`);
  const end = new Date(`${to}T00:00:00`);
  while (cursor <= end) {
    const ds = fmtDate(cursor);
    const d = computeDayAgg(ds);
    // 只记录有异常的日子（漏报/多报），空日跳过，减少噪音
    const anomalies = d.matrix.filter((m) => m.status === 'missing' || m.status === 'over');
    if (anomalies.length > 0) {
      days.push({ date: ds, dow: d.day_of_week, skip_all: d.skip_all, anomalies });
      for (const m of anomalies) {
        const k = key(m.grade, m.period_type);
        if (!byKey.has(k)) byKey.set(k, { grade: m.grade, period_type: m.period_type, missingDays: 0, missingUnits: 0, overDays: 0, overUnits: 0 });
        const e = byKey.get(k);
        if (m.status === 'missing') { e.missingDays++; e.missingUnits = round1(e.missingUnits - m.diff); }
        else if (m.status === 'over') { e.overDays++; e.overUnits = round1(e.overUnits + m.diff); }
      }
    }
    cursor.setDate(cursor.getDate() + 1);
  }

  // 排行：漏报优先（漏报节数 > 多报节数），其次按漏报天数
  const ranking = [...byKey.values()].sort((a, b) =>
    (b.missingUnits - a.missingUnits) || (b.overUnits - a.overUnits) || (b.missingDays - a.missingDays) ||
    gradeRank(a.grade) - gradeRank(b.grade) || a.period_type.localeCompare(b.period_type, 'zh'));

  return res.json({
    ok: true,
    data: {
      from, to,
      totalDays: days.length,
      ranking,
      days, // 逐日时间线（仅含异常日），供下钻
      summary: {
        missingDays: ranking.filter((r) => r.missingDays > 0).length,
        overDays: ranking.filter((r) => r.overDays > 0).length,
        missingUnits: round1(ranking.reduce((s, r) => s + r.missingUnits, 0)),
        overUnits: round1(ranking.reduce((s, r) => s + r.overUnits, 0)),
      },
    },
  });
});

// ===== 当日某 (grade, period_type) 的申报明细（下钻） =====
router.get('/detail', roleRequired(...RESULT_VIEW_ROLES), (req, res) => {
  const date = typeof req.query.date === 'string' ? req.query.date : localDate();
  const grade = typeof req.query.grade === 'string' ? req.query.grade : '';
  const periodType = typeof req.query.period_type === 'string' ? req.query.period_type : '';

  const rows = db.prepare(`
    SELECT q.id, q.grade, q.subject, q.period_type, q.date, q.period_count, q.status,
           t.name AS teacher_name, c.name AS class_name,
           gru.name AS grade_reviewed_by_name, ru.name AS reviewed_by_name
    FROM qna_lessons q
    LEFT JOIN teachers t ON t.id = q.teacher_id
    LEFT JOIN classes c ON c.id = q.class_id
    LEFT JOIN users gru ON gru.id = q.grade_reviewed_by
    LEFT JOIN users ru ON ru.id = q.reviewed_by
    WHERE q.date = ? AND q.grade = ? AND q.period_type = ?
    ORDER BY q.status, q.id`).all(date, grade, periodType);

  return res.json({ ok: true, data: rows });
});

export default router;
