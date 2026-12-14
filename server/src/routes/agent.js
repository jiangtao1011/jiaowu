// AI 助手路由：自然语言 → 结构化参数 → 材料生成（HTML 预览 + xlsx）。
// 安全原则：API key 只存 app_settings，永不下发前端；DeepSeek 只收「用户输入 + 工具 schema」，不碰业务数据。
import { Router } from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { db, logAudit, UPLOAD_DIR } from '../db.js';
import { authRequired, roleRequired, RESULT_VIEW_ROLES, DIRECTOR_ROLES } from '../auth.js';
import { callDeepSeek, composeText } from '../agent/deepseek.js';
import { buildPayrollSummary, buildScheduleTable, buildTeacherSchedule, buildTeacherDetail, buildGradeTeachers, buildTeacherOverview, buildLessonRecords, buildPayrollDigest, buildInspectionDigest, toXlsx } from '../agent/materials.js';
import { checkFinancial, checkScheduleConflicts, checkDataCompleteness, buildOverview } from '../agent/insights.js';

const router = Router();
router.use(authRequired);

// 临时下载目录 + token
const TMP_DIR = path.join(UPLOAD_DIR, 'agent');
if (!fs.existsSync(TMP_DIR)) fs.mkdirSync(TMP_DIR, { recursive: true });
// token -> 文件路径（内存，重启失效，够用）
const downloadTokens = new Map();

// 读取 API key：优先 app_settings，其次环境变量
function getApiKey() {
  const row = db.prepare("SELECT value FROM app_settings WHERE key = 'deepseek_api_key'").get();
  if (row?.value) return row.value;
  return process.env.DEEPSEEK_API_KEY || '';
}

// 是否已配置
router.get('/status', (req, res) => {
  const key = getApiKey();
  // 只返回布尔，不返回 key 本身
  res.json({ ok: true, data: { configured: !!key } });
});

// 保存 API key（管理员）
router.put('/config', roleRequired(...DIRECTOR_ROLES), (req, res) => {
  const { api_key } = req.body || {};
  const key = String(api_key || '').trim();
  if (!key) return res.status(400).json({ ok: false, error: '请输入 API Key' });
  db.prepare(`INSERT INTO app_settings (key, value) VALUES ('deepseek_api_key', ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now','localtime')`).run(key);
  logAudit(req.user.id, 'update_agent_key', 'app_settings', '更新 AI 助手 API Key');
  res.json({ ok: true, data: { configured: true } });
});

