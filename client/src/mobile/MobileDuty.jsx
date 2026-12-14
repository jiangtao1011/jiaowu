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

export default function MobileDuty() {
  const toast = useToast();
  const user = JSON.parse(localStorage.getItem('edu_user') || '{}');
  const isTeacher = user.role === '教师'; // 课务申报仅教师角色可用

  const [myDuties, setMyDuties] = useState([]);
  const [showPeriodCount, setShowPeriodCount] = useState(true);

  // 子视图：null(列表) | 'report'(交日报) | 'apply'(批量申报课务)
  const [view, setView] = useState(null);

  // 交日报
  const [dutyReportFor, setDutyReportFor] = useState(null); // { id, duty_date }
  const [dutyReportContent, setDutyReportContent] = useState('');
  const [dutyReportFiles, setDutyReportFiles] = useState([]);

  // 批量申报课务
  const [applyFor, setApplyFor] = useState(null); // { id, duty_date }
  const [ctx, setCtx] = useState(null); // duty-batch-context { duty_date, grade, teachers, classes, types }
  const [applyType, setApplyType] = useState('');
  const [applyClassId, setApplyClassId] = useState('');
  const [applyPeriodCount, setApplyPeriodCount] = useState(1);
  const [selectedTeachers, setSelectedTeachers] = useState([]); // 教师 id 字符串数组
  const [teacherQuery, setTeacherQuery] = useState('');

  const loadMyDuties = async () => {
    try { setMyDuties((await api.get('/duty/my-duties')).data.data || []); } catch { /* 忽略 */ }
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

  // ===== 批量申报课务 =====
  const openApply = async (d) => {
    setView('apply');
    setApplyFor({ id: d.id, duty_date: d.duty_date });
    setApplyClassId('');
    setApplyPeriodCount(1);
    setSelectedTeachers([]);
    setTeacherQuery('');
    setCtx(null);
    try {
      const data = (await api.get('/applications/duty-batch-context', { params: { duty_id: d.id } })).data.data;
      setCtx(data);
      setApplyType(data.types?.[0]?.name || '');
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
        duty_id: applyFor.id, period_type: applyType, items,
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
            查看值日排班；履职后交日报，并可替本年级老师申报当天课务。
          </p>
          {myDuties.length === 0 ? (
            <div className="mempty">暂无值日排班</div>
          ) : (
            myDuties.map((d) => (
              <div key={d.id} className="mcard" style={{ marginBottom: 12 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                  <div className="mapply-record-icon" style={{ background: 'var(--type-duty)', color: '#fff' }}>值</div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 17, fontWeight: 700, color: 'var(--text)' }}>{d.duty_date}</div>
                    <div style={{ fontSize: 12.5, color: 'var(--muted)', marginTop: 2 }}>
                      {d.grade ? `${d.grade} · ` : ''}{d.note || '值日'}
                    </div>
                  </div>
                  {d.report_id
                    ? <span className={`badge ${(DUTY_STATUS[d.report_status] || {}).cls || 'warn'}`}>{(DUTY_STATUS[d.report_status] || {}).label || d.report_status}</span>
                    : <span className="badge neutral">未交日报</span>}
                </div>
                <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
                  {!d.report_id && (
                    <button className="btn ghost sm" style={{ flex: 1 }} onClick={() => openReport(d)}>交日报</button>
                  )}
                  {isTeacher && (
                    <button className="btn primary sm" style={{ flex: 1 }} onClick={() => openApply(d)}>申报课务</button>
                  )}
                </div>
              </div>
            ))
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

      {/* ===== 批量申报课务 ===== */}
      {view === 'apply' && applyFor && (
        <div className="mcard" style={{ margin: '0 12px' }}>
          <button className="mapply-back" onClick={back}>‹ 返回</button>
          <h2 style={{ fontSize: 17, margin: '4px 0 8px' }}>申报当天课务</h2>
          {!ctx ? (
            <div className="mempty">加载中…</div>
          ) : ctx.types.length === 0 ? (
            <div className="mempty">暂无可用课务类型，请联系教务主任在桌面端配置</div>
          ) : (
            <>
              <p className="mapply-form-hint">替{ctx.grade}老师申报 {applyFor.duty_date} 的课务，一次勾选多位老师提交。</p>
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
    </div>
  );
}
