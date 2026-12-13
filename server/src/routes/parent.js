import { Router } from 'express';
import crypto from 'node:crypto';
import svgCaptcha from 'svg-captcha';
import { db } from '../db.js';

const router = Router();

// 解析 JSON 字段，容错
function parseJSON(v, fallback) {
  if (v == null) return fallback;
  if (typeof v === 'object') return v;
  try { return JSON.parse(v); } catch { return fallback; }
}

// ===== 家长私人定制申请：免登录公开接口 =====
// 安全边界：仅三个只做「查老师(脱敏) / 出验证码 / 提交申请」的接口，无任何业务数据写入之外的能力。

// 图形验证码（内存态，单进程部署够用；TTL 5 分钟，提交后立即失效）
const captchas = new Map(); // id -> { text, expires }

function genCaptcha() {
  const c = svgCaptcha.create({ size: 4, noise: 2, ignoreChars: '0o1ilI', width: 120, height: 40, fontSize: 42 });
  const id = crypto.randomBytes(8).toString('hex');
  captchas.set(id, { text: c.text.toLowerCase(), expires: Date.now() + 5 * 60 * 1000 });
  // 清理过期项
  for (const [k, v] of captchas) if (v.expires < Date.now()) captchas.delete(k);
  return { id, svg: c.data };
}

// 简单频率限制：同一手机号 1 分钟内 1 次（内存计数）
const phoneSubmits = new Map(); // phone -> 最近提交时间戳

// 家长搜索教师：只返回 id/name/subject（脱敏，不含手机号）
// 支持按学科过滤（subject 参数）：指定学科后只列任教该学科的老师
router.get('/teachers', (req, res) => {
  const q = String(req.query.q || '').trim();
  const subj = String(req.query.subject || '').trim();
  let rows;
  if (subj) {
    rows = q
      ? db.prepare("SELECT id, name, subject FROM teachers WHERE active = 1 AND subject = ? AND name LIKE ? ORDER BY name LIMIT 20")
          .all(subj, `%${q}%`)
      : db.prepare("SELECT id, name, subject FROM teachers WHERE active = 1 AND subject = ? ORDER BY name LIMIT 50").all(subj);
  } else {
    rows = q
      ? db.prepare("SELECT id, name, subject FROM teachers WHERE active = 1 AND name LIKE ? ORDER BY name LIMIT 20")
          .all(`%${q}%`)
      : db.prepare("SELECT id, name, subject FROM teachers WHERE active = 1 ORDER BY name LIMIT 50").all();
  }
  return res.json({ ok: true, data: rows });
});

// 生成图形验证码
router.get('/captcha', (req, res) => {
  return res.json({ ok: true, data: genCaptcha() });
});

// 提交私人定制申请
router.post('/custom-requests', (req, res) => {
  const { student_name, parent_name, parent_phone, subject, teacher_id, period_type, lesson_count, note, captcha_id, captcha_text } = req.body || {};

  // 校验验证码
  const cap = captchas.get(captcha_id);
  if (!cap) return res.status(400).json({ ok: false, error: '验证码已过期，请刷新重试' });
  if (cap.expires < Date.now()) { captchas.delete(captcha_id); return res.status(400).json({ ok: false, error: '验证码已过期，请刷新重试' }); }
  if (String(captcha_text || '').trim().toLowerCase() !== cap.text) {
    captchas.delete(captcha_id); // 一次性，答错也作废，防暴力
    return res.status(400).json({ ok: false, error: '验证码不正确' });
  }
  captchas.delete(captcha_id);

  // 字段校验
  const name = String(student_name || '').trim();
  if (!name) return res.status(400).json({ ok: false, error: '请填写学生姓名' });
  const phone = String(parent_phone || '').trim();
  if (!/^1[3-9]\d{9}$/.test(phone)) return res.status(400).json({ ok: false, error: '请填写正确的 11 位手机号' });
  const subj = String(subject || '').trim();
  if (!subj) return res.status(400).json({ ok: false, error: '请选择学科' });
  const tid = Number(teacher_id);
  if (!tid) return res.status(400).json({ ok: false, error: '请指定老师' });
  const teacher = db.prepare('SELECT id, name, subject FROM teachers WHERE id = ? AND active = 1').get(tid);
  if (!teacher) return res.status(400).json({ ok: false, error: '指定的老师不存在或已停用' });
  // 学科匹配校验：指定老师必须任教所选学科（家长端已按学科过滤，这里兜底防绕过）
  if (teacher.subject !== subj) {
    return res.status(400).json({ ok: false, error: `所选学科与老师不匹配（${teacher.name} 任教 ${teacher.subject || '未设学科'}）` });
  }
  const ptype = ['一对一', '一对二', '一对多'].includes(period_type) ? period_type : '一对一';
  // 申请上课次数（正整数）
  const cnt = Math.max(1, Math.min(200, Math.floor(Number(lesson_count) || 1)));

  // 频率限制：同一手机号 1 分钟内 1 次
  const now = Date.now();
  const last = phoneSubmits.get(phone);
  if (last && now - last < 60 * 1000) {
    return res.status(429).json({ ok: false, error: '提交过于频繁，请稍后再试' });
  }
  phoneSubmits.set(phone, now);
  for (const [k, v] of phoneSubmits) if (now - v > 5 * 60 * 1000) phoneSubmits.delete(k);

  const info = db.prepare(`
    INSERT INTO parent_custom_requests
      (student_name, parent_name, parent_phone, subject, teacher_id, period_type, lesson_count, note)
    VALUES (?,?,?,?,?,?,?,?)`)
    .run(name, String(parent_name || '').trim() || null, phone, subj, tid, ptype,
      cnt, String(note || '').trim() || null);

  return res.json({ ok: true, data: { id: Number(info.lastInsertRowid), status: 'pending' } });
});

