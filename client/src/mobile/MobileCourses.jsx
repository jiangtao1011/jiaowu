import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import QRCode from 'qrcode';
import api, { errMsg } from '../api.js';
import { useToast } from '../components/feedback.jsx';
import MobileTopBar from './MobileTopBar.jsx';

// 计酬方式的展示文案
const MODE_LABEL = { 按次计酬: '按次计酬', 固定折算: '固定折算', 正课折算: '正课折算' };
const MODE_COLOR = { 按次计酬: 'var(--primary)', 固定折算: 'var(--warn)', 正课折算: 'var(--info)' };

export default function MobileCourses() {
  const navigate = useNavigate();
  const toast = useToast();
  const [tasks, setTasks] = useState([]);       // 可填报课程（非 teacher 来源）
  const [myPlans, setMyPlans] = useState([]);    // 我发起的计划（teacher 来源）
  const [plansOpen, setPlansOpen] = useState(false); // 我的计划折叠态
  const [qrMap, setQrMap] = useState({});        // 确认链接的二维码 dataURL
  const [error, setError] = useState('');
  // 老师本人的任教学科（自动显示，不可自由选择）
  const [mySubject, setMySubject] = useState('');
  // 老师发起一对二/一对多
  const [showCreate, setShowCreate] = useState(false);
  const [createForm, setCreateForm] = useState({ period_type: '一对二', student_list: ['', ''], lesson_count: 1 });
  const [creating, setCreating] = useState(false);

  const load = async () => {
    try {
      const all = (await api.get('/applications/my-tasks')).data.data || [];
      setTasks(all.filter((t) => t.source !== 'teacher'));
      setMyPlans(all.filter((t) => t.source === 'teacher'));
      const me = (await api.get('/dashboard/teacher')).data.data;
      if (me?.bound && me.teacher?.subject) setMySubject(me.teacher.subject);
    } catch (e) { setError(errMsg(e)); }
  };
  useEffect(() => { load(); }, []);

  // 为我发起的计划生成确认二维码（approved 状态才有确认链接）
  useEffect(() => {
    (async () => {
      const next = {};
      for (const p of myPlans) {
        if (p.confirm_url && !qrMap[p.id]) {
          try { next[p.id] = await QRCode.toDataURL(p.confirm_url, { width: 180, margin: 1 }); } catch { /* 忽略 */ }
        }
      }
      if (Object.keys(next).length) setQrMap((m) => ({ ...m, ...next }));
    })();
  }, [myPlans]);

  const openCourse = (t) => {
    if (t.expired) return;
    if (!t.share_token) return;
    navigate(`/course/${t.share_token}`);
  };

  const copyConfirmUrl = async (url) => {
    try { await navigator.clipboard.writeText(url); toast.success('确认链接已复制'); } catch { toast.error('复制失败，请长按链接手动复制'); }
  };

  // 老师发起一对二/一对多
  const setStudent = (i, v) => setCreateForm((f) => ({ ...f, student_list: f.student_list.map((s, idx) => (idx === i ? v : s)) }));
  const addStudent = () => setCreateForm((f) => ({ ...f, student_list: [...f.student_list, ''] }));
  const removeStudent = (i) => setCreateForm((f) => ({ ...f, student_list: f.student_list.filter((_, idx) => idx !== i) }));
  const changeType = (t) => {
    setCreateForm((f) => ({ ...f, period_type: t, student_list: t === '一对二' ? ['', ''] : ['', '', ''] }));
  };
  const submitCreate = async () => {
    const names = createForm.student_list.map((s) => s.trim()).filter(Boolean);
    if (!mySubject) return toast.error('你的教师档案未设置学科，请联系教务员');
    if (names.length < 2) return toast.error('请填写至少 2 名学生姓名');
    if (createForm.period_type === '一对二' && names.length !== 2) return toast.error('一对二需填写恰好 2 名学生');
    setCreating(true);
    try {
      await api.post('/applications/teacher-tasks', {
        period_type: createForm.period_type, student_list: names, lesson_count: Number(createForm.lesson_count) || 1,
      });
      toast.success('已提交，待教务审核');
      setShowCreate(false);
      setCreateForm({ period_type: '一对二', student_list: ['', ''], lesson_count: 1 });
      load();
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setCreating(false);
    }
  };

  const planStatus = (p) => {
    if (p.status === 'pending') return <span className="badge warn">待审核</span>;
    if (p.status === 'rejected') return <span className="badge danger">已驳回</span>;
    if (p.status === 'approved') return <span className="badge info">待家长确认</span>;
    if (p.status === 'confirmed') return <span className="badge ok">已全部确认</span>;
    return <span className="badge neutral">{p.status}</span>;
  };

  return (
    <div>
      <MobileTopBar title="课程填报" sub="点课程进入填报" />

      {error && <div className="alert error">{error}</div>}

      {/* 我发起的计划（折叠） */}
      {myPlans.length > 0 && (
        <div className="mcard">
          <button className="mcard-fold-head" onClick={() => setPlansOpen(!plansOpen)}>
            <span>我发起的计划（{myPlans.length}）</span>
            <span className={`mcard-fold-arrow ${plansOpen ? 'open' : ''}`}>▸</span>
          </button>
          {plansOpen && (
            <div className="mcard-fold-body">
              {myPlans.map((p) => (
                <div key={p.id} className="mplan-item">
                  <div className="mplan-head">
                    <span className="mplan-title">{p.title}</span>
                    {planStatus(p)}
                  </div>
                  <div className="mplan-sub">
                    {(p.student_list || []).join('、')} · {p.lesson_count} 节
                    {p.status === 'approved' || p.status === 'confirmed' ? ` · ${p.confirmed_count}/${(p.student_list || []).length} 已确认` : ''}
                    {p.status === 'confirmed' && p.filled_count != null ? ` · 已上 ${p.filled_count} 节` : ''}
                  </div>
                  {p.status === 'rejected' && p.review_note && (
                    <div className="mplan-sub" style={{ color: 'var(--danger)' }}>驳回原因：{p.review_note}</div>
                  )}
                  {p.status === 'approved' && p.confirm_url && (
                    <div className="mplan-confirm">
                      {qrMap[p.id] && <img src={qrMap[p.id]} alt="确认二维码" className="mplan-qr" />}
                      <div className="mplan-link-box">
                        <div className="mplan-link">{p.confirm_url}</div>
                        <button className="btn sm" onClick={() => copyConfirmUrl(p.confirm_url)}>复制链接</button>
                      </div>
                      <p className="mplan-hint">将二维码或链接发给家长，家长点开确认参加</p>
                    </div>
                  )}
                  {p.status === 'confirmed' && (
                    <button className="btn primary sm" style={{ marginTop: 8, width: '100%' }} onClick={() => openCourse(p)}>去填报（录入实际上课）</button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <button className="mapply-submit" style={{ margin: '0 0 12px' }} onClick={() => setShowCreate(!showCreate)}>
        {showCreate ? '收起' : '+ 发起一对二/一对多'}
      </button>

      {showCreate && (
        <div className="mcard">
          <div className="mcard-title">发起一对二/一对多</div>
          <div className="mapply-field">
            <label>学科（本人任教）</label>
            <div className="teacher-selected" style={{ fontWeight: 600 }}>
              {mySubject || '（未设置学科，请联系教务员）'}
            </div>
          </div>
          <div className="mapply-field">
            <label>形式 *</label>
            <div className="mapply-chips">
              {['一对二', '一对多'].map((t) => (
                <button key={t} type="button" className={`mapply-chip ${createForm.period_type === t ? 'on' : ''}`} onClick={() => changeType(t)}>{t}</button>
              ))}
            </div>
          </div>
          <div className="mapply-field">
            <label>学生名单 *（家长将从中选择确认）</label>
            <div className="student-list">
              {createForm.student_list.map((s, i) => (
                <div key={i} className="student-row">
                  <input value={s} onChange={(e) => setStudent(i, e.target.value)} placeholder={`学生 ${i + 1} 姓名`} />
                  <button type="button" className="mapply-chip" onClick={() => removeStudent(i)} disabled={createForm.student_list.length <= 2}>−</button>
                </div>
              ))}
              {createForm.period_type === '一对多' && (
                <button type="button" className="mapply-chip" onClick={addStudent}>+ 添加学生</button>
              )}
            </div>
          </div>
          <div className="mapply-field">
            <label>计划上课次数 *</label>
            <div className="mapply-stepper">
              <button type="button" onClick={() => setCreateForm((f) => ({ ...f, lesson_count: Math.max(1, (Number(f.lesson_count) || 1) - 1) }))}>−</button>
              <span>{createForm.lesson_count}</span>
              <button type="button" onClick={() => setCreateForm((f) => ({ ...f, lesson_count: Math.min(200, (Number(f.lesson_count) || 1) + 1) }))}>+</button>
            </div>
          </div>
          <button className="mapply-submit" onClick={submitCreate} disabled={creating} style={{ marginTop: 8 }}>
            {creating ? '提交中…' : '提交给教务审核'}
          </button>
        </div>
      )}

      {tasks.length === 0 ? (
        <div className="mcard"><p className="mapply-empty">暂无可填报的课程</p></div>
      ) : (
        <div className="mcard">
          <div className="mcard-title">可选课程</div>
          {tasks.map((t) => (
            <div
              key={t.id}
              className={`mitem mcourse-item${t.expired ? ' expired' : ''}`}
              onClick={() => openCourse(t)}
              role="button"
              tabIndex={0}
            >
              <div className="mcourse-icon" style={{ background: MODE_COLOR[t.pay_mode] || 'var(--primary)' }}>
                {t.title?.charAt(0) || '课'}
              </div>
              <div className="mitem-main">
                <div className="mitem-title">{t.title}{t.source === 'parent' && <span className="badge info" style={{ marginLeft: 6, fontSize: 11 }}>专属</span>}</div>
                <div className="mitem-sub">
                  {t.subject ? `${t.subject} · ` : ''}{t.grade ? `${t.grade} · ` : ''}{MODE_LABEL[t.pay_mode] || t.pay_mode}{t.chargeable ? ' · 可收费' : ''}
                </div>
              </div>
              <div className="mitem-side">
                {t.expired
                  ? <span className="badge danger">已截止</span>
                  : t.deadline
                    ? <span className="mcourse-deadline">截止 {t.deadline}</span>
                    : <span className="mcourse-arrow">›</span>}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
