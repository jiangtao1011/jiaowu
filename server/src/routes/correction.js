// 课务更正：对「原申报记录之外」的课务（某日某类的晚自习/答疑/正课等）做差额更正。
// 自由登记：教师 + 类型 + 日期 + 差额（正补负扣）+ 原因 + 生效日期。
// 审核通过时生成一条负数 lesson_instances（source='correction'），统计区间覆盖生效日期时单期抵扣。
import { Router } from 'express';
import { db, logAudit } from '../db.js';
import { authRequired, roleRequired, DIRECTOR_ROLES, CLERK_ROLES } from '../auth.js';
import { loadContext } from '../context.js';
import { visibleTeacherIds } from '../scope.js';

const router = Router();
router.use(authRequired);

const APPLY_ROLES = [...CLERK_ROLES, '教师'];

// 某类型的单价（按次计酬）/系数（折算），用于自动算 delta_pay
function unitPayOf(ctx, period_type, class_id) {
  if (ctx.periodTypePays.has(period_type)) {
    return ctx.gradePayOf(period_type, ctx.gradeOf(class_id)) ?? ctx.periodTypePays.get(period_type) ?? 0;
  }
  return 0; // 折算类型/正课不计钱
}

// 生成负数 lesson_instances（source=correction）
function createNegativeInstance(c) {
  const ctx = loadContext();
  // class_id 为空时挂虚班（年级虚班 > 通用虚班），避免 NOT NULL 约束
  let classId = c.class_id;
  if (!classId) {
    if (c.grade) classId = db.prepare('SELECT id FROM classes WHERE is_virtual = 1 AND grade = ?').get(c.grade)?.id ?? null;
    if (!classId) classId = db.prepare("SELECT id FROM classes WHERE is_virtual = 1 AND grade IS NULL LIMIT 1").get()?.id ?? null;
  }
  // 按次计酬类型：存 unit_count=delta_count，computePay 自然算负课酬
  if (ctx.periodTypePays.has(c.period_type)) {
    const info = db.prepare(`
      INSERT INTO lesson_instances (class_id, teacher_id, subject, date, period_no, period_type, term, source, source_id, note, unit_count)
      VALUES (?,?,?,?,0,?, '常规', 'correction', ?, ?, ?)`)
      .run(classId, c.teacher_id, c.subject, c.effective_date, c.period_type, c.id, `更正：${c.reason}`, c.delta_count);
    return Number(info.lastInsertRowid);
  }
  // 折算类型/正课：只计折算课时（不计钱），unit_count=delta_count
  const info = db.prepare(`
    INSERT INTO lesson_instances (class_id, teacher_id, subject, date, period_no, period_type, term, source, source_id, note, unit_count)
    VALUES (?,?,?,?,0,?, '常规', 'correction', ?, ?, ?)`)
    .run(classId, c.teacher_id, c.subject, c.effective_date, c.period_type, c.id, `更正：${c.reason}`, c.delta_count);
  return Number(info.lastInsertRowid);
}

// 列表（管理员看全部，教师看自己）
router.get('/', (req, res) => {
  const scope = visibleTeacherIds(req.user);
  let sql = `
    SELECT c.*, t.name AS teacher_name, fu.name AS filled_by_name, ru.name AS reviewed_by_name
    FROM correction_orders c
    LEFT JOIN teachers t ON t.id = c.teacher_id
    LEFT JOIN users fu ON fu.id = c.filled_by
    LEFT JOIN users ru ON ru.id = c.reviewed_by
    WHERE 1=1`;
  const params = [];
  if (scope) {
    const ph = scope.map(() => '?').join(',');
    sql += ` AND c.teacher_id IN (${ph})`;
    params.push(...scope);
  }
  sql += ' ORDER BY c.id DESC';
  return res.json({ ok: true, data: db.prepare(sql).all(...params) });
});