// 主入口：自然语言查询
router.post('/query', roleRequired(...RESULT_VIEW_ROLES), async (req, res) => {
  const { prompt, context } = req.body || {};
  const text = String(prompt || '').trim();
  if (!text) return res.status(400).json({ ok: false, error: '请输入你的需求' });
  if (text.length > 500) return res.status(400).json({ ok: false, error: '输入过长，请精简到 500 字以内' });

  const apiKey = getApiKey();
  if (!apiKey) return res.status(400).json({ ok: false, error: 'AI 助手尚未配置 API Key，请先到「设置」填写 DeepSeek API Key' });

  // 1) 意图理解（带上上一轮上下文，支持多轮追问）
  let result;
  try {
    result = await callDeepSeek(text, apiKey, context || undefined);
  } catch (e) {
    return res.status(502).json({ ok: false, error: 'AI 调用失败：' + (e.message || e) });
  }

  // 未识别出工具 → 返回模型普通回复
  if (!result.tool) {
    return res.json({ ok: true, data: { kind: 'chat', reply: result.reply || '抱歉，我没理解你的需求。我可以：生成课时/课酬汇总表、总课表、教师课表；做课酬勾稽校验、课表冲突体检、数据完整性体检；回答今日待办与系统概览。请换个说法试试。' } });
  }

  // 2) 按工具分发
  let material;
  try {
    const today = new Date();
    const p = (n) => String(n).padStart(2, '0');
    const todayStr = `${today.getFullYear()}-${p(today.getMonth() + 1)}-${p(today.getDate())}`;
    const monthStart = `${today.getFullYear()}-${p(today.getMonth() + 1)}-01`;

    if (result.tool === 'gen_payroll_summary') {
      const args = result.args || {};
      material = buildPayrollSummary({
        from_date: args.from_date || monthStart,
        to_date: args.to_date || todayStr,
        group_by: ['teacher', 'grade', 'subject'].includes(args.group_by) ? args.group_by : 'teacher',
        term: args.term || undefined,
        teacher_name: args.teacher_name || undefined,
      });
    } else if (result.tool === 'gen_schedule_table') {
      const args = result.args || {};
      material = buildScheduleTable({ grade: args.grade || undefined, term: args.term || '常规' });
    } else if (result.tool === 'gen_teacher_schedule') {
      const args = result.args || {};
      material = buildTeacherSchedule({ teacher_name: args.teacher_name || '', term: args.term || '常规' });
    } else if (result.tool === 'gen_teacher_detail') {
      const args = result.args || {};
      material = buildTeacherDetail({
        teacher_name: args.teacher_name || '',
        from_date: args.from_date || monthStart,
        to_date: args.to_date || todayStr,
      });
    } else if (result.tool === 'gen_grade_teachers') {
      const args = result.args || {};
      material = buildGradeTeachers({ grade: args.grade || '' });
    } else if (result.tool === 'gen_teacher_overview') {
      const args = result.args || {};
      material = buildTeacherOverview({
        teacher_name: args.teacher_name || '',
        from_date: args.from_date || monthStart,
        to_date: args.to_date || todayStr,
      });
    } else if (result.tool === 'list_lesson_records') {
      const args = result.args || {};
      material = buildLessonRecords({
        from_date: args.from_date || monthStart,
        to_date: args.to_date || todayStr,
        period_type: args.period_type || undefined,
        teacher_name: args.teacher_name || undefined,
        grade: args.grade || undefined,
      });
    } else if (result.tool === 'gen_text_report') {
      const args = result.args || {};
      const f = args.from_date || monthStart;
      const t = args.to_date || todayStr;
      // 生成统计摘要（非明细），再让模型写文字
      const summary = args.report_type === 'inspection'
        ? buildInspectionDigest({ from_date: f, to_date: t })
        : buildPayrollDigest({ from_date: f, to_date: t });
      const instruction = args.report_type === 'inspection'
        ? `写一份「常规检查考核情况总结」，区间 ${f} ~ ${t}。`
        : `写一份「课酬发放情况说明」，区间 ${f} ~ ${t}。`;
      const reportText = await composeText(summary, instruction, apiKey);
      logAudit(req.user.id, 'agent_generate', 'agent', `AI 写文字总结 ${args.report_type}（"${text.slice(0, 30)}"）`);
      return res.json({ ok: true, data: { kind: 'text_report', title: args.report_type === 'inspection' ? '检查考核总结' : '课酬情况说明', text: reportText } });
    } else if (result.tool === 'run_financial_check') {
      const args = result.args || {};
      const diag = checkFinancial({ from_date: args.from_date || monthStart, to_date: args.to_date || todayStr, term: args.term || undefined });
      if (diag.error) return res.json({ ok: true, data: { kind: 'chat', reply: diag.error } });
      logAudit(req.user.id, 'agent_check', 'agent', `AI 课酬勾稽校验（"${text.slice(0, 30)}"）`);
      return res.json({ ok: true, data: { ...diag, context: `用户上一轮需求：「${text}」；识别为工具 run_financial_check，参数 ${JSON.stringify(args || {})}。` } });
    } else if (result.tool === 'check_schedule_conflicts') {
      const args = result.args || {};
      const diag = checkScheduleConflicts({ grade: args.grade || undefined, term: args.term || '常规' });
      if (diag.error) return res.json({ ok: true, data: { kind: 'chat', reply: diag.error } });
      logAudit(req.user.id, 'agent_check', 'agent', `AI 课表冲突体检（"${text.slice(0, 30)}"）`);
      return res.json({ ok: true, data: { ...diag, context: `用户上一轮需求：「${text}」；识别为工具 check_schedule_conflicts，参数 ${JSON.stringify(args || {})}。` } });
    } else if (result.tool === 'check_data_completeness') {
      const args = result.args || {};
      const diag = checkDataCompleteness({ from_date: args.from_date || undefined, to_date: args.to_date || undefined });
      logAudit(req.user.id, 'agent_check', 'agent', `AI 数据完整性体检（"${text.slice(0, 30)}"）`);
      return res.json({ ok: true, data: { ...diag, context: `用户上一轮需求：「${text}」；识别为工具 check_data_completeness，参数 ${JSON.stringify(args || {})}。` } });
    } else if (result.tool === 'ask_overview') {
      const diag = buildOverview();
      logAudit(req.user.id, 'agent_check', 'agent', `AI 今日待办概览（"${text.slice(0, 30)}"）`);
      return res.json({ ok: true, data: { ...diag, context: `用户上一轮需求：「${text}」；识别为工具 ask_overview。` } });
    } else {
      return res.json({ ok: true, data: { kind: 'chat', reply: '这个需求我还不支持。我可以：生成课时/课酬汇总表、总课表、教师课表；做课酬勾稽校验、课表冲突体检、数据完整性体检；回答今日待办与系统概览。' } });
    }
    // 材料生成返回 error（如未找到老师）时，用 chat 形式友好返回
    if (material?.error) {
      return res.json({ ok: true, data: { kind: 'chat', reply: material.error } });
    }
    // 歧义：返回候选名单，让用户点选
    if (material?.candidates) {
      return res.json({ ok: true, data: { kind: 'pick', candidates: material.candidates, prompt: text } });
    }
  } catch (e) {
    return res.status(500).json({ ok: false, error: '材料生成失败：' + (e.message || e) });
  }

  // 3) 生成 xlsx + 一次性下载 token（无 xlsx 的材料如总览，跳过）
  let downloadToken = null;
  const buf = toXlsx(material);
  if (buf) {
    const token = crypto.randomBytes(12).toString('hex');
    const filename = `${material.kind}_${Date.now()}.xlsx`;
    const filePath = path.join(TMP_DIR, filename);
    fs.writeFileSync(filePath, buf);
    downloadTokens.set(token, filePath);
    downloadToken = token;
  }

  logAudit(req.user.id, 'agent_generate', 'agent', `AI 生成材料 ${material.kind}（"${text.slice(0, 30)}"）`);
  // 本轮上下文：供下一轮追问复用（工具 + 关键参数）
  const nextContext = `用户上一轮需求：「${text}」；识别为工具 ${result.tool}，参数 ${JSON.stringify(result.args || {})}；已生成「${material.title}」。`;
  res.json({
    ok: true,
    data: {
      kind: material.kind,
      title: material.title,
      html: material.html,
      download_token: downloadToken,
      context: nextContext,
    },
  });
});

// 下载 xlsx（一次性 token）
router.get('/download/:token', (req, res) => {
  const filePath = downloadTokens.get(req.params.token);
  if (!filePath || !fs.existsSync(filePath)) {
    return res.status(404).json({ ok: false, error: '下载链接已失效，请重新生成' });
  }
  downloadTokens.delete(req.params.token);
  res.download(filePath, '材料.xlsx', () => {
    // 下载完成后清理临时文件
    fs.unlink(filePath, () => {});
  });
});

export default router;
