import React, { useEffect, useState } from 'react';
import api, { errMsg } from '../api.js';
import { useToast } from '../components/feedback.jsx';
import MobileTopBar from './MobileTopBar.jsx';

// 值日日报状态 → 文案 + 徽标色
const DUTY_STATUS = {
  pending: { label: '待一审', cls: 'warn' },
  grade_approved: { label: '待终审', cls: 'info' },
  approved: { label: '已通过', cls: 'ok' },
  rejected: { label: '已驳回', cls: 'danger' },
};

// 笔记照片缩略图：带鉴权拉取（Bearer token 不在 cookie，需手动 fetch 成 blob url）
function NoteThumb({ photo, onClick }) {
  const [url, setUrl] = useState(null);
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const token = localStorage.getItem('edu_token');
        const res = await fetch(`/api/duty/note-photos/${photo.id}/download`, { headers: { Authorization: `Bearer ${token}` } });
        if (!res.ok || !active) return;
        const u = URL.createObjectURL(await res.blob());
        if (active) setUrl(u);
      } catch { /* 忽略 */ }
    })();
    return () => { active = false; if (url) URL.revokeObjectURL(url); };
  }, [photo.id]);
  if (!url) return <div style={{ width: 64, height: 64, borderRadius: 8, background: 'var(--bg)', border: '1px solid var(--border)' }} />;
  return <img src={url} alt={photo.filename} onClick={onClick} style={{ width: 64, height: 64, objectFit: 'cover', borderRadius: 8, border: '1px solid var(--border)', cursor: 'pointer', display: 'block' }} />;
}