// 新建更正（管理员直接生效；教师申请）
router.post('/', roleRequired(...APPLY_ROLES), (req, res) => {
  const { teacher_id, period_type, subject, grade, class_id, date, delta_count, delta_pay, reason, effective_date } = req.body || {};
  const isAdmin = DIRECTOR_ROLES.includes(req.user.role) || CLERK_ROLES.includes(req.user.role);
  // 教师角色：强制绑定本人，忽略前端传入的 teacher_id（防绕过）
  const tid = isAdmin ? Number(teacher_id) : (req.user.teacher_id ? Number(req.user.teacher_id) : null);
  if (!tid || !db.prepare('SELECT id FROM teachers WHERE id = ?').get(tid)) return res.status(400).json({ ok: false, error: '请选择教师' });
  if (!period_type || !String(period_type).trim()) return res.status(400).json({ ok: false, error: '请选择课务类型' });
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ ok: false, error: '请填写被更正的课务日期' });
  if (!effective_date || !/^\d{4}-\d{2}-\d{2}$/.test(effective_date)) return res.status(400).json({ ok: false, error: '请填写生效日期' });
  if (!reason || !String(reason).trim()) return res.status(400).json({ ok: false, error: '请填写更正原因' });
  const dc = Number(delta_count);
  if (!Number.isFinite(dc) || dc === 0) return res.status(400).json({ ok: false, error: '节数差额不能为 0' });

  // 自动算 delta_pay（按次计酬类型 = 差额 × 单价；折算类型 = 0），可被显式传入覆盖
  const ctx = loadContext();
  const autoPay = unitPayOf(ctx, String(period_type).trim(), class_id ? Number(class_id) : null);
  const dp = delta_pay !== undefined && delta_pay !== null && delta_pay !== ''
    ? Number(delta_pay)
    : Math.round(dc * autoPay * 100) / 100;

  const status = isAdmin ? 'approved' : 'pending';

  const info = db.prepare(`
    INSERT INTO correction_orders (teacher_id, period_type, subject, grade, class_id, date, delta_count, delta_pay, reason, effective_date, status, filled_by, reviewed_by, reviewed_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(tid, String(period_type).trim(), subject || null, grade || null, class_id ? Number(class_id) : null,
      date, dc, dp, String(reason).trim(), effective_date, status,
      req.user.id, isAdmin ? req.user.id : null, isAdmin ? new Date().toISOString() : null);

  const cid = Number(info.lastInsertRowid);
  if (status === 'approved') {
    const full = db.prepare('SELECT * FROM correction_orders WHERE id = ?').get(cid);
    const instId = createNegativeInstance(full);
    db.prepare('UPDATE correction_orders SET instance_id = ? WHERE id = ?').run(instId, cid);
  }

  logAudit(req.user.id, 'create_correction', `correction_orders:${cid}`, `课务更正（${period_type} ${date}，差额 ${dc} 节/${dp} 元，${status}）`);
  return res.json({ ok: true, data: { id: cid, status } });
});

// 审核教师申请
router.patch('/:id/review', roleRequired(...DIRECTOR_ROLES), (req, res) => {
  const id = Number(req.params.id);
  const c = db.prepare('SELECT * FROM correction_orders WHERE id = ?').get(id);
  if (!c) return res.status(404).json({ ok: false, error: '更正单不存在' });
  if (c.status !== 'pending') return res.status(400).json({ ok: false, error: '该更正单已处理' });
  const { approved } = req.body || {};
  const status = approved ? 'approved' : 'rejected';
  db.prepare("UPDATE correction_orders SET status = ?, reviewed_by = ?, reviewed_at = datetime('now','localtime') WHERE id = ?").run(status, req.user.id, id);
  if (approved) {
    const instId = createNegativeInstance(c);
    db.prepare('UPDATE correction_orders SET instance_id = ? WHERE id = ?').run(instId, id);
  }
  logAudit(req.user.id, 'review_correction', `correction_orders:${id}`, `审核课务更正 ${status}`);
  return res.json({ ok: true, data: { id, status } });
});

// 撤销更正
router.delete('/:id', roleRequired(...DIRECTOR_ROLES), (req, res) => {
  const id = Number(req.params.id);
  const c = db.prepare('SELECT * FROM correction_orders WHERE id = ?').get(id);
  if (!c) return res.status(404).json({ ok: false, error: '更正单不存在' });
  if (c.instance_id) db.prepare('DELETE FROM lesson_instances WHERE id = ?').run(c.instance_id);
  db.prepare("UPDATE correction_orders SET status = 'withdrawn' WHERE id = ?").run(id);
  logAudit(req.user.id, 'withdraw_correction', `correction_orders:${id}`, `撤销课务更正`);
  return res.json({ ok: true, data: { id, status: 'withdrawn' } });
});

export default router;
