import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import api, { errMsg } from '../api.js';
import { useToast } from '../components/feedback.jsx';
import { DIRECTOR_ROLES } from '../roles.js';
import ImportPreview from '../components/ImportPreview.jsx';
import { downloadShareImage } from '../utils/shareImage.js';

const STATUS = { pending: '待年级组长审核', grade_approved: '待课程中心终审', approved: '已通过', rejected: '已驳回', withdrawn: '已撤回' };
const STATUS_CLS = { pending: 'warn', grade_approved: 'info', approved: 'ok', rejected: 'danger', withdrawn: 'info' };

// 值日日报状态 → 文案 + 徽标色（复用现有 badge 语义色）
const DUTY_STATUS = {
  pending: { label: '待一审', cls: 'warn' },
  grade_approved: { label: '待终审', cls: 'info' },
  approved: { label: '已通过', cls: 'ok' },
  rejected: { label: '已驳回', cls: 'danger' },
};

export default function Applications() {
  // 支持从待办中枢跳转 ?tab=qna|tasks|custom|duty，缺省 qna
  const [tab, setTab] = useState(() => new URLSearchParams(window.location.search).get('tab') || 'qna');
  const [error, setError] = useState('');
  const toast = useToast();

  const user = JSON.parse(localStorage.getItem('edu_user') || '{}');
  const isAdmin = DIRECTOR_ROLES.includes(user.role); // 教务主任/admin：全权（编辑/删除/撤回/创建课程/终审）
  const isGradeLeader = user.role === '年级组长';
  // 可审核申报的角色：admin/教务主任 + 年级组长（年级组长限本年级，后端已过滤）
  const canReview = isAdmin || isGradeLeader;

  // 课时申报状态（晚自习/答疑/晚练等按次计酬 + 早自习折算）
  const [qnaList, setQnaList] = useState([]);
  const [teachers, setTeachers] = useState([]);
  const [classes, setClasses] = useState([]);
  const [typePays, setTypePays] = useState([]); // 按次计酬类型字典
  const [qnaForm, setQnaForm] = useState({ grade: '', subject: '', teacher_id: '', class_id: '', day_of_week: '', period_no: '', content: '', date: '', period_count: '1', period_type: '答疑' });
  const [editingQna, setEditingQna] = useState(null); // 正在编辑的记录 id；null 表示新增
  const [qnaModal, setQnaModal] = useState(false); // 新增/编辑弹窗
  const [listMode, setListMode] = useState('pending'); // pending(待处理) | history(历史记录)
  const [expandedMonths, setExpandedMonths] = useState(() => new Set()); // 历史记录按月折叠：已展开的月份集合
  const [openActionId, setOpenActionId] = useState(null); // 当前展开操作菜单的记录 id
  const [importFile, setImportFile] = useState(null); // 批量导入文件
  const [qnaPreview, setQnaPreview] = useState(null); // 导入预览 { token, rows, summary }
  // 申报列表筛选
  const [qnaFilter, setQnaFilter] = useState({ status: '', period_type: '', grade: '', date: '' });
  // 待处理勾选（批量审核）：选中的申报 id 集合；分组折叠态：已展开的日期组
  const [selectedIds, setSelectedIds] = useState(() => new Set());
  const [expandedDates, setExpandedDates] = useState(() => new Set());

  // 申报状态
  const [tasks, setTasks] = useState([]);
  const [typeCoefs, setTypeCoefs] = useState([]); // 折算类型字典
  const [grades, setGrades] = useState([]);       // 年级枚举
  // 课程创建/编辑表单
  const [taskForm, setTaskForm] = useState({ title: '', deadline: '', filler_role: '教师', pay_mode: '按次计酬', period_type: '', subject: '', grade: '', chargeable: false });
  const [fieldList, setFieldList] = useState([]); // 自定义字段 [{key,label,type,required,options}]
  const [editingTask, setEditingTask] = useState(null); // 正在编辑的课程；null=新建
  const [taskModal, setTaskModal] = useState(false); // 课程新建/编辑弹窗
  const [openTask, setOpenTask] = useState(null);
  const [apps, setApps] = useState([]);
  const [appFilter, setAppFilter] = useState('pending'); // 审核筛选：pending(待审核) | approved | rejected | all
  const [expandedAppDates, setExpandedAppDates] = useState(() => new Set()); // 已展开的日期分组
  const [linkModal, setLinkModal] = useState(null); // 分享弹层
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [copied, setCopied] = useState(false);
  // 家长申请入口弹窗
  const [parentEntryModal, setParentEntryModal] = useState(false);
  const [parentEntryQr, setParentEntryQr] = useState('');
  const [parentEntryCopied, setParentEntryCopied] = useState(false);
  // 固定折算课程审核时的档位覆盖（每笔待审记录 → 选中的折算档位名）
  const [appCoefMap, setAppCoefMap] = useState({});
  // 收费申报审核弹窗：{ app } 记录 + 学生缴费/老师课酬金额
  const [chargeReview, setChargeReview] = useState(null); // { app, fee, teacherPay }
  const [chargeFee, setChargeFee] = useState('');
  const [chargeTeacherPay, setChargeTeacherPay] = useState('');
  // 修改已通过申报弹窗：{ app } 记录 + 可改字段
  const [editApp, setEditApp] = useState(null); // { app, date, fee, teacherPay, students }
  const [editSaving, setEditSaving] = useState(false);
  // 附件预览弹窗
  const [attPreview, setAttPreview] = useState(null); // { filename, url }
  // 课程填报批量导入
  const [courseImport, setCourseImport] = useState(null); // { task, file }
  const [coursePreview, setCoursePreview] = useState(null); // { token, rows, summary }
  // 自主申报设置：是否显示节数（后台开关，仅教务主任/admin 可改）
  const [showPeriodCount, setShowPeriodCount] = useState(true);
  // 批量申报类型勾选配置
  const [batchTypes, setBatchTypes] = useState(null); // { typePays, typeCoefs, selected }
  // 申报设置卡片折叠态（默认收起）
  const [settingsOpen, setSettingsOpen] = useState(false);
  // 一次时长（分钟），按次计酬按比例折算用
  const [onceDuration, setOnceDuration] = useState(90);

  // ===== 家长私人定制申请审核 =====
  const [parentRequests, setParentRequests] = useState([]);
  const [parentFilter, setParentFilter] = useState('pending'); // pending | approved | rejected | all
  const [customSub, setCustomSub] = useState('parent'); // parent(家长申请·一对一) | teacher(老师发起·一对二/一对多)
  const [showLegacyCustom, setShowLegacyCustom] = useState(false); // 旧私人订制课折叠展开
  const [legacyCustomEnabled, setLegacyCustomEnabled] = useState(false); // 旧私人订制课开关（过渡期并存）

  const loadLegacyCustomConfig = async () => {
    try { setLegacyCustomEnabled((await api.get('/applications/legacy-custom-config')).data.data.enabled); } catch { /* 默认关 */ }
  };
  useEffect(() => { loadLegacyCustomConfig(); }, []);
  const toggleLegacyCustom = async (next) => {
    try {
      await api.put('/applications/legacy-custom-config', { enabled: next });
      setLegacyCustomEnabled(next);
      toast.success(next ? '已启用旧私人订制课' : '已停用旧私人订制课');
    } catch (e) { toast.error(errMsg(e)); }
  };

  const loadParentRequests = async () => {
    try {
      const params = parentFilter && parentFilter !== 'all' ? { status: parentFilter } : {};
      const r = await api.get('/applications/parent-requests', { params });
      setParentRequests(r.data.data || []);
    } catch (e) { toast.error(errMsg(e)); }
  };
  useEffect(() => { if (tab === 'custom' && customSub === 'parent') loadParentRequests(); }, [tab, customSub, parentFilter]);

  const approveParent = async (p) => {
    if (!(await toast.confirm(`通过「${p.student_name}」的申请？将生成专属课程任务，仅 ${p.teacher_name} 老师可填报。`, { danger: false }))) return;
    try {
      await api.post(`/applications/parent-requests/${p.id}/approve`);
      toast.success('已通过，专属任务已生成');
      loadParentRequests();
      loadTasks(); // 刷新课程列表，让新生成的专属任务出现
    } catch (e) { toast.error(errMsg(e)); }
  };

  const rejectParent = async (p) => {
    const note = window.prompt('请输入驳回理由', '');
    if (note == null) return;
    if (!note.trim()) return toast.error('请填写驳回理由');
    try {
      await api.post(`/applications/parent-requests/${p.id}/reject`, { review_note: note.trim() });
      toast.success('已驳回');
      loadParentRequests();
    } catch (e) { toast.error(errMsg(e)); }
  };

  // ===== 老师发起的一对二/一对多审核 =====
  const [teacherTasks, setTeacherTasks] = useState([]);

  const loadTeacherTasks = async () => {
    try {
      const r = await api.get('/applications/teacher-tasks');
      setTeacherTasks(r.data.data || []);
    } catch (e) { toast.error(errMsg(e)); }
  };
  useEffect(() => { if (tab === 'custom' && customSub === 'teacher') loadTeacherTasks(); }, [tab, customSub]);

  const approveTeacherTask = async (t) => {
    if (!(await toast.confirm(`通过「${t.title}」？将生成家长确认链接。`, { danger: false }))) return;
    try {
      const r = await api.post(`/applications/teacher-tasks/${t.id}/approve`);
      toast.success('已通过，家长确认链接已生成');
      loadTeacherTasks();
      if (r.data.data?.confirm_url) {
        // 复制确认链接到剪贴板
        try { await navigator.clipboard.writeText(r.data.data.confirm_url); toast.success('确认链接已复制'); } catch { /* 忽略 */ }
      }
    } catch (e) { toast.error(errMsg(e)); }
  };

  const rejectTeacherTask = async (t) => {
    const note = window.prompt('请输入驳回理由', '');
    if (note == null) return;
    if (!note.trim()) return toast.error('请填写驳回理由');
    if (!(await toast.confirm(`驳回「${t.title}」？`, { danger: true }))) return;
    try {
      await api.post(`/applications/teacher-tasks/${t.id}/reject`, { review_note: note.trim() });
      toast.success('已驳回');
      loadTeacherTasks();
    } catch (e) { toast.error(errMsg(e)); }
  };

  // ===== 值日（独立功能）=====
  const isDutyArrange = ['admin', '教务主任', '教务员', '年级组长'].includes(user.role); // 可安排值日
  const [dutyTiers, setDutyTiers] = useState([]);            // 值日档位金额
  const [dutyAssignments, setDutyAssignments] = useState([]); // 排班列表
  const [dutyReports, setDutyReports] = useState([]);         // 日报列表
  const [dutyForm, setDutyForm] = useState({ teacher_id: '', duty_type: '行政', duty_date: '', day_of_week: '', from: '', to: '', pay_amount: '', note: '', mode: 'once' }); // once | fixed
  const [dutyEdit, setDutyEdit] = useState(null); // 编辑中的排班 { id, teacher_id, duty_type, pay_amount, note }
  const [dutyReportStatus, setDutyReportStatus] = useState(''); // 日报筛选状态
  const [dutyReviewOpen, setDutyReviewOpen] = useState(false); // 值日日报审核弹窗
  const [dutyImportFile, setDutyImportFile] = useState(null); // 值日批量导入文件
  const [dutyImportPreview, setDutyImportPreview] = useState(null); // { token, rows, summary }
  const [dutyApplyTypes, setDutyApplyTypes] = useState(null); // 值日课务申报类型配置 { candidates, selected }
  const [dutyTiersText, setDutyTiersText] = useState('');       // 值日档位金额编辑（逗号分隔）
  const [dutyFrom, setDutyFrom] = useState('');                  // 排班日期筛选起
  const [dutyTo, setDutyTo] = useState('');                      // 排班日期筛选止
  const loadDuty = async () => {
    try {
      const [t, a, r, dat] = await Promise.all([
        api.get('/duty/tiers'),
        api.get('/duty/assignments', { params: { from: dutyFrom || undefined, to: dutyTo || undefined } }),
        api.get('/duty/reports', { params: dutyReportStatus ? { status: dutyReportStatus } : {} }),
        api.get('/applications/duty-apply-types'),
      ]);
      setDutyTiers(t.data.data.tiers || []);
      setDutyTiersText((t.data.data.tiers || []).join('、'));
      setDutyAssignments(a.data.data);
      setDutyReports(r.data.data);
      setDutyApplyTypes(dat.data.data || null);
    } catch (e) { setError(errMsg(e)); }
  };
  useEffect(() => { if (isDutyArrange) loadDuty(); }, [dutyReportStatus, dutyFrom, dutyTo]);

  // 值日课务申报类型：勾选 + 保存
  const toggleDutyApplyType = (name) => {
    setDutyApplyTypes((prev) => {
      if (!prev) return prev;
      const selected = prev.selected.includes(name)
        ? prev.selected.filter((n) => n !== name)
        : [...prev.selected, name];
      return { ...prev, selected };
    });
  };
  const saveDutyApplyTypes = async () => {
    if (!dutyApplyTypes) return;
    try {
      await api.put('/applications/duty-apply-types', { selected: dutyApplyTypes.selected });
      toast.success('值日申报类型已保存');
      loadDuty();
    } catch (e) { toast.error(errMsg(e)); }
  };

  // 保存值日档位金额（逗号/顿号分隔）
  const saveDutyTiers = async () => {
    const tiers = dutyTiersText.split(/[,，、\s]+/).map((s) => Number(s)).filter((n) => Number.isFinite(n) && n > 0);
    if (!tiers.length) return toast.error('请至少填写一个正数金额');
    try {
      await api.put('/applications/duty-pays', { tiers });
      toast.success('值日档位已保存');
      loadDuty();
    } catch (e) { toast.error(errMsg(e)); }
  };

  // 安排值日
  const submitDuty = async () => {
    const f = dutyForm;
    if (!f.teacher_id) return toast.error('请选择值日教师');
    if (!f.pay_amount) return toast.error('请选择值日档位');
    if (f.mode === 'once' && !f.duty_date) return toast.error('请填写值日日期');
    if (f.mode === 'fixed' && (!f.day_of_week || !f.from || !f.to)) return toast.error('固定排班需填星期 + 起止日期');
    const payload = {
      teacher_id: Number(f.teacher_id),
      duty_type: f.duty_type || '行政',
      pay_amount: Number(f.pay_amount),
      note: f.note || null,
    };
    if (f.mode === 'once') payload.duty_date = f.duty_date;
    else { payload.day_of_week = Number(f.day_of_week); payload.from = f.from; payload.to = f.to; }
    try {
      const r = await api.post('/duty/assignments', payload);
      toast.success(`已安排值日 ${r.data.data.inserted} 天`);
      setDutyForm({ teacher_id: '', duty_type: '行政', duty_date: '', day_of_week: '', from: '', to: '', pay_amount: '', note: '', mode: 'once' });
      loadDuty();
    } catch (e) { toast.error(errMsg(e)); }
  };
  const deleteDutyAssignment = async (id) => {
    if (!(await toast.confirm('确定删除该值日排班？', { danger: true }))) return;
    try { await api.delete(`/duty/assignments/${id}`); toast.success('已删除'); loadDuty(); } catch (e) { toast.error(errMsg(e)); }
  };
  // 打开值日编辑弹窗
  const openDutyEdit = (a) => {
    setDutyEdit({ id: a.id, teacher_id: a.teacher_id, duty_type: a.duty_type || '行政', pay_amount: a.pay_amount, note: a.note || '' });
  };
  // 保存值日编辑（改类型 / 代换老师 / 改档位 / 备注）
  const saveDutyEdit = async () => {
    if (!dutyEdit) return;
    try {
      await api.patch(`/duty/assignments/${dutyEdit.id}`, {
        duty_type: dutyEdit.duty_type,
        teacher_id: Number(dutyEdit.teacher_id),
        pay_amount: Number(dutyEdit.pay_amount),
        note: dutyEdit.note,
      });
      toast.success('值日已更新');
      setDutyEdit(null);
      loadDuty();
    } catch (e) { toast.error(errMsg(e)); }
  };
  const reviewDutyReport = async (id, approved) => {
    try { await api.patch(`/duty/reports/${id}/review`, { approved }); toast.success(approved ? '已通过' : '已驳回'); loadDuty(); } catch (e) { toast.error(errMsg(e)); }
  };
  // 预览值日日报截图
  const previewDutyAtt = async (att) => {
    try {
      const token = localStorage.getItem('edu_token');
      const res = await fetch(`/api/duty/attachments/${att.id}/download`, { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) { toast.error('预览失败'); return; }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      setAttPreview({ filename: att.filename, url });
    } catch { toast.error('预览失败'); }
  };
  // 值日批量导入：下载模板 / 预览 / 确认
  const downloadDutyTemplate = async () => {
    try {
      const token = localStorage.getItem('edu_token');
      const r = await fetch('/api/duty/assignments/import-template', { headers: { Authorization: `Bearer ${token}` } });
      if (!r.ok) throw new Error('下载失败');
      const blob = await r.blob();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = '值日排班导入模板.xlsx';
      a.click();
      URL.revokeObjectURL(a.href);
    } catch (e) { toast.error(errMsg(e)); }
  };
  const previewDutyImport = async () => {
    if (!dutyImportFile) return toast.error('请先选择文件（.xlsx / .csv）');
    const fd = new FormData();
    fd.append('file', dutyImportFile);
    try {
      const { token, rows, summary } = (await api.post('/duty/assignments/import/preview', fd)).data.data;
      setDutyImportPreview({ token, rows, summary });
    } catch (e) { toast.error(errMsg(e)); }
  };
  const confirmDutyImport = async (row_ids) => {
    try {
      const r = await api.post('/duty/assignments/import/confirm', { token: dutyImportPreview.token, row_ids });
      toast.success(`已导入值日排班 ${r.data.data.inserted} 条`);
      setDutyImportFile(null);
      setDutyImportPreview(null);
      loadDuty();
    } catch (e) { toast.error(errMsg(e)); }
  };

  const loadQna = async (filter = qnaFilter) => {
    try {
      const params = {};
      if (filter.status) params.status = filter.status;
      if (filter.period_type) params.period_type = filter.period_type;
      if (filter.grade) params.grade = filter.grade;
      if (filter.date) params.date = filter.date;
      const [q, t, c, tp] = await Promise.all([api.get('/applications', { params }), api.get('/teachers'), api.get('/classes'), api.get('/stats/type-pays')]);
      setQnaList(q.data.data); setTeachers(t.data.data); setClasses(c.data.data); setTypePays(tp.data.data);
    } catch (e) { setError(errMsg(e)); }
  };
  const loadTasks = async () => {
    try {
      const [tk, tc, gs] = await Promise.all([api.get('/applications/tasks'), api.get('/stats/type-coefficients'), api.get('/classes')]);
      setTasks(tk.data.data);
      setTypeCoefs(tc.data.data);
      const gradeSet = new Set(gs.data.data.map((c) => c.grade).filter((g) => g && g.trim()));
      setGrades([...gradeSet].sort());
    } catch (e) { setError(errMsg(e)); }
  };
  useEffect(() => { if (canReview) { loadQna(); loadTasks(); } }, []);

  // 拉取申报设置开关
  useEffect(() => {
    (async () => {
      try { setShowPeriodCount((await api.get('/applications/apply-config')).data.data.show_period_count); } catch { /* 默认显示 */ }
    })();
  }, []);

  // 拉取批量申报类型配置
  const loadBatchTypes = async () => {
    try { setBatchTypes((await api.get('/applications/batch-config')).data.data); } catch { /* 忽略 */ }
  };
  useEffect(() => { if (isAdmin) loadBatchTypes(); }, []);

  // 拉取一次时长配置
  const loadOnceDuration = async () => {
    try { setOnceDuration((await api.get('/applications/apply-duration-config')).data.data.once_duration_minutes); } catch { /* 默认 90 */ }
  };
  useEffect(() => { if (isAdmin) loadOnceDuration(); }, []);

  const saveOnceDuration = async () => {
    const n = Number(onceDuration);
    if (!Number.isFinite(n) || n <= 0) return toast.error('一次时长需为正数（分钟）');
    try {
      await api.put('/applications/apply-duration-config', { once_duration_minutes: n });
      toast.success('一次时长已保存');
      loadOnceDuration();
    } catch (e) { toast.error(errMsg(e)); }
  };

  const toggleBatchType = (name) => {
    setBatchTypes((prev) => {
      const selected = new Set(prev?.selected || []);
      selected.has(name) ? selected.delete(name) : selected.add(name);
      return { ...prev, selected: [...selected] };
    });
  };
  const saveBatchTypes = async () => {
    try {
      await api.put('/applications/batch-config', { selected: batchTypes.selected });
      toast.success('批量申报类型已保存');
      loadBatchTypes();
    } catch (e) { toast.error(errMsg(e)); }
  };

  const toggleShowPeriodCount = async () => {
    const next = !showPeriodCount;
    try {
      await api.put('/applications/apply-config', { show_period_count: next });
      setShowPeriodCount(next);
      toast.success(next ? '已开启节数显示（教师端显示节数，默认 1 节）' : '已关闭节数显示（教师端隐藏节数，默认按 1 节计）');
    } catch (e) { toast.error(errMsg(e)); }
  };

  const submitQna = async (e) => {
    e.preventDefault();
    try {
      if (editingQna) {
        await api.patch(`/applications/${editingQna}`, { ...qnaForm, teacher_id: qnaForm.teacher_id || null, class_id: qnaForm.class_id || null, date: qnaForm.date || null });
        toast.success('申报已更新');
      } else {
        await api.post('/applications', { ...qnaForm, teacher_id: qnaForm.teacher_id || null, class_id: qnaForm.class_id || null, date: qnaForm.date || null });
        toast.success('申报已填报，待年级组长审核');
      }
      setQnaForm({ grade: '', subject: '', teacher_id: '', class_id: '', day_of_week: '', period_no: '', content: '', date: '', period_count: '1', period_type: '答疑' });
      setEditingQna(null);
      setQnaModal(false);
      loadQna();
    } catch (e) { toast.error(errMsg(e)); }
  };

  const openQnaModal = (q) => {
    if (q) {
      setEditingQna(q.id);
      setQnaForm({
        grade: q.grade || '', subject: q.subject || '', teacher_id: q.teacher_id ? String(q.teacher_id) : '',
        class_id: q.class_id ? String(q.class_id) : '', day_of_week: q.day_of_week != null ? String(q.day_of_week) : '',
        period_no: q.period_no != null ? String(q.period_no) : '', content: q.content || '',
        date: q.date || '', period_count: q.period_count != null ? String(q.period_count) : '1',
        period_type: q.period_type || '答疑',
      });
    } else {
      setEditingQna(null);
      setQnaForm({ grade: '', subject: '', teacher_id: '', class_id: '', day_of_week: '', period_no: '', content: '', date: '', period_count: '1', period_type: '答疑' });
    }
    setQnaModal(true);
  };

  const cancelEdit = () => {
    setQnaModal(false);
    setEditingQna(null);
    setQnaForm({ grade: '', subject: '', teacher_id: '', class_id: '', day_of_week: '', period_no: '', content: '', date: '', period_count: '1', period_type: '答疑' });
  };

  const reviewQna = async (id, approved) => {
    try { await api.patch(`/applications/${id}/review`, { approved }); toast.success('已审核'); loadQna(); } catch (e) { toast.error(errMsg(e)); }
  };

  // 月份分组 key：YYYY-MM（按 date 字段，无 date 则归「未定日期」）
  const monthOf = (q) => (q.date ? String(q.date).slice(0, 7) : '未定日期');
  const toggleMonth = (m) => setExpandedMonths((s) => { const n = new Set(s); n.has(m) ? n.delete(m) : n.add(m); return n; });

  // 日期分组 key：YYYY-MM-DD（待处理按日期分组；无 date 归「未定日期」）
  const dateOf = (q) => (q.date ? String(q.date).slice(0, 10) : '未定日期');
  // 日期显示标签：今天 / 明天 / 昨天 / 星期X / 直接日期
  const dateLabel = (d) => {
    if (d === '未定日期') return '未定日期';
    const today = new Date();
    const p = (n) => String(n).padStart(2, '0');
    const todayStr = `${today.getFullYear()}-${p(today.getMonth() + 1)}-${p(today.getDate())}`;
    const dt = new Date(`${d}T00:00:00`);
    const diff = Math.round((dt - new Date(`${todayStr}T00:00:00`)) / 86400000);
    const wd = '日一二三四五六'[dt.getDay()];
    if (diff === 0) return '今天';
    if (diff === 1) return '明天';
    if (diff === -1) return '昨天';
    return `${d.slice(5).replace('-', '/')} 周${wd}`;
  };

  // 当前角色是否可审核某条记录（年级组长一审 pending；管理员终审 pending + grade_approved）
  const canReviewTarget = (q) => (isGradeLeader && !isAdmin) ? q.status === 'pending' : (q.status === 'pending' || q.status === 'grade_approved');

  // 一键审核：批量通过当前列表中所有待本角色处理的记录
  const reviewAllQna = async () => {
    // 年级组长一审 pending；管理员终审 pending + grade_approved
    const targets = qnaList.filter((q) => (isGradeLeader && !isAdmin) ? q.status === 'pending' : (q.status === 'pending' || q.status === 'grade_approved'));
    if (!targets.length) return toast.warn('没有待审核的记录');
    if (!(await toast.confirm(`确定一键通过全部 ${targets.length} 条待审核申报？`, { danger: true }))) return;
    let ok = 0;
    for (const q of targets) {
      try { await api.patch(`/applications/${q.id}/review`, { approved: true }); ok++; } catch { /* 单条失败继续 */ }
    }
    toast.success(`一键审核完成：通过 ${ok}/${targets.length} 条`);
    loadQna();
  };

  // 勾选切换 / 全选某个待处理分组
  const toggleSelect = (id) => setSelectedIds((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const toggleSelectAll = (ids) => setSelectedIds((s) => {
    const n = new Set(s);
    const all = ids.every((id) => n.has(id));
    ids.forEach((id) => (all ? n.delete(id) : n.add(id)));
    return n;
  });
  // 清空勾选（切换列表/筛选后自动失效）
  const clearSelection = () => setSelectedIds(new Set());
  const toggleDateGroup = (d) => setExpandedDates((s) => { const n = new Set(s); n.has(d) ? n.delete(d) : n.add(d); return n; });
  // 待处理日期分组默认展开，expandedDates 存的是「已收起的日期」

  // 批量审核选中的记录（通过/驳回）
  const reviewSelectedQna = async (approved) => {
    const targets = qnaList.filter((q) => selectedIds.has(q.id));
    if (!targets.length) return toast.warn('请先勾选要审核的记录');
    const verb = approved ? '通过' : '驳回';
    if (!(await toast.confirm(`确定${verb}选中的 ${targets.length} 条申报？`, { danger: true }))) return;
    let ok = 0;
    for (const q of targets) {
      try { await api.patch(`/applications/${q.id}/review`, { approved }); ok++; } catch { /* 单条失败继续 */ }
    }
    toast.success(`批量${verb}完成：${ok}/${targets.length} 条`);
    setSelectedIds(new Set());
    loadQna();
  };

  // 分组一键审核：通过/驳回某日期组（或某日期×类型）下全部可操作记录
  const reviewGroupQna = async (items, approved) => {
    const targets = items.filter((q) => (isGradeLeader && !isAdmin) ? q.status === 'pending' : (q.status === 'pending' || q.status === 'grade_approved'));
    if (!targets.length) return toast.warn('该组没有待审核记录');
    const verb = approved ? '通过' : '驳回';
    if (!(await toast.confirm(`确定${verb}该组 ${targets.length} 条申报？`, { danger: true }))) return;
    let ok = 0;
    for (const q of targets) {
      try { await api.patch(`/applications/${q.id}/review`, { approved }); ok++; } catch { /* 单条失败继续 */ }
    }
    toast.success(`分组${verb}完成：${ok}/${targets.length} 条`);
    loadQna();
  };

  const deleteQna = async (id) => {
    if (!(await toast.confirm('确定删除该申报记录？若已通过，其已生成的上课记录（计酬）将一并删除。', { danger: true }))) return;
    try { await api.delete(`/applications/${id}`); toast.success('已删除'); loadQna(); } catch (e) { toast.error(errMsg(e)); }
  };

  const withdrawQna = async (id) => {
    if (!(await toast.confirm('确定撤回该已通过的申报？其已生成的上课记录（计酬）将一并删除。', { danger: true }))) return;
    try { await api.patch(`/applications/${id}/withdraw`); toast.success('已撤回'); loadQna(); } catch (e) { toast.error(errMsg(e)); }
  };

  // ===== 批量导入 =====
  const downloadTemplate = async () => {
    try {
      const token = localStorage.getItem('edu_token');
      const r = await fetch('/api/applications/template', { headers: { Authorization: `Bearer ${token}` } });
      const blob = await r.blob();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = '课务申报导入模板.xlsx';
      a.click();
      URL.revokeObjectURL(a.href);
    } catch (e) { setError(errMsg(e)); }
  };
  const importQna = async () => {
    if (!importFile) return toast.error('请先选择申报文件（.xlsx / .csv）');
    const fd = new FormData();
    fd.append('file', importFile);
    try {
      const { token, rows, summary } = (await api.post('/applications/import/preview', fd)).data.data;
      setQnaPreview({ token, rows, summary });
    } catch (e) { toast.error(errMsg(e)); }
  };
  const confirmQnaImport = async (row_ids) => {
    await api.post('/applications/import/confirm', { token: qnaPreview.token, row_ids });
    setImportFile(null);
    setQnaPreview(null);
    loadQna();
  };

  // 打开新建/编辑课程弹窗
  const openTaskModal = (task) => {
    if (task) {
      setEditingTask(task);
      setTaskForm({
        title: task.title || '',
        deadline: task.deadline || '',
        filler_role: task.filler_role || '教师',
        pay_mode: task.pay_mode === '折算' ? '固定折算' : (task.pay_mode || '按次计酬'),
        period_type: task.period_type || '',
        subject: task.subject || '',
        grade: task.grade || '',
        chargeable: !!task.chargeable,
      });
      setFieldList((task.form_schema || []).map((f) => ({ key: f.key, label: f.label || '', type: f.type || 'text', required: !!f.required, options: f.options || '' })));
    } else {
      setEditingTask(null);
      setTaskForm({ title: '', deadline: '', filler_role: '教师', pay_mode: '按次计酬', period_type: '', subject: '', grade: '', chargeable: false });
      setFieldList([]);
    }
    setTaskModal(true);
  };
  const closeTaskModal = () => {
    setTaskModal(false);
    setEditingTask(null);
    setTaskForm({ title: '', deadline: '', filler_role: '教师', pay_mode: '按次计酬', period_type: '', subject: '', grade: '', chargeable: false });
    setFieldList([]);
  };

  const submitTask = async (e) => {
    e.preventDefault();
    try {
      if (editingTask) {
        await api.patch(`/applications/tasks/${editingTask.id}`, {
          title: taskForm.title,
          deadline: taskForm.deadline || null,
          filler_role: taskForm.filler_role,
          pay_mode: taskForm.pay_mode,
          period_type: taskForm.period_type,
          subject: taskForm.subject || null,
          grade: taskForm.grade || null,
          chargeable: taskForm.chargeable,
          form_schema: fieldList.filter((f) => f.label && f.key),
        });
        toast.success('课程已更新');
      } else {
        const res = await api.post('/applications/tasks', {
          title: taskForm.title,
          deadline: taskForm.deadline || null,
          filler_role: taskForm.filler_role,
          pay_mode: taskForm.pay_mode,
          period_type: taskForm.period_type,
          subject: taskForm.subject || null,
          grade: taskForm.grade || null,
          chargeable: taskForm.chargeable,
          form_schema: fieldList.filter((f) => f.label && f.key),
        });
        const created = res.data.data;
        toast.success('课程已创建');
        // 自动打开分享弹层
        if (created.share_token) openLinkModal(created);
      }
      closeTaskModal();
      loadTasks();
    } catch (e) { toast.error(errMsg(e)); }
  };

  const openApps = async (task) => {
    setOpenTask(task); // 先占位（可能字段不全）
    setAppFilter('pending'); // 默认看待审核
    setExpandedAppDates(new Set());
    try {
      // 拉完整 task（含 pay_mode/period_type/subject 等审核弹窗需要的字段）+ 填报列表
      const [full, appsRes] = await Promise.all([
        api.get(`/applications/tasks/${task.id}`),
        api.get(`/applications/tasks/${task.id}/applications`),
      ]);
      setOpenTask(full.data.data);
      setApps(appsRes.data.data);
    } catch (e) { toast.error(errMsg(e)); }
  };

  // 折叠某日期分组
  const toggleAppDate = (d) => setExpandedAppDates((s) => { const n = new Set(s); n.has(d) ? n.delete(d) : n.add(d); return n; });
  // 课程审核日期分组默认展开，expandedAppDates 存的是「已收起的日期」

  const reviewApp = async (id, approved, periodType) => {
    try {
      await api.patch(`/applications/applications/${id}/review`, { approved, period_type: periodType });
      toast.success('已审核');
      openApps(openTask);
    } catch (e) { toast.error(errMsg(e)); }
  };

  // 收费申报审核：弹窗填金额后提交
  const openChargeReview = (app) => {
    setChargeReview(app);
    setChargeFee('');
    setChargeTeacherPay('');
  };
  const submitChargeReview = async () => {
    const fee = Number(chargeFee);
    const tpay = Number(chargeTeacherPay);
    if (!Number.isFinite(fee) || fee < 0) return toast.error('请填写学生缴费金额');
    if (!Number.isFinite(tpay) || tpay < 0) return toast.error('请填写老师课酬金额');
    try {
      await api.patch(`/applications/applications/${chargeReview.id}/review`, { approved: true, charge_amount: fee, teacher_pay: tpay });
      toast.success('已通过并录入缴费/课酬');
      setChargeReview(null);
      openApps(openTask);
    } catch (e) { toast.error(errMsg(e)); }
  };

  const withdrawApp = async (id) => {
    if (!(await toast.confirm('确定撤回该已通过的申报？其已生成的上课记录（计酬）将一并删除。', { danger: true }))) return;
    try { await api.patch(`/applications/applications/${id}/withdraw`); toast.success('已撤回'); openApps(openTask); } catch (e) { toast.error(errMsg(e)); }
  };

  // 打开「修改已通过申报」弹窗：预填当前值
  const openEditApp = (app) => {
    let students = [];
    try { students = Array.isArray(app.form_data?.students) ? app.form_data.students : []; } catch { students = []; }
    setEditApp({
      app,
      date: app.date || '',
      fee: app.charge_amount != null ? String(app.charge_amount) : '',
      teacherPay: app.teacher_pay != null ? String(app.teacher_pay) : '',
      students: students.join('、'),
    });
  };
  const setEditField = (k, v) => setEditApp((e) => ({ ...e, [k]: v }));

  const submitEditApp = async () => {
    const { app, date, fee, teacherPay, students } = editApp;
    if (!date) return toast.error('请填写上课日期');
    const payload = { date };
    if (app.is_charge) {
      if (fee === '' || Number.isNaN(Number(fee)) || Number(fee) < 0) return toast.error('请填写学生缴费金额');
      if (teacherPay === '' || Number.isNaN(Number(teacherPay)) || Number(teacherPay) < 0) return toast.error('请填写老师课酬金额');
      payload.charge_amount = Number(fee);
      payload.teacher_pay = Number(teacherPay);
      payload.students = students.split(/[、,，\n]/).map((s) => s.trim()).filter(Boolean);
    }
    setEditSaving(true);
    try {
      await api.patch(`/applications/applications/${app.id}/edit`, payload);
      toast.success('已修改并同步计酬记录');
      setEditApp(null);
      openApps(openTask);
    } catch (e) { toast.error(errMsg(e)); }
    finally { setEditSaving(false); }
  };

  const deleteApp = async (id) => {
    if (!(await toast.confirm('确定删除该申报记录？若已通过，其已生成的上课记录（计酬）将一并删除。', { danger: true }))) return;
    try { await api.delete(`/applications/applications/${id}`); toast.success('已删除'); openApps(openTask); } catch (e) { toast.error(errMsg(e)); }
  };

  const deleteTask = async (task) => {
    const n = task.apply_count ?? 0;
    const warn = n > 0 ? `该课程已有 ${n} 条填报记录，删除将一并删除这些填报及其计酬记录。` : '删除后不可恢复。';
    if (!(await toast.confirm(`确定删除课程「${task.title}」？${warn}`, { danger: true }))) return;
    try {
      const r = await api.delete(`/applications/tasks/${task.id}`);
      toast.success(`已删除（填报 ${r.data.data.removed_apps} 条）`);
      loadTasks();
    } catch (e) { toast.error(errMsg(e)); }
  };

  // ===== 字段定义器 =====
  const addField = () => setFieldList([...fieldList, { key: `f${Date.now()}`, label: '', type: 'text', required: false, options: '' }]);
  const setField = (i, k, v) => { const n = [...fieldList]; n[i] = { ...n[i], [k]: v }; setFieldList(n); };
  const delField = (i) => setFieldList(fieldList.filter((_, idx) => idx !== i));

  // ===== 课程填报批量导入 =====
  const downloadCourseTemplate = async (task) => {
    const token = localStorage.getItem('edu_token');
    try {
      const r = await fetch(`/api/applications/tasks/${task.id}/import-template`, { headers: { Authorization: `Bearer ${token}` } });
      const blob = await r.blob();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `课程填报导入模板_${task.title}.xlsx`;
      a.click();
      URL.revokeObjectURL(a.href);
    } catch (e) { toast.error(errMsg(e)); }
  };
  const previewCourseImport = async () => {
    if (!courseImport?.file) return toast.error('请先选择文件（.xlsx / .csv）');
    const fd = new FormData();
    fd.append('file', courseImport.file);
    try {
      const { token, rows, summary } = (await api.post(`/applications/tasks/${courseImport.task.id}/import/preview`, fd)).data.data;
      setCoursePreview({ token, rows, summary });
    } catch (e) { toast.error(errMsg(e)); }
  };
  const confirmCourseImport = async (row_ids) => {
    await api.post(`/applications/tasks/${courseImport.task.id}/import/confirm`, { token: coursePreview.token, row_ids });
    setCourseImport(null);
    setCoursePreview(null);
    if (openTask?.id === courseImport.task.id) openApps(openTask);
    toast.success('导入完成');
  };

  // ===== 分享二维码 =====
  const copyToClipboard = async (text) => {
    if (navigator.clipboard?.writeText) {
      try { await navigator.clipboard.writeText(text); return true; } catch { /* 回退 */ }
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch { return false; }
  };
  const openLinkModal = async (task) => {
    setLinkModal(task);
    setCopied(false);
    setQrDataUrl('');
    const url = task.share_url || `${window.location.origin}/course/${task.share_token}`;
    try {
      const dataUrl = await QRCode.toDataURL(url, { width: 320, margin: 1, errorCorrectionLevel: 'M' });
      setQrDataUrl(dataUrl);
    } catch { /* 二维码生成失败则隐藏 */ }
  };

  // 打开「家长申请入口」二维码弹窗
  const openParentEntry = async () => {
    setParentEntryModal(true);
    setParentEntryCopied(false);
    setParentEntryQr('');
    const url = `${window.location.origin}/parent-apply`;
    try {
      setParentEntryQr(await QRCode.toDataURL(url, { width: 320, margin: 1, errorCorrectionLevel: 'M' }));
    } catch { /* 忽略 */ }
  };
  const parentEntryUrl = `${window.location.origin}/parent-apply`;
  const copyParentEntry = async () => {
    const ok = await copyToClipboard(parentEntryUrl);
    setParentEntryCopied(ok);
    if (ok) toast.success('家长申请入口链接已复制');
    else toast.error('复制失败，请手动复制');
  };
  const downloadParentEntry = () => {
    if (!parentEntryQr) return;
    const a = document.createElement('a');
    a.href = parentEntryQr;
    a.download = '家长申请私人定制入口二维码.png';
    a.click();
  };
  const copyLink = async () => {
    const url = linkModal.share_url || `${window.location.origin}/course/${linkModal.share_token}`;
    const ok = await copyToClipboard(url);
    setCopied(ok);
    if (ok) toast.success('分享链接已复制');
    else toast.error('复制失败，请手动复制链接');
    if (ok) setTimeout(() => setCopied(false), 1500);
  };
  const downloadQr = () => {
    if (!qrDataUrl) return;
    const a = document.createElement('a');
    a.href = qrDataUrl;
    a.download = `课程二维码_${linkModal?.title || '课程'}.png`;
    a.click();
  };

  // 预览申报附件（签名/辅导资料）：图片直接预览，非图片走下载
  const previewAttachment = async (att) => {
    try {
      const token = localStorage.getItem('edu_token');
      const res = await fetch(`/api/applications/attachments/${att.id}/download`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) { toast.error('预览失败'); return; }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const isImg = (att.filename || '').match(/\.(png|jpe?g|gif|bmp|webp)$/i) || (blob.type || '').startsWith('image/');
      if (isImg) {
        setAttPreview({ filename: att.filename, url });
      } else {
        // 非图片：触发下载
        const a = document.createElement('a');
        a.href = url;
        a.download = att.filename || '附件';
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    } catch { toast.error('预览失败'); }
  };
  const downloadShare = () => {
    if (!qrDataUrl) return;
    const url = linkModal.share_url || `${window.location.origin}/course/${linkModal.share_token}`;
    downloadShareImage({
      title: linkModal.title,
      sub: '课程申报 · 老师扫码填报',
      content: '',
      qrDataUrl,
      url,
      filename: `课程分享_${linkModal?.title || '课程'}.png`,
    });
  };

  // 课务申报：admin/教务主任 全权；年级组长仅一审本年级申报
  if (!canReview) {
    return (
      <div>
        <div className="page-head">
          <h2 className="page-title">课务申报</h2>
        </div>
        <div className="alert error">无权限：课务申报仅教务主任/年级组长可用，请使用「自主申报」提交课时申报。</div>
      </div>
    );
  }

  return (
    <div>
      <div className="page-head">
        <h2 className="page-title">课务申报</h2>
        <p className="page-sub">课时申报 · 竞赛课 · 私人定制课 · 值日安排</p>
      </div>

      {error && <div className="alert error">{error}</div>}

      <div className="toolbar">
        <button className={`btn ${tab === 'qna' ? 'primary' : ''}`} onClick={() => setTab('qna')}>课时申报</button>
        {isAdmin && <button className={`btn ${tab === 'tasks' ? 'primary' : ''}`} onClick={() => setTab('tasks')}>课程申报</button>}
        {isAdmin && <button className={`btn ${tab === 'custom' ? 'primary' : ''}`} onClick={() => setTab('custom')}>私人定制</button>}
        {isDutyArrange && <button className={`btn ${tab === 'duty' ? 'primary' : ''}`} onClick={() => setTab('duty')}>值日安排</button>}
      </div>

      {/* 课时申报 */}
      {tab === 'qna' && (
        <>
          {isAdmin && <div className="card">
            <div className="toolbar" style={{ marginBottom: 0 }}>
              <h3 style={{ margin: 0 }}>批量导入申报</h3>
              <span className="spacer" />
              <button className="btn primary" onClick={() => openQnaModal(null)}>+ 新增申报</button>
            </div>
            <div className="toolbar" style={{ marginTop: 12 }}>
              <input type="file" accept=".xlsx,.xls,.csv" onChange={(e) => setImportFile(e.target.files[0])} style={{ width: 'auto' }} />
              <button className="btn primary" onClick={importQna} disabled={!importFile}>预览</button>
              <button className="btn" onClick={downloadTemplate}>下载导入模板</button>
            </div>
            <p className="muted" style={{ margin: 0 }}>表头：年级、学科、类型、教师、班级、日期、节数、星期、节次、内容</p>
          </div>}

          {isAdmin && <div className="card apply-settings">
            <button className={`apply-settings-head apply-settings-toggle ${settingsOpen ? '' : 'collapsed'}`} onClick={() => setSettingsOpen((v) => !v)} type="button">
              <h3>申报设置</h3>
              <span className="apply-settings-toggle-right">
                <span className="hint">申报设置</span>
                <span className={`apply-settings-arrow ${settingsOpen ? 'open' : ''}`}>▾</span>
              </span>
            </button>

            {settingsOpen && (
              <>
                {/* 分区一：表单显示 */}
                <div className="setting-section">
                  <div className="setting-row">
                    <div className="setting-icon">节</div>
                    <div className="setting-info">
                      <div className="setting-title">
                        显示节数
                        <span className={`setting-state ${showPeriodCount ? 'on' : 'off'}`}>{showPeriodCount ? '已开启' : '已关闭'}</span>
                      </div>
                      <div className="setting-desc">是否在教师手机端显示「节数」</div>
                    </div>
                    <label className="switch" title={showPeriodCount ? '点击关闭' : '点击开启'}>
                      <input type="checkbox" checked={showPeriodCount} onChange={toggleShowPeriodCount} />
                      <span className="switch-track"><span className="switch-thumb" /></span>
                    </label>
                  </div>

                  <div className="setting-row" style={{ marginTop: 16 }}>
                    <div className="setting-icon">时</div>
                    <div className="setting-info">
                      <div className="setting-title">一次时长</div>
                      <div className="setting-desc">按次计酬课程「一次」的时长标准</div>
                    </div>
                    <div className="setting-input-wrap">
                      <input
                        className="setting-input"
                        type="number" min="1" step="1"
                        value={onceDuration}
                        onChange={(e) => setOnceDuration(e.target.value)}
                      />
                      <span className="setting-unit">分钟</span>
                      <button className="btn primary sm" onClick={saveOnceDuration}>保存</button>
                    </div>
                  </div>
                </div>

                {/* 分区二：批量申报类型 */}
                <div className="setting-section">
                  <div className="setting-section-title">
                    批量申报类型
                  </div>
                  {!batchTypes ? <p className="muted" style={{ margin: 0 }}>加载中…</p> : (
                    <>
                      {batchTypes.typePays?.length > 0 && (
                        <div className="batch-type-group">
                          <div className="batch-type-group-label">按次计酬</div>
                          <div className="checkbox-list">
                            {batchTypes.typePays.map((n) => (
                              <label key={n} className="checkbox"><input type="checkbox" checked={batchTypes.selected.includes(n)} onChange={() => toggleBatchType(n)} />{n}</label>
                            ))}
                          </div>
                        </div>
                      )}
                      {batchTypes.typeCoefs?.length > 0 && (
                        <div className="batch-type-group">
                          <div className="batch-type-group-label">按课时折算</div>
                          <div className="checkbox-list">
                            {batchTypes.typeCoefs.map((n) => (
                              <label key={n} className="checkbox"><input type="checkbox" checked={batchTypes.selected.includes(n)} onChange={() => toggleBatchType(n)} />{n}</label>
                            ))}
                          </div>
                        </div>
                      )}
                      <div className="toolbar" style={{ marginTop: 14, marginBottom: 0 }}>
                        <button className="btn primary sm" onClick={saveBatchTypes}>保存类型</button>
                      </div>
                    </>
                  )}
                </div>
              </>
            )}
          </div>}

          <div className="card">
            <div className="card-head">
              <div className="toolbar" style={{ marginBottom: 0 }}>
                <button className={`btn sm ${listMode === 'pending' ? 'primary' : ''}`} onClick={() => { setListMode('pending'); clearSelection(); loadQna({ status: '', period_type: '', grade: '', date: '' }); }}>待处理{qnaList.filter((q) => q.status === 'pending' || q.status === 'grade_approved').length > 0 && <span className="tab-badge">{qnaList.filter((q) => q.status === 'pending' || q.status === 'grade_approved').length}</span>}</button>
                <button className={`btn sm ${listMode === 'history' ? 'primary' : ''}`} onClick={() => { setListMode('history'); clearSelection(); loadQna({ status: '', period_type: '', grade: '', date: '' }); }}>历史记录</button>
                {listMode === 'pending' && <button className="btn sm primary" onClick={reviewAllQna}>一键审核</button>}
              </div>
            </div>
            {listMode === 'pending' && selectedIds.size > 0 && (
              <div className="review-batchbar">
                <span className="review-batchbar-count">已选 {selectedIds.size} 条</span>
                <span className="spacer" />
                <button className="btn sm primary" onClick={() => reviewSelectedQna(true)}>批量通过</button>
                <button className="btn sm danger" onClick={() => reviewSelectedQna(false)}>批量驳回</button>
                <button className="btn sm ghost" onClick={clearSelection}>取消选择</button>
              </div>
            )}
            <div className="toolbar">
              <select value={qnaFilter.status} onChange={(e) => setQnaFilter({ ...qnaFilter, status: e.target.value })} style={{ width: 120 }}>
                <option value="">全部状态</option>
                <option value="pending">待年级组长审核</option>
                <option value="grade_approved">待课程中心终审</option>
                <option value="approved">已通过</option>
                <option value="rejected">已驳回</option>
                <option value="withdrawn">已撤回</option>
              </select>
              <select value={qnaFilter.period_type} onChange={(e) => setQnaFilter({ ...qnaFilter, period_type: e.target.value })} style={{ width: 120 }}>
                <option value="">全部类型</option>
                <option value="早自习">早自习</option>
                {typePays.map((t) => <option key={t.id} value={t.name}>{t.name}</option>)}
              </select>
              <input value={qnaFilter.grade} onChange={(e) => setQnaFilter({ ...qnaFilter, grade: e.target.value })} placeholder="年级，如 高一" style={{ width: 130 }} />
              <input type="date" value={qnaFilter.date} onChange={(e) => setQnaFilter({ ...qnaFilter, date: e.target.value })} style={{ width: 150 }} />
              <button className="btn" onClick={() => loadQna()}>筛选</button>
              <button className="btn ghost" onClick={() => { const f = { status: '', period_type: '', grade: '', date: '' }; setQnaFilter(f); loadQna(f); }}>重置</button>
              <span className="hint">共 {qnaList.length} 条</span>
            </div>
            <table>
              <thead><tr>{listMode === 'pending' && <th style={{ width: 36 }}></th>}<th>年级</th><th>学科</th><th>类型</th><th>教师</th><th>班级</th><th>时间</th><th>状态</th><th>操作</th></tr></thead>
              <tbody>
                {(() => {
                  const visible = qnaList.filter((q) => {
                    if (listMode === 'pending') return q.status === 'pending' || q.status === 'grade_approved';
                    return q.status === 'approved' || q.status === 'rejected' || q.status === 'withdrawn';
                  });
                  // 行渲染
                  const renderRow = (q) => (
                    <tr key={q.id} className={selectedIds.has(q.id) ? 'row-selected' : ''}>
                      {listMode === 'pending' && (
                        <td onClick={(e) => e.stopPropagation()}>
                          <label className="check"><input type="checkbox" checked={selectedIds.has(q.id)} onChange={() => toggleSelect(q.id)} /></label>
                        </td>
                      )}
                      <td>{q.grade}</td><td>{q.subject}</td><td><span className={`period-tag period-${q.period_type}`}>{q.period_type}</span></td><td>{q.teacher_name || '-'}</td><td>{q.class_name || '-'}</td>
                      <td>{q.date ? `${q.date} ${q.period_count ? `×${q.period_count}节` : ''}` : (q.day_of_week ? `周${q.day_of_week} 第${q.period_no}节` : '-')}</td>
                      <td><span className={`badge ${STATUS_CLS[q.status]}`}>{STATUS[q.status]}</span>
                        {q.grade_reviewed_by_name && <div className="muted" style={{ fontSize: 11 }}>一审：{q.grade_reviewed_by_name}</div>}
                      </td>
                      <td>
                        <div className="toolbar" style={{ marginBottom: 0, gap: 4 }}>
                          {listMode === 'pending' && isGradeLeader && !isAdmin && q.status === 'pending' && (
                            <button className="btn xs primary" onClick={() => reviewQna(q.id, true)}>一审通过</button>
                          )}
                          {listMode === 'pending' && isAdmin && (q.status === 'pending' || q.status === 'grade_approved') && (
                            <button className="btn xs primary" onClick={() => reviewQna(q.id, true)}>{q.status === 'grade_approved' ? '终审通过' : '通过'}</button>
                          )}
                          {listMode === 'pending' && (q.status === 'pending' || q.status === 'grade_approved') && (
                            <button className="btn xs danger" onClick={() => reviewQna(q.id, false)}>驳回</button>
                          )}
                          <div className="row-actions">
                            <button className="btn xs" onClick={() => setOpenActionId(openActionId === q.id ? null : q.id)}>更多</button>
                            {openActionId === q.id && (
                              <div className="row-actions-menu">
                                {isAdmin && listMode === 'pending' && q.status !== 'withdrawn' && (
                                  <button className="btn sm" onClick={() => { setOpenActionId(null); openQnaModal(q); }}>编辑</button>
                                )}
                                {isAdmin && q.status === 'approved' && (
                                  <button className="btn sm danger" onClick={() => { setOpenActionId(null); withdrawQna(q.id); }}>撤回</button>
                                )}
                                {isAdmin && (
                                  <button className="btn sm danger" onClick={() => { setOpenActionId(null); deleteQna(q.id); }}>删除</button>
                                )}
                              </div>
                            )}
                          </div>
                        </div>
                      </td>
                    </tr>
                  );
                  if (visible.length === 0) {
                    return <tr><td colSpan={listMode === 'pending' ? 9 : 8} className="muted">{listMode === 'pending' ? '暂无待处理申报' : '暂无历史记录'}</td></tr>;
                  }
                  // 待处理：按日期分组（组内按类型分组 + 勾选全选/组一键审核）
                  if (listMode === 'pending') {
                    const dates = [...new Set(visible.map(dateOf))].sort((a, b) => (a === '未定日期' ? 1 : b === '未定日期' ? -1 : (a < b ? -1 : 1)));
                    return dates.flatMap((d) => {
                      const dayItems = visible.filter((q) => dateOf(q) === d);
                      // 日内按类型分组
                      const typeOrder = [...new Set(dayItems.map((q) => q.period_type))].sort((a, b) => a.localeCompare(b, 'zh'));
                      const open = !expandedDates.has(d);
                      const dayReviewable = dayItems.filter(canReviewTarget);
                      const dayHeader = (
                        <tr key={`d-${d}`} className="date-group-row">
                          <td colSpan={9}>
                            <div className="date-group-head">
                              <button className={`date-group-fold ${open ? 'open' : ''}`} onClick={() => toggleDateGroup(d)}>▸</button>
                              <strong className="date-group-label">{dateLabel(d)}</strong>
                              <span className="date-group-meta">{dayItems.length} 条 · {dayReviewable.length} 待审</span>
                              <span className="spacer" />
                              <button className="btn xs ghost" onClick={() => { const ids = dayReviewable.map((x) => x.id); if (!ids.length) return toast.warn('该日没有待审核记录'); toggleSelectAll(ids); }}>{dayReviewable.every((x) => selectedIds.has(x.id)) && dayReviewable.length ? '取消全选' : '全选'}</button>
                              <button className="btn xs primary" onClick={() => reviewGroupQna(dayItems, true)}>整日通过</button>
                            </div>
                          </td>
                        </tr>
                      );
                      if (!open) return [dayHeader];
                      // 类型小节
                      const typeBlocks = typeOrder.map((tp) => {
                        const tpItems = dayItems.filter((q) => q.period_type === tp).sort((a, b) => (a.teacher_name || '').localeCompare(b.teacher_name || '', 'zh'));
                        const tpReviewable = tpItems.filter(canReviewTarget);
                        return (
                          <React.Fragment key={`d-${d}-t-${tp}`}>
                            <tr className="type-group-row">
                              <td colSpan={9}>
                                <div className="type-group-head">
                                  <span className={`period-tag period-${tp}`}>{tp}</span>
                                  <span className="date-group-meta">{tpItems.length} 条</span>
                                  <span className="spacer" />
                                  <button className="btn xs ghost" onClick={() => { const ids = tpReviewable.map((x) => x.id); if (!ids.length) return toast.warn('该类型没有待审核记录'); toggleSelectAll(ids); }}>{tpReviewable.every((x) => selectedIds.has(x.id)) && tpReviewable.length ? '取消全选' : '全选'}</button>
                                  <button className="btn xs primary" onClick={() => reviewGroupQna(tpItems, true)}>整组通过</button>
                                </div>
                              </td>
                            </tr>
                            {tpItems.map(renderRow)}
                          </React.Fragment>
                        );
                      });
                      return [dayHeader, ...typeBlocks];
                    });
                  }
                  // 历史记录：按月折叠
                  const months = [...new Set(visible.map(monthOf))].sort((a, b) => (a === '未定日期' ? 1 : b === '未定日期' ? -1 : (b < a ? 1 : -1)));
                  return months.flatMap((m) => {
                    const items = visible.filter((q) => monthOf(q) === m);
                    const open = expandedMonths.has(m);
                    const rows = [
                      <tr key={`month-${m}`} className="month-fold-row" onClick={() => toggleMonth(m)}>
                        <td colSpan={8}>
                          <span className={`month-fold-arrow ${open ? 'open' : ''}`}>▸</span>
                          <strong>{m === '未定日期' ? '未定日期' : `${m.slice(0,4)}年${m.slice(5,7)}月`}</strong>
                          <span className="hint" style={{ marginLeft: 8 }}>{items.length} 条</span>
                        </td>
                      </tr>,
                    ];
                    if (open) rows.push(...items.map(renderRow));
                    return rows;
                  });
                })()}
              </tbody>
            </table>
          </div>
        </>
      )}

      {/* 课程申报 */}
      {tab === 'tasks' && isAdmin && (
        <>
          <div className="card">
            <div className="card-head">
              <h3>课程列表</h3>
              <button className="btn primary sm" onClick={() => openTaskModal(null)}>+ 新建课程</button>
            </div>
            <table>
              <thead><tr><th>标题</th><th>年级</th><th>学科</th><th>计酬</th><th>填报</th><th>截止</th><th>操作</th></tr></thead>
              <tbody>
                {(() => {
                  const isLegacyCustom = (t) => ['一对一', '一对二', '一对多'].includes(t.period_type) && (t.source == null || t.source === 'manual');
                  const current = tasks.filter((t) => !isLegacyCustom(t));
                  const legacy = tasks.filter(isLegacyCustom);
                  return (
                    <>
                      {current.map((t) => (
                        <tr key={t.id}>
                          <td className="strong">{t.title}</td>
                          <td>{t.grade || '-'}</td>
                          <td>{t.subject || '-'}</td>
                          <td>{t.pay_mode === '正课折算' ? `${t.subject || '-'}（正课折算）` : t.period_type ? (t.pay_mode === '固定折算' || t.pay_mode === '折算' ? `${t.period_type}（固定折算）` : `${t.period_type}（${t.pay_rate ?? '按字典'}元/节）`) : '-'}</td>
                          <td><span className="badge">{t.apply_count ?? 0} 人</span></td>
                          <td>{t.deadline || '-'}</td>
                          <td>
                            <div className="toolbar" style={{ marginBottom: 0, gap: 6 }}>
                              <button className="btn sm" onClick={() => openApps(t)}>审核{t.pending_count > 0 && <span className="tab-badge">{t.pending_count}</span>}</button>
                              <button className="btn sm" onClick={() => openLinkModal(t)}>分享</button>
                              <button className="btn sm" onClick={() => openTaskModal(t)}>编辑</button>
                              <button className="btn sm danger" onClick={() => deleteTask(t)}>删除</button>
                            </div>
                          </td>
                        </tr>
                      ))}
                      {legacy.length > 0 && (
                        <tr className="app-date-row" onClick={() => setShowLegacyCustom(!showLegacyCustom)}>
                          <td colSpan={7}>
                            <span className={`app-date-arrow ${showLegacyCustom ? 'open' : ''}`}>▸</span>
                            <strong className="app-date-label">旧私人订制课（{legacyCustomEnabled ? '可用' : '已停用'}，{legacy.length} 门）</strong>
                            <span className="hint" style={{ marginLeft: 8 }}>{legacyCustomEnabled ? '教师可正常填报' : '已改走「私人定制」，可在「私人定制」标签开启'}</span>
                          </td>
                        </tr>
                      )}
                      {showLegacyCustom && legacy.map((t) => (
                        <tr key={t.id} className="legacy-row">
                          <td className="strong">{t.title}</td>
                          <td>{t.grade || '-'}</td>
                          <td>{t.subject || '-'}</td>
                          <td>{t.period_type}（按次计酬）</td>
                          <td><span className="badge">{t.apply_count ?? 0} 人</span></td>
                          <td>{t.deadline || '-'}</td>
                          <td>
                            <div className="toolbar" style={{ marginBottom: 0, gap: 6 }}>
                              <button className="btn sm" onClick={() => openApps(t)}>审核</button>
                              <button className="btn sm danger" onClick={() => deleteTask(t)}>删除</button>
                            </div>
                          </td>
                        </tr>
                      ))}
                      {tasks.length === 0 && <tr><td colSpan={7} className="muted">暂无课程，点「新建课程」创建</td></tr>}
                    </>
                  );
                })()}
              </tbody>
            </table>
          </div>
        </>
      )}

      {/* 家长私人定制申请审核 */}
      {tab === 'custom' && isAdmin && (
        <>
          <div className="toolbar" style={{ marginBottom: 12 }}>
            <div className="seg-switch" style={{ marginBottom: 0 }}>
              <button className={`seg-btn ${customSub === 'parent' ? 'on' : ''}`} onClick={() => setCustomSub('parent')}>家长申请（一对一）</button>
              <button className={`seg-btn ${customSub === 'teacher' ? 'on' : ''}`} onClick={() => setCustomSub('teacher')}>老师发起（一对二/一对多）</button>
            </div>
            <span className="spacer" />
            <button className="btn sm" onClick={openParentEntry}>家长申请入口二维码</button>
          </div>

          <div className="card" style={{ padding: '12px 16px' }}>
            <div className="toolbar" style={{ marginBottom: 0 }}>
              <div>
                <strong style={{ fontSize: 14 }}>旧私人订制课（过渡期并存）</strong>
                <p className="muted" style={{ margin: '4px 0 0', fontSize: 12 }}>
                  教务发「一对一/一对二/一对多」课程、全体教师自由填报的旧流程。开启后老师端可正常填报；关闭则改用上方新流程。
                </p>
              </div>
              <span className="spacer" />
              <label className="switch" title={legacyCustomEnabled ? '点击关闭' : '点击开启'}>
                <input type="checkbox" checked={legacyCustomEnabled} onChange={(e) => toggleLegacyCustom(e.target.checked)} />
                <span className="switch-track"><span className="switch-thumb" /></span>
              </label>
            </div>
          </div>

          {customSub === 'parent' && (
        <div className="card">
          <div className="card-head">
            <h3>家长申请（一对一）</h3>
            <div className="toolbar" style={{ marginBottom: 0 }}>
              {[
                { key: 'pending', label: '待审核' },
                { key: 'approved', label: '已通过' },
                { key: 'rejected', label: '已驳回' },
                { key: 'all', label: '全部' },
              ].map((f) => (
                <button key={f.key} className={`app-filter-btn ${parentFilter === f.key ? 'on' : ''}`} onClick={() => setParentFilter(f.key)}>{f.label}</button>
              ))}
            </div>
          </div>
          <div className="table-wrap">
            <table>
              <thead><tr><th>学生</th><th>家长</th><th>手机号</th><th>学科</th><th>指定老师</th><th>形式</th><th>次数</th><th>状态</th><th style={{ width: 160 }}>操作</th></tr></thead>
              <tbody>
                {parentRequests.map((p) => (
                  <tr key={p.id}>
                    <td className="strong">{p.student_name}</td>
                    <td>{p.parent_name || '-'}</td>
                    <td>{p.parent_phone}</td>
                    <td>{p.subject}</td>
                    <td>{p.teacher_name || `#${p.teacher_id}`}</td>
                    <td>{p.period_type}</td>
                    <td>{p.lesson_count != null ? `${p.lesson_count} 节` : '-'}</td>
                    <td>
                      {p.status === 'pending' && <span className="badge warn">待审核</span>}
                      {p.status === 'approved' && <span className="badge ok">已通过</span>}
                      {p.status === 'rejected' && <span className="badge danger">已驳回</span>}
                    </td>
                    <td>
                      {p.status === 'pending' ? (
                        <div className="toolbar" style={{ marginBottom: 0, gap: 6 }}>
                          <button className="btn sm primary" onClick={() => approveParent(p)}>通过</button>
                          <button className="btn sm danger" onClick={() => rejectParent(p)}>驳回</button>
                        </div>
                      ) : p.status === 'approved' && p.task_id ? (
                        <div className="toolbar" style={{ marginBottom: 0, gap: 6 }}>
                          <button className="btn sm" onClick={() => openApps({ id: p.task_id, title: `${p.student_name} · ${p.subject}（${p.period_type}）` })}>审核填报</button>
                        </div>
                      ) : (
                        <span className="muted" style={{ fontSize: 12 }}>{p.review_note || '—'}</span>
                      )}
                    </td>
                  </tr>
                ))}
                {parentRequests.length === 0 && <tr><td colSpan={9} className="muted">暂无家长申请</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
          )}

          {customSub === 'teacher' && (
        <div className="card">
          <div className="card-head">
            <h3>老师发起（一对二/一对多）</h3>
          </div>
          <div className="table-wrap">
            <table>
              <thead><tr><th>标题</th><th>学科</th><th>形式</th><th>学生名单</th><th>次数</th><th>单价</th><th>确认进度</th><th>状态</th><th style={{ width: 160 }}>操作</th></tr></thead>
              <tbody>
                {teacherTasks.map((t) => {
                  const total = (t.student_list || []).length;
                  const confirmed = (t.confirmed_students || []).length;
                  return (
                    <tr key={t.id}>
                      <td className="strong">{t.title}</td>
                      <td>{t.subject}</td>
                      <td>{t.period_type}</td>
                      <td>{(t.student_list || []).join('、')}</td>
                      <td>{t.lesson_count ?? 1} 节</td>
                      <td>{t.pay != null ? `${t.pay} 元/节` : '-'}</td>
                      <td>{confirmed} / {total} 已确认</td>
                      <td>
                        {t.status === 'pending' && <span className="badge warn">待审核</span>}
                        {t.status === 'approved' && <span className="badge info">待家长确认</span>}
                        {t.status === 'confirmed' && <span className="badge ok">已全部确认</span>}
                        {t.status === 'rejected' && <span className="badge danger">已驳回</span>}
                      </td>
                      <td>
                        {t.status === 'pending' ? (
                          <div className="toolbar" style={{ marginBottom: 0, gap: 6 }}>
                            <button className="btn sm primary" onClick={() => approveTeacherTask(t)}>通过</button>
                            <button className="btn sm danger" onClick={() => rejectTeacherTask(t)}>驳回</button>
                          </div>
                        ) : t.status === 'confirmed' ? (
                          <div className="toolbar" style={{ marginBottom: 0, gap: 6 }}>
                            <button className="btn sm" onClick={() => openApps({ id: t.id, title: t.title })}>审核填报</button>
                          </div>
                        ) : (
                          <span className="muted" style={{ fontSize: 12 }}>
                            {t.status === 'rejected' && t.review_note ? `驳回：${t.review_note}` : t.status === 'approved' && t.confirm_url ? (
                              <a href={t.confirm_url} target="_blank" rel="noreferrer" style={{ color: 'var(--primary)', wordBreak: 'break-all' }}>{t.confirm_url}</a>
                            ) : '—'}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
                {teacherTasks.length === 0 && <tr><td colSpan={9} className="muted">暂无老师发起的计划</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
          )}
        </>
      )}

      {/* 值日安排（独立功能：排班 + 履职日报 + 两级审批后计酬） */}
      {tab === 'duty' && isDutyArrange && (
        <>
          {/* 安排值日 */}
          <div className="card">
            <div className="card-head">
              <h3>安排值日</h3>
            </div>
            <div className="seg-switch">
              <button className={`seg-btn ${dutyForm.mode === 'once' ? 'on' : ''}`} onClick={() => setDutyForm({ ...dutyForm, mode: 'once' })}>临时单次</button>
              <button className={`seg-btn ${dutyForm.mode === 'fixed' ? 'on' : ''}`} onClick={() => setDutyForm({ ...dutyForm, mode: 'fixed' })}>固定排班</button>
            </div>
            <div className="form-grid">
              <div><label>值日教师 *</label>
                <select value={dutyForm.teacher_id} onChange={(e) => setDutyForm({ ...dutyForm, teacher_id: e.target.value })}>
                  <option value="">请选择</option>
                  {teachers.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
              </div>
              <div><label>值日类型 *</label>
                <select value={dutyForm.duty_type} onChange={(e) => setDutyForm({ ...dutyForm, duty_type: e.target.value })}>
                  <option value="行政">行政</option>
                  <option value="高一">高一</option>
                  <option value="高二">高二</option>
                  <option value="高三">高三</option>
                </select>
              </div>
              <div><label>档位金额 *</label>
                <select value={dutyForm.pay_amount} onChange={(e) => setDutyForm({ ...dutyForm, pay_amount: e.target.value })}>
                  <option value="">请选择</option>
                  {dutyTiers.map((t) => <option key={t} value={t}>{t} 元</option>)}
                </select>
              </div>
              {dutyForm.mode === 'once' ? (
                <div><label>值日日期 *</label><input type="date" value={dutyForm.duty_date} onChange={(e) => setDutyForm({ ...dutyForm, duty_date: e.target.value })} /></div>
              ) : (
                <>
                  <div><label>星期 *</label>
                    <select value={dutyForm.day_of_week} onChange={(e) => setDutyForm({ ...dutyForm, day_of_week: e.target.value })}>
                      <option value="">请选择</option>
                      {['周一','周二','周三','周四','周五','周六','周日'].map((d, i) => <option key={i + 1} value={i + 1}>{d}</option>)}
                    </select>
                  </div>
                  <div><label>开始日期 *</label><input type="date" value={dutyForm.from} onChange={(e) => setDutyForm({ ...dutyForm, from: e.target.value })} /></div>
                  <div><label>结束日期 *</label><input type="date" value={dutyForm.to} onChange={(e) => setDutyForm({ ...dutyForm, to: e.target.value })} /></div>
                </>
              )}
              <div style={{ gridColumn: '1 / -1' }}><label>备注（选填）</label><input value={dutyForm.note} onChange={(e) => setDutyForm({ ...dutyForm, note: e.target.value })} placeholder="如 值日看班" /></div>
            </div>
            <div className="toolbar" style={{ justifyContent: 'flex-end', marginTop: 14, marginBottom: 0 }}>
              <button className="btn primary" onClick={submitDuty}>安排值日</button>
            </div>

            {/* 批量导入 */}
            <div className="duty-import-bar">
              <span className="duty-import-label">批量导入临时排班</span>
              <input type="file" accept=".xlsx,.xls,.csv" onChange={(e) => setDutyImportFile(e.target.files[0])} style={{ width: 'auto' }} />
              <button className="btn sm" onClick={previewDutyImport} disabled={!dutyImportFile}>预览</button>
              <button className="btn sm ghost" onClick={downloadDutyTemplate}>下载模板</button>
            </div>
          </div>

          {/* 值日课务申报类型配置 */}
          <div className="card">
            <div className="card-head">
              <h3>值日申报类型</h3>
            </div>
            {!dutyApplyTypes ? (
              <p className="muted" style={{ margin: 0 }}>加载中…</p>
            ) : (
              <>
                <div className="checkbox-list">
                  {dutyApplyTypes.candidates.map((n) => (
                    <label key={n} className="checkbox">
                      <input type="checkbox" checked={dutyApplyTypes.selected.includes(n)} onChange={() => toggleDutyApplyType(n)} />
                      {n}
                    </label>
                  ))}
                </div>
                <div className="toolbar" style={{ marginTop: 14, marginBottom: 0 }}>
                  <span className="spacer" />
                  <button className="btn primary sm" onClick={saveDutyApplyTypes}>保存类型</button>
                </div>
              </>
            )}
          </div>

          {/* 值日档位金额配置 */}
          <div className="card">
            <div className="card-head">
              <h3>值日档位金额</h3>
            </div>
            <div className="toolbar" style={{ marginBottom: 0 }}>
              <input value={dutyTiersText} onChange={(e) => setDutyTiersText(e.target.value)} placeholder="多个金额用逗号分隔，如 60、120、200" style={{ flex: 1 }} />
              <button className="btn primary sm" onClick={saveDutyTiers}>保存档位</button>
            </div>
            <p className="muted" style={{ margin: '10px 0 0', fontSize: 12 }}>安排值日时从这些档位中选一个作为该教师当天的值日补贴金额。</p>
          </div>

          {/* 值日排班 */}
          <div className="card">
            <div className="card-head">
              <h3>值日排班</h3>
              <span className="hint">{dutyAssignments.length} 条</span>
            </div>
            <div className="toolbar" style={{ marginBottom: 10 }}>
              <input type="date" value={dutyFrom} onChange={(e) => setDutyFrom(e.target.value)} title="开始日期" />
              <span className="muted" style={{ fontSize: 13 }}>至</span>
              <input type="date" value={dutyTo} onChange={(e) => setDutyTo(e.target.value)} title="结束日期" />
              <button className="btn sm ghost" onClick={() => { setDutyFrom(''); setDutyTo(''); }}>清除</button>
            </div>
            {dutyAssignments.length === 0 ? (
              <p className="muted" style={{ textAlign: 'center', padding: '24px 0', margin: 0 }}>暂无值日排班，用上方表单或批量导入安排</p>
            ) : (
              <table>
                <thead><tr><th>教师</th><th>值日类型</th><th>日期</th><th>档位</th><th>日报</th><th style={{ textAlign: 'right' }}>操作</th></tr></thead>
                <tbody>
                  {dutyAssignments.map((a) => (
                    <tr key={a.id}>
                      <td className="strong">{a.teacher_name}</td>
                      <td><span className={`badge ${a.duty_type === '行政' ? 'primary' : 'neutral'}`}>{a.duty_type || '行政'}</span></td>
                      <td className="num">{a.duty_date}</td>
                      <td className="num">{a.pay_amount} 元</td>
                      <td>{a.report_id
                        ? <span className={`badge ${(DUTY_STATUS[a.report_status] || {}).cls || 'warn'}`}>{(DUTY_STATUS[a.report_status] || {}).label || a.report_status}</span>
                        : <span className="badge neutral">未交日报</span>}
                      </td>
                      <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                        <button className="btn xs ghost" onClick={() => openDutyEdit(a)}>编辑</button>
                        {!a.report_id && <button className="btn xs danger" onClick={() => deleteDutyAssignment(a.id)}>删除</button>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          {/* 值日编辑弹窗：改类型 / 代换老师 / 改档位 / 备注 */}
          {dutyEdit && (
            <div className="modal-overlay" onClick={() => setDutyEdit(null)}>
              <div className="modal" onClick={(e) => e.stopPropagation()}>
                <div className="modal-head">
                  <h3>编辑值日排班</h3>
                  <button className="btn ghost sm" onClick={() => setDutyEdit(null)}>关闭</button>
                </div>
                <div className="form-grid">
                  <div><label>值日教师（代换）*</label>
                    <select value={dutyEdit.teacher_id} onChange={(e) => setDutyEdit({ ...dutyEdit, teacher_id: e.target.value })}>
                      {teachers.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                    </select>
                  </div>
                  <div><label>值日类型 *</label>
                    <select value={dutyEdit.duty_type} onChange={(e) => setDutyEdit({ ...dutyEdit, duty_type: e.target.value })}>
                      <option value="行政">行政</option>
                      <option value="高一">高一</option>
                      <option value="高二">高二</option>
                      <option value="高三">高三</option>
                    </select>
                  </div>
                  <div><label>档位金额 *</label>
                    <select value={dutyEdit.pay_amount} onChange={(e) => setDutyEdit({ ...dutyEdit, pay_amount: e.target.value })}>
                      {dutyTiers.map((t) => <option key={t} value={t}>{t} 元</option>)}
                    </select>
                  </div>
                  <div><label>备注（选填）</label>
                    <input value={dutyEdit.note} onChange={(e) => setDutyEdit({ ...dutyEdit, note: e.target.value })} />
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 16 }}>
                  <button className="btn" onClick={() => setDutyEdit(null)}>取消</button>
                  <button className="btn primary" onClick={saveDutyEdit}>保存</button>
                </div>
              </div>
            </div>
          )}

          {/* 值日日报审核：入口按钮，点击弹出审核窗 */}
          <div className="card">
            <div className="card-head">
              <h3>值日日报审核</h3>
              <button className="btn primary sm" onClick={() => setDutyReviewOpen(true)}>
                审核日报{dutyReports.length > 0 ? `（${dutyReports.length}）` : ''}
              </button>
            </div>
          </div>
        </>
      )}

      {/* 值日日报审核弹窗 */}
      {dutyReviewOpen && (
        <div className="modal-overlay" onClick={() => setDutyReviewOpen(false)}>
          <div className="modal review-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>值日日报审核</h3>
              <button className="btn ghost sm" onClick={() => setDutyReviewOpen(false)}>关闭</button>
            </div>
            <div className="toolbar" style={{ marginBottom: 12 }}>
              <select value={dutyReportStatus} onChange={(e) => setDutyReportStatus(e.target.value)} style={{ width: 130 }}>
                <option value="">全部状态</option>
                <option value="pending">待一审</option>
                <option value="grade_approved">待终审</option>
                <option value="approved">已通过</option>
                <option value="rejected">已驳回</option>
              </select>
              <span className="hint">共 {dutyReports.length} 条</span>
            </div>
            {dutyReports.length === 0 ? (
              <p className="muted" style={{ textAlign: 'center', padding: '24px 0', margin: 0 }}>暂无值日日报</p>
            ) : (
              <div className="duty-report-list">
                {dutyReports.map((r) => (
                  <div key={r.id} className="duty-report-item">
                    <div className="duty-report-avatar">{r.teacher_name?.charAt(0) || '值'}</div>
                    <div className="duty-report-main">
                      <div className="duty-report-head">
                        <span className="duty-report-name">{r.teacher_name}</span>
                        <span className="duty-report-date">{r.duty_date}</span>
                        <span className="duty-report-pay">{r.pay_amount} 元</span>
                        <span className={`badge ${(DUTY_STATUS[r.status] || {}).cls || 'warn'}`}>{(DUTY_STATUS[r.status] || {}).label || r.status}</span>
                      </div>
                      {r.content && <div className="duty-report-content">{r.content}</div>}
                      {r.attachments?.length > 0 && (
                        <div className="duty-report-atts">
                          {r.attachments.map((att) => (
                            <button key={att.id} className="duty-report-att" onClick={() => previewDutyAtt(att)} title={att.filename}>
                              <span className="duty-report-att-ico"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2" /><circle cx="8.5" cy="8.5" r="1.5" /><path d="m21 15-5-5L5 21" /></svg></span>
                              <span className="duty-report-att-name">{att.filename || '截图'}</span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                    {(r.status === 'pending' || r.status === 'grade_approved') && (
                      <div className="duty-report-actions">
                        {isGradeLeader && r.status === 'pending' && (
                          <button className="btn sm primary" onClick={() => reviewDutyReport(r.id, true)}>一审通过</button>
                        )}
                        {isAdmin && (
                          <button className="btn sm primary" onClick={() => reviewDutyReport(r.id, true)}>终审通过</button>
                        )}
                        <button className="btn sm danger" onClick={() => reviewDutyReport(r.id, false)}>驳回</button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* 课程填报批量导入弹窗 */}
      {courseImport && (
        <div className="modal-overlay" onClick={() => { setCourseImport(null); setCoursePreview(null); }}>
          <div className="modal" style={{ maxWidth: 560 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>批量导入「{courseImport.task.title}」填报</h3>
              <button className="btn ghost" onClick={() => { setCourseImport(null); setCoursePreview(null); }}>关闭</button>
            </div>
            <div className="toolbar">
              <input type="file" accept=".xlsx,.xls,.csv" onChange={(e) => setCourseImport({ ...courseImport, file: e.target.files[0] })} style={{ width: 'auto' }} />
              <button className="btn primary" onClick={previewCourseImport} disabled={!courseImport.file}>预览</button>
              <button className="btn" onClick={() => downloadCourseTemplate(courseImport.task)}>下载导入模板</button>
            </div>
            <p className="muted" style={{ margin: '12px 0 0' }}>
              {courseImport.task.pay_mode === '按次计酬' ? '表头：教师、上课日期、学生姓名、时长(分钟)。' :
               courseImport.task.pay_mode === '正课折算' ? '表头：教师、上课日期、班级、节次、学科。' :
               courseImport.task.chargeable ? '表头：教师、上课日期、是否收费、学生名单、课时数。收费行填学生名单（逗号分隔），不收费行填课时数。' :
               '表头：教师、上课日期、学生姓名、上课内容、课时数。'}
              导入后统一待审核。
            </p>
          </div>
        </div>
      )}

      {coursePreview && (
        <ImportPreview
          title={`批量导入「${courseImport.task.title}」填报`}
          columns={courseImport.task.chargeable ? ['教师', '上课日期', '是否收费', '学生名单', '课时数'] : ['教师', '上课日期', '学生/班级', '时长/节次', '学科/内容']}
          rows={coursePreview.rows}
          summary={coursePreview.summary}
          onConfirm={confirmCourseImport}
          onClose={() => setCoursePreview(null)}
        />
      )}

      {/* 值日排班批量导入预览 */}
      {dutyImportPreview && (
        <ImportPreview
          title="批量导入值日排班"
          columns={['教师', '日期', '年级', '档位金额', '备注']}
          rows={dutyImportPreview.rows}
          summary={dutyImportPreview.summary}
          onConfirm={confirmDutyImport}
          onClose={() => setDutyImportPreview(null)}
        />
      )}

      {/* 课程新建/编辑弹窗 */}
      {taskModal && (
        <div className="modal-overlay" onClick={closeTaskModal}>
          <div className="modal" style={{ maxWidth: 720 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>{editingTask ? '编辑课程' : '新建课程'}</h3>
              <button className="btn ghost sm" onClick={closeTaskModal}>关闭</button>
            </div>
            <form onSubmit={submitTask}>
              <div className="form-grid">
                <div><label>课程标题</label><input value={taskForm.title} onChange={(e) => setTaskForm({ ...taskForm, title: e.target.value })} required placeholder="如 2026 秋季竞赛辅导" /></div>
                <div><label>年级</label>
                  <select value={taskForm.grade} onChange={(e) => setTaskForm({ ...taskForm, grade: e.target.value })}>
                    <option value="">请选择</option>
                    {grades.map((g) => <option key={g} value={g}>{g}</option>)}
                  </select>
                </div>
                <div><label>学科</label><input value={taskForm.subject} onChange={(e) => setTaskForm({ ...taskForm, subject: e.target.value })} placeholder="如 数学" /></div>
                <div><label>截止日期</label><input type="date" value={taskForm.deadline} onChange={(e) => setTaskForm({ ...taskForm, deadline: e.target.value })} /></div>
                <div><label>计酬方式</label>
                  <select value={taskForm.pay_mode} onChange={(e) => setTaskForm({ ...taskForm, pay_mode: e.target.value, period_type: '' })}>
                    <option value="按次计酬">按次计酬（单价 × 节数）</option>
                    <option value="固定折算">固定折算（节数 × 固定系数）</option>
                    <option value="正课折算">正课折算（节数 ×（学科系数+班额系数））</option>
                  </select>
                </div>
                {taskForm.pay_mode !== '正课折算' && (
                  <div><label>{taskForm.pay_mode === '固定折算' ? '折算类型' : '按次计酬类型'}</label>
                    <select value={taskForm.period_type} onChange={(e) => setTaskForm({ ...taskForm, period_type: e.target.value })}>
                      <option value="">请选择</option>
                      {taskForm.pay_mode === '固定折算'
                        ? typeCoefs.map((t) => <option key={t.id} value={t.name}>{t.name}（系数 {t.coefficient}）</option>)
                        : typePays.filter((t) => legacyCustomEnabled || !['一对一', '一对二', '一对多'].includes(t.name)).map((t) => <option key={t.id} value={t.name}>{t.name}（{t.pay}元/节）</option>)}
                    </select>
                  </div>
                )}
                {taskForm.pay_mode === '固定折算' && (
                  <div className="switch-row" style={{ gridColumn: '1 / -1' }}>
                    <div className="switch-info">
                      <div className="switch-info-title">支持收费</div>
                      <div className="switch-info-desc">教师填报时可选「收费/不收费」</div>
                    </div>
                    <label className="switch" title={taskForm.chargeable ? '点击关闭' : '点击开启'}>
                      <input type="checkbox" checked={taskForm.chargeable} onChange={(e) => setTaskForm({ ...taskForm, chargeable: e.target.checked })} />
                      <span className="switch-track"><span className="switch-thumb" /></span>
                    </label>
                  </div>
                )}
              </div>

              <div className="mt">
                <div className="toolbar" style={{ marginBottom: 8 }}>
                  <label style={{ margin: 0 }}>自定义申报字段（教师填报时需填写）</label>
                  <span className="spacer" />
                  <button type="button" className="btn sm" onClick={addField}>+ 添加字段</button>
                </div>
                {fieldList.length === 0 && <p className="muted">暂无自定义字段</p>}
                {fieldList.map((f, i) => (
                  <div key={i} className="form-grid" style={{ marginBottom: 8 }}>
                    <div><label>字段名</label><input value={f.label} onChange={(e) => setField(i, 'label', e.target.value)} placeholder="如 辅导专题" /></div>
                    <div><label>类型</label>
                      <select value={f.type} onChange={(e) => setField(i, 'type', e.target.value)}>
                        <option value="text">文本</option>
                        <option value="textarea">多行文本</option>
                        <option value="number">数字</option>
                        <option value="date">日期</option>
                        <option value="select">下拉</option>
                      </select>
                    </div>
                    {f.type === 'select' && (
                      <div><label>下拉选项（逗号分隔）</label><input value={f.options} onChange={(e) => setField(i, 'options', e.target.value)} placeholder="如 高一,高二,高三" /></div>
                    )}
                    <div><label>必填</label>
                      <input type="checkbox" checked={!!f.required} onChange={(e) => setField(i, 'required', e.target.checked)} />
                    </div>
                    <div><button type="button" className="btn sm danger" onClick={() => delField(i)}>删除</button></div>
                  </div>
                ))}
              </div>

              <div className="toolbar" style={{ justifyContent: 'flex-end', marginTop: 16, marginBottom: 0 }}>
                <button type="button" className="btn" onClick={closeTaskModal}>取消</button>
                <button type="submit" className="btn primary">{editingTask ? '保存修改' : '创建课程并生成分享'}</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 收费申报审核录入弹窗 */}
      {chargeReview && (
        <div className="modal-overlay" onClick={() => setChargeReview(null)}>
          <div className="modal" style={{ maxWidth: 460 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>收费审核录入</h3>
              <button className="btn ghost sm" onClick={() => setChargeReview(null)}>取消</button>
            </div>

            <div className="charge-review-meta">
              <div className="charge-review-row"><span className="cr-label">教师</span><span>{chargeReview.teacher_name || '-'}</span></div>
              <div className="charge-review-row"><span className="cr-label">日期</span><span>{chargeReview.date || '-'}</span></div>
              <div className="charge-review-row">
                <span className="cr-label">学生</span>
                <span>
                  {(chargeReview.form_data?.students || []).join('、') || '-'}
                  {(chargeReview.form_data?.students || []).length > 0 && (
                    <span className="cr-student-count">共 {(chargeReview.form_data.students).length} 人</span>
                  )}
                </span>
              </div>
            </div>

            <div className="charge-review-form">
              <div className="cr-field">
                <label>学生缴费总额（元）</label>
                <input type="number" min="0" step="1" autoFocus placeholder="如 800" value={chargeFee} onChange={(e) => setChargeFee(e.target.value)} />
                {(() => {
                  const n = (chargeReview.form_data?.students || []).length;
                  const fee = Number(chargeFee);
                  if (n > 0 && Number.isFinite(fee) && fee > 0) {
                    const avg = Math.round((fee / n) * 100) / 100;
                    return <span className="cr-hint">共 {n} 人，人均约 {avg} 元</span>;
                  }
                  return <span className="cr-hint">缴费留档，不等于老师课酬</span>;
                })()}
              </div>
              <div className="cr-field">
                <label>老师课酬（元）</label>
                <input type="number" min="0" step="1" placeholder="如 300" value={chargeTeacherPay} onChange={(e) => setChargeTeacherPay(e.target.value)} />
                <span className="cr-hint">计入老师课酬统计</span>
              </div>
            </div>

            <div className="toolbar" style={{ justifyContent: 'flex-end', marginTop: 16, marginBottom: 0 }}>
              <button className="btn" onClick={() => setChargeReview(null)}>取消</button>
              <button className="btn primary" onClick={submitChargeReview}>确认通过</button>
            </div>
          </div>
        </div>
      )}

      {/* 修改已通过申报弹窗 */}
      {editApp && (
        <div className="modal-overlay" style={{ zIndex: 60 }} onClick={() => setEditApp(null)}>
          <div className="modal" style={{ maxWidth: 520 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>修改已通过申报</h3>
              <button className="btn ghost sm" onClick={() => setEditApp(null)}>关闭</button>
            </div>
            <div className="charge-review-meta" style={{ marginTop: 0 }}>
              <div className="charge-review-row"><span className="cr-label">教师</span><span>{editApp.app.teacher_name || '-'}</span></div>
              <div className="charge-review-row"><span className="cr-label">类型</span><span>{openTask?.period_type || '-'}</span></div>
              <div className="charge-review-row"><span className="cr-label">当前日期</span><span>{editApp.app.date || '-'}</span></div>
              {editApp.app.is_charge && (
                <>
                  <div className="charge-review-row"><span className="cr-label">当前缴费</span><span>{editApp.app.charge_amount ?? '-'} 元</span></div>
                  <div className="charge-review-row"><span className="cr-label">当前课酬</span><span>{editApp.app.teacher_pay ?? '-'} 元</span></div>
                </>
              )}
            </div>
            <p className="muted" style={{ marginTop: 8 }}>改后同步更新已生成的计酬记录</p>
            <div className="form-grid">
              <div className="form-row">
                <label>上课日期 *</label>
                <input type="date" value={editApp.date} onChange={(e) => setEditField('date', e.target.value)} />
              </div>
              {editApp.app.is_charge && (
                <>
                  <div className="form-row">
                    <label>学生缴费总额（元）*</label>
                    <input type="number" min="0" step="1" value={editApp.fee} onChange={(e) => setEditField('fee', e.target.value)} />
                  </div>
                  <div className="form-row">
                    <label>老师课酬（元）*</label>
                    <input type="number" min="0" step="1" value={editApp.teacherPay} onChange={(e) => setEditField('teacherPay', e.target.value)} />
                  </div>
                  <div className="form-row" style={{ gridColumn: '1 / -1' }}>
                    <label>学生名单（顿号/逗号分隔）</label>
                    <textarea rows={2} value={editApp.students} onChange={(e) => setEditField('students', e.target.value)} placeholder="张三、李四" />
                  </div>
                </>
              )}
            </div>
            <div className="toolbar" style={{ justifyContent: 'flex-end', marginTop: 16, marginBottom: 0 }}>
              <button className="btn" onClick={() => setEditApp(null)}>取消</button>
              <button className="btn primary" onClick={submitEditApp} disabled={editSaving}>{editSaving ? '保存中…' : '保存修改'}</button>
            </div>
          </div>
        </div>
      )}

      {/* 附件预览弹层 */}
      {attPreview && (
        <div className="modal-overlay" onClick={() => { URL.revokeObjectURL(attPreview.url); setAttPreview(null); }}>
          <div className="modal" style={{ maxWidth: 640 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>附件预览</h3>
              <button className="btn ghost sm" onClick={() => { URL.revokeObjectURL(attPreview.url); setAttPreview(null); }}>关闭</button>
            </div>
            <div style={{ textAlign: 'center', padding: '12px 0' }}>
              <img src={attPreview.url} alt={attPreview.filename || '附件'} style={{ maxWidth: '100%', maxHeight: '70vh', borderRadius: 8 }} />
              <p className="muted" style={{ marginTop: 8 }}>{attPreview.filename}</p>
            </div>
          </div>
        </div>
      )}

      {/* 分享二维码弹层 */}
      {linkModal && (
        <div className="modal-overlay" onClick={() => setLinkModal(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3>分享课程填报</h3>
            <p className="muted">{linkModal.title}</p>
            <div className="share-body">
              <div className="share-qr">
                {qrDataUrl
                  ? <img src={qrDataUrl} alt="课程二维码" className="share-qr-img" />
                  : <div className="share-qr-placeholder">二维码生成中…</div>}
                <div className="share-qr-label">老师手机扫码填报</div>
              </div>
              <div className="share-link-col">
                <label className="share-label">分享链接</label>
                <div className="link-box">{linkModal.share_url || `${window.location.origin}/course/${linkModal.share_token}`}</div>
                <div className="toolbar" style={{ marginTop: 8 }}>
                  <button className="btn primary sm" onClick={copyLink}>{copied ? '已复制' : '复制链接'}</button>
                  <button className="btn sm" onClick={downloadQr} disabled={!qrDataUrl}>下载二维码</button>
                  <button className="btn sm" onClick={downloadShare} disabled={!qrDataUrl}>下载分享图</button>
                </div>
              </div>
            </div>
            <div className="toolbar" style={{ marginTop: 12 }}>
              <span className="spacer" />
              <button className="btn" onClick={() => setLinkModal(null)}>关闭</button>
            </div>
          </div>
        </div>
      )}

      {/* 家长申请入口二维码弹层 */}
      {parentEntryModal && (
        <div className="modal-overlay" onClick={() => setParentEntryModal(false)}>
          <div className="modal" style={{ maxWidth: 560 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>家长申请入口</h3>
              <button className="btn ghost sm" onClick={() => setParentEntryModal(false)}>关闭</button>
            </div>
            <p className="muted" style={{ marginTop: 0 }}>家长扫码直达申请页</p>
            <div className="share-body">
              <div className="share-qr">
                {parentEntryQr
                  ? <img src={parentEntryQr} alt="家长申请入口二维码" className="share-qr-img" />
                  : <div className="share-qr-placeholder">二维码生成中…</div>}
                <div className="share-qr-label">家长扫码申请</div>
              </div>
              <div className="share-link-col">
                <label className="share-label">申请链接</label>
                <div className="link-box">{parentEntryUrl}</div>
                <div className="toolbar" style={{ marginTop: 8 }}>
                  <button className="btn primary sm" onClick={copyParentEntry}>{parentEntryCopied ? '已复制' : '复制链接'}</button>
                  <button className="btn sm" onClick={downloadParentEntry} disabled={!parentEntryQr}>下载二维码</button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 新增/编辑申报弹窗 */}
      {qnaModal && (
        <div className="modal-overlay" onClick={() => setQnaModal(false)}>
          <div className="modal" style={{ maxWidth: 640 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>{editingQna ? '编辑申报' : '新增申报'}</h3>
              <button className="btn ghost" onClick={() => setQnaModal(false)}>关闭</button>
            </div>
            <form onSubmit={submitQna}>
              <div className="form-grid">
                <div><label>年级</label><input value={qnaForm.grade} onChange={(e) => setQnaForm({ ...qnaForm, grade: e.target.value })} placeholder="如 高一" required /></div>
                <div><label>学科</label><input value={qnaForm.subject} onChange={(e) => setQnaForm({ ...qnaForm, subject: e.target.value })} required /></div>
                <div><label>教师</label>
                  <select value={qnaForm.teacher_id} onChange={(e) => setQnaForm({ ...qnaForm, teacher_id: e.target.value })}>
                    <option value="">请选择</option>
                    {teachers.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                  </select>
                </div>
                <div><label>班级</label>
                  <select value={qnaForm.class_id} onChange={(e) => setQnaForm({ ...qnaForm, class_id: e.target.value })}>
                    <option value="">请选择</option>
                    {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                </div>
                <div><label>星期(1-7，固定排班填)</label><input type="number" min="1" max="7" value={qnaForm.day_of_week} onChange={(e) => setQnaForm({ ...qnaForm, day_of_week: e.target.value })} /></div>
                <div><label>节次</label><input type="number" value={qnaForm.period_no} onChange={(e) => setQnaForm({ ...qnaForm, period_no: e.target.value })} /></div>
                <div><label>发生日期（临时填报填）</label><input type="date" value={qnaForm.date} onChange={(e) => setQnaForm({ ...qnaForm, date: e.target.value })} /></div>
                <div><label>节数</label><input type="number" min="1" value={qnaForm.period_count} onChange={(e) => setQnaForm({ ...qnaForm, period_count: e.target.value })} /></div>
                <div><label>类型</label>
                  <select value={qnaForm.period_type} onChange={(e) => setQnaForm({ ...qnaForm, period_type: e.target.value })}>
                    <option value="早自习">早自习（折算型·不计钱）</option>
                    {typePays.filter((t) => !['一对一', '一对二', '一对多'].includes(t.name)).map((t) => <option key={t.id} value={t.name}>{t.name}（{t.pay}元/节）</option>)}
                  </select>
                </div>
              </div>
              <div className="form-row" style={{ marginTop: 14 }}><label>内容说明</label><input value={qnaForm.content} onChange={(e) => setQnaForm({ ...qnaForm, content: e.target.value })} placeholder="如 函数专题答疑 / 晚练安排" /></div>
              <div className="toolbar" style={{ justifyContent: 'flex-end', marginTop: 16, marginBottom: 0 }}>
                <button type="button" className="btn" onClick={cancelEdit}>取消</button>
                <button className="btn primary">{editingQna ? '保存修改' : '提交填报'}</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {qnaPreview && (
        <ImportPreview
          title="批量导入课务申报"
          columns={['年级', '学科', '类型', '教师', '班级', '发生日期', '节数', '星期', '节次', '内容']}
          rows={qnaPreview.rows}
          summary={qnaPreview.summary}
          onConfirm={confirmQnaImport}
          onClose={() => setQnaPreview(null)}
        />
      )}

      {/* 审核弹窗：提升到所有 tab 之外，任何 tab 点「审核填报」都能弹出 */}
      {openTask && (
        <div className="modal-overlay" onClick={() => setOpenTask(null)}>
          <div className="modal review-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>{openTask.title}</h3>
              <button className="btn ghost sm" onClick={() => setOpenTask(null)}>关闭</button>
            </div>
            <div className="toolbar" style={{ marginBottom: 8 }}>
              <span className="badge">{openTask.pay_mode === '正课折算' ? '正课折算' : (openTask.pay_mode === '固定折算' || openTask.pay_mode === '折算' ? '固定折算' : '按次计酬')}</span>
              {openTask.grade && <span className="badge neutral">{openTask.grade}</span>}
              {openTask.subject && <span className="badge neutral">{openTask.subject}</span>}
              <span className="spacer" />
              <button className="btn sm" onClick={() => { setCourseImport({ task: openTask, file: null }); setCoursePreview(null); }}>批量导入</button>
              <button className="btn sm" onClick={() => openLinkModal(openTask)}>分享</button>
            </div>
            <p className="muted" style={{ marginTop: 0 }}>
              计酬：{openTask.pay_mode === '正课折算' ? `${openTask.subject}（正课折算·学科+班额系数）` : `${openTask.period_type}（${openTask.pay_mode === '折算' || openTask.pay_mode === '固定折算' ? '固定折算·不计钱' : '按次计酬'}）`}
            </p>

            {/* 状态筛选 */}
            <div className="app-filter-bar">
              {[
                { key: 'pending', label: '待审核' },
                { key: 'approved', label: '已通过' },
                { key: 'rejected', label: '已驳回' },
                { key: 'all', label: '全部' },
              ].map((f) => (
                <button key={f.key} className={`app-filter-btn ${appFilter === f.key ? 'on' : ''}`} onClick={() => setAppFilter(f.key)}>
                  {f.label}
                  <span className="app-filter-count">{f.key === 'all' ? apps.length : apps.filter((a) => a.status === f.key).length}</span>
                </button>
              ))}
            </div>

            {(() => {
              const visible = apps.filter((a) => appFilter === 'all' || a.status === appFilter);
              if (visible.length === 0) {
                return <p className="muted" style={{ textAlign: 'center', padding: '24px 0', margin: 0 }}>{appFilter === 'pending' ? '暂无待审核申报' : '暂无记录'}</p>;
              }
              const dateOf = (a) => (a.date ? String(a.date).slice(0, 10) : '未定日期');
              const dates = [...new Set(visible.map(dateOf))].sort((a, b) => (a === '未定日期' ? 1 : b === '未定日期' ? -1 : (a < b ? 1 : -1)));

              const renderAppRow = (a) => (
                <tr key={a.id}>
                  <td className="strong">{a.teacher_name || '-'}</td>
                  <td>{a.class_grade || a.class_name || '-'}</td>
                  <td className="num">{openTask.pay_mode === '按次计酬' ? `${a.unit_count ?? a.period_count ?? 1} 次` : `${a.period_count || 1} 节`}</td>
                  <td>
                    {(() => { try { return Object.values(a.form_data || {}).join(' / '); } catch { return '-'; } })()}
                    {a.attachments?.length > 0 && (
                      <div className="att-links" style={{ marginTop: 4 }}>
                        {a.attachments.map((att) => (
                          <button key={att.id} className="btn ghost sm" onClick={() => previewAttachment(att)} title={att.filename}><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21.4 11.05 12.25 20.2a5.5 5.5 0 0 1-7.78-7.78l9.15-9.15a3.7 3.7 0 0 1 5.23 5.23l-9.15 9.15a1.9 1.9 0 0 1-2.68-2.68l8.6-8.6" /></svg> {att.filename || '附件'}</button>
                        ))}
                      </div>
                    )}
                  </td>
                  <td><span className={`badge ${STATUS_CLS[a.status]}`}>{STATUS[a.status]}</span></td>
                  <td className="app-actions">
                    {isAdmin && a.status === 'pending' && (
                      <>
                        {a.is_charge ? (
                          <button className="btn sm primary" onClick={() => openChargeReview(a)}>通过并录入</button>
                        ) : (
                          <button className="btn sm primary" onClick={() => reviewApp(a.id, true, appCoefMap[a.id])}>通过</button>
                        )}
                        <button className="btn sm danger" onClick={() => reviewApp(a.id, false)}>驳回</button>
                        {(openTask.pay_mode === '固定折算' || openTask.pay_mode === '折算') && (
                          <select
                            className="app-coef-select"
                            value={appCoefMap[a.id] || openTask.period_type || ''}
                            onChange={(e) => setAppCoefMap({ ...appCoefMap, [a.id]: e.target.value })}
                            title="折算档位（按实际时长手工调整）"
                          >
                            {typeCoefs.map((t) => <option key={t.id} value={t.name}>{t.name}（{t.coefficient}）</option>)}
                          </select>
                        )}
                      </>
                    )}
                    {isAdmin && a.status === 'approved' && (
                      <>
                        <button className="btn sm" onClick={() => openEditApp(a)}>修改</button>
                        <button className="btn sm danger" onClick={() => withdrawApp(a.id)}>撤回</button>
                      </>
                    )}
                    {isAdmin && a.status !== 'approved' && (
                      <button className="btn sm danger" onClick={() => deleteApp(a.id)}>删除</button>
                    )}
                  </td>
                </tr>
              );

              return dates.flatMap((d) => {
                const dayItems = visible.filter((x) => dateOf(x) === d);
                const open = !expandedAppDates.has(d);
                return [
                  <tr key={`d-${d}`} className="app-date-row" onClick={() => toggleAppDate(d)}>
                    <td colSpan={6}>
                      <span className={`app-date-arrow ${open ? 'open' : ''}`}>▸</span>
                      <strong className="app-date-label">{d === '未定日期' ? '未定日期' : d}</strong>
                      <span className="hint" style={{ marginLeft: 8 }}>{dayItems.length} 条</span>
                    </td>
                  </tr>,
                  ...(open ? dayItems.map(renderAppRow) : []),
                ];
              });
            })()}
          </div>
        </div>
      )}
    </div>
  );
}