export default function MobileDuty() {
  const toast = useToast();
  const user = JSON.parse(localStorage.getItem('edu_user') || '{}');
  const isTeacher = user.role === '教师'; // 课务申报仅教师角色可用
  const isReviewer = ['admin', '教务主任', '年级组长'].includes(user.role); // 值日日报审核

  const [myDuties, setMyDuties] = useState([]);
  const [reports, setReports] = useState([]);   // 待审核日报（审核视角）
  const [showPeriodCount, setShowPeriodCount] = useState(true);

  // 子视图：null(列表) | 'report'(交日报) | 'notes'(值日笔记) | 'note-edit'(记笔记) | 'apply'(批量申报课务) | 'review'(审核日报)
  const [view, setView] = useState(null);

  // 交日报
  const [dutyReportFor, setDutyReportFor] = useState(null); // { id, duty_date }
  const [dutyReportContent, setDutyReportContent] = useState('');
  const [dutyReportFiles, setDutyReportFiles] = useState([]);

  // 值日笔记
  const [noteFor, setNoteFor] = useState(null);         // { id, duty_date, grade, note } 当前排班
  const [notes, setNotes] = useState([]);               // 该排班的笔记列表
  const [noteEdit, setNoteEdit] = useState(null);       // null | { id?, note_time, content } 编辑中
  const [noteFiles, setNoteFiles] = useState([]);       // 新选照片
  const [photoPreview, setPhotoPreview] = useState(null); // { filename, url } 大图预览

  // 审核日报
  const [reviewStatus, setReviewStatus] = useState('pending');

  // 批量申报课务
  const [applyFor, setApplyFor] = useState(null); // { id, duty_date, duty_type }
  const [ctx, setCtx] = useState(null); // duty-batch-context { duty_date, grade, grades, teachers, classes, types }
  const [applyType, setApplyType] = useState('');
  const [applyClassId, setApplyClassId] = useState('');
  const [applyPeriodCount, setApplyPeriodCount] = useState(1);
  const [selectedTeachers, setSelectedTeachers] = useState([]); // 教师 id 字符串数组
  const [teacherQuery, setTeacherQuery] = useState('');
  const [applyGrade, setApplyGrade] = useState(''); // 行政值日可切换年级

  // 本地今天（YYYY-MM-DD），判断值日是否当天
  const todayStr = (() => {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  })();

  const loadMyDuties = async () => {
    try { setMyDuties((await api.get('/duty/my-duties')).data.data || []); } catch { /* 忽略 */ }
  };
  const loadReports = async (status) => {
    try { setReports((await api.get('/duty/reports', { params: status ? { status } : {} })).data.data || []); } catch { /* 忽略 */ }
  };
  useEffect(() => {
    loadMyDuties();
    (async () => {
      try { setShowPeriodCount((await api.get('/applications/apply-config')).data.data.show_period_count); } catch { /* 默认显示 */ }
    })();
  }, []);

  const back = () => setView(null);

  // ===== 交日报 =====
  const openReport = (d) => {
    setView('report');
    setDutyReportFor({ id: d.id, duty_date: d.duty_date });
    setDutyReportContent('');
    setDutyReportFiles([]);
  };
  const submitDutyReport = async () => {
    if (!dutyReportFor) return;
    if (dutyReportFiles.length === 0) return toast.error('请上传日报截图');
    const fd = new FormData();
    fd.append('assignment_id', dutyReportFor.id);
    if (dutyReportContent.trim()) fd.append('content', dutyReportContent.trim());
    for (const f of dutyReportFiles) fd.append('attachments', f);
    try {
      await api.post('/duty/reports', fd);
      toast.success('日报已提交，待审核');
      setView(null);
      loadMyDuties();
    } catch (e) { toast.error(errMsg(e)); }
  };

  // ===== 审核日报 =====
  const openReview = async () => {
    setView('review');
    setReviewStatus('pending');
    await loadReports('pending');
  };
  const reviewReport = async (id, approved) => {
    try {
      await api.patch(`/duty/reports/${id}/review`, { approved });
      toast.success(approved ? '已通过' : '已驳回');
      loadReports(reviewStatus);
      loadMyDuties();
    } catch (e) { toast.error(errMsg(e)); }
  };

  // ===== 值日笔记 =====
  const loadNotes = async (assignmentId) => {
    try { setNotes((await api.get('/duty/notes', { params: { assignment_id: assignmentId } })).data.data || []); } catch { /* 忽略 */ }
  };
  const openNotes = async (d) => {
    setView('notes');
    setNoteFor({ id: d.id, duty_date: d.duty_date, grade: d.grade, note: d.note });
    await loadNotes(d.id);
  };
  const openNoteEdit = (n) => {
    setNoteEdit(n
      ? { id: n.id, note_time: n.note_time, content: n.content }
      : { id: null, note_time: '', content: '' });
    setNoteFiles([]);
    setView('note-edit');
  };
  const submitNote = async () => {
    if (!noteFor || !noteEdit) return;
    if (!noteEdit.content.trim()) return toast.error('请填写值日发现内容');
    const fd = new FormData();
    fd.append('assignment_id', noteFor.id);
    if (noteEdit.note_time) fd.append('note_time', noteEdit.note_time);
    fd.append('content', noteEdit.content.trim());
    for (const f of noteFiles) fd.append('photos', f);
    try {
      if (noteEdit.id) {
        await api.patch(`/duty/notes/${noteEdit.id}`, { note_time: noteEdit.note_time, content: noteEdit.content });
        if (noteFiles.length) {
          const pfd = new FormData();
          for (const f of noteFiles) pfd.append('photos', f);
          await api.post(`/duty/notes/${noteEdit.id}/photos`, pfd);
        }
        toast.success('笔记已更新');
      } else {
        await api.post('/duty/notes', fd);
        toast.success('笔记已记下');
      }
      setView('notes');
      loadNotes(noteFor.id);
    } catch (e) { toast.error(errMsg(e)); }
  };
  const deleteNote = async (n) => {
    if (!(await toast.confirm('删除这条笔记（含照片）？', { danger: true }))) return;
    try { await api.delete(`/duty/notes/${n.id}`); toast.success('已删除'); loadNotes(noteFor.id); } catch (e) { toast.error(errMsg(e)); }
  };
  const deleteNotePhoto = async (pid) => {
    try { await api.delete(`/duty/note-photos/${pid}`); loadNotes(noteFor.id); } catch (e) { toast.error(errMsg(e)); }
  };
  const previewNotePhoto = async (p) => {
    try {
      const token = localStorage.getItem('edu_token');
      const res = await fetch(`/api/duty/note-photos/${p.id}/download`, { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) { toast.error('预览失败'); return; }
      const url = URL.createObjectURL(await res.blob());
      setPhotoPreview({ filename: p.filename, url });
    } catch { toast.error('预览失败'); }
  };
  const downloadNotesMarkdown = async () => {
    if (!noteFor) return;
    try {
      const token = localStorage.getItem('edu_token');
      const res = await fetch(`/api/duty/notes/export?assignment_id=${noteFor.id}`, { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) { toast.error('导出失败'); return; }
      const blob = await res.blob();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `值日笔记_${noteFor.duty_date}.md`;
      a.click();
      URL.revokeObjectURL(a.href);
    } catch { toast.error('导出失败'); }
  };
  // 一键把当天所有笔记拼成日报草稿
  const buildDraft = () => {
    if (!notes.length) return toast.error('还没有笔记，先去记一条吧');
    const draft = notes
      .map((n) => `${n.note_time || ''} ${n.content}`.trim())
      .join('\n');
    setDutyReportFor({ id: noteFor.id, duty_date: noteFor.duty_date });
    setDutyReportContent(draft);
    setDutyReportFiles([]);
    setView('report');
  };

  // ===== 批量申报课务 =====
  const openApply = async (d) => {
    setView('apply');
    setApplyFor({ id: d.id, duty_date: d.duty_date, duty_type: d.duty_type });
    setApplyClassId('');
    setApplyPeriodCount(1);
    setSelectedTeachers([]);
    setTeacherQuery('');
    setCtx(null);
    try {
      const data = (await api.get('/applications/duty-batch-context', { params: { duty_id: d.id } })).data.data;
      setCtx(data);
      setApplyGrade(data.grade || '');
      setApplyType(data.types?.[0]?.name || '');
    } catch (e) { toast.error(errMsg(e)); }
  };
  // 行政值日切换检查年级
  const switchApplyGrade = async (g) => {
    if (!applyFor) return;
    setApplyGrade(g);
    setApplyClassId('');
    setSelectedTeachers([]);
    setTeacherQuery('');
    try {
      const data = (await api.get('/applications/duty-batch-context', { params: { duty_id: applyFor.id, grade: g } })).data.data;
      setCtx(data);
    } catch (e) { toast.error(errMsg(e)); }
  };
  const toggleTeacher = (id) => {
    const s = String(id);
    setSelectedTeachers((list) => (list.includes(s) ? list.filter((x) => x !== s) : [...list, s]));
  };
  const toggleAllTeachers = (list) => {
    const allIds = list.map((t) => String(t.id));
    const allSelected = allIds.length > 0 && allIds.every((id) => selectedTeachers.includes(id));
    setSelectedTeachers(allSelected ? [] : allIds);
  };
  const submitApply = async () => {
    if (!ctx) return;
    if (!applyType) return toast.error('请选择课务类型');
    if (applyType === '晚自习' && !applyClassId) return toast.error('晚自习需选择班级');
    if (!selectedTeachers.length) return toast.error('请至少选择一位老师');
    try {
      const items = selectedTeachers.map((tid) => ({
        teacher_id: Number(tid),
        class_id: applyType === '晚自习' ? Number(applyClassId) : null,
        period_count: applyPeriodCount,
        content: null,
      }));
      const res = await api.post('/applications/duty-batch', {
        duty_id: applyFor.id, period_type: applyType, grade: applyGrade, items,
      });
      const { inserted, errors } = res.data.data;
      toast.success(`课务申报已提交 ${inserted} 条，待审核${errors.length ? `，${errors.length} 条失败` : ''}`);
      if (errors.length) toast.error(errors.join('；'));
      setView(null);
    } catch (e) { toast.error(errMsg(e)); }
  };

  const visibleTeachers = (ctx?.teachers || []).filter((t) => !teacherQuery || t.name.includes(teacherQuery));
  const isCoeffType = (ctx?.types || []).some((t) => t.name === applyType && t.kind === 'coef');

  return (
    <div>
      <MobileTopBar title="我的值日" />

      {/* ===== 列表 ===== */}
      {!view && (
        <>
          <p className="mapply-form-hint" style={{ padding: '0 16px', marginBottom: 8 }}>
            履职后交日报，值日当天替本年级老师申报课务。
          </p>
          {isReviewer && (
            <button className="mapply-submit" style={{ margin: '0 0 12px' }} onClick={openReview}>审核值日日报</button>
          )}
          {myDuties.length === 0 ? (
            <div className="mempty">暂无值日排班</div>
          ) : (
            myDuties.map((d) => {
              const isRejected = d.report_id && d.report_status === 'rejected';
              const isToday = d.duty_date === todayStr;
              const isAdminDuty = d.duty_type === '行政值日';
              // 早自习/晚自习检查申报：仅行政值日老师、且值日当天
              const canApply = isTeacher && isToday && isAdminDuty;
              return (
                <div key={d.id} className="mcard" style={{ marginBottom: 12 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                    <div className="mapply-record-icon" style={{ background: 'var(--type-duty)', color: '#fff' }}>值</div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 17, fontWeight: 700, color: 'var(--text)' }}>{d.duty_date}</div>
                      <div style={{ fontSize: 12.5, color: 'var(--muted)', marginTop: 2 }}>
                        {d.grade ? `${d.grade} · ` : ''}{d.duty_type || '年级值日'}{d.note ? ` · ${d.note}` : ''}
                      </div>
                    </div>
                    {d.report_id
                      ? <span className={`badge ${(DUTY_STATUS[d.report_status] || {}).cls || 'warn'}`}>{(DUTY_STATUS[d.report_status] || {}).label || d.report_status}</span>
                      : <span className="badge neutral">未交日报</span>}
                  </div>
                  {(d.report_id == null || isRejected || canApply) && (
                    <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
                      {d.report_id == null && (
                        <button className="btn ghost sm" style={{ flex: 1 }} onClick={() => openReport(d)}>交日报</button>
                      )}
                      {isRejected && (
                        <button className="btn warn sm" style={{ flex: 1 }} onClick={() => openReport(d)}>重新交日报</button>
                      )}
                      {canApply && (
                        <button className="btn primary sm" style={{ flex: 1 }} onClick={() => openApply(d)}>检查课务</button>
                      )}
                    </div>
                  )}
                  <div style={{ display: 'flex', gap: 8, marginTop: (d.report_id == null || isRejected || canApply) ? 8 : 12 }}>
                    <button className="btn ghost sm" style={{ flex: 1 }} onClick={() => openNotes(d)}>记笔记</button>
                  </div>
                  {isTeacher && !isToday && d.report_id == null && (
                    <p className="mapply-form-hint" style={{ marginTop: 10, marginBottom: 0 }}>值日当天才能申报课务</p>
                  )}
                  {isTeacher && isToday && !isAdminDuty && (
                    <p className="mapply-form-hint" style={{ marginTop: 10, marginBottom: 0 }}>年级值日无早自习/晚自习检查权限，只需交日报。</p>
                  )}
                </div>
              );
            })
          )}
        </>
      )}

      {/* ===== 交日报 ===== */}
      {view === 'report' && dutyReportFor && (
        <div className="mcard" style={{ margin: '0 12px' }}>
          <button className="mapply-back" onClick={back}>‹ 返回</button>
          <h2 style={{ fontSize: 17, margin: '4px 0 8px' }}>交日报</h2>
          <div className="mapply-field">
            <label>值日日期</label>
            <input value={dutyReportFor.duty_date} readOnly />
          </div>
          <div className="mapply-field">
            <label>日报截图（必填）*</label>
            <input type="file" accept="image/*" multiple onChange={(e) => setDutyReportFiles([...e.target.files])} />
            {dutyReportFiles.length > 0 && <p className="mapply-form-hint" style={{ marginBottom: 0 }}>已选 {dutyReportFiles.length} 张图片</p>}
          </div>
          <div className="mapply-field">
            <label>内容说明（选填）</label>
            <textarea rows={3} value={dutyReportContent} onChange={(e) => setDutyReportContent(e.target.value)} placeholder="如 早读正常，晚自习答疑 X 人" />
          </div>
          <button className="mapply-submit" onClick={submitDutyReport}>提交日报</button>
        </div>
      )}

      {/* ===== 值日笔记列表 ===== */}
      {view === 'notes' && noteFor && (
        <div className="mcard" style={{ margin: '0 12px' }}>
          <button className="mapply-back" onClick={back}>‹ 返回</button>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <h2 style={{ fontSize: 17, margin: '4px 0 8px', flex: 1 }}>值日笔记 · {noteFor.duty_date}</h2>
            <button className="btn ghost sm" onClick={downloadNotesMarkdown}>下载 Markdown</button>
          </div>
          <p className="mapply-form-hint" style={{ marginBottom: 12 }}>随手记下值日发现，作为写日报的素材。</p>
          {notes.length === 0 ? (
            <div className="mempty">还没有笔记，点下方「记一条」开始</div>
          ) : (
            notes.map((n) => (
              <div key={n.id} className="mcard" style={{ padding: 12, marginBottom: 10 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ fontSize: 12.5, color: 'var(--muted)', fontWeight: 600 }}>{n.note_time || '（未填时间）'}</span>
                  <span style={{ flex: 1 }} />
                  <button className="btn xs ghost" onClick={() => openNoteEdit(n)}>编辑</button>
                  <button className="btn xs ghost" style={{ color: 'var(--danger)' }} onClick={() => deleteNote(n)}>删除</button>
                </div>
                <div style={{ fontSize: 14, marginTop: 6, color: 'var(--text)', whiteSpace: 'pre-wrap' }}>{n.content}</div>
                {n.photos?.length > 0 && (
                  <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
                    {n.photos.map((p) => (
                      <div key={p.id} style={{ position: 'relative' }}>
                        <NoteThumb photo={p} onClick={() => previewNotePhoto(p)} />
                        <button onClick={() => deleteNotePhoto(p.id)}
                          style={{ position: 'absolute', top: -6, right: -6, width: 20, height: 20, borderRadius: '50%', border: 'none', background: 'var(--danger)', color: '#fff', fontSize: 12, lineHeight: 1, cursor: 'pointer' }}>×</button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))
          )}
          <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
            <button className="mapply-submit" style={{ flex: 1, margin: 0 }} onClick={() => openNoteEdit(null)}>记一条</button>
            <button className="btn primary sm" style={{ flex: 1 }} onClick={buildDraft}>生成日报草稿</button>
          </div>
        </div>
      )}

      {/* ===== 记笔记 / 编辑笔记 ===== */}
      {view === 'note-edit' && noteFor && noteEdit && (
        <div className="mcard" style={{ margin: '0 12px' }}>
          <button className="mapply-back" onClick={() => setView('notes')}>‹ 返回</button>
          <h2 style={{ fontSize: 17, margin: '4px 0 8px' }}>{noteEdit.id ? '编辑笔记' : '记一条笔记'}</h2>
          <div className="mapply-field">
            <label>发现时间</label>
            <input type="datetime-local" value={noteEdit.note_time ? noteEdit.note_time.replace(' ', 'T') : ''} onChange={(e) => setNoteEdit({ ...noteEdit, note_time: e.target.value ? e.target.value.replace('T', ' ') : '' })} />
          </div>
          <div className="mapply-field">
            <label>值日发现</label>
            <textarea rows={4} value={noteEdit.content} onChange={(e) => setNoteEdit({ ...noteEdit, content: e.target.value })} placeholder="如 早读 6:55 到岗，高一 3 班迟到 2 人" />
          </div>
          <div className="mapply-field">
            <label>照片（可选）</label>
            <input type="file" accept="image/*" multiple onChange={(e) => setNoteFiles([...e.target.files])} />
            {noteFiles.length > 0 && <p className="mapply-form-hint" style={{ marginBottom: 0 }}>已选 {noteFiles.length} 张新照片</p>}
          </div>
          <button className="mapply-submit" onClick={submitNote}>{noteEdit.id ? '保存修改' : '记下'}</button>
        </div>
      )}

      {/* ===== 批量申报课务 ===== */}
      {view === 'apply' && applyFor && (
        <div className="mcard" style={{ margin: '0 12px' }}>
          <button className="mapply-back" onClick={back}>‹ 返回</button>
          <h2 style={{ fontSize: 17, margin: '4px 0 8px' }}>检查当天课务</h2>
          {!ctx ? (
            <div className="mempty">加载中…</div>
          ) : ctx.types.length === 0 ? (
            <div className="mempty">暂无可用课务类型，请联系教务主任在桌面端配置</div>
          ) : (
            <>
              <p className="mapply-form-hint">替{ctx.grade}老师检查 {applyFor.duty_date} 的课务。</p>
              {(ctx.grades?.length > 1) && (
                <div className="mapply-field">
                  <label>检查年级（行政值日可切换）</label>
                  <select className="mapply-select" value={applyGrade} onChange={(e) => switchApplyGrade(e.target.value)}>
                    {ctx.grades.map((g) => <option key={g} value={g}>{g}</option>)}
                  </select>
                </div>
              )}
              <div className="mapply-field">
                <label>类型</label>
                <div className="mapply-chips">
                  {ctx.types.map((t) => (
                    <button key={t.name} type="button" className={`mapply-chip ${applyType === t.name ? 'on' : ''}`} onClick={() => { setApplyType(t.name); setApplyClassId(''); }}>{t.name}</button>
                  ))}
                </div>
              </div>
              {applyType === '晚自习' && (
                <div className="mapply-field">
                  <label>班级</label>
                  <select className="mapply-select" value={applyClassId} onChange={(e) => setApplyClassId(e.target.value)}>
                    <option value="">请选择班级</option>
                    {(ctx.classes || []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                </div>
              )}
              {showPeriodCount && (
                <div className="mapply-field">
                  <label>{isCoeffType ? '课时数' : '节数'}</label>
                  <div className="mapply-stepper">
                    <button type="button" onClick={() => setApplyPeriodCount((n) => Math.max(1, n - 1))}>−</button>
                    <span>{applyPeriodCount}</span>
                    <button type="button" onClick={() => setApplyPeriodCount((n) => Math.min(12, n + 1))}>+</button>
                  </div>
                  {isCoeffType && <p className="mapply-form-hint">早自习按「课时数 × 早自习系数」折算，不计钱。</p>}
                </div>
              )}
              <div className="mapply-field">
                <label>选择老师（可多选）</label>
                <input className="mapply-teacher-search" value={teacherQuery} onChange={(e) => setTeacherQuery(e.target.value)} placeholder="搜索老师姓名" />
                <div className="mapply-teacher-bar">
                  <button type="button" className="mapply-chip" onClick={() => toggleAllTeachers(visibleTeachers)}>
                    {(() => {
                      const ids = visibleTeachers.map((t) => String(t.id));
                      const all = ids.length > 0 && ids.every((id) => selectedTeachers.includes(id));
                      return all ? '取消全选' : '全选';
                    })()}
                  </button>
                  <span className="mapply-selected-count">已选 {selectedTeachers.length} 人</span>
                </div>
                <div className="mapply-teacher-list">
                  {visibleTeachers.map((t) => {
                    const on = selectedTeachers.includes(String(t.id));
                    return (
                      <button key={t.id} type="button" className={`mapply-teacher-item ${on ? 'on' : ''}`} onClick={() => toggleTeacher(t.id)}>
                        <span className="mapply-teacher-name">{t.name}</span>
                        <span className="mapply-teacher-subj">{t.subject || '未设学科'}</span>
                        <span className="mapply-teacher-check">{on ? '✓' : ''}</span>
                      </button>
                    );
                  })}
                  {visibleTeachers.length === 0 && <p className="mapply-empty">没有匹配的老师</p>}
                </div>
              </div>
              <button className="mapply-submit" onClick={submitApply} disabled={!selectedTeachers.length}>提交申报（{selectedTeachers.length} 人）</button>
            </>
          )}
        </div>
      )}

      {/* ===== 审核值日日报 ===== */}
      {view === 'review' && (
        <div className="mcard" style={{ margin: '0 12px' }}>
          <button className="mapply-back" onClick={back}>‹ 返回</button>
          <h2 style={{ fontSize: 17, margin: '4px 0 8px' }}>审核值日日报</h2>
          <div className="mapply-chips" style={{ marginBottom: 12 }}>
            {[{ key: 'pending', label: '待一审' }, { key: 'grade_approved', label: '待终审' }, { key: 'approved', label: '已通过' }, { key: 'rejected', label: '已驳回' }].map((s) => (
              <button key={s.key} type="button" className={`mapply-chip ${reviewStatus === s.key ? 'on' : ''}`} onClick={() => { setReviewStatus(s.key); loadReports(s.key); }}>{s.label}</button>
            ))}
          </div>
          {reports.length === 0 ? (
            <div className="mempty">暂无该状态的日报</div>
          ) : (
            reports.map((r) => (
              <div key={r.id} className="mcard" style={{ marginBottom: 10, padding: 12 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <div className="mapply-record-icon" style={{ background: 'var(--type-duty)', color: '#fff' }}>{r.teacher_name?.charAt(0) || '值'}</div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 700 }}>{r.teacher_name}</div>
                    <div style={{ fontSize: 12.5, color: 'var(--muted)' }}>{r.duty_date} · {r.pay_amount} 元</div>
                  </div>
                  <span className={`badge ${(DUTY_STATUS[r.status] || {}).cls || 'warn'}`}>{(DUTY_STATUS[r.status] || {}).label || r.status}</span>
                </div>
                {r.content && <div style={{ fontSize: 13, marginTop: 8, color: 'var(--text)' }}>{r.content}</div>}
                {(r.status === 'pending' || r.status === 'grade_approved') && (
                  <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
                    <button className="btn primary sm" style={{ flex: 1 }} onClick={() => reviewReport(r.id, true)}>通过</button>
                    <button className="btn danger sm" style={{ flex: 1 }} onClick={() => reviewReport(r.id, false)}>驳回</button>
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      )}
      {/* ===== 照片大图预览 ===== */}
      {photoPreview && (
        <div className="modal-overlay" onClick={() => { URL.revokeObjectURL(photoPreview.url); setPhotoPreview(null); }}>
          <div style={{ maxWidth: '90vw', textAlign: 'center' }} onClick={(e) => e.stopPropagation()}>
            <img src={photoPreview.url} alt={photoPreview.filename} style={{ maxWidth: '90vw', maxHeight: '80vh', borderRadius: 10 }} />
            <div style={{ marginTop: 8 }}>
              <button className="btn sm" onClick={() => { URL.revokeObjectURL(photoPreview.url); setPhotoPreview(null); }}>关闭</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
