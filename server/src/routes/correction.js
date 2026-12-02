// 课务更正：误报/错报的已计酬课务，用「差额」在下一未归档周期单期抵扣。
// 核心：审核通过时生成一条负数 lesson_instances（unit_count = delta_count），
// 统计区间覆盖 effective_date 时自然扣减；撤销更正单时删除负数记录还原。
import { Router } from 'express';
import { db, logAudit } from '../db.js';
import { authRequired, roleRequired, DIRECTOR_ROLES, CLERK_ROLES } from '../auth.js';
import { loadContext } from '../context.js';
import { visibleTeacherIds } from '../scope.js';

const router = Router();
router.use(authRequired);

// 可发起更正的：管理员/教务主任（直接）+ 教师（申请）
const APPLY_ROLES = [...CLERK_ROLES, '教师'];

// 按 source_type 查原申报记录，返回 { teacher_id, period_type, subject, class_id, grade }
function resolveSource(source_type, source_id) {
  const sid = Number(source_id);
  if (source_type === 'qna') {
    const r = db.prepare('SELECT * FROM qna_lessons WHERE id = ?').get(sid);
    if (!r) return { error: '原课时申报记录不存在' };
    if (r.status !== 'approved') return { error: '原申报尚未通过，不能更正' };
    return { teacher_id: r.teacher_id, period_type: r.period_type, subject: r.subject, class_id: r.class_id, grade: r.grade };
  }
  if (source_type === 'course') {
    const r = db.prepare('SELECT * FROM applications WHERE id = ?').get(sid);
    if (!r) return { error: '原课程申报记录不存在' };
    if (r.status !== 'approved') return { error: '原申报尚未通过，不能更正' };
    const task = db.prepare('SELECT period_type, subject FROM application_tasks WHERE id = ?').get(r.task_id);
    return { teacher_id: r.teacher_id, period_type: task?.period_type || '正课', subject: r.subject || task?.subject, class_id: r.class_id, grade: null };
  }
  if (source_type === 'duty') {
    const r = db.prepare('SELECT * FROM duty_assignments WHERE id = ?').get(sid);
    if (!r) return { error: '原值日排班不存在' };
    return { teacher_id: r.teacher_id, period_type: '值日', subject: '值日', class_id: null, grade: r.grade };
  }
  return { error: '无效的原记录类型' };
}

// 生成负数 lesson_instances（source=correction），返回 instance_id
function createNegativeInstance(c) {
  const ctx = loadContext();
  // 值日：课酬来自 manual_pay 档位，负数记录存 manual_pay = delta_pay，unit_count = 1
  if (c.period_type === '值日') {
    const info = db.prepare(`
      INSERT INTO lesson_instances (class_id, teacher_id, subject, date, period_no, period_type, term, source, source_id, note, unit_count, manual_pay)
      VALUES (?,?,?,?,0,?, '常规', 'correction', ?, ?, 1, ?)`)
      .run(c.class_id, c.teacher_id, c.subject, c.effective_date, c.period_type, c.id, `更正：${c.reason}`, c.delta_pay);
    return Number(info.lastInsertRowid);
  }
  // 其它类型：unit_count = delta_count（可为负），computePay 自然算负数课酬/折算
  const info = db.prepare(`
    INSERT INTO lesson_instances (class_id, teacher_id, subject, date, period_no, period_type, term, source, source_id, note, unit_count)
    VALUES (?,?,?,?,0,?, '常规', 'correction', ?, ?, ?)`)
    .run(c.class_id, c.teacher_id, c.subject, c.effective_date, c.period_type, c.id, `更正：${c.reason}`, c.delta_count);
  return Number(info.lastInsertRowid);
}

// 列表（管理员看全部，教师看自己的申请）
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

// 新建更正（管理员/教务主任直接生效；教师发起申请）
router.post('/', roleRequired(...APPLY_ROLES), (req, res) => {
  const { source_type, source_id, delta_count, delta_pay, reason, effective_date } = req.body || {};
  const src = resolveSource(source_type, source_id);
  if (src.error) return res.status(400).json({ ok: false, error: src.error });
  if (!reason || !String(reason).trim()) return res.status(400).json({ ok: false, error: '请填写更正原因' });
  if (!effective_date || !/^\d{4}-\d{2}-\d{2}$/.test(effective_date)) return res.status(400).json({ ok: false, error: '请填写生效日期（YYYY-MM-DD）' });
  const dc = Number(delta_count);
  const dp = Number(delta_pay ?? 0);
  if (!Number.isFinite(dc) || dc === 0) return res.status(400).json({ ok: false, error: '节数差额不能为 0' });
  if (!Number.isFinite(dp)) return res.status(400).json({ ok: false, error: '课酬差额无效' });

  // 教师发起 → pending 待审；管理员/教务主任 → 直接 approved
  const isAdmin = DIRECTOR_ROLES.includes(req.user.role) || CLERK_ROLES.includes(req.user.role);
  const status = isAdmin ? 'approved' : 'pending';

  const info = db.prepare(`
    INSERT INTO correction_orders (source_type, source_id, teacher_id, period_type, subject, class_id, delta_count, delta_pay, reason, effective_date, status, filled_by, reviewed_by, reviewed_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(source_type, Number(source_id), src.teacher_id, src.period_type, src.subject ?? null, src.class_id ?? null,
      dc, dp, String(reason).trim(), effective_date, status,
      req.user.id, isAdmin ? req.user.id : null, isAdmin ? new Date().toISOString() : null);

  const cid = Number(info.lastInsertRowid);

  // 管理员直接生效：生成负数记录
  if (status === 'approved') {
    const full = db.prepare('SELECT * FROM correction_orders WHERE id = ?').get(cid);
    const instId = createNegativeInstance(full);
    db.prepare('UPDATE correction_orders SET instance_id = ? WHERE id = ?').run(instId, cid);
  }

  logAudit(req.user.id, 'create_correction', `correction_orders:${cid}`, `课务更正（${source_type}:${source_id}，差额 ${dc} 节/${dp} 元，${status}）`);
  return res.json({ ok: true, data: { id: cid, status } });
});

// 审核教师申请（教务主任）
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

// 撤销更正（管理员）：删除负数记录 + 状态置 withdrawn
router.delete('/:id', roleRequired(...DIRECTOR_ROLES), (req, res) => {
  const id = Number(req.params.id);
  const c = db.prepare('SELECT * FROM correction_orders WHERE id = ?').get(id);
  if (!c) return res.status(404).json({ ok: false, error: '更正单不存在' });
  if (c.instance_id) {
    db.prepare('DELETE FROM lesson_instances WHERE id = ?').run(c.instance_id);
  }
  db.prepare("UPDATE correction_orders SET status = 'withdrawn' WHERE id = ?").run(id);
  logAudit(req.user.id, 'withdraw_correction', `correction_orders:${id}`, `撤销课务更正`);
  return res.json({ ok: true, data: { id, status: 'withdrawn' } });
});

export default router;
