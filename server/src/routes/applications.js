import { Router } from 'express';
import crypto from 'node:crypto';
import multer from 'multer';
import path from 'node:path';
import fs from 'node:fs';
import { db, logAudit, UPLOAD_DIR } from '../db.js';
import { authRequired, roleRequired, ADMIN_ROLES, DIRECTOR_ROLES, CLERK_ROLES } from '../auth.js';
import { parseSheet, keyOf, downloadTemplate } from '../template.js';
import { publicBase } from '../share.js';
import { createDraft, getDraft, deleteDraft } from '../import-stage.js';

const router = Router();

// 模板/批量导入：内存存储，直接解析
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });

// 附件：磁盘存储（一对一辅导资料等）
const attachmentStorage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOAD_DIR),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname);
    cb(null, `${Date.now()}-${crypto.randomBytes(6).toString('hex')}${ext}`);
  },
});
const uploadAttachment = multer({ storage: attachmentStorage, limits: { fileSize: 20 * 1024 * 1024 } });

// multer 磁盘存储中文名按 latin1 解码，转回 UTF-8
function decodeName(name) {
  return Buffer.from(name, 'latin1').toString('utf8');
}

// 日期 -> 星期几（1=周一 … 7=周日，与 schedules.day_of_week 约定一致）
function dayOfWeekOf(dateStr) {
  const d = new Date(`${dateStr}T00:00:00`);
  return d.getDay() === 0 ? 7 : d.getDay();
}

// 可批量申报的角色：录入维护（admin/教务主任/教务员）+ 年级组长
const BATCH_ROLES = [...CLERK_ROLES, '年级组长'];
// 可审核申报的角色：admin + 教务主任（主任专审）+ 年级组长（年级组长限本年级，一审）
const REVIEW_ROLES = ['admin', '教务主任', '年级组长'];

// 值日：独立类型（不走 period_type_pays/coefs，金额由档位固定，计酬走 manual_pay）
const DUTY_TYPE = '值日';
// 默认值日档位金额（可配置）
const DEFAULT_DUTY_TIERS = [60, 65, 120, 130, 200, 300];

// 读取值日档位金额数组（app_settings key=duty_pay_tiers，JSON 数组字符串）
function dutyPayTiers() {
  const row = db.prepare("SELECT value FROM app_settings WHERE key = 'duty_pay_tiers'").get();
  if (!row?.value) return [...DEFAULT_DUTY_TIERS];
  try {
    const arr = JSON.parse(row.value);
    return Array.isArray(arr) ? arr.map(Number).filter((n) => Number.isFinite(n) && n > 0) : [...DEFAULT_DUTY_TIERS];
  } catch { return [...DEFAULT_DUTY_TIERS]; }
}

// 校验 period_type 是否合法：命中「按次计酬字典」或「折算字典」即保留；「值日」白名单；否则回退「答疑」。
// 早自习本就在折算字典里，无需特判。正课不进入申报。
function validPeriodType(t) {
  const name = String(t || '').trim();
  if (!name) return '答疑';
  if (name === DUTY_TYPE) return name;
  if (db.prepare('SELECT 1 FROM period_type_pays WHERE name = ?').get(name)) return name;
  if (db.prepare('SELECT 1 FROM period_type_coefficients WHERE name = ?').get(name)) return name;
  return '答疑';
}

// 是否「按课时折算」类型（命中折算字典）
function isCoefficientType(name) {
  return !!db.prepare('SELECT 1 FROM period_type_coefficients WHERE name = ?').get(String(name || '').trim());
}

// 课程固定折算的课时数收敛：竞赛/培优按 0.5 递增（默认 1，上限 12），其它固定折算（监考等）取正整数。
function clampCourseCount(periodType, v) {
  const n = Number(v);
  const isHalf = periodType === '竞赛' || periodType === '培优';
  if (isHalf) {
    const base = Number.isFinite(n) && n > 0 ? n : 1;
    return Math.min(12, Math.round(base * 2) / 2);
  }
  return Math.max(1, Math.round(Number.isFinite(n) ? n : 1) || 1);
}

// 年级级类型（折算型 + 答疑等未挂班级的按次计酬）未指定班级时，回填该年级虚班 id，保证审核通过能生成上课记录。
function virtualClassIdForGrade(grade) {
  if (!grade) return null;
  return db.prepare('SELECT id FROM classes WHERE is_virtual = 1 AND grade = ?').get(grade)?.id ?? null;
}

// ===== 旧私人订制课开关（app_settings key=legacy_custom_enabled） =====
// 过渡期允许「教务发一对一/一对二/一对多、全体教师自由填」的旧流程与新流程（家长申请/老师发起）并存。
// value '1' = 启用旧流程；默认关（无记录 / '0'）。
function legacyCustomEnabled() {
  const row = db.prepare("SELECT value FROM app_settings WHERE key = 'legacy_custom_enabled'").get();
  return row?.value === '1';
}

// 旧私人订制课开关：登录即可读；教务主任/admin 可改。
router.get('/legacy-custom-config', authRequired, (req, res) => {
  res.json({ ok: true, data: { enabled: legacyCustomEnabled() } });
});

router.put('/legacy-custom-config', authRequired, roleRequired(...DIRECTOR_ROLES), (req, res) => {
  const enabled = req.body?.enabled === true;
  db.prepare(`INSERT INTO app_settings (key, value) VALUES ('legacy_custom_enabled', ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now','localtime')`)
    .run(enabled ? '1' : '0');
  logAudit(req.user.id, 'update_legacy_custom_config', 'app_settings', `旧私人订制课=${enabled ? '启用' : '停用'}`);
  res.json({ ok: true, data: { enabled } });
});

// ===== 自主申报设置（app_settings） =====
// 读取「自主申报是否显示节数」开关：value 为 '0' 表示隐藏（默认 1 节），否则显示。
function applyShowPeriodCount() {
  const row = db.prepare("SELECT value FROM app_settings WHERE key = 'apply_show_period_count'").get();
  return row?.value !== '0'; // 默认 true（显示）
}

// 读取申报设置（登录即可，教师端也要据此隐藏/显示节数）
router.get('/apply-config', authRequired, (req, res) => {
  res.json({ ok: true, data: { show_period_count: applyShowPeriodCount() } });
});

// 更新申报设置（教务主任/admin）
router.put('/apply-config', authRequired, roleRequired(...DIRECTOR_ROLES), (req, res) => {
  const { show_period_count } = req.body || {};
  const val = show_period_count === false ? '0' : '1';
  db.prepare(`INSERT INTO app_settings (key, value) VALUES ('apply_show_period_count', ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now','localtime')`)
    .run(val);
  logAudit(req.user.id, 'update_apply_config', 'app_settings', `自主申报节数显示=${val === '1' ? '显示' : '隐藏'}`);
  return res.json({ ok: true, data: { show_period_count: val === '1' } });
});

// ===== 批量申报类型设置（app_settings key=batch_apply_types，JSON 数组） =====
// 默认勾选常用类型（按次：答疑/晚自习/晚练/晚晚练 + 折算：早自习）
const DEFAULT_BATCH_TYPES = ['答疑', '晚自习', '晚练', '晚晚练', '早自习'];

// 读取已勾选的批量申报类型名集合；无配置时返回默认常用集合。
function batchApplyTypes() {
  const row = db.prepare("SELECT value FROM app_settings WHERE key = 'batch_apply_types'").get();
  if (!row?.value) return new Set(DEFAULT_BATCH_TYPES);
  try {
    const arr = JSON.parse(row.value);
    return Array.isArray(arr) ? new Set(arr) : new Set(DEFAULT_BATCH_TYPES);
  } catch { return new Set(DEFAULT_BATCH_TYPES); }
}

// 批量申报类型配置：返回「全部候选类型（按次 + 折算）」+「已勾选集合」。
// 登录即可读；手机端 batch-context 也据此过滤。
router.get('/batch-config', authRequired, (req, res) => {
  const typePays = db.prepare('SELECT name FROM period_type_pays ORDER BY id').all().map((r) => r.name);
  const typeCoefs = db.prepare('SELECT name FROM period_type_coefficients ORDER BY id').all().map((r) => r.name);
  const selected = [...batchApplyTypes()].filter((n) => typePays.includes(n) || typeCoefs.includes(n));
  return res.json({ ok: true, data: { typePays, typeCoefs, selected } });
});

// 保存批量申报类型勾选（教务主任/admin）
router.put('/batch-config', authRequired, roleRequired(...DIRECTOR_ROLES), (req, res) => {
  const { selected = [] } = req.body || {};
  if (!Array.isArray(selected)) return res.status(400).json({ ok: false, error: 'selected 需为数组' });
  const validNames = new Set([
    ...db.prepare('SELECT name FROM period_type_pays').all().map((r) => r.name),
    ...db.prepare('SELECT name FROM period_type_coefficients').all().map((r) => r.name),
  ]);
  const cleaned = selected.map((s) => String(s).trim()).filter((n) => n && validNames.has(n));
  db.prepare(`INSERT INTO app_settings (key, value) VALUES ('batch_apply_types', ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now','localtime')`)
    .run(JSON.stringify(cleaned));
  logAudit(req.user.id, 'update_batch_config', 'app_settings', `批量申报类型=${cleaned.join('、') || '（空）'}`);
  return res.json({ ok: true, data: { selected: cleaned } });
});

// ===== 值日课务申报类型设置（app_settings key=duty_apply_types，JSON 数组） =====
// 值日老师在「我的值日」里替本年级老师批量申报的课务类型，可自定义启用哪些。
const DUTY_APPLY_DEFAULT = ['早自习', '晚自习', '晚练', '晚晚练'];
const DUTY_APPLY_CANDIDATES = ['早自习', '晚自习', '晚练', '晚晚练'];

// 读取已启用的值日申报类型名数组；无配置返回默认四项。
function dutyApplyTypes() {
  const row = db.prepare("SELECT value FROM app_settings WHERE key = 'duty_apply_types'").get();
  if (!row?.value) return [...DUTY_APPLY_DEFAULT];
  try {
    const arr = JSON.parse(row.value);
    return Array.isArray(arr) ? arr.filter((n) => DUTY_APPLY_CANDIDATES.includes(n)) : [...DUTY_APPLY_DEFAULT];
  } catch { return [...DUTY_APPLY_DEFAULT]; }
}

// 值日申报类型配置：候选 + 已启用（登录即可读；教务主任/admin 可改）
router.get('/duty-apply-types', authRequired, (req, res) => {
  const selected = dutyApplyTypes();
  return res.json({ ok: true, data: { candidates: DUTY_APPLY_CANDIDATES, selected } });
});

router.put('/duty-apply-types', authRequired, roleRequired(...DIRECTOR_ROLES), (req, res) => {
  const { selected = [] } = req.body || {};
  if (!Array.isArray(selected)) return res.status(400).json({ ok: false, error: 'selected 需为数组' });
  const cleaned = selected.map((s) => String(s).trim()).filter((n) => DUTY_APPLY_CANDIDATES.includes(n));
  db.prepare(`INSERT INTO app_settings (key, value) VALUES ('duty_apply_types', ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now','localtime')`)
    .run(JSON.stringify(cleaned));
  logAudit(req.user.id, 'update_duty_apply_types', 'app_settings', `值日申报类型=${cleaned.join('、') || '（空）'}`);
  return res.json({ ok: true, data: { selected: cleaned } });
});

// ===== 一次时长设置（按次计酬：一次 = 多少分钟，按比例折算次数） =====
const DEFAULT_ONCE_DURATION = 90;

// 读取「一次时长」分钟数；无效/未配置回退 90。
function onceDurationMinutes() {
  const row = db.prepare("SELECT value FROM app_settings WHERE key = 'once_duration_minutes'").get();
  const n = Number(row?.value);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_ONCE_DURATION;
}

// 按次计酬的「时长 → 次数」按比例折算：次数 = 时长 ÷ 一次时长，保留 2 位小数（最小 0.01）。
function durationToUnits(durationMin, perUnitMin) {
  const d = Number(durationMin);
  if (!Number.isFinite(d) || d <= 0) return 1;
  const p = Number.isFinite(perUnitMin) && perUnitMin > 0 ? perUnitMin : DEFAULT_ONCE_DURATION;
  return Math.max(0.01, Math.round((d / p) * 100) / 100);
}

// 单次辅导时长合理性上限（分钟）：超出视为手误/异常。
const MAX_ONCE_MINUTES = 720; // 12 小时

// 解析「HH:MM」为分钟数；无效返回 null。
function timeToMinutes(t) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(t).trim());
  if (!m) return null;
  const h = Number(m[1]), min = Number(m[2]);
  if (!Number.isFinite(h) || !Number.isFinite(min) || h > 23 || min > 59) return null;
  return h * 60 + min;
}

// 起止时间 → 时长（分钟）：结束须晚于开始（同一天内，不支持跨天）。无效返回 null。
function minutesBetween(startTime, endTime) {
  const s = timeToMinutes(startTime);
  const e = timeToMinutes(endTime);
  if (s == null || e == null) return null;
  const diff = e - s;
  return diff > 0 ? diff : null;
}

// 计算按次计酬课的「时长（分钟）」：优先由起止时间自动计算，兼容旧的 duration 字段（批量导入）。
// 返回 null 表示无法解析或无效。
function resolveDurationMinutes(fd) {
  const st = String(fd?.start_time ?? '').trim();
  const et = String(fd?.end_time ?? '').trim();
  if (st || et) return minutesBetween(st, et);
  const d = Number(fd?.duration ?? fd?.时长 ?? 0);
  return Number.isFinite(d) && d > 0 ? d : null;
}

// 读取一次时长配置（登录即可，手机端估算提示用）
router.get('/apply-duration-config', authRequired, (req, res) => {
  res.json({ ok: true, data: { once_duration_minutes: onceDurationMinutes() } });
});

// 更新一次时长配置（教务主任/admin）
router.put('/apply-duration-config', authRequired, roleRequired(...DIRECTOR_ROLES), (req, res) => {
  const { once_duration_minutes } = req.body || {};
  const n = Number(once_duration_minutes);
  if (!Number.isFinite(n) || n <= 0) return res.status(400).json({ ok: false, error: '一次时长需为正数（分钟）' });
  db.prepare(`INSERT INTO app_settings (key, value) VALUES ('once_duration_minutes', ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now','localtime')`)
    .run(String(n));
  logAudit(req.user.id, 'update_apply_duration', 'app_settings', `一次时长=${n} 分钟`);
  return res.json({ ok: true, data: { once_duration_minutes: n } });
});

// ===== 值日档位金额配置 =====

// 读取值日档位（登录即可，手机端填报选档位用）
router.get('/duty-pays', authRequired, (req, res) => {
  res.json({ ok: true, data: { tiers: dutyPayTiers() } });
});

// 更新值日档位（教务主任/admin）
router.put('/duty-pays', authRequired, roleRequired(...DIRECTOR_ROLES), (req, res) => {
  const { tiers } = req.body || {};
  if (!Array.isArray(tiers) || !tiers.length) return res.status(400).json({ ok: false, error: '档位需为非空数组' });
  const cleaned = tiers.map(Number).filter((n) => Number.isFinite(n) && n > 0);
  if (!cleaned.length) return res.status(400).json({ ok: false, error: '档位需为正数金额' });
  db.prepare(`INSERT INTO app_settings (key, value) VALUES ('duty_pay_tiers', ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now','localtime')`)
    .run(JSON.stringify(cleaned));
  logAudit(req.user.id, 'update_duty_pays', 'app_settings', `值日档位=${cleaned.join('、')}`);
  return res.json({ ok: true, data: { tiers: cleaned } });
});