// ===== 家长确认（老师发起的一对二/一对多）=====

// 确认页：返回计划信息 + 学生名单 + 已确认情况
router.get('/confirm/:token', (req, res) => {
  const task = db.prepare("SELECT id, title, period_type, subject, status, student_list FROM application_tasks WHERE share_token = ? AND source = 'teacher'").get(req.params.token);
  if (!task) return res.status(404).json({ ok: false, error: '链接不存在或已失效' });
  if (task.status === 'rejected') return res.status(410).json({ ok: false, error: '该计划已被驳回' });
  const students = parseJSON(task.student_list, []);
  const confirmed = db.prepare('SELECT student_name FROM teacher_custom_confirmations WHERE task_id = ?').all(task.id).map((r) => r.student_name);
  return res.json({ ok: true, data: { task_id: task.id, title: task.title, period_type: task.period_type, subject: task.subject, status: task.status, students, confirmed } });
});

// 家长确认：选学生名 + 填姓名手机号
router.post('/confirm/:token', (req, res) => {
  const task = db.prepare("SELECT * FROM application_tasks WHERE share_token = ? AND source = 'teacher'").get(req.params.token);
  if (!task) return res.status(404).json({ ok: false, error: '链接不存在或已失效' });
  if (task.status === 'rejected') return res.status(410).json({ ok: false, error: '该计划已被驳回' });
  if (task.status !== 'approved') return res.status(400).json({ ok: false, error: '该计划尚未开放确认' });

  const { student_name, parent_name, parent_phone } = req.body || {};
  const sname = String(student_name || '').trim();
  if (!sname) return res.status(400).json({ ok: false, error: '请选择学生姓名' });
  const phone = String(parent_phone || '').trim();
  if (!/^1[3-9]\d{9}$/.test(phone)) return res.status(400).json({ ok: false, error: '请填写正确的 11 位手机号' });

  // 学生名必须在预填名单里
  const students = parseJSON(task.student_list, []);
  if (!students.includes(sname)) return res.status(400).json({ ok: false, error: '学生姓名不在名单中' });

  // 该学生是否已确认过
  const existing = db.prepare('SELECT id FROM teacher_custom_confirmations WHERE task_id = ? AND student_name = ?').get(task.id, sname);
  if (existing) return res.status(400).json({ ok: false, error: '该学生已确认，请勿重复' });

  db.prepare('INSERT INTO teacher_custom_confirmations (task_id, student_name, parent_name, parent_phone) VALUES (?,?,?,?)')
    .run(task.id, sname, String(parent_name || '').trim() || null, phone);

  // 判断是否全部确认：全部确认则任务状态 → confirmed
  const confirmed = db.prepare('SELECT student_name FROM teacher_custom_confirmations WHERE task_id = ?').all(task.id).map((r) => r.student_name);
  const allConfirmed = students.length > 0 && students.every((s) => confirmed.includes(s));
  if (allConfirmed) {
    db.prepare("UPDATE application_tasks SET status = 'confirmed' WHERE id = ?").run(task.id);
  }

  return res.json({ ok: true, data: { id: task.id, all_confirmed: allConfirmed } });
});

export default router;
