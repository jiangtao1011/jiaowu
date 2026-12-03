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

// 某类型的单价（按次计酬）/系数（折算），用于自动算 delta_pay。
// grade 直接参与覆盖价命中（表单年级 > class_id 推导），不再依赖 class_id 空值回退。
function unitPayOf(ctx, period_type, grade) {
  if (ctx.periodTypePays.has(period_type)) {
    return ctx.gradePayOf(period_type, grade) ?? ctx.periodTypePays.get(period_type) ?? 0;
  }
  return 0; // 折算类型/正课不计钱
}

// period_type 是否合法：正课 或 在按次计酬/折算类型字典中
function isValidPeriodType(ctx, period_type) {
  return period_type === '正课' || ctx.periodTypePays.has(period_type) || ctx.periodTypeCoefs.has(period_type);
}

// effective_date 是否落在某个已归档（固化）快照区间内；返回命中的快照信息，否则 null
function archivedRangeOf(date) {
  return db.prepare(
    'SELECT id, from_date, to_date FROM payroll_snapshots WHERE from_date <= ? AND to_date >= ? LIMIT 1'
  ).get(date, date) ?? null;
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
  const { teacher_id, period_type, subject, grade, class_id, date, delta_count, reason, effective_date } = req.body || {};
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

  const ctx = loadContext();
  const ptype = String(period_type).trim();
  if (!isValidPeriodType(ctx, ptype)) return res.status(400).json({ ok: false, error: '课务类型无效，请从系统类型中选择' });

  // 生效日期若落在已归档（固化）周期内，禁止追溯，避免改变已归档月份计酬
  const arch = archivedRangeOf(effective_date);
  if (arch) return res.status(400).json({ ok: false, error: `生效日期落在已归档周期 ${arch.from_date}~${arch.to_date}，不可追溯更正` });

  // 年级：表单 grade 优先，否则从 class_id 推导（用于按次计酬类型的年级覆盖价）
  const resolvedGrade = grade ? String(grade).trim() || null : (class_id ? ctx.gradeOf(Number(class_id)) : null);

  // 自动算 delta_pay（按次计酬类型 = 差额 × 单价；折算类型/正课 = 0）。
  // 不接收前端显式传入（若传了也忽略），保证订单金额与实际抵扣金额一致。
  const autoPay = unitPayOf(ctx, ptype, resolvedGrade);
  const dp = Math.round(dc * autoPay * 100) / 100;

  const status = isAdmin ? 'approved' : 'pending';

  const info = db.prepare(`
    INSERT INTO correction_orders (teacher_id, period_type, subject, grade, class_id, date, delta_count, delta_pay, reason, effective_date, status, filled_by, reviewed_by, reviewed_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(tid, ptype, subject || null, resolvedGrade, class_id ? Number(class_id) : null,
      date, dc, dp, String(reason).trim(), effective_date, status,
      req.user.id, isAdmin ? req.user.id : null, isAdmin ? new Date().toISOString() : null);

  const cid = Number(info.lastInsertRowid);
  if (status === 'approved') {
    const full = db.prepare('SELECT * FROM correction_orders WHERE id = ?').get(cid);
    const instId = createNegativeInstance(full);
    db.prepare('UPDATE correction_orders SET instance_id = ? WHERE id = ?').run(instId, cid);
  }

  logAudit(req.user.id, 'create_correction', `correction_orders:${cid}`, `课务更正（${ptype} ${date}，差额 ${dc} 节/${dp} 元，${status}）`);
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
  if (approved) {
    // 通过前复查归档区间（新建后到审核期间可能被归档）
    const arch = archivedRangeOf(c.effective_date);
    if (arch) return res.status(400).json({ ok: false, error: `生效日期落在已归档周期 ${arch.from_date}~${arch.to_date}，不可追溯更正` });
    // 按当前单价重算 delta_pay，保证订单金额与实际抵扣一致（价格可能在待审期间调整）
    const ctx = loadContext();
    const resolvedGrade = c.grade || (c.class_id ? ctx.gradeOf(c.class_id) : null);
    const autoPay = unitPayOf(ctx, c.period_type, resolvedGrade);
    const dp = Math.round(c.delta_count * autoPay * 100) / 100;
    db.prepare('UPDATE correction_orders SET delta_pay = ? WHERE id = ?').run(dp, id);
  }
  db.prepare("UPDATE correction_orders SET status = ?, reviewed_by = ?, reviewed_at = datetime('now','localtime') WHERE id = ?").run(status, req.user.id, id);
  if (approved) {
    const instId = createNegativeInstance(c);
    db.prepare('UPDATE correction_orders SET instance_id = ? WHERE id = ?').run(instId, id);
  }
  logAudit(req.user.id, 'review_correction', `correction_orders:${id}`, `审核课务更正 ${status}`);
  return res.json({ ok: true, data: { id, status } });
});

// 撤销 / 撤回更正。
// - 教师：只能撤回自己「待审核」的单（改为 withdrawn，不生成抵扣记录）。
// - 管理员/教务主任：撤销「已生效」单（删除负数记录还原），或撤回「待审核」单。
router.delete('/:id', (req, res) => {
  const id = Number(req.params.id);
  const c = db.prepare('SELECT * FROM correction_orders WHERE id = ?').get(id);
  if (!c) return res.status(404).json({ ok: false, error: '更正单不存在' });

  const isDirector = DIRECTOR_ROLES.includes(req.user.role);
  const isTeacher = req.user.role === '教师';
  const isFiller = c.filled_by != null && c.filled_by === req.user.id;

  // 教师撤回：仅限本人 + pending
  if (isTeacher) {
    if (!isFiller) return res.status(403).json({ ok: false, error: '只能撤回自己发起的更正' });
    if (c.status !== 'pending') return res.status(400).json({ ok: false, error: '只有待审核的更正才能撤回' });
    db.prepare("UPDATE correction_orders SET status = 'withdrawn' WHERE id = ?").run(id);
    logAudit(req.user.id, 'withdraw_correction', `correction_orders:${id}`, '教师撤回课务更正');
    return res.json({ ok: true, data: { id, status: 'withdrawn' } });
  }

  // 其余角色（教务员等）无撤销权限
  if (!isDirector) return res.status(403).json({ ok: false, error: '无权限撤销更正' });

  // 管理员/教务主任：已生效→撤销（删记录还原）；待审核→撤回
  if (c.status === 'approved') {
    if (c.instance_id) db.prepare('DELETE FROM lesson_instances WHERE id = ?').run(c.instance_id);
    db.prepare("UPDATE correction_orders SET status = 'withdrawn' WHERE id = ?").run(id);
    logAudit(req.user.id, 'withdraw_correction', `correction_orders:${id}`, '撤销课务更正');
    return res.json({ ok: true, data: { id, status: 'withdrawn' } });
  }
  if (c.status === 'pending') {
    db.prepare("UPDATE correction_orders SET status = 'withdrawn' WHERE id = ?").run(id);
    logAudit(req.user.id, 'withdraw_correction', `correction_orders:${id}`, '撤回待审课务更正');
    return res.json({ ok: true, data: { id, status: 'withdrawn' } });
  }
  return res.status(400).json({ ok: false, error: '该更正单已处理，无法撤销' });
});

export default router;