// 查找「活跃」（待审核/已通过）的重复申报，返回命中记录或 null。
// 重复口径：同一教师 + 同一类型 + 同一时间维度 + 同一目标。
//  - 临时（有 date）：teacher + type + date + 目标
//  - 固定排班（有 day_of_week）：teacher + type + 星期 + 目标
// 目标（与临时分支对称）：答疑/早自习看年级（年级级）；晚自习看班级（班级级）；其它看年级+班级。
// 注：固定排班的答疑/晚自习 period_no 为 0（无意义），故不参与判重。
// 已驳回 / 已撤回不视为占用，允许重新申报。excludeId 用于编辑时排除自身。
function findDuplicate({ teacher_id, period_type, date, day_of_week, period_no, grade, class_id, excludeId }) {
  if (!teacher_id || !period_type) return null;
  const conds = ["teacher_id = ?", "period_type = ?", "status IN ('pending','grade_approved','approved')"];
  const params = [teacher_id, period_type];
  if (date) {
    conds.push('date = ?'); params.push(date);
    if (period_type === '答疑' || period_type === '早自习' || isCoefficientType(period_type)) { conds.push('grade = ?'); params.push(grade); }
    else if (period_type === '晚自习') { conds.push('class_id = ?'); params.push(class_id); }
    else { conds.push('grade = ?'); params.push(grade); conds.push('class_id = ?'); params.push(class_id); }
  } else if (day_of_week != null) {
    conds.push('day_of_week = ?'); params.push(day_of_week);
    if (period_type === '答疑' || period_type === '早自习' || isCoefficientType(period_type)) { conds.push('grade = ?'); params.push(grade); }
    else if (period_type === '晚自习') { conds.push('class_id = ?'); params.push(class_id); }
    else { conds.push('grade = ?'); params.push(grade); conds.push('class_id = ?'); params.push(class_id); }
  } else {
    return null; // 缺少时间维度，无法判定重复
  }
  if (excludeId) { conds.push('id != ?'); params.push(excludeId); }
  const sql = `SELECT * FROM qna_lessons WHERE ${conds.join(' AND ')} ORDER BY id DESC LIMIT 1`;
  return db.prepare(sql).get(...params) ?? null;
}

// 同天晚间课务冲突：同一教师 + 同一天，答疑/晚自习只允许申报一次（不论年级/班级）。
// 与导出财务审核包的去重规则一致：同天既有答疑又有晚自习 → 视为重复；同天跨年级多次答疑 → 视为重复。
// 只对「按日」记录判重（固定排班无日期）。period_type 命中「答疑/晚自习」时查同天是否已有任一晚间课务。
function findSameDayEveningConflict({ teacher_id, period_type, date, excludeId }) {
  if (!teacher_id || !date) return null;
  if (period_type !== '答疑' && period_type !== '晚自习') return null;
  const conds = ["teacher_id = ?", "date = ?", "period_type IN ('答疑','晚自习')", "status IN ('pending','grade_approved','approved')"];
  const params = [teacher_id, date];
  if (excludeId) { conds.push('id != ?'); params.push(excludeId); }
  return db.prepare(`SELECT * FROM qna_lessons WHERE ${conds.join(' AND ')} ORDER BY id LIMIT 1`).get(...params) ?? null;
}

// 插入一条待审核的课时申报（校验类型 + 防重复 + 写库），返回 { id } 或抛错。
// 供单条填报 POST / 与批量申报 POST /batch 共用。
// opts: { grade, subject, teacher_id, class_id, day_of_week, period_no, content, date, period_count, period_type }
// gradeRange: 年级组长限定负责年级时传其年级名，非本年级直接抛错。
function insertQnaPending(opts, filledBy, gradeRange) {
  const { grade, subject, teacher_id, class_id, day_of_week, period_no, content, date, period_count, period_type, pay_amount } = opts;
  if (!grade || !subject) throw new Error('年级和学科必填');
  if (gradeRange && grade !== gradeRange) throw new Error(`仅可申报负责年级「${gradeRange}」的课时`);
  const pt = validPeriodType(period_type);

  // 值日：金额必填且必须在档位白名单内；年级级（挂年级虚班）；一次一条（period_count 恒 1）
  let resolvedPayAmount = null;
  if (pt === DUTY_TYPE) {
    if (pay_amount == null || !Number.isFinite(Number(pay_amount)) || Number(pay_amount) <= 0) {
      throw new Error('值日需选择档位金额');
    }
    const tier = Number(pay_amount);
    if (!dutyPayTiers().includes(tier)) throw new Error('值日档位金额无效，请重新选择');
    resolvedPayAmount = tier;
  }

  // 折算类型（早自习/竞赛/培优/监考等）+ 值日 为年级级：忽略传入的班级，统一挂该年级虚班，保证审核通过能生成上课记录。
  let resolvedClassId = class_id ? Number(class_id) : null;
  if (isCoefficientType(pt) || pt === DUTY_TYPE) {
    resolvedClassId = virtualClassIdForGrade(grade);
    if (!resolvedClassId) throw new Error(`年级「${grade}」暂无虚拟班，请先在班级管理里生成年级虚班`);
  }

  const dup = findDuplicate({
    teacher_id, period_type: pt, date: date || null,
    day_of_week: day_of_week != null ? Number(day_of_week) : null,
    period_no: period_no != null ? Number(period_no) : null,
    grade, class_id: resolvedClassId,
  });
  if (dup) {
    const where = date ? `日期 ${date}` : `周${day_of_week} 第${period_no}节`;
    throw new Error(`已存在重复申报（${dup.status === 'approved' ? '已通过' : '待审核'}）：${pt} ${grade}${resolvedClassId ? ' ' : ''}${where}`);
  }
  // 同天晚间课务冲突：同一教师同一天，答疑/晚自习只计一次（不论年级/班级），与导出去重口径一致
  const cross = findSameDayEveningConflict({ teacher_id, period_type: pt, date: date || null });
  if (cross) {
    throw new Error(`与 ${date} 已有的${cross.period_type}重复计酬（${cross.status === 'approved' ? '已通过' : '待审核'}）：同一老师同一天只能申报一次答疑/晚自习`);
  }

  const info = db
    .prepare(`INSERT INTO qna_lessons
      (grade, subject, teacher_id, class_id, day_of_week, period_no, content, date, period_count, period_type, status, filled_by, pay_amount)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(grade, subject, teacher_id, resolvedClassId,
      day_of_week != null ? Number(day_of_week) : null, period_no != null ? Number(period_no) : null,
      content ?? null, date ?? null, Math.max(1, Number(period_count) || 1), pt, 'pending', filledBy, resolvedPayAmount);
  return Number(info.lastInsertRowid);
}

// 答疑课：填报/列表/审核（审核通过后进入课表展示）
// 注：已泛化为「课时申报」——按次计酬类型（晚自习/答疑/晚练/自定义，来自 period_type_pays 字典）+ 折算型「早自习」

// 当前登录教师的自主申报聚合数据：身份、学科、可选答疑年级（含年级虚班 id）、
// 可选晚自习班级（代课年级的行政班）、我的申报记录。
router.get('/self', authRequired, (req, res) => {
  const tid = req.user.teacher_id ?? null;

  // 教师身份与学科
  let teacher = null;
  if (tid) teacher = db.prepare('SELECT id, name, subject FROM teachers WHERE id = ?').get(tid);

  // 老师教的年级（从课表推导；teacher_classes 表通常为空，不能依赖）
  const taughtGrades = new Set();
  if (tid) {
    const rows = db.prepare(`
      SELECT DISTINCT c.grade FROM schedules s
      JOIN classes c ON c.id = s.class_id
      WHERE s.teacher_id = ? AND c.grade IS NOT NULL AND c.grade != ''`).all(tid);
    for (const r of rows) taughtGrades.add(r.grade);
  }
  // 全部年级（回退用）
  const allGrades = db.prepare("SELECT DISTINCT grade FROM classes WHERE grade IS NOT NULL AND grade != '' ORDER BY grade").all().map((r) => r.grade);

  // 答疑可选年级：老师教的年级优先，否则全校年级
  const qnaGradeNames = taughtGrades.size ? [...taughtGrades].sort() : allGrades;
  // 年级虚班 id 映射
  const virtualClasses = db.prepare("SELECT id, name, grade FROM classes WHERE is_virtual = 1").all();
  const virtualByGrade = Object.fromEntries(virtualClasses.map((v) => [v.grade, v.id]));
  const qna_grades = qnaGradeNames.map((g) => ({ grade: g, virtual_class_id: virtualByGrade[g] ?? null }));

  // 晚自习可选班级：代课年级的行政班；推导不出年级则回退全校行政班
  let evening_classes;
  if (taughtGrades.size) {
    const placeholders = [...taughtGrades].map(() => '?').join(',');
    evening_classes = db.prepare(
      `SELECT id, name, grade FROM classes WHERE type = '行政班' AND grade IN (${placeholders}) ORDER BY grade, name`
    ).all(...[...taughtGrades]);
  } else {
    evening_classes = db.prepare("SELECT id, name, grade FROM classes WHERE type = '行政班' ORDER BY grade, name").all();
  }

  // 我的申报记录
  let my_records = [];
  if (tid) {
    my_records = db.prepare(`
      SELECT q.*, t.name AS teacher_name, c.name AS class_name
      FROM qna_lessons q
      LEFT JOIN teachers t ON t.id = q.teacher_id
      LEFT JOIN classes c ON c.id = q.class_id
      WHERE q.teacher_id = ?
      ORDER BY q.id DESC`).all(tid);
  }

  // 可选学科（私人定制课等需要选学科）：全部学科去重
  const subjects = db.prepare("SELECT DISTINCT subject FROM teachers WHERE subject IS NOT NULL AND subject != '' ORDER BY subject").all().map((r) => r.subject);

  return res.json({ ok: true, data: { teacher, taught_grades: [...taughtGrades], qna_grades, evening_classes, my_records, subjects } });
});

router.get('/', authRequired, (req, res) => {
  const { status, period_type, grade, date } = req.query;
  let sql = `
    SELECT q.*, t.name AS teacher_name, c.name AS class_name,
           fu.name AS filled_by_name, ru.name AS reviewed_by_name,
           gru.name AS grade_reviewed_by_name
    FROM qna_lessons q
    LEFT JOIN teachers t ON t.id = q.teacher_id
    LEFT JOIN classes c ON c.id = q.class_id
    LEFT JOIN users fu ON fu.id = q.filled_by
    LEFT JOIN users ru ON ru.id = q.reviewed_by
    LEFT JOIN users gru ON gru.id = q.grade_reviewed_by
    WHERE 1=1`;
  const params = [];
  if (status) { sql += ' AND q.status = ?'; params.push(status); }
  if (period_type) { sql += ' AND q.period_type = ?'; params.push(period_type); }
  if (grade) { sql += ' AND q.grade = ?'; params.push(grade); }
  if (date) { sql += ' AND q.date = ?'; params.push(date); }
  // 年级组长只看本年级
  if (req.user.role === '年级组长') {
    const managed = db.prepare('SELECT managed_grade FROM users WHERE id = ?').get(req.user.id)?.managed_grade || null;
    if (managed) { sql += ' AND q.grade = ?'; params.push(managed); }
  }
  sql += ' ORDER BY q.id DESC';
  return res.json({ ok: true, data: db.prepare(sql).all(...params) });
});

// 答疑课填报（任意登录教师可填）。临时答疑必填 date（发生日期），period_count 为节数（默认 1）
// 自主申报：teacher_id 优先取当前登录账号绑定的教师档案；无绑定时才用请求里的 teacher_id。
router.post('/', authRequired, (req, res) => {
  const { grade, subject, teacher_id, class_id, day_of_week, period_no, content, date, period_count, period_type, pay_amount } = req.body || {};
  // 自主申报身份：登录账号绑定的教师优先
  const resolvedTeacherId = req.user.teacher_id ?? (teacher_id ? Number(teacher_id) : null);
  // 自主申报学科：绑定教师有学科时用教师学科
  const resolvedSubject = req.user.teacher_id ? (db.prepare('SELECT subject FROM teachers WHERE id = ?').get(req.user.teacher_id)?.subject || subject) : subject;

  try {
    const id = insertQnaPending({
      grade, subject: resolvedSubject, teacher_id: resolvedTeacherId,
      class_id, day_of_week, period_no, content, date, period_count, period_type, pay_amount,
    }, req.user.id);
    logAudit(req.user.id, 'fill_qna_lesson', `qna_lessons:${id}`, `填报${validPeriodType(period_type)} ${grade}${resolvedSubject}`);
    return res.json({ ok: true, data: { id } });
  } catch (e) {
    return res.status(409).json({ ok: false, error: e.message });
  }
});

// 下载答疑申报导入模板
router.get('/template', authRequired, (req, res) => {
  const headers = ['年级', '学科', '类型', '教师', '班级', '发生日期', '节数', '星期', '节次', '内容'];
  const samples = [
    ['高一', '数学', '答疑', '刘丽娟', '1201班', '2026-09-28', '2', '', '', '函数专题答疑'],
    ['高一', '物理', '晚练', '姜涛', '1201班', '2026-09-28', '1', '', '', '晚练'],
    ['高二', '英语', '晚自习', '陈志红', '1202班', '', '', '1', '8', '固定晚自习'],
    ['高一', '语文', '早自习', '刘丽娟', '', '2026-09-29', '1', '', '', '早自习'],
  ];
  const notes = [
    ['课时申报导入模板 —— 填写说明'],
    [''],
    ['一、表头（第1行固定，按顺序）：年级 | 学科 | 类型 | 教师 | 班级 | 发生日期 | 节数 | 星期 | 节次 | 内容'],
    [''],
    ['二、各列填写规则：'],
    ['1. 年级：如 高一、高二、高三。'],
    ['2. 学科：课程名称，如 数学、物理。'],
    ['3. 类型：答疑 / 晚自习 / 晚练 / 早自习 / 自定义类型（自定义需与统计中心里维护的类型名完全一致，否则按「答疑」计；早自习为折算型·不计钱，班级可留空）。'],
    ['4. 教师：教师姓名，需与「教师信息」里的姓名完全一致。'],
    ['5. 班级：班级名称，需与「班级信息」里的名称完全一致（行政班/分层/走班均可）。'],
    ['6. 发生日期：临时/不定期填报必填，格式 YYYY-MM-DD。'],
    ['7. 节数：本次实际节数，默认 1。'],
    ['8. 星期 / 节次：固定排班填报填（星期 1-7，节次数字）；临时填报这两列留空。'],
    ['9. 内容：申报内容，可留空。'],
    [''],
    ['三、要点：'],
    ['- 临时填报（填发生日期）审核通过后，按次计酬类型按「类型单价 × 节数」计酬；早自习按「课时数 × 早自习系数」折算、不计钱。'],
    ['- 固定排班（填星期+节次，不填日期）审核通过后进入课表，按班展开计酬。'],
    ['- 导入后统一为「待审核」状态，由年级组长一审、教务主任终审。'],
    ['- 示例行仅供参考，导入前请删除示例行、只保留真实数据。'],
  ];
  downloadTemplate(res, headers, samples, '课时申报导入模板.xlsx', [{ name: '填写说明', rows: notes }]);
});

// 解析 + 校验单行课务申报（不写库），返回 { ok, record } 或 { ok:false, reason, duplicate }
function buildQnaRecord(row, ctx) {
  const { teacherByName, classByName } = ctx;
  const grade = String(keyOf(row, '年级', 'grade') ?? '').trim();
  const subject = String(keyOf(row, '学科', '科目', 'subject') ?? '').trim();
  const periodType = validPeriodType(keyOf(row, '类型', 'period_type', '课型'));
  const teacherName = String(keyOf(row, '教师', '老师', 'teacher') ?? '').trim();
  const className = String(keyOf(row, '班级', 'class') ?? '').trim();
  const dateRaw = String(keyOf(row, '发生日期', '日期', 'date') ?? '').trim();
  const periodCount = Number(keyOf(row, '节数', 'period_count') ?? '');
  const dayOfWeek = Number(keyOf(row, '星期', '周几', 'day_of_week') ?? '');
  const periodNo = Number(keyOf(row, '节次', 'period_no') ?? '');
  const content = String(keyOf(row, '内容', 'content', '答疑内容') ?? '').trim();

  if (!grade || !subject) return { ok: false, reason: '缺少年级或学科' };
  const teacherId = teacherName ? teacherByName[teacherName] : null;
  if (teacherName && !teacherId) return { ok: false, reason: `教师「${teacherName}」不存在` };
  let classId = className ? classByName[className] : null;
  if (className && !classId) return { ok: false, reason: `班级「${className}」不存在` };
  // 折算类型为年级级，未指定班级时回填该年级虚班
  if (isCoefficientType(periodType) && !classId) {
    classId = virtualClassIdForGrade(grade);
    if (!classId) return { ok: false, reason: `年级「${grade}」暂无虚拟班` };
  }
  // 临时填报必须有发生日期；固定排班必须有星期
  const date = /^\d{4}-\d{2}-\d{2}$/.test(dateRaw) ? dateRaw : null;
  const dow = Number.isFinite(dayOfWeek) && dayOfWeek >= 1 && dayOfWeek <= 7 ? dayOfWeek : null;
  if (!date && !dow) return { ok: false, reason: '「发生日期」或「星期」至少填一项' };

  // 防重复
  const dup = findDuplicate({
    teacher_id: teacherId, period_type: periodType, date,
    day_of_week: dow, period_no: Number.isFinite(periodNo) ? periodNo : null,
    grade, class_id: classId,
  });
  if (dup) {
    const where = date ? `日期 ${date}` : `周${dow} 第${periodNo}节`;
    return { ok: false, reason: `与现有申报重复（${dup.status === 'approved' ? '已通过' : '待审核'}）：${periodType} ${grade} ${where}`, duplicate: true };
  }
  // 同天晚间课务冲突：同一教师同一天，答疑/晚自习只计一次（不论年级）
  const cross = findSameDayEveningConflict({ teacher_id: teacherId, period_type: periodType, date });
  if (cross) {
    return { ok: false, reason: `与 ${date} 已有的${cross.period_type}重复计酬（${cross.status === 'approved' ? '已通过' : '待审核'}）：同一老师同一天只能申报一次答疑/晚自习`, duplicate: true };
  }

  return {
    ok: true,
    record: {
      grade, subject, teacher_id: teacherId, class_id: classId,
      day_of_week: dow, period_no: Number.isFinite(periodNo) ? periodNo : null,
      content: content || null, date, period_count: Number.isFinite(periodCount) && periodCount > 0 ? periodCount : 1,
      period_type: periodType,
    },
  };
}

function persistQna(record, userId) {
  db.prepare(`
    INSERT INTO qna_lessons
      (grade, subject, teacher_id, class_id, day_of_week, period_no, content, date, period_count, period_type, status, filled_by)
    VALUES (?,?,?,?,?,?,?,?,?,?, 'pending', ?)`)
    .run(record.grade, record.subject, record.teacher_id, record.class_id,
      record.day_of_week, record.period_no, record.content, record.date,
      record.period_count, record.period_type, userId);
}

// 预览：解析 + 校验，逐行返回状态，暂存草稿
router.post('/import/preview', authRequired, upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ ok: false, error: '请上传申报文件' });
  let rows;
  try {
    rows = parseSheet(req.file.buffer, req.file.originalname);
  } catch {
    return res.status(400).json({ ok: false, error: '无法解析文件，请使用模板的 .xlsx / .csv 格式' });
  }
  if (!rows.length) return res.status(400).json({ ok: false, error: '文件中没有数据' });

  const teachers = db.prepare('SELECT id, name FROM teachers').all();
  const classes = db.prepare('SELECT id, name FROM classes').all();
  const ctx = {
    teacherByName: Object.fromEntries(teachers.map((t) => [t.name, t.id])),
    classByName: Object.fromEntries(classes.map((c) => [c.name, c.id])),
  };
  const columns = ['年级', '学科', '类型', '教师', '班级', '发生日期', '节数', '星期', '节次', '内容'];
  const draftRows = [];
  const summary = { total: rows.length, ok: 0, duplicate: 0, error: 0 };

  // 批内晚间课务去重：同一文件内同老师同天多条答疑/晚自习，只第一条通过，其余标 duplicate
  const batchEvening = new Set(); // `${teacher_id}|${date}`
  for (let i = 0; i < rows.length; i++) {
    const r = buildQnaRecord(rows[i], ctx);
    const cells = columns.map((c) => String(keyOf(rows[i], c) ?? ''));
    if (r.ok && r.record.period_type && (r.record.period_type === '答疑' || r.record.period_type === '晚自习') && r.record.date && r.record.teacher_id) {
      const k = `${r.record.teacher_id}|${r.record.date}`;
      if (batchEvening.has(k)) {
        summary.duplicate++;
        draftRows.push({ row_id: i, line: i + 2, cells, status: 'duplicate', reason: `与同一文件内已有的答疑/晚自习重复：同一老师同一天只能申报一次答疑/晚自习`, record: null });
        continue;
      }
      batchEvening.add(k);
    }
    if (r.ok) {
      summary.ok++;
      draftRows.push({ row_id: i, line: i + 2, cells, status: 'ok', reason: null, record: r.record });
    } else if (r.duplicate) {
      summary.duplicate++;
      draftRows.push({ row_id: i, line: i + 2, cells, status: 'duplicate', reason: r.reason, record: null });
    } else {
      summary.error++;
      draftRows.push({ row_id: i, line: i + 2, cells, status: 'error', reason: r.reason, record: null });
    }
  }

  const token = createDraft('qna', req.user.id, { rows: draftRows });
  return res.json({ ok: true, data: { token, rows: draftRows.map(({ record, ...r }) => r), summary } });
});

// 确认入库
router.post('/import/confirm', authRequired, (req, res) => {
  const { token, row_ids } = req.body || {};
  const draft = getDraft(token, req.user.id, 'qna');
  if (!draft) return res.status(400).json({ ok: false, error: '预览已失效，请重新上传' });

  const selected = new Set(Array.isArray(row_ids) ? row_ids.map(Number) : []);
  let inserted = 0;
  const errors = [];

  for (const r of draft.payload.rows) {
    if (r.status !== 'ok' || !selected.has(r.row_id)) continue;
    persistQna(r.record, req.user.id);
    inserted++;
  }

  deleteDraft(token);
  logAudit(req.user.id, 'import_qna_lessons', 'qna_lessons', `导入课务申报 ${inserted} 条`);
  return res.json({ ok: true, data: { inserted, errors } });
});

// 旧接口（已弃用）
router.post('/import', authRequired, upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ ok: false, error: '请上传申报文件' });
  let rows;
  try {
    rows = parseSheet(req.file.buffer, req.file.originalname);
  } catch {
    return res.status(400).json({ ok: false, error: '无法解析文件，请使用模板的 .xlsx / .csv 格式' });
  }
  if (!rows.length) return res.status(400).json({ ok: false, error: '文件中没有数据' });

  const teachers = db.prepare('SELECT id, name FROM teachers').all();
  const classes = db.prepare('SELECT id, name FROM classes').all();
  const ctx = {
    teacherByName: Object.fromEntries(teachers.map((t) => [t.name, t.id])),
    classByName: Object.fromEntries(classes.map((c) => [c.name, c.id])),
  };

  let inserted = 0;
  const errors = [];
  for (let i = 0; i < rows.length; i++) {
    const r = buildQnaRecord(rows[i], ctx);
    if (!r.ok) { errors.push(`第 ${i + 2} 行 ${r.reason}`); continue; }
    persistQna(r.record, req.user.id);
    inserted++;
  }

  logAudit(req.user.id, 'import_qna_lessons', 'qna_lessons', `导入课务申报 ${inserted} 条`);
  return res.json({ ok: true, data: { inserted, errors } });
});

// 批量申报上下文：返回批量申报表格所需的下拉数据，按角色分级。
// 教务员/教务主任/admin 可选全部年级；年级组长锁定其负责年级（managed_grade），
// 班级列表也限定为该年级（含年级虚班）。
router.get('/batch-context', authRequired, (req, res) => {
  const enabled = batchApplyTypes(); // 已勾选的批量申报类型
  const typePays = db.prepare('SELECT id, name, pay FROM period_type_pays ORDER BY id').all().filter((t) => enabled.has(t.name));
  const typeCoefs = db.prepare('SELECT id, name, coefficient FROM period_type_coefficients ORDER BY id').all().filter((t) => enabled.has(t.name));
  // 教师 + 任教年级（从课表推导，任课关系在 schedules 里，不依赖 teacher_classes）
  const teachers = db.prepare('SELECT id, name, subject FROM teachers ORDER BY name').all();
  const gradeByTeacher = {};
  db.prepare(`
    SELECT DISTINCT s.teacher_id, c.grade FROM schedules s
    JOIN classes c ON c.id = s.class_id
    WHERE s.teacher_id IS NOT NULL AND c.grade IS NOT NULL AND c.grade != ''`).all()
    .forEach((r) => { (gradeByTeacher[r.teacher_id] ||= []).push(r.grade); });
  for (const t of teachers) t.grades = gradeByTeacher[t.id] || [];
  const allGrades = db.prepare("SELECT DISTINCT grade FROM classes WHERE grade IS NOT NULL AND grade != '' ORDER BY grade").all().map((r) => r.grade);

  if (ADMIN_ROLES.includes(req.user.role)) {
    const classes = db.prepare('SELECT id, name, grade, type, is_virtual FROM classes ORDER BY grade, name').all();
    return res.json({ ok: true, data: { role: req.user.role, grades: allGrades, teachers, classes, typePays, typeCoefs } });
  }

  // 年级组长：限定负责年级
  const managed_grade = db.prepare('SELECT managed_grade FROM users WHERE id = ?').get(req.user.id)?.managed_grade || null;
  const grades = managed_grade ? [managed_grade] : allGrades;
  const classes = managed_grade
    ? db.prepare('SELECT id, name, grade, type, is_virtual FROM classes WHERE grade = ? ORDER BY name').all(managed_grade)
    : db.prepare('SELECT id, name, grade, type, is_virtual FROM classes ORDER BY grade, name').all();
  return res.json({ ok: true, data: { role: req.user.role, managed_grade, grades, teachers, classes, typePays, typeCoefs } });
});

// 批量申报（教务员/教务主任/admin/年级组长）：一次提交多条课时申报，统一待审核。
// body: { items: [{ grade, subject, teacher_id, class_id, date, period_count, period_type, content }] }
router.post('/batch', authRequired, roleRequired(...BATCH_ROLES), (req, res) => {
  const { items } = req.body || {};
  if (!Array.isArray(items) || !items.length) return res.status(400).json({ ok: false, error: '请至少填写一条申报' });

  // 年级组长：强制本负责年级
  let gradeRange = null;
  if (req.user.role === '年级组长') {
    gradeRange = db.prepare('SELECT managed_grade FROM users WHERE id = ?').get(req.user.id)?.managed_grade || null;
  }

  let inserted = 0;
  const errors = [];
  items.forEach((it, idx) => {
    const line = idx + 1;
    try {
      const id = insertQnaPending({
        grade: it.grade, subject: it.subject,
        teacher_id: it.teacher_id ? Number(it.teacher_id) : null,
        class_id: it.class_id ? Number(it.class_id) : null,
        day_of_week: it.day_of_week != null ? Number(it.day_of_week) : null,
        period_no: it.period_no != null ? Number(it.period_no) : null,
        content: it.content, date: it.date || null,
        period_count: it.period_count, period_type: it.period_type, pay_amount: it.pay_amount,
      }, req.user.id, gradeRange);
      inserted++;
      logAudit(req.user.id, 'batch_apply_qna', `qna_lessons:${id}`, `批量申报第 ${line} 行`);
    } catch (e) {
      errors.push(`第 ${line} 行：${e.message}`);
    }
  });

  logAudit(req.user.id, 'batch_apply_qna', 'qna_lessons', `批量申报 ${inserted} 条${errors.length ? `，失败 ${errors.length} 条` : ''}`);
  return res.json({ ok: true, data: { inserted, errors } });
});

// ===== 值日老师批量申报（教师角色，替本年级老师记录当天课务） =====
// 值日老师是考勤执行角色：在被安排值日的当天，替本年级老师批量申报早读/晚自习/晚练/晚晚练。
// 与 POST /batch 的区别：仅教师角色可用；年级锁定值日排班年级；日期锁定值日当天；类型可配置。
// 权限：仅「行政值日」老师可做早自习/晚自习等检查申报；「年级值日」老师没有此入口。

// 解析某次值日排班对应的年级：值日类型为「高一/高二/高三」→ 该年级；行政 → 回退老师任教年级
function dutyGradeOf(a, teacherId) {
  const t = String(a?.duty_type ?? '').trim();
  if (['高一', '高二', '高三'].includes(t)) return t;
  // 行政值日：无固定年级，回退老师任教年级（仅作默认，行政值日可切全校）
  const row = db.prepare(`
    SELECT DISTINCT c.grade FROM schedules s
    JOIN classes c ON c.id = s.class_id
    WHERE s.teacher_id = ? AND c.grade IS NOT NULL AND c.grade != ''
    ORDER BY c.grade LIMIT 1`).get(teacherId);
  return row?.grade || null;
}

// 值日类型是否「行政值日」（有检查权限）
function isAdminDutyType(t) {
  return String(t ?? '').trim() === '行政';
}

// 全校年级枚举（行政班 grade），供行政值日老师切换检查年级
function allGrades() {
  return db.prepare("SELECT DISTINCT grade FROM classes WHERE type = '行政班' AND grade IS NOT NULL AND grade != '' ORDER BY grade")
    .all().map((r) => r.grade);
}

// 值日老师批量申报上下文：本次值日的年级、日期、本年级教师、行政班、可选类型。
// 行政值日老师可传 ?grade= 切换到全校任意年级；年级值日老师无权调用（403）。
router.get('/duty-batch-context', authRequired, roleRequired('教师'), (req, res) => {
  const teacherId = req.user.teacher_id ?? null;
  if (!teacherId) return res.status(400).json({ ok: false, error: '账号未绑定教师档案，无法值日申报' });
  const dutyId = Number(req.query.duty_id);
  const a = db.prepare('SELECT * FROM duty_assignments WHERE id = ?').get(dutyId);
  if (!a || a.teacher_id !== teacherId) return res.status(404).json({ ok: false, error: '值日排班不存在' });
  if (!isAdminDutyType(a.duty_type)) return res.status(403).json({ ok: false, error: '年级值日无早自习/晚自习检查权限' });

  // 行政值日可切换年级：?grade= 优先；否则回退排班年级/任教年级
  const reqGrade = typeof req.query.grade === 'string' ? req.query.grade : '';
  const grade = allGrades().includes(reqGrade) ? reqGrade : dutyGradeOf(a, teacherId);
  if (!grade) return res.status(400).json({ ok: false, error: '无法确定值日年级，请先在值日排班里填写年级' });

  // 本年级教师：任教该年级（从课表推导）+ 值日老师本人
  const ids = new Set(db.prepare(`
    SELECT DISTINCT s.teacher_id FROM schedules s
    JOIN classes c ON c.id = s.class_id
    WHERE c.grade = ? AND s.teacher_id IS NOT NULL`).all(grade).map((r) => r.teacher_id));
  ids.add(teacherId);
  const teachers = [...ids].length
    ? db.prepare(`SELECT id, name, subject FROM teachers WHERE id IN (${[...ids].map(() => '?').join(',')}) ORDER BY name`).all(...[...ids])
    : [];
  const classes = db.prepare("SELECT id, name, grade FROM classes WHERE type = '行政班' AND grade = ? ORDER BY name").all(grade);
  const types = dutyApplyTypes().map((name) => ({ name, kind: isCoefficientType(name) ? 'coef' : 'pay' }));
  return res.json({ ok: true, data: { duty_date: a.duty_date, grade, grades: allGrades(), teachers, classes, types } });
});

// 值日老师批量申报提交：items 每条为一个老师的一条课务记录
router.post('/duty-batch', authRequired, roleRequired('教师'), (req, res) => {
  const teacherId = req.user.teacher_id ?? null;
  if (!teacherId) return res.status(400).json({ ok: false, error: '账号未绑定教师档案，无法值日申报' });
  const { duty_id, period_type, grade: reqGrade, items } = req.body || {};
  if (!dutyApplyTypes().includes(period_type)) return res.status(400).json({ ok: false, error: '值日申报类型无效或未启用' });
  if (!Array.isArray(items) || !items.length) return res.status(400).json({ ok: false, error: '请至少选择一位老师' });

  const a = db.prepare('SELECT * FROM duty_assignments WHERE id = ?').get(Number(duty_id));
  if (!a || a.teacher_id !== teacherId) return res.status(404).json({ ok: false, error: '值日排班不存在' });
  if (!isAdminDutyType(a.duty_type)) return res.status(403).json({ ok: false, error: '年级值日无早自习/晚自习检查权限' });
  const grade = allGrades().includes(reqGrade) ? reqGrade : dutyGradeOf(a, teacherId);
  if (!grade) return res.status(400).json({ ok: false, error: '无法确定值日年级，请先在值日排班里填写年级' });

  // 值日老师只能在值日当天替本年级老师申报（考勤是当天事实，不允许提前补录未来日期）
  const today = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const todayStr = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;
  if (a.duty_date > todayStr) return res.status(400).json({ ok: false, error: `值日日期 ${a.duty_date} 尚未到来，只能当天申报课务` });

  let inserted = 0;
  const errors = [];
  items.forEach((it, idx) => {
    const line = idx + 1;
    try {
      const tid = it.teacher_id ? Number(it.teacher_id) : null;
      const t = tid ? db.prepare('SELECT id, subject FROM teachers WHERE id = ?').get(tid) : null;
      if (!t) throw new Error('老师不存在');
      // 限本年级：非本人时，老师任教年级须包含值日年级
      if (tid !== teacherId) {
        const teaches = db.prepare(`
          SELECT 1 FROM schedules s JOIN classes c ON c.id = s.class_id
          WHERE s.teacher_id = ? AND c.grade = ? LIMIT 1`).get(tid, grade);
        if (!teaches) throw new Error('仅可申报本年级老师');
      }
      // 晚自习为班级级：班级必填且在本年级内
      let classId = null;
      if (period_type === '晚自习') {
        if (!it.class_id) throw new Error('晚自习需选择班级');
        const c = db.prepare("SELECT id FROM classes WHERE id = ? AND type = '行政班' AND grade = ?").get(Number(it.class_id), grade);
        if (!c) throw new Error('班级无效或不在本年级');
        classId = c.id;
      }
      const id = insertQnaPending({
        grade, subject: t.subject || '', teacher_id: tid, class_id: classId,
        date: a.duty_date, period_count: it.period_count, period_type, content: it.content || null,
      }, req.user.id, null);
      inserted++;
      logAudit(req.user.id, 'duty_batch_apply_qna', `qna_lessons:${id}`, `值日申报第 ${line} 行`);
    } catch (e) {
      errors.push(`第 ${line} 行：${e.message}`);
    }
  });

  logAudit(req.user.id, 'duty_batch_apply_qna', 'qna_lessons', `值日申报 ${inserted} 条${errors.length ? `，失败 ${errors.length} 条` : ''}`);
  return res.json({ ok: true, data: { inserted, errors } });
});

// 审核通过后计酬：有日期 → 生成按日上课记录（source=qna）；无日期 → 视为固定排班，走课表展开。
// 返回生成的计酬记录条数（固定排班返回 0，因为要等课表展开）。
function applyQnaPayroll(q) {
  if (!q.teacher_id) return 0;
  // 年级级类型（答疑/早自习/晚练/晚晚练等未挂班级的按次计酬）回填年级虚班，保证生成计酬
  let classId = q.class_id;
  if (!classId && q.grade) {
    classId = virtualClassIdForGrade(q.grade);
    if (!classId) return 0; // 年级无虚班，无法计酬
  }
  if (q.date) {
    // 值日：固定金额计酬，生成 1 条记录带 manual_pay（computePay 命中手工金额分支，折算 0、课酬=档位金额）
    if (q.period_type === DUTY_TYPE) {
      const amount = Number(q.pay_amount);
      if (!Number.isFinite(amount) || amount <= 0) return 0;
      db.prepare(`
        INSERT INTO lesson_instances (class_id, teacher_id, subject, date, period_no, period_type, term, source, source_id, note, unit_count, manual_pay)
        VALUES (?,?,?,?,0,?, '常规', 'qna', ?, ?, 1, ?)`)
        .run(classId, q.teacher_id, q.subject, q.date, q.period_type, q.id, q.content ?? null, amount);
      return 1;
    }
    // 临时/不定期：按填报的日期与节数生成上课记录，类型用记录里的 period_type。
    // period_no 记 0（无节次）——按次计酬只看条数，不占具体节次，避免与正课第 1 节等冲突。
    const count = Math.max(1, Number(q.period_count) || 1);
    const insert = db.prepare(`
      INSERT INTO lesson_instances (class_id, teacher_id, subject, date, period_no, period_type, term, source, source_id, note)
      VALUES (?,?,?,?,0,?, '常规', 'qna', ?, ?)`);
    for (let i = 0; i < count; i++) {
      insert.run(classId, q.teacher_id, q.subject, q.date, q.period_type, q.id, q.content ?? null);
    }
    return count;
  }
  // 固定排班：仍进入课表，之后由课表展开到 lesson_instances
  // 防重复：若同班同师同科目同星期同类型已有课表，则不重复插入（历史重复数据的审核兜底）
  const dupSch = db.prepare(`
    SELECT id FROM schedules
    WHERE class_id = ? AND teacher_id = ? AND subject = ? AND day_of_week = ? AND period_type = ?
    LIMIT 1`).get(classId, q.teacher_id, q.subject, q.day_of_week ?? 0, q.period_type);
  if (dupSch) return 0;
  db.prepare(`
    INSERT INTO schedules (class_id, teacher_id, subject, day_of_week, period_no, period_type)
    VALUES (?,?,?,?,?,?)`)
    .run(classId, q.teacher_id, q.subject, q.day_of_week ?? 0, q.period_no ?? 1, q.period_type);
  return 0;
}

// 审核课时申报（两级审批）：
//  - 年级组长：一审，pending → grade_approved（待课程中心终审）/ rejected，只审本年级。
//  - 课程中心（admin/教务主任）：终审，pending 或 grade_approved → approved（计酬）/ rejected。
router.patch('/:id/review', authRequired, roleRequired(...REVIEW_ROLES), (req, res) => {
  const id = Number(req.params.id);
  const q = db.prepare('SELECT * FROM qna_lessons WHERE id = ?').get(id);
  if (!q) return res.status(404).json({ ok: false, error: '课时申报记录不存在' });
  const { approved } = req.body || {};
  const isGradeLeader = req.user.role === '年级组长';

  if (isGradeLeader) {
    // 年级组长一审：只能审本年级的待一审申报
    const managed = db.prepare('SELECT managed_grade FROM users WHERE id = ?').get(req.user.id)?.managed_grade || null;
    if (managed && q.grade && q.grade !== managed) {
      return res.status(403).json({ ok: false, error: '只能审核本年级的申报' });
    }
    if (q.status !== 'pending') return res.status(400).json({ ok: false, error: '该申报已审核，请刷新后查看' });

    if (approved) {
      db.prepare("UPDATE qna_lessons SET status = 'grade_approved', grade_reviewed_by = ?, grade_reviewed_at = datetime('now','localtime') WHERE id = ?")
        .run(req.user.id, id);
    } else {
      db.prepare("UPDATE qna_lessons SET status = 'rejected', reviewed_by = ?, reviewed_at = datetime('now','localtime') WHERE id = ?")
        .run(req.user.id, id);
    }
    const status = approved ? 'grade_approved' : 'rejected';
    logAudit(req.user.id, 'grade_review_qna', `qna_lessons:${id}`, `年级组长一审 ${status}`);
    return res.json({ ok: true, data: { id, status } });
  }

  // 课程中心终审：待一审（兜底，管理员全权）或已过年级组长一审
  if (q.status !== 'pending' && q.status !== 'grade_approved') {
    return res.status(400).json({ ok: false, error: '该申报已终审，请刷新后查看' });
  }
  const status = approved ? 'approved' : 'rejected';
  db.prepare("UPDATE qna_lessons SET status = ?, reviewed_by = ?, reviewed_at = datetime('now','localtime') WHERE id = ?")
    .run(status, req.user.id, id);

  let created = 0;
  if (approved) {
    created = applyQnaPayroll(q);
  }
  logAudit(req.user.id, 'review_qna_lesson', `qna_lessons:${id}`, `课程中心终审 ${status}${created ? `，生成上课记录 ${created} 条` : ''}`);
  return res.json({ ok: true, data: { id, status, created_instances: created } });
});

// 权限判断：能否编辑某条答疑记录。
// 规则：管理员（教务主任/教务员/admin）全权；填报人只能编辑自己「待一审」的记录。
function canEditQna(req, q) {
  if (ADMIN_ROLES.includes(req.user.role)) return true;
  return q.filled_by === req.user.id && q.status === 'pending';
}

// 权限判断：能否删除/撤回某条答疑记录。
// 规则：管理员全权；填报人可删除/撤回自己「未终审」的记录（待一审 或 已过年级组长一审待课程中心终审）。
function canDeleteQna(req, q) {
  if (ADMIN_ROLES.includes(req.user.role)) return true;
  return q.filled_by === req.user.id && (q.status === 'pending' || q.status === 'grade_approved');
}

// 编辑答疑课（待审核可改；管理员可改任意状态）
router.patch('/:id', authRequired, (req, res) => {
  const id = Number(req.params.id);
  const q = db.prepare('SELECT * FROM qna_lessons WHERE id = ?').get(id);
  if (!q) return res.status(404).json({ ok: false, error: '答疑课记录不存在' });
  if (!canEditQna(req, q)) return res.status(403).json({ ok: false, error: '无权限修改该记录' });

  const { grade, subject, teacher_id, class_id, day_of_week, period_no, content, date, period_count, period_type } = req.body || {};

  // 计算编辑后的最终字段值，用于防重复判定（排除自身）
  const newTeacherId = teacher_id !== undefined ? (teacher_id ? Number(teacher_id) : null) : q.teacher_id;
  const newType = period_type !== undefined ? validPeriodType(period_type) : q.period_type;
  const newGrade = grade ?? q.grade;
  let newClassId = class_id !== undefined ? (class_id ? Number(class_id) : null) : q.class_id;
  // 折算类型为年级级，未指定班级时回填该年级虚班
  if (isCoefficientType(newType) && !newClassId) {
    newClassId = virtualClassIdForGrade(newGrade);
    if (!newClassId) return res.status(400).json({ ok: false, error: `年级「${newGrade}」暂无虚拟班，请先在班级管理里生成年级虚班` });
  }
  const newDow = day_of_week !== undefined ? (day_of_week != null && day_of_week !== '' ? Number(day_of_week) : null) : q.day_of_week;
  const newPeriodNo = period_no !== undefined ? (period_no != null && period_no !== '' ? Number(period_no) : null) : q.period_no;
  const newDate = date !== undefined ? (date || null) : q.date;

  const dup = findDuplicate({
    teacher_id: newTeacherId, period_type: newType, date: newDate,
    day_of_week: newDow, period_no: newPeriodNo,
    grade: newGrade, class_id: newClassId, excludeId: id,
  });
  if (dup) {
    const where = newDate ? `日期 ${newDate}` : `周${newDow} 第${newPeriodNo}节`;
    return res.status(409).json({ ok: false, error: `修改后会与现有申报重复（${dup.status === 'approved' ? '已通过' : '待审核'}）：${newType} ${newGrade} ${where}` });
  }
  // 同天晚间课务冲突：同一教师同一天，答疑/晚自习只计一次（不论年级）
  const cross = findSameDayEveningConflict({ teacher_id: newTeacherId, period_type: newType, date: newDate, excludeId: id });
  if (cross) {
    return res.status(409).json({ ok: false, error: `修改后会与 ${newDate} 已有的${cross.period_type}重复计酬（${cross.status === 'approved' ? '已通过' : '待审核'}）：同一老师同一天只能申报一次答疑/晚自习` });
  }

  const upd = db.prepare(`
    UPDATE qna_lessons SET
      grade = ?, subject = ?, teacher_id = ?, class_id = ?, day_of_week = ?,
      period_no = ?, content = ?, date = ?, period_count = ?, period_type = ?
    WHERE id = ?`);
  upd.run(
    newGrade,
    subject ?? q.subject,
    newTeacherId,
    newClassId,
    newDow,
    newPeriodNo,
    content !== undefined ? content : q.content,
    newDate,
    period_count !== undefined ? Math.max(1, Number(period_count) || 1) : q.period_count,
    newType,
    id
  );
  logAudit(req.user.id, 'update_qna_lesson', `qna_lessons:${id}`, `编辑${q.period_type} ${grade ?? q.grade}${subject ?? q.subject}`);
  return res.json({ ok: true, data: { id } });
});

// 删除答疑课：联动删除该答疑已生成的上课记录（source=qna）
router.delete('/:id', authRequired, (req, res) => {
  const id = Number(req.params.id);
  const q = db.prepare('SELECT * FROM qna_lessons WHERE id = ?').get(id);
  if (!q) return res.status(404).json({ ok: false, error: '答疑课记录不存在' });
  if (!canDeleteQna(req, q)) return res.status(403).json({ ok: false, error: '无权限删除该记录' });

  // 删除该答疑生成的上课记录（若有）
  const removed = db.prepare('DELETE FROM lesson_instances WHERE source = ? AND source_id = ?').run('qna', id);
  db.prepare('DELETE FROM qna_lessons WHERE id = ?').run(id);
  logAudit(req.user.id, 'delete_qna_lesson', `qna_lessons:${id}`, `删除答疑课（联动删除上课记录 ${removed.changes} 条）`);
  return res.json({ ok: true, data: { id, removed_instances: removed.changes } });
});

// 撤回已通过的答疑：状态置为 withdrawn，并删除已生成的上课记录
router.patch('/:id/withdraw', authRequired, roleRequired(...DIRECTOR_ROLES), (req, res) => {
  const id = Number(req.params.id);
  const q = db.prepare('SELECT * FROM qna_lessons WHERE id = ?').get(id);
  if (!q) return res.status(404).json({ ok: false, error: '答疑课记录不存在' });
  if (q.status !== 'approved') return res.status(400).json({ ok: false, error: '仅已通过的记录可撤回' });

  // 删除该答疑已生成的上课记录
  const removed = db.prepare('DELETE FROM lesson_instances WHERE source = ? AND source_id = ?').run('qna', id);
  db.prepare('UPDATE qna_lessons SET status = \'withdrawn\', reviewed_by = ?, reviewed_at = datetime(\'now\',\'localtime\') WHERE id = ?')
    .run(req.user.id, id);
  logAudit(req.user.id, 'withdraw_qna_lesson', `qna_lessons:${id}`, `撤回答疑课（联动删除上课记录 ${removed.changes} 条）`);
  return res.json({ ok: true, data: { id, status: 'withdrawn', removed_instances: removed.changes } });
});

// ===== 课程申报（自定义表单 + 分享填报 + 审核计酬） =====

// 校验课程计酬配置合法，返回 { ok, error }。
// 三种计酬方式：
//  - 按次计酬：period_type 需命中 period_type_pays（单价×节数）
//  - 固定折算：period_type 需命中 period_type_coefficients（节数×固定系数）
//  - 正课折算：学科系数+班额系数（节数×（学科+班额）），period_type 固定记「正课」，需有 subject
function validatePayConfig(pay_mode, period_type, subject) {
  if (pay_mode === '正课折算') {
    if (!subject) return { ok: false, error: '正课折算需设置学科' };
    return { ok: true };
  }
  if (!period_type) return { ok: false, error: '请选择计酬类型' };
  if (pay_mode === '折算' || pay_mode === '固定折算') {
    const hit = db.prepare('SELECT 1 FROM period_type_coefficients WHERE name = ?').get(period_type);
    return hit ? { ok: true } : { ok: false, error: `折算类型「${period_type}」不在折算字典里，请先在统计配置中添加` };
  }
  // 默认按次计酬
  const hit = db.prepare('SELECT 1 FROM period_type_pays WHERE name = ?').get(period_type);
  return hit ? { ok: true } : { ok: false, error: `按次计酬类型「${period_type}」不在类型字典里，请先在统计配置中添加` };
}

// 取年级虚班 id（课程计酬挂虚班，满足 lesson_instances.class_id NOT NULL）
// 注：复用前文早自习申报的 virtualClassIdForGrade（定义于文件头部）

// 通用虚班 id（面向学生个人的课务：一对一/竞赛等，无年级时挂此占位）
function universalVirtualClassId() {
  return db.prepare("SELECT id FROM classes WHERE is_virtual = 1 AND (grade IS NULL OR grade = '')").get()?.id ?? null;
}

// 解析任务/填报里的 JSON 字段，容错
function parseJSON(v, fallback) {
  if (v == null) return fallback;
  if (typeof v === 'object') return v;
  try { return JSON.parse(v); } catch { return fallback; }
}

// 序列化课程的分享信息（share_url 由 publicBase 拼）
function courseShare(req, task) {
  return {
    share_token: task.share_token,
    share_url: task.share_token ? `${publicBase(req)}/course/${task.share_token}` : '',
  };
}

// 申报任务列表（仅教务手动建的课程；家长申请/老师发起的专属课程在各专属 tab 里管理）
router.get('/tasks', authRequired, (req, res) => {
  const rows = db.prepare(`
    SELECT t.*,
      (SELECT COUNT(*) FROM applications a WHERE a.task_id = t.id) AS apply_count,
      (SELECT COUNT(*) FROM applications a WHERE a.task_id = t.id AND a.status = 'pending') AS pending_count
    FROM application_tasks t
    WHERE t.source IS NULL OR t.source = 'manual'
    ORDER BY t.id DESC`).all();
  return res.json({ ok: true, data: rows.map((t) => ({
    ...t,
    form_schema: parseJSON(t.form_schema, []),
    ...(t.share_token ? { share_url: `${publicBase(req)}/course/${t.share_token}` } : {}),
  })) });
});

// 我的可填报课程（手机端课程填报列表）：
// - assigned_teacher_id 为空 = 全体可填（教务发的任务）
// - assigned_teacher_id 非空 = 仅指定老师可填（家长申请生成的专属任务）
// 老师发起的计划（source=teacher）也在这里返回，带 status/学生名单/确认进度/确认链接，供移动端折叠展示。
// 旧的 manual「私人订制:一对一/一对二/一对多」课程受开关 legacyCustomEnabled 控制：停用时不下发（走家长申请/老师发起新流程）。
router.get('/my-tasks', authRequired, (req, res) => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  const today = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  const myTeacherId = req.user.teacher_id ?? null;
  const legacyClause = legacyCustomEnabled()
    ? ''
    : "AND NOT ((source IS NULL OR source = 'manual') AND period_type IN ('一对一','一对二','一对多'))";
  const rows = db.prepare(`
    SELECT id, title, pay_mode, period_type, subject, grade, deadline, chargeable, share_token, assigned_teacher_id, source, status, student_list, lesson_count, review_note
    FROM application_tasks
    WHERE (assigned_teacher_id IS NULL
       OR (assigned_teacher_id IS NOT NULL AND assigned_teacher_id = ?))
      ${legacyClause}
    ORDER BY id`).all(myTeacherId ?? -1);
  const data = rows.map((t) => {
    const expired = t.deadline != null && t.deadline < today;
    const students = parseJSON(t.student_list, []);
    const confirmedCount = t.source === 'teacher'
      ? db.prepare('SELECT COUNT(*) c FROM teacher_custom_confirmations WHERE task_id = ?').get(t.id).c
      : 0;
    const filledCount = t.source === 'teacher'
      ? db.prepare('SELECT COUNT(*) c FROM applications WHERE task_id = ?').get(t.id).c
      : 0;
    return {
      id: t.id, title: t.title, pay_mode: t.pay_mode, period_type: t.period_type,
      subject: t.subject, grade: t.grade, deadline: t.deadline, chargeable: !!t.chargeable,
      share_token: t.share_token, expired,
      assigned_teacher_id: t.assigned_teacher_id, source: t.source,
      status: t.status, lesson_count: t.lesson_count, review_note: t.review_note,
      student_list: students, confirmed_count: confirmedCount, filled_count: filledCount,
      confirm_url: t.source === 'teacher' && t.share_token ? `${publicBase(req)}/confirm/${t.share_token}` : '',
    };
  });
  return res.json({ ok: true, data });
});

// 创建课程（教务主任：自定义字段 + 计酬配置 + 分享）
router.post('/tasks', authRequired, roleRequired(...DIRECTOR_ROLES), (req, res) => {
  const { title, deadline, filler_role, form_schema, pay_mode, period_type, subject, grade, chargeable } = req.body || {};
  if (!title) return res.status(400).json({ ok: false, error: '课程标题必填' });

  // 归一化 pay_mode：旧「折算」→「固定折算」；未知/空→「按次计酬」
  const mode = pay_mode === '折算' || pay_mode === '固定折算' ? '固定折算'
    : pay_mode === '正课折算' ? '正课折算'
    : '按次计酬';
  const v = validatePayConfig(mode, period_type, subject);
  if (!v.ok) return res.status(400).json({ ok: false, error: v.error });

  const schema = Array.isArray(form_schema) ? form_schema : [];
  const share_token = crypto.randomBytes(12).toString('hex');
  const info = db.prepare(`
    INSERT INTO application_tasks
      (title, deadline, filler_role, form_schema, pay_mode, period_type, subject, grade, share_token, chargeable, created_by)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
    .run(title, deadline ?? null, filler_role ?? '教师', JSON.stringify(schema),
      mode, mode === '正课折算' ? '正课' : String(period_type || '').trim(), subject ?? null, grade ?? null, share_token,
      chargeable ? 1 : 0, req.user.id);

  const task = db.prepare('SELECT * FROM application_tasks WHERE id = ?').get(info.lastInsertRowid);
  logAudit(req.user.id, 'create_application_task', `application_tasks:${info.lastInsertRowid}`, `创建课程 ${title}（${mode}·${mode === '正课折算' ? subject : period_type}）`);
  return res.json({ ok: true, data: { id: Number(info.lastInsertRowid), ...courseShare(req, task) } });
});

// ===== 家长私人定制申请审核（教务主任）=====

// 申请列表（可按状态筛选）
router.get('/parent-requests', authRequired, roleRequired(...DIRECTOR_ROLES), (req, res) => {
  const status = req.query.status;
  const rows = status
    ? db.prepare(`
        SELECT p.*, t.name AS teacher_name, t.subject AS teacher_subject
        FROM parent_custom_requests p
        LEFT JOIN teachers t ON t.id = p.teacher_id
        WHERE p.status = ? ORDER BY p.id DESC`).all(status)
    : db.prepare(`
        SELECT p.*, t.name AS teacher_name, t.subject AS teacher_subject
        FROM parent_custom_requests p
        LEFT JOIN teachers t ON t.id = p.teacher_id
        ORDER BY p.id DESC`).all();
  return res.json({ ok: true, data: rows });
});

// 通过：生成专属课程任务（仅指定老师可填），回填 task_id
router.post('/parent-requests/:id/approve', authRequired, roleRequired(...DIRECTOR_ROLES), (req, res) => {
  const id = Number(req.params.id);
  const reqRow = db.prepare('SELECT * FROM parent_custom_requests WHERE id = ?').get(id);
  if (!reqRow) return res.status(404).json({ ok: false, error: '申请不存在' });
  if (reqRow.status !== 'pending') return res.status(400).json({ ok: false, error: '该申请已处理，无法重复通过' });

  const teacher = db.prepare('SELECT id, name, subject FROM teachers WHERE id = ?').get(reqRow.teacher_id);
  if (!teacher) return res.status(400).json({ ok: false, error: '指定的老师已不存在' });

  // 生成专属课程任务：按次计酬，assigned_teacher_id = 指定老师，source = parent
  const title = `家长申请 · ${reqRow.student_name} · ${reqRow.subject}（${reqRow.period_type}）`;
  const share_token = crypto.randomBytes(12).toString('hex');
  // 私人定制（一对一/一对二/一对多）默认支持收费
  const chargeable = ['一对一', '一对二', '一对多'].includes(reqRow.period_type) ? 1 : 0;
  const info = db.prepare(`
    INSERT INTO application_tasks
      (title, filler_role, form_schema, pay_mode, period_type, subject, grade, share_token, chargeable, assigned_teacher_id, source, created_by)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(title, '教师', JSON.stringify([]), '按次计酬', reqRow.period_type, reqRow.subject, null, share_token,
      chargeable, reqRow.teacher_id, 'parent', req.user.id);

  const taskId = Number(info.lastInsertRowid);
  db.prepare('UPDATE parent_custom_requests SET status = ?, task_id = ?, reviewed_by = ?, reviewed_at = ?, review_note = ? WHERE id = ?')
    .run('approved', taskId, req.user.id, new Date().toISOString(), null, id);

  logAudit(req.user.id, 'approve_parent_custom_request', `parent_custom_requests:${id}`, `通过家长申请（学生 ${reqRow.student_name}，指定 ${teacher.name}），生成专属任务 ${taskId}`);
  return res.json({ ok: true, data: { id, task_id: taskId } });
});

// 驳回（填理由）
router.post('/parent-requests/:id/reject', authRequired, roleRequired(...DIRECTOR_ROLES), (req, res) => {
  const id = Number(req.params.id);
  const reqRow = db.prepare('SELECT * FROM parent_custom_requests WHERE id = ?').get(id);
  if (!reqRow) return res.status(404).json({ ok: false, error: '申请不存在' });
  if (reqRow.status !== 'pending') return res.status(400).json({ ok: false, error: '该申请已处理，无法重复驳回' });

  const note = String(req.body?.review_note || '').trim();
  if (!note) return res.status(400).json({ ok: false, error: '请填写驳回理由' });

  db.prepare('UPDATE parent_custom_requests SET status = ?, reviewed_by = ?, reviewed_at = ?, review_note = ? WHERE id = ?')
    .run('rejected', req.user.id, new Date().toISOString(), note, id);
  logAudit(req.user.id, 'reject_parent_custom_request', `parent_custom_requests:${id}`, `驳回家长申请（${reqRow.student_name}）：${note}`);
  return res.json({ ok: true, data: { id } });
});

// ===== 老师发起的私人定制（一对二/一对多）：老师发起计划 → 教务审核 → 家长确认 → 填报计酬 =====

// 老师发起一对二/一对多课程计划
router.post('/teacher-tasks', authRequired, (req, res) => {
  const teacherId = req.user.teacher_id ?? null;
  if (!teacherId) return res.status(400).json({ ok: false, error: '你的账号尚未绑定教师档案，无法发起' });

  // 学科自动取老师本人任教的主要学科，不信任前端传值（防止自由选择其它学科）
  const teacher = db.prepare('SELECT name, subject FROM teachers WHERE id = ?').get(teacherId);
  if (!teacher) return res.status(400).json({ ok: false, error: '教师档案不存在' });
  const subj = String(teacher.subject || '').trim();
  if (!subj) return res.status(400).json({ ok: false, error: '你的教师档案未设置学科，请联系教务员补充后重试' });

  const { period_type, student_list, lesson_count } = req.body || {};
  const ptype = ['一对二', '一对多'].includes(period_type) ? period_type : '一对二';
  const students = Array.isArray(student_list)
    ? student_list.map((s) => String(s).trim()).filter(Boolean)
    : [];
  if (students.length < 2) return res.status(400).json({ ok: false, error: `${ptype}需至少填写 2 名学生` });
  if (ptype === '一对二' && students.length !== 2) return res.status(400).json({ ok: false, error: '一对二需填写恰好 2 名学生' });
  const cnt = Math.max(1, Math.min(200, Math.floor(Number(lesson_count) || 1)));

  const share_token = crypto.randomBytes(12).toString('hex');
  // 私人定制（一对二/一对多）默认支持收费
  const info = db.prepare(`
    INSERT INTO application_tasks
      (title, filler_role, form_schema, pay_mode, period_type, subject, grade, share_token, chargeable, assigned_teacher_id, source, status, student_list, lesson_count, created_by)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(`${teacher.name} · ${subj}（${ptype}）`, '教师', JSON.stringify([]), '按次计酬', ptype, subj, null, share_token,
      1, teacherId, 'teacher', 'pending', JSON.stringify(students), cnt, req.user.id);

  const taskId = Number(info.lastInsertRowid);
  logAudit(req.user.id, 'create_teacher_custom_task', `application_tasks:${taskId}`, `老师发起 ${ptype}（${subj}）学生 ${students.length} 人`);
  return res.json({ ok: true, data: { id: taskId } });
});

// 老师发起的计划列表（教务审核用：返回全部 teacher source 计划 + 家长确认进度）
router.get('/teacher-tasks', authRequired, (req, res) => {
  const rows = db.prepare(`
    SELECT id, title, period_type, subject, status, student_list, lesson_count, share_token, assigned_teacher_id, review_note, created_at
    FROM application_tasks
    WHERE source = 'teacher'
    ORDER BY id DESC`).all();
  const data = rows.map((t) => {
    const students = parseJSON(t.student_list, []);
    const confirmed = db.prepare('SELECT student_name FROM teacher_custom_confirmations WHERE task_id = ?').all(t.id).map((r) => r.student_name);
    const payRow = db.prepare('SELECT pay FROM period_type_pays WHERE name = ?').get(t.period_type);
    const teacher = db.prepare('SELECT name FROM teachers WHERE id = ?').get(t.assigned_teacher_id);
    return { ...t, teacher_name: teacher?.name ?? null, student_list: students, confirmed_students: confirmed, all_confirmed: students.length > 0 && students.every((s) => confirmed.includes(s)), pay: payRow?.pay ?? null, confirm_url: t.share_token ? `${publicBase(req)}/confirm/${t.share_token}` : '' };
  });
  return res.json({ ok: true, data });
});

// 教务审核老师发起的计划：通过 → approved，返回家长确认链接
router.post('/teacher-tasks/:id/approve', authRequired, roleRequired(...DIRECTOR_ROLES), (req, res) => {
  const id = Number(req.params.id);
  const task = db.prepare("SELECT * FROM application_tasks WHERE id = ? AND source = 'teacher'").get(id);
  if (!task) return res.status(404).json({ ok: false, error: '计划不存在' });
  if (task.status !== 'pending') return res.status(400).json({ ok: false, error: '该计划已处理，无法重复通过' });

  db.prepare("UPDATE application_tasks SET status = 'approved' WHERE id = ?").run(id);
  logAudit(req.user.id, 'approve_teacher_custom_task', `application_tasks:${id}`, `通过老师发起计划（${task.title}）`);
  return res.json({ ok: true, data: { id, share_token: task.share_token, confirm_url: `${publicBase(req)}/confirm/${task.share_token}` } });
});

// 教务驳回老师发起的计划（填理由，老师端可见驳回原因）
router.post('/teacher-tasks/:id/reject', authRequired, roleRequired(...DIRECTOR_ROLES), (req, res) => {
  const id = Number(req.params.id);
  const task = db.prepare("SELECT * FROM application_tasks WHERE id = ? AND source = 'teacher'").get(id);
  if (!task) return res.status(404).json({ ok: false, error: '计划不存在' });
  if (task.status !== 'pending') return res.status(400).json({ ok: false, error: '该计划已处理，无法重复驳回' });

  const note = String(req.body?.review_note || '').trim();
  if (!note) return res.status(400).json({ ok: false, error: '请填写驳回理由' });

  db.prepare("UPDATE application_tasks SET status = 'rejected', review_note = ? WHERE id = ?").run(note, id);
  logAudit(req.user.id, 'reject_teacher_custom_task', `application_tasks:${id}`, `驳回老师发起计划（${task.title}）：${note}`);
  return res.json({ ok: true, data: { id } });
});

// 课程详情（按 id，供桌面端编辑查看）
router.get('/tasks/:taskId', authRequired, (req, res) => {
  const taskId = Number(req.params.taskId);
  const task = db.prepare('SELECT * FROM application_tasks WHERE id = ?').get(taskId);
  if (!task) return res.status(404).json({ ok: false, error: '课程不存在' });
  return res.json({ ok: true, data: { ...task, form_schema: parseJSON(task.form_schema, []), ...courseShare(req, task) } });
});

// 编辑课程（教务主任）：标题/截止/学科/年级/计酬方式/自定义字段
router.patch('/tasks/:taskId', authRequired, roleRequired(...DIRECTOR_ROLES), (req, res) => {
  const taskId = Number(req.params.taskId);
  const task = db.prepare('SELECT * FROM application_tasks WHERE id = ?').get(taskId);
  if (!task) return res.status(404).json({ ok: false, error: '课程不存在' });

  const { title, deadline, filler_role, form_schema, pay_mode, period_type, subject, grade, chargeable } = req.body || {};
  const nextTitle = title !== undefined ? String(title).trim() : task.title;
  if (!nextTitle) return res.status(400).json({ ok: false, error: '课程标题必填' });

  const mode = pay_mode === '折算' || pay_mode === '固定折算' ? '固定折算'
    : pay_mode === '正课折算' ? '正课折算'
    : pay_mode !== undefined ? '按次计酬' : task.pay_mode;
  const nextSubject = subject !== undefined ? (subject || null) : task.subject;
  const nextPeriodType = period_type !== undefined ? (mode === '正课折算' ? '正课' : String(period_type || '').trim()) : task.period_type;
  // 校验计酬配置：正课折算允许学科为空（三科合一场景，老师填报时再选学科）
  if (mode !== '正课折算') {
    const v = validatePayConfig(mode, nextPeriodType, nextSubject);
    if (!v.ok) return res.status(400).json({ ok: false, error: v.error });
  }

  db.prepare(`
    UPDATE application_tasks SET title = ?, deadline = ?, filler_role = ?, form_schema = ?, pay_mode = ?, period_type = ?, subject = ?, grade = ?, chargeable = ?
    WHERE id = ?`)
    .run(nextTitle,
      deadline !== undefined ? (deadline || null) : task.deadline,
      filler_role !== undefined ? (filler_role || '教师') : task.filler_role,
      form_schema !== undefined ? JSON.stringify(Array.isArray(form_schema) ? form_schema : []) : task.form_schema,
      mode, nextPeriodType, nextSubject,
      grade !== undefined ? (grade || null) : task.grade,
      chargeable !== undefined ? (chargeable ? 1 : 0) : (task.chargeable ?? 0),
      taskId);
  logAudit(req.user.id, 'update_application_task', `application_tasks:${taskId}`, `编辑课程 ${nextTitle}`);
  return res.json({ ok: true, data: { id: taskId } });
});

// 课程详情（按分享 token，供手机端分享页；需登录识别身份）
router.get('/course/:token', authRequired, (req, res) => {
  const task = db.prepare('SELECT * FROM application_tasks WHERE share_token = ?').get(req.params.token);
  if (!task) return res.status(404).json({ ok: false, error: '课程不存在或链接已失效' });
  return res.json({ ok: true, data: { ...task, form_schema: parseJSON(task.form_schema, []) } });
});

// 教师填报课程（手机端分享页）。teacher_id 优先取登录账号绑定的教师档案。
// 支持附件（一对一辅导资料等）；按场景字段 + 计酬方式计算「量」。
router.post('/tasks/:taskId/apply', authRequired, uploadAttachment.array('attachments', 5), (req, res) => {
  const taskId = Number(req.params.taskId);
  const task = db.prepare('SELECT * FROM application_tasks WHERE id = ?').get(taskId);
  if (!task) return res.status(404).json({ ok: false, error: '课程不存在' });

  // 旧私人订制课：停用开关时，manual 来源的一对一/一对二/一对多不再接受新填报
  const isLegacyCustom = (task.source == null || task.source === 'manual') && ['一对一', '一对二', '一对多'].includes(task.period_type);
  if (isLegacyCustom && !legacyCustomEnabled()) {
    return res.status(403).json({ ok: false, error: '该课程已停用，请通过「私人定制」渠道申请（一对一家长申请、一对二/一对多老师发起）' });
  }

  const { form_data, period_count, date, class_id, period_no, is_charge } = req.body || {};
  const teacherId = req.user.teacher_id ?? null;
  if (!teacherId) return res.status(400).json({ ok: false, error: '你的账号尚未绑定教师档案，无法申报，请联系教务员绑定' });
  if (!date) return res.status(400).json({ ok: false, error: '请填写上课日期' });

  // 专属任务校验：家长申请生成的专属课程，仅限被指定的老师填报
  if (task.assigned_teacher_id != null && task.assigned_teacher_id !== teacherId) {
    return res.status(403).json({ ok: false, error: '该课程仅限被指定的老师填报' });
  }

  // 老师发起的一对二/一对多：必须家长全部确认后才能填报计酬
  if (task.source === 'teacher') {
    if (task.status === 'pending') return res.status(403).json({ ok: false, error: '该计划待教务审核，尚不能填报' });
    if (task.status === 'rejected') return res.status(403).json({ ok: false, error: '该计划已被驳回' });
    if (task.status === 'approved') return res.status(403).json({ ok: false, error: '家长尚未全部确认，尚不能填报' });
    // status === 'confirmed' 才放行
  }

  // 解析 form_data（可能已由前端 JSON 序列化）
  let fd = form_data;
  if (typeof fd === 'string') { try { fd = JSON.parse(fd); } catch { fd = {}; } }
  if (fd == null) fd = {};

  // 是否收费：仅当课程支持收费时生效；收费需填学生名单。
  // is_charge 可能来自 FormData（字符串 "true"/"1"）或 JSON（布尔 true），统一宽松判断。
  const chargeable = !!task.chargeable;
  const charging = chargeable && (is_charge === true || is_charge === 'true' || is_charge === 1 || is_charge === '1');
  if (charging) {
    const students = Array.isArray(fd.students) ? fd.students.map((s) => String(s).trim()).filter(Boolean) : [];
    if (!students.length) return res.status(400).json({ ok: false, error: '收费竞赛课需填写学生名单' });
  }

  // ===== 场景化「量」计算 =====
  let count = 1;
  let unitCount = 1; // 按比例折算次数（按次计酬为小数；其余恒为 1）
  if (task.pay_mode === '按次计酬') {
    // 一对一/一对二：时长由起止时间自动计算（必填），次数 = 时长 ÷ 一次时长，按比例折算（可小数）。
    const startTime = String(fd.start_time ?? '').trim();
    const endTime = String(fd.end_time ?? '').trim();
    if (!startTime || !endTime) {
      return res.status(400).json({ ok: false, error: '请填写辅导开始时间与结束时间' });
    }
    const durationMin = minutesBetween(startTime, endTime);
    if (durationMin == null) {
      return res.status(400).json({ ok: false, error: '结束时间须晚于开始时间（时间格式 HH:MM）' });
    }
    if (durationMin > MAX_ONCE_MINUTES) {
      return res.status(400).json({ ok: false, error: `单次辅导时长 ${durationMin} 分钟超出上限（${MAX_ONCE_MINUTES} 分钟），请核对起止时间` });
    }
    // 起止时间已存于 fd（start_time/end_time），时长作为中间量只用于折算次数，不重复固化。
    unitCount = durationToUnits(durationMin, onceDurationMinutes());
  } else if (task.pay_mode === '正课折算') {
    // 心理课：每次固定 1 课时
    count = 1;
  } else {
    // 固定折算：竞赛/培优课时数按 0.5 递增（默认 1），监考等其它固定折算保持整数。
    const pc = Number(period_count) || Number(fd.period_count ?? fd.课时数) || 1;
    count = clampCourseCount(task.period_type, pc);
    unitCount = count;
  }

  // 正课折算：必须选具体班级（班额系数依赖班级）
  let resolvedClassId = class_id ? Number(class_id) : null;
  if (task.pay_mode === '正课折算' && !resolvedClassId) {
    return res.status(400).json({ ok: false, error: '请选择上课班级' });
  }
  // 正课折算学科：任务预设了学科则用任务的；否则老师填报时必选（存快照）
  let resolvedSubject = task.subject || null;
  if (task.pay_mode === '正课折算' && !resolvedSubject) {
    resolvedSubject = String(fd.subject ?? '').trim() || null;
    if (!resolvedSubject) return res.status(400).json({ ok: false, error: '请选择学科' });
  }

  // ===== 正课折算（心理/中医等）重复性检查：班级 + 日期 + 节次不能与现有课表冲突 =====
  if (task.pay_mode === '正课折算' && resolvedClassId && period_no) {
    const pno = Number(period_no);
    const dow = dayOfWeekOf(date);
    // 1) 固定课表：同班同星期同节次是否已有课（含常规/各时段）
    const sch = db.prepare(`
      SELECT s.id, s.subject, t.name AS teacher_name
      FROM schedules s LEFT JOIN teachers t ON t.id = s.teacher_id
      WHERE s.class_id = ? AND s.day_of_week = ? AND s.period_no = ? AND s.effective_to IS NULL
      LIMIT 1`).get(resolvedClassId, dow, pno);
    if (sch) {
      return res.status(409).json({ ok: false, error: `该班周${'一二三四五六日'[dow - 1]}第${pno}节已有课（${sch.subject || '未命名'}，${sch.teacher_name || '未知教师'}），请换节次或班级` });
    }
    // 2) 已生成的上课记录（含已通过的 course/qna/加课等）：同班同日期同节次
    const inst = db.prepare(`
      SELECT li.id, li.subject, t.name AS teacher_name
      FROM lesson_instances li LEFT JOIN teachers t ON t.id = li.teacher_id
      WHERE li.class_id = ? AND li.date = ? AND li.period_no = ? AND li.cancelled = 0
      LIMIT 1`).get(resolvedClassId, date, pno);
    if (inst) {
      return res.status(409).json({ ok: false, error: `该班${date}第${pno}节已有课（${inst.subject || '未命名'}，${inst.teacher_name || '未知教师'}），请换节次或班级` });
    }
  }

  // ===== 竞赛/培优课：同一天只能填报一次 =====
  if (task.period_type === '竞赛' || task.period_type === '培优') {
    const dup = db.prepare(`
      SELECT id, status FROM applications
      WHERE task_id = ? AND teacher_id = ? AND date = ? AND status IN ('pending', 'approved')
      LIMIT 1`).get(taskId, teacherId, date);
    if (dup) {
      const label = task.period_type === '竞赛' ? '竞赛课' : '培优课';
      return res.status(409).json({ ok: false, error: `${label} ${date} 已申报过，同一天只能填报一次` });
    }
  }

  // ===== 私人订制（一对一/一对二/一对多）：同一天申报时间不能重叠 =====
  if (task.pay_mode === '按次计酬') {
    const startTime = String(fd.start_time ?? '').trim();
    const endTime = String(fd.end_time ?? '').trim();
    if (startTime && endTime) {
      // 起止转分钟（当天内）
      const toMin = (t) => { const m = /^(\d{1,2}):(\d{2})$/.exec(t); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
      const s = toMin(startTime), e = toMin(endTime);
      if (s != null && e != null && e > s) {
        const sameDay = db.prepare(`
          SELECT id, form_data, status FROM applications
          WHERE teacher_id = ? AND date = ? AND status IN ('pending', 'approved')
            AND task_id IN (SELECT id FROM application_tasks WHERE pay_mode = '按次计酬')
        `).all(teacherId, date);
        for (const r of sameDay) {
          let other = {};
          try { other = typeof r.form_data === 'string' ? JSON.parse(r.form_data) : (r.form_data || {}); } catch { other = {}; }
          const os = toMin(String(other.start_time ?? '')), oe = toMin(String(other.end_time ?? ''));
          if (os == null || oe == null) continue;
          // 重叠：s < oe && os < e
          if (s < oe && os < e) {
            return res.status(409).json({ ok: false, error: `该时段与 ${date} 已有的私人订制申报（${other.student_name || '—'} ${other.start_time}~${other.end_time}）时间重叠，请调整时间` });
          }
        }
      }
    }
  }

  const info = db.prepare(`
    INSERT INTO applications (task_id, teacher_id, form_data, period_count, date, class_id, period_no, subject, status, filled_by, unit_count, is_charge)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(taskId, teacherId, JSON.stringify(fd), count, date, resolvedClassId,
      period_no ? Number(period_no) : null, resolvedSubject, 'pending', req.user.id, unitCount, charging ? 1 : 0);

  // 附件落盘
  const attId = Number(info.lastInsertRowid);
  for (const f of req.files || []) {
    db.prepare('INSERT INTO application_attachments (application_id, filename, stored_path, size) VALUES (?,?,?,?)')
      .run(attId, decodeName(f.originalname), f.filename, f.size || 0);
  }

  logAudit(req.user.id, 'apply_course', `applications:${attId}`, `申报课程（${task.title}）`);
  return res.json({ ok: true, data: { id: attId } });
});

// ===== 课程填报批量导入（复用系统两阶段 preview/confirm 模式） =====

// 按课程计酬方式解析一行导入数据，返回 { ok, record, reason }。
// record 结构与 apply 接口写入字段对齐：{ teacher_id, form_data, period_count, date, class_id, period_no, subject }
function buildCourseImportRecord(row, ctx, task) {
  const teacherName = String(keyOf(row, '教师', '老师', 'teacher') ?? '').trim();
  const dateRaw = String(keyOf(row, '上课日期', '日期', 'date') ?? '').trim();
  const date = /^\d{4}-\d{2}-\d{2}$/.test(dateRaw) ? dateRaw : null;
  if (!teacherName) return { ok: false, reason: '缺少教师姓名' };
  const teacherId = ctx.teacherByName[teacherName];
  if (!teacherId) return { ok: false, reason: `教师「${teacherName}」不存在` };
  if (!date) return { ok: false, reason: '上课日期格式应为 YYYY-MM-DD' };

  if (task.pay_mode === '按次计酬') {
    // 一对一/一对二：学生姓名 + 时长（分钟），次数按比例折算（时长 ÷ 一次时长）。
    const student = String(keyOf(row, '学生姓名', '学生', 'student_name') ?? '').trim();
    const durationMin = Number(keyOf(row, '时长(分钟)', '时长', 'duration') ?? '');
    if (!student) return { ok: false, reason: '缺少学生姓名' };
    if (!Number.isFinite(durationMin) || durationMin <= 0) return { ok: false, reason: '时长(分钟)需为正数' };
    const fd = { student_name: student, duration: durationMin };
    return { ok: true, record: { teacher_id: teacherId, form_data: fd, period_count: 1, unit_count: durationToUnits(durationMin, onceDurationMinutes()), date, class_id: null, period_no: null, subject: null } };
  }

  if (task.pay_mode === '正课折算') {
    // 心理/中医等：班级 + 节次 + 学科（任务未预设时必填）
    const className = String(keyOf(row, '班级', 'class', 'class_name') ?? '').trim();
    const periodNo = Number(keyOf(row, '节次', 'period_no') ?? '');
    const subject = String(keyOf(row, '学科', 'subject') ?? '').trim();
    const classId = className ? ctx.classByName[className] : null;
    if (!classId) return { ok: false, reason: `班级「${className || '（空）'}」不存在` };
    if (!Number.isFinite(periodNo) || periodNo < 1) return { ok: false, reason: '节次需为 ≥1 的整数' };
    const resolvedSubject = task.subject || subject || null;
    if (!resolvedSubject) return { ok: false, reason: '缺少学科（课程未预设学科时需填写）' };
    // 重复性检查：班级 + 日期 + 节次（与 apply 接口一致）
    const dow = dayOfWeekOf(date);
    const sch = db.prepare(`SELECT 1 FROM schedules WHERE class_id = ? AND day_of_week = ? AND period_no = ? AND effective_to IS NULL LIMIT 1`).get(classId, dow, periodNo);
    if (sch) return { ok: false, reason: `该班周${'一二三四五六日'[dow - 1]}第${periodNo}节已有课` };
    const inst = db.prepare(`SELECT 1 FROM lesson_instances WHERE class_id = ? AND date = ? AND period_no = ? AND cancelled = 0 LIMIT 1`).get(classId, date, periodNo);
    if (inst) return { ok: false, reason: `该班${date}第${periodNo}节已有课` };
    return { ok: true, record: { teacher_id: teacherId, form_data: {}, period_count: 1, date, class_id: classId, period_no: periodNo, subject: resolvedSubject } };
  }

  // 固定折算（监考/竞赛等）：字段由课程 form_schema 驱动，逐字段从行里取；课时数自填。
  // 收费课程（chargeable）：额外解析「是否收费」与「学生名单」两列。
  const schema = parseJSON(task.form_schema, []);
  const fd = {};
  for (const f of schema) {
    const raw = keyOf(row, f.label, f.key);
    const v = String(raw ?? '').trim();
    if (f.required && !v) return { ok: false, reason: `缺少「${f.label}」` };
    if (v) fd[f.key] = (f.type === 'number') ? Number(v) : v;
  }

  if (task.chargeable) {
    // 收费竞赛课：是否收费 + 学生名单
    const chargeRaw = String(keyOf(row, '是否收费', '收费', 'is_charge') ?? '').trim();
    const isCharge = /^(收费|是|1|true|y|yes)$/i.test(chargeRaw);
    if (isCharge) {
      const studentRaw = String(keyOf(row, '学生名单', '学生', 'students') ?? '').trim();
      const students = studentRaw ? studentRaw.split(/[,，、\s]+/).map((s) => s.trim()).filter(Boolean) : [];
      if (!students.length) return { ok: false, reason: '收费行需填写学生名单' };
      fd.students = students;
      return { ok: true, record: { teacher_id: teacherId, form_data: fd, period_count: 1, is_charge: 1, date, class_id: null, period_no: null, subject: null } };
    }
    // 不收费：课时数（竞赛/培优按 0.5 递增）
    const periodCount = Number(keyOf(row, '课时数', '节数', 'period_count') ?? '');
    const count = clampCourseCount(task.period_type, periodCount);
    return { ok: true, record: { teacher_id: teacherId, form_data: fd, period_count: count, is_charge: 0, date, class_id: null, period_no: null, subject: null } };
  }

  const periodCount = Number(keyOf(row, '课时数', '节数', 'period_count') ?? '');
  const count = clampCourseCount(task.period_type, periodCount);
  return { ok: true, record: { teacher_id: teacherId, form_data: fd, period_count: count, date, class_id: null, period_no: null, subject: null } };
}

// 下载课程填报导入模板（按课程计酬方式给不同表头与示例）
router.get('/tasks/:taskId/import-template', authRequired, roleRequired(...DIRECTOR_ROLES), (req, res) => {
  const taskId = Number(req.params.taskId);
  const task = db.prepare('SELECT * FROM application_tasks WHERE id = ?').get(taskId);
  if (!task) return res.status(404).json({ ok: false, error: '课程不存在' });

  let headers, samples, notes;
  if (task.pay_mode === '按次计酬') {
    headers = ['教师', '上课日期', '学生姓名', '时长(分钟)'];
    samples = [['张三', '2026-11-13', '李四', '90']];
    notes = [['一对一辅导：时长按 90 分钟/节换算，不足 1 节按 1 节计。']];
  } else if (task.pay_mode === '正课折算') {
    headers = ['教师', '上课日期', '班级', '节次', '学科'];
    samples = [['张三', '2026-11-13', '1201班', '3', task.subject || '心理']];
    notes = [['心理/中医等课：每次固定 1 课时，按学科系数+班额系数折算。课程未预设学科时需填「学科」。']];
  } else {
    // 固定折算（监考/竞赛等）：表头由 form_schema 自定义字段决定 + 课时数。
    // 收费课程（chargeable）：额外加「是否收费」与「学生名单」列。
    const schema = parseJSON(task.form_schema, []);
    if (task.chargeable) {
      headers = ['教师', '上课日期', '是否收费', '学生名单', '课时数'];
      samples = [
        ['张三', '2026-11-13', '收费', '李四,王五,赵六', ''],
        ['李四', '2026-11-13', '不收费', '', '2'],
      ];
      notes = [
        ['收费竞赛课导入说明：'],
        ['· 是否收费：填「收费」或「不收费」。'],
        ['· 收费行：填「学生名单」（多个姓名用逗号/顿号/空格分隔），课时数留空；学生缴费与老师课酬在审核时人工录入。'],
        ['· 不收费行：填「课时数」，学生名单留空；按课时数 × 竞赛系数折算。'],
      ];
    } else {
      headers = ['教师', '上课日期', ...schema.map((f) => f.label), '课时数'];
      samples = [['张三', '2026-11-13', ...schema.map(() => '示例值'), '1']];
      notes = [['固定折算课：课时数自填，按固定系数折算；审核时可按实际时长手工调整折算档位。']];
    }
  }
  downloadTemplate(res, headers, samples, `课程填报导入模板_${task.title}.xlsx`, [{ name: '填写说明', rows: notes }]);
});

// 预览：解析 + 校验，暂存草稿
router.post('/tasks/:taskId/import/preview', authRequired, roleRequired(...DIRECTOR_ROLES), upload.single('file'), (req, res) => {
  const taskId = Number(req.params.taskId);
  const task = db.prepare('SELECT * FROM application_tasks WHERE id = ?').get(taskId);
  if (!task) return res.status(404).json({ ok: false, error: '课程不存在' });
  if (!req.file) return res.status(400).json({ ok: false, error: '请上传文件' });

  let rows;
  try { rows = parseSheet(req.file.buffer, req.file.originalname); } catch {
    return res.status(400).json({ ok: false, error: '无法解析文件，请使用模板的 .xlsx / .csv 格式' });
  }
  if (!rows.length) return res.status(400).json({ ok: false, error: '文件中没有数据' });

  const teachers = db.prepare('SELECT id, name FROM teachers').all();
  const classes = db.prepare('SELECT id, name FROM classes').all();
  const ctx = {
    teacherByName: Object.fromEntries(teachers.map((t) => [t.name, t.id])),
    classByName: Object.fromEntries(classes.map((c) => [c.name, c.id])),
  };
  const columns = task.chargeable
    ? ['教师', '上课日期', '是否收费', '学生名单', '课时数']
    : ['教师', '上课日期', '学生姓名', '时长(分钟)/班级', '节次/课时数', '学科/内容'];
  const draftRows = [];
  const summary = { total: rows.length, ok: 0, duplicate: 0, error: 0 };

  for (let i = 0; i < rows.length; i++) {
    const r = buildCourseImportRecord(rows[i], ctx, task);
    const cells = columns.map((c) => String(keyOf(rows[i], c) ?? keyOf(rows[i], c) ?? ''));
    if (r.ok) {
      summary.ok++;
      draftRows.push({ row_id: i, line: i + 2, cells, status: 'ok', reason: null, record: r.record });
    } else {
      summary.error++;
      draftRows.push({ row_id: i, line: i + 2, cells, status: 'error', reason: r.reason, record: null });
    }
  }

  const token = createDraft('course-import', req.user.id, { taskId, rows: draftRows });
  return res.json({ ok: true, data: { token, rows: draftRows.map(({ record, ...r }) => r), summary } });
});

// 确认入库：按 row_ids 写 applications（统一待审核）
router.post('/tasks/:taskId/import/confirm', authRequired, roleRequired(...DIRECTOR_ROLES), (req, res) => {
  const taskId = Number(req.params.taskId);
  const { token, row_ids } = req.body || {};
  const draft = getDraft(token, req.user.id, 'course-import');
  if (!draft || draft.payload.taskId !== taskId) return res.status(400).json({ ok: false, error: '预览已失效，请重新上传' });

  const selected = new Set(Array.isArray(row_ids) ? row_ids.map(Number) : []);
  const ins = db.prepare(`
    INSERT INTO applications (task_id, teacher_id, form_data, period_count, date, class_id, period_no, subject, status, filled_by, unit_count, is_charge)
    VALUES (?,?,?,?,?,?,?,?, 'pending', ?, ?, ?)`);
  let inserted = 0;
  const errors = [];

  for (const r of draft.payload.rows) {
    if (r.status !== 'ok' || !selected.has(r.row_id)) continue;
    const rec = r.record;
    try {
      ins.run(taskId, rec.teacher_id, JSON.stringify(rec.form_data || {}), rec.period_count, rec.date,
        rec.class_id ?? null, rec.period_no ?? null, rec.subject ?? null, req.user.id, rec.unit_count ?? 1, rec.is_charge ?? 0);
      inserted++;
    } catch (e) {
      errors.push(`第 ${r.line} 行：${e.message}`);
    }
  }

  deleteDraft(token);
  logAudit(req.user.id, 'import_course_applications', `applications:${taskId}`, `批量导入课程填报 ${inserted} 条`);
  return res.json({ ok: true, data: { inserted, errors } });
});

// 我的课程申报记录：当前登录教师（按 teacher_id）的全部课程申报，含课程标题/计酬方式/状态/附件数。
// 供手机端课程申报页底部「我的申报记录」查询。
router.get('/my-course-applications', authRequired, (req, res) => {
  const tid = req.user.teacher_id ?? null;
  if (!tid) return res.json({ ok: true, data: [] });
  const rows = db.prepare(`
    SELECT a.*, t.title AS task_title, t.pay_mode, t.period_type AS task_period_type, t.subject AS task_subject,
           c.name AS class_name, ru.name AS reviewed_by_name,
           (SELECT COUNT(*) FROM application_attachments att WHERE att.application_id = a.id) AS attach_count
    FROM applications a
    JOIN application_tasks t ON t.id = a.task_id
    LEFT JOIN classes c ON c.id = a.class_id
    LEFT JOIN users ru ON ru.id = a.reviewed_by
    WHERE a.teacher_id = ?
    ORDER BY a.id DESC`).all(tid);
  return res.json({ ok: true, data: rows.map((a) => ({ ...a, form_data: parseJSON(a.form_data, {}) })) });
});

// 某课程下的填报记录
router.get('/tasks/:taskId/applications', authRequired, (req, res) => {
  const taskId = Number(req.params.taskId);
  const rows = db.prepare(`
    SELECT a.*, t.name AS teacher_name, fu.name AS filled_by_name, ru.name AS reviewed_by_name,
           c.name AS class_name, c.grade AS class_grade
    FROM applications a
    LEFT JOIN teachers t ON t.id = a.teacher_id
    LEFT JOIN users fu ON fu.id = a.filled_by
    LEFT JOIN users ru ON ru.id = a.reviewed_by
    LEFT JOIN classes c ON c.id = a.class_id
    WHERE a.task_id = ?
    ORDER BY a.date DESC, a.id DESC`).all(taskId);
  const attStmt = db.prepare('SELECT id, filename, size FROM application_attachments WHERE application_id = ?');
  return res.json({ ok: true, data: rows.map((a) => ({
    ...a,
    form_data: parseJSON(a.form_data, {}),
    attachments: attStmt.all(a.id),
  })) });
});

// 附件下载（登录即可，需属本申报的审核人/填报人可看；此处简化为登录可下载）
router.get('/attachments/:attId/download', authRequired, (req, res) => {
  const att = db.prepare('SELECT * FROM application_attachments WHERE id = ?').get(Number(req.params.attId));
  if (!att) return res.status(404).json({ ok: false, error: '附件不存在' });
  res.download(path.join(UPLOAD_DIR, att.stored_path), att.filename);
});

// 审核课程申报：通过后生成 lesson_instances（source='course'），按课程计酬配置进统计中心。
// 按 pay_mode 为一条已通过的课程申报生成 lesson_instances（计酬记录）。
// a 需含：pay_mode/period_type/is_charge/date/teacher_id/subject/class_id/period_no/course_name/unit_count/period_count/task_subject/task_grade/id。
// opts.payType：折算档位（审核时可覆盖；edit 时默认 = a.period_type）。
// opts.teacherPay：收费课的老师课酬金额。
// 返回生成的记录数；失败抛出 Error。
function applyCoursePayroll(a, { payType, teacherPay }) {
  if (!a.date) throw new Error('该申报缺少上课日期，无法计酬');
  const charging = !!a.is_charge;
  const count = clampCourseCount(a.period_type, Number(a.period_count) || 1);
  let created = 0;

  if (a.pay_mode === '正课折算') {
    const classId = a.class_id ? Number(a.class_id) : null;
    if (!classId) throw new Error('该正课折算申报缺少班级，无法计酬');
    const pno = a.period_no != null ? Number(a.period_no) : 0;
    const insert = db.prepare(`
      INSERT INTO lesson_instances (class_id, teacher_id, subject, date, period_no, period_type, term, source, source_id, note)
      VALUES (?,?,?,?,?, '正课', '常规', 'course', ?, ?)`);
    for (let i = 0; i < count; i++) {
      insert.run(classId, a.teacher_id, a.subject ?? null, a.date, pno + i, a.id, a.course_name ?? null);
    }
    created = count;
  } else if (a.pay_mode === '按次计酬') {
    let classId = a.task_grade ? virtualClassIdForGrade(a.task_grade) : null;
    if (!classId) classId = universalVirtualClassId();
    if (!classId) throw new Error('缺少计酬挂靠的虚班，请联系管理员初始化');
    const unit = Number(a.unit_count) > 0 ? Number(a.unit_count) : 1;
    if (charging) {
      db.prepare(`
        INSERT INTO lesson_instances (class_id, teacher_id, subject, date, period_no, period_type, term, source, source_id, note, unit_count, manual_pay)
        VALUES (?,?,?,?,0,?, '常规', 'course', ?, ?, 1, ?)`)
        .run(classId, a.teacher_id, a.task_subject ?? null, a.date, payType, a.id, a.course_name ?? null, Number(teacherPay));
    } else {
      db.prepare(`
        INSERT INTO lesson_instances (class_id, teacher_id, subject, date, period_no, period_type, term, source, source_id, note, unit_count)
        VALUES (?,?,?,?,0,?, '常规', 'course', ?, ?, ?)`)
        .run(classId, a.teacher_id, a.task_subject ?? null, a.date, payType, a.id, a.course_name ?? null, unit);
    }
    created = 1;
  } else {
    let classId = a.task_grade ? virtualClassIdForGrade(a.task_grade) : null;
    if (!classId) classId = universalVirtualClassId();
    if (!classId) throw new Error('缺少计酬挂靠的虚班，请联系管理员初始化');
    if (charging) {
      db.prepare(`
        INSERT INTO lesson_instances (class_id, teacher_id, subject, date, period_no, period_type, term, source, source_id, note, unit_count, manual_pay)
        VALUES (?,?,?,?,0,?, '常规', 'course', ?, ?, 1, ?)`)
        .run(classId, a.teacher_id, a.task_subject ?? null, a.date, payType, a.id, a.course_name ?? null, Number(teacherPay));
      created = 1;
    } else {
      const isHalf = a.period_type === '竞赛' || a.period_type === '培优';
      if (isHalf) {
        db.prepare(`
          INSERT INTO lesson_instances (class_id, teacher_id, subject, date, period_no, period_type, term, source, source_id, note, unit_count)
          VALUES (?,?,?,?,0,?, '常规', 'course', ?, ?, ?)`)
          .run(classId, a.teacher_id, a.task_subject ?? null, a.date, payType, a.id, a.course_name ?? null, count);
        created = 1;
      } else {
        const insert = db.prepare(`
          INSERT INTO lesson_instances (class_id, teacher_id, subject, date, period_no, period_type, term, source, source_id, note, unit_count)
          VALUES (?,?,?,?,0,?, '常规', 'course', ?, ?, 1)`);
        for (let i = 0; i < count; i++) {
          insert.run(classId, a.teacher_id, a.task_subject ?? null, a.date, payType, a.id, a.course_name ?? null);
        }
        created = count;
      }
    }
  }
  return created;
}

router.patch('/applications/:id/review', authRequired, roleRequired(...REVIEW_ROLES), (req, res) => {
  const id = Number(req.params.id);
  const a = db.prepare(`
    SELECT a.*, t.period_type, t.pay_mode, t.subject AS task_subject, t.grade AS task_grade
    FROM applications a JOIN application_tasks t ON t.id = a.task_id
    WHERE a.id = ?`).get(id);
  if (!a) return res.status(404).json({ ok: false, error: '申报记录不存在' });
  const { approved, period_type, charge_amount, teacher_pay } = req.body || {};
  const status = approved ? 'approved' : 'rejected';

  // 固定折算：审核时可覆盖折算档位（教务主任按实际监考时长手工选档）。仅固定折算且提供有效字典名时生效。
  let payType = a.period_type;
  if ((a.pay_mode === '固定折算' || a.pay_mode === '折算') && period_type) {
    const name = String(period_type).trim();
    if (db.prepare('SELECT 1 FROM period_type_coefficients WHERE name = ?').get(name)) {
      payType = name;
    }
  }

  // 收费课：审核通过时人工输入「学生缴费」与「老师课酬」两个金额，二者相互独立。
  const charging = !!a.is_charge;
  if (approved && charging) {
    const fee = Number(charge_amount);
    const tpay = Number(teacher_pay);
    if (!Number.isFinite(fee) || fee < 0) return res.status(400).json({ ok: false, error: '请填写学生缴费金额' });
    if (!Number.isFinite(tpay) || tpay < 0) return res.status(400).json({ ok: false, error: '请填写老师课酬金额' });
  }

  db.prepare('UPDATE applications SET status = ?, reviewed_by = ?, reviewed_at = datetime(\'now\',\'localtime\'), charge_amount = ?, teacher_pay = ? WHERE id = ?')
    .run(status, req.user.id, charging && approved ? Number(charge_amount) : null, charging && approved ? Number(teacher_pay) : null, id);

  // 审核通过：生成上课记录计酬
  let created = 0;
  if (approved) {
    try {
      created = applyCoursePayroll(a, { payType, teacherPay: teacher_pay });
    } catch (e) {
      return res.status(400).json({ ok: false, error: e.message });
    }
  }

  logAudit(req.user.id, 'review_application', `applications:${id}`, `审核课程申报 ${status}${created ? `，生成上课记录 ${created} 条` : ''}`);
  return res.json({ ok: true, data: { id, status, created_instances: created } });
});

// 修改已通过的课程申报：可改上课日期、收费金额（学生缴费/老师课酬）、学生名单。
// 改后删除旧计酬记录，按新字段重建（保证统计/财务与申报一致）。
router.patch('/applications/:id/edit', authRequired, roleRequired(...DIRECTOR_ROLES), (req, res) => {
  const id = Number(req.params.id);
  const a = db.prepare(`
    SELECT a.*, t.period_type, t.pay_mode, t.subject AS task_subject, t.grade AS task_grade
    FROM applications a JOIN application_tasks t ON t.id = a.task_id
    WHERE a.id = ?`).get(id);
  if (!a) return res.status(404).json({ ok: false, error: '申报记录不存在' });
  if (a.status !== 'approved') return res.status(400).json({ ok: false, error: '仅已通过的记录可修改' });

  const { date, charge_amount, teacher_pay, students } = req.body || {};
  const charging = !!a.is_charge;

  // 上课日期：可选，改了才更新
  const nextDate = date !== undefined ? String(date).trim() : a.date;
  if (!nextDate || !/^\d{4}-\d{2}-\d{2}$/.test(nextDate)) {
    return res.status(400).json({ ok: false, error: '请提供有效的上课日期' });
  }

  // 收费金额：收费课可改，非收费课忽略
  let nextFee = a.charge_amount, nextPay = a.teacher_pay;
  if (charging && (charge_amount !== undefined || teacher_pay !== undefined)) {
    const fee = charge_amount !== undefined ? Number(charge_amount) : a.charge_amount;
    const tpay = teacher_pay !== undefined ? Number(teacher_pay) : a.teacher_pay;
    if (!Number.isFinite(fee) || fee < 0) return res.status(400).json({ ok: false, error: '请填写学生缴费金额' });
    if (!Number.isFinite(tpay) || tpay < 0) return res.status(400).json({ ok: false, error: '请填写老师课酬金额' });
    nextFee = fee; nextPay = tpay;
  }

  // 学生名单：收费课可改（存 form_data.students）
  let nextFormData = a.form_data;
  if (students !== undefined) {
    const list = Array.isArray(students) ? students.map((s) => String(s).trim()).filter(Boolean) : [];
    let fd = {};
    try { fd = typeof a.form_data === 'string' ? JSON.parse(a.form_data) : (a.form_data || {}); } catch { fd = {}; }
    fd.students = list;
    nextFormData = JSON.stringify(fd);
  }

  // 事务：删旧计酬 → 更新申报 → 重建计酬
  const applyWithNew = { ...a, date: nextDate, charge_amount: nextFee, teacher_pay: nextPay, form_data: nextFormData };
  db.exec('BEGIN');
  try {
    const removed = db.prepare('DELETE FROM lesson_instances WHERE source = ? AND source_id = ?').run('course', id);
    db.prepare('UPDATE applications SET date = ?, charge_amount = ?, teacher_pay = ?, form_data = ? WHERE id = ?')
      .run(nextDate, charging ? nextFee : null, charging ? nextPay : null, nextFormData, id);
    let created = 0;
    try {
      created = applyCoursePayroll(applyWithNew, { payType: a.period_type, teacherPay: nextPay });
    } catch (e) {
      db.exec('ROLLBACK');
      return res.status(400).json({ ok: false, error: e.message });
    }
    db.exec('COMMIT');
    logAudit(req.user.id, 'edit_application', `applications:${id}`, `修改已通过课程申报（删 ${removed.changes} 条计酬记录，重建 ${created} 条）`);
    return res.json({ ok: true, data: { id, removed_instances: removed.changes, created_instances: created } });
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
});

// 撤回已通过的课程申报：状态置 withdrawn，联动删除已生成上课记录
router.patch('/applications/:id/withdraw', authRequired, roleRequired(...DIRECTOR_ROLES), (req, res) => {
  const id = Number(req.params.id);
  const a = db.prepare('SELECT * FROM applications WHERE id = ?').get(id);
  if (!a) return res.status(404).json({ ok: false, error: '申报记录不存在' });
  if (a.status !== 'approved') return res.status(400).json({ ok: false, error: '仅已通过的记录可撤回' });

  const removed = db.prepare('DELETE FROM lesson_instances WHERE source = ? AND source_id = ?').run('course', id);
  db.prepare('UPDATE applications SET status = \'withdrawn\', reviewed_by = ?, reviewed_at = datetime(\'now\',\'localtime\') WHERE id = ?')
    .run(req.user.id, id);
  logAudit(req.user.id, 'withdraw_application', `applications:${id}`, `撤回课程申报（联动删除上课记录 ${removed.changes} 条）`);
  return res.json({ ok: true, data: { id, status: 'withdrawn', removed_instances: removed.changes } });
});

// 删除课程申报：联动删除已生成的上课记录 + 附件
router.delete('/applications/:id', authRequired, roleRequired(...DIRECTOR_ROLES), (req, res) => {
  const id = Number(req.params.id);
  const a = db.prepare('SELECT * FROM applications WHERE id = ?').get(id);
  if (!a) return res.status(404).json({ ok: false, error: '申报记录不存在' });

  const removed = db.prepare('DELETE FROM lesson_instances WHERE source = ? AND source_id = ?').run('course', id);
  // 删除附件文件 + 记录
  const atts = db.prepare('SELECT stored_path FROM application_attachments WHERE application_id = ?').all(id);
  for (const f of atts) { try { fs.unlinkSync(path.join(UPLOAD_DIR, f.stored_path)); } catch { /* 忽略 */ } }
  db.prepare('DELETE FROM application_attachments WHERE application_id = ?').run(id);
  db.prepare('DELETE FROM applications WHERE id = ?').run(id);
  logAudit(req.user.id, 'delete_application', `applications:${id}`, `删除课程申报（联动删除上课记录 ${removed.changes} 条）`);
  return res.json({ ok: true, data: { id, removed_instances: removed.changes } });
});

// 删除课程任务：级联删除该课程下所有填报记录、其生成的上课记录、附件，再删课程本身。
router.delete('/tasks/:taskId', authRequired, roleRequired(...DIRECTOR_ROLES), (req, res) => {
  const taskId = Number(req.params.taskId);
  const task = db.prepare('SELECT * FROM application_tasks WHERE id = ?').get(taskId);
  if (!task) return res.status(404).json({ ok: false, error: '课程不存在' });

  // 该课程下所有填报记录
  const apps = db.prepare('SELECT id FROM applications WHERE task_id = ?').all(taskId);
  let removedInstances = 0;
  let removedAtts = 0;
  for (const a of apps) {
    // 删生成的上课记录
    removedInstances += db.prepare('DELETE FROM lesson_instances WHERE source = ? AND source_id = ?').run('course', a.id).changes;
    // 删附件文件 + 记录
    const atts = db.prepare('SELECT stored_path FROM application_attachments WHERE application_id = ?').all(a.id);
    for (const f of atts) { try { fs.unlinkSync(path.join(UPLOAD_DIR, f.stored_path)); } catch { /* 忽略 */ } }
    removedAtts += db.prepare('DELETE FROM application_attachments WHERE application_id = ?').run(a.id).changes;
  }
  const removedApps = db.prepare('DELETE FROM applications WHERE task_id = ?').run(taskId).changes;
  db.prepare('DELETE FROM application_tasks WHERE id = ?').run(taskId);

  logAudit(req.user.id, 'delete_application_task', `application_tasks:${taskId}`, `删除课程「${task.title}」（联动删除填报 ${removedApps} 条、上课记录 ${removedInstances} 条、附件 ${removedAtts} 个）`);
  return res.json({ ok: true, data: { id: taskId, removed_apps: removedApps, removed_instances: removedInstances, removed_attachments: removedAtts } });
});

export default router;
