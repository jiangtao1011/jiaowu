import React, { useEffect, useState } from 'react';
import api, { errMsg } from '../api.js';
import { useToast } from '../components/feedback.jsx';
import MobileTopBar from './MobileTopBar.jsx';

const STATUS = { pending: '待审核', approved: '已生效', rejected: '已驳回', withdrawn: '已撤销' };
const STATUS_CLS = { pending: 'warn', approved: 'ok', rejected: 'danger', withdrawn: 'info' };

// 课务更正（移动端）：对「某日某类课务」做差额更正，与是否申报过无关。
export default function MobileCorrection() {
  const toast = useToast();
  const [mine, setMine] = useState([]);      // 我发起的更正单
  const [teachers, setTeachers] = useState([]);
  const [classes, setClasses] = useState([]);
  const [typePays, setTypePays] = useState([]);
  const [typeCoefs, setTypeCoefs] = useState([]);
  const [subjects, setSubjects] = useState([]);
  const [form, setForm] = useState({ teacher_id: '', period_type: '晚自习', subject: '', grade: '', date: '', direction: 'add', reason: '', effective_date: '', term: '常规' });
  const [showForm, setShowForm] = useState(false);
  const [error, setError] = useState('');

  const user = JSON.parse(localStorage.getItem('edu_user') || '{}');
  const isAdmin = ['admin', '教务主任', '教务员'].includes(user.role);
  const isTeacher = user.role === '教师';

  const load = async () => {
    try {
      const [m, t, c, tp, tc, cf] = await Promise.all([
        api.get('/corrections'),
        api.get('/teachers'), api.get('/classes'),
        api.get('/stats/type-pays'), api.get('/stats/type-coefficients'),
        api.get('/schedules/coefficients'),
      ]);
      setMine(m.data.data || []);
      setTeachers(t.data.data || []); setClasses(c.data.data || []);
      setTypePays(tp.data.data || []); setTypeCoefs(tc.data.data || []);
      setSubjects((cf.data.data && cf.data.data.subjects) || []);
      // 教师：默认选中自己
      if (!isAdmin && user.teacher_id) {
        setForm((f) => ({ ...f, teacher_id: String(user.teacher_id) }));
      }
    } catch (e) { setError(errMsg(e)); }
  };
  useEffect(() => { load(); }, []);

  const submit = async () => {
    // 教师角色：teacher_id 固定为本人；管理员/教务员：必须选教师
    const tid = isAdmin ? form.teacher_id : user.teacher_id;
    if (!tid) return toast.error('请选择教师');
    if (!form.period_type) return toast.error('请选择课务类型');
    if (!form.date) return toast.error('请选择被更正的日期');
    if (!form.reason.trim()) return toast.error('请填写更正原因');
    if (!form.effective_date) return toast.error('请选择生效日期');
    // 节数固定 1 节，方向决定正负；课酬差额留空由后端自动算
    const delta_count = form.direction === 'add' ? 1 : -1;
    try {
      const r = await api.post('/corrections', {
        teacher_id: Number(tid),
        period_type: form.period_type,
        subject: form.subject || undefined,
        grade: form.grade || undefined,
        date: form.date,
        delta_count,
        reason: form.reason.trim(),
        effective_date: form.effective_date,
        term: form.period_type === '正课' ? form.term : undefined,
      });
      toast.success(r.data.data.status === 'approved' ? '更正已生效' : '更正申请已提交');
      setShowForm(false);
      setForm((f) => ({ ...f, period_type: '晚自习', subject: '', grade: '', date: '', direction: 'add', reason: '', effective_date: '', term: '常规' }));
      load();
    } catch (e) { toast.error(errMsg(e)); }
  };

  const withdraw = async (c) => {
    if (!(await toast.confirm('确定撤回这条待审核的更正？', { danger: true }))) return;
    try { await api.delete(`/corrections/${c.id}`); toast.success('已撤回'); load(); } catch (e) { toast.error(errMsg(e)); }
  };

  return (
    <div>
      <MobileTopBar title="课务更正" sub={isAdmin ? '更正误报/错报/漏记的课务' : '对课务发起更正申请'} />

      {error && <div className="alert error">{error}</div>}

      {showForm ? (
        <div className="mcard">
          <div className="mcard-title">发起更正</div>
          {isAdmin && (
            <div className="mapply-field">
              <label>教师</label>
              <select className="mapply-select" value={form.teacher_id} onChange={(e) => setForm({ ...form, teacher_id: e.target.value })}>
                <option value="">请选择</option>
                {teachers.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
            </div>
          )}
          <div className="mapply-field">
            <label>课务类型</label>
            <select className="mapply-select" value={form.period_type} onChange={(e) => setForm({ ...form, period_type: e.target.value })}>
              <optgroup label="按次计酬（计钱）">
                {typePays.map((t) => <option key={t.name} value={t.name}>{t.name}</option>)}
              </optgroup>
              <optgroup label="折算类型（不计钱）">
                {typeCoefs.map((t) => <option key={t.name} value={t.name}>{t.name}</option>)}
              </optgroup>
              <option value="正课">正课</option>
            </select>
          </div>
          {form.period_type === '正课' && (
            <div className="mapply-field">
              <label>时段（补课/正课）</label>
              <select className="mapply-select" value={form.term} onChange={(e) => setForm({ ...form, term: e.target.value })}>
                <option value="常规">常规</option>
                <option value="节假补课">节假补课</option>
                <option value="夏令营">夏令营</option>
                <option value="冬令营">冬令营</option>
                <option value="全员夏令营">全员夏令营</option>
                <option value="全员冬令营">全员冬令营</option>
              </select>
            </div>
          )}
          <div className="mapply-field">
            <label>被更正的日期</label>
            <input type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} />
          </div>
          <div className="mapply-field">
            <label>学科（选填，正课折算用）</label>
            <select className="mapply-select" value={form.subject} onChange={(e) => setForm({ ...form, subject: e.target.value })}>
              <option value="">不指定</option>
              {subjects.map((s) => <option key={s.id ?? s.subject} value={s.subject}>{s.subject}</option>)}
            </select>
          </div>
          <div className="mapply-field">
            <label>年级（选填，按年级覆盖价用）</label>
            <select className="mapply-select" value={form.grade} onChange={(e) => setForm({ ...form, grade: e.target.value })}>
              <option value="">不指定</option>
              {[...new Set(classes.map((c) => c.grade).filter(Boolean))].sort().map((g) => <option key={g} value={g}>{g}</option>)}
            </select>
          </div>
          <div className="mapply-field">
            <label>更正方向</label>
            <div className="mapply-chips">
              <button type="button" className={`mapply-chip ${form.direction === 'add' ? 'on' : ''}`} onClick={() => setForm({ ...form, direction: 'add' })}>补 1 节</button>
              <button type="button" className={`mapply-chip ${form.direction === 'sub' ? 'on' : ''}`} onClick={() => setForm({ ...form, direction: 'sub' })}>扣 1 节</button>
            </div>
          </div>
          <div className="mapply-field">
            <label>生效日期</label>
            <input type="date" value={form.effective_date} onChange={(e) => setForm({ ...form, effective_date: e.target.value })} />
          </div>
          <div className="mapply-field">
            <label>更正原因</label>
            <textarea rows={3} value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} placeholder="如 该日晚自习漏记了1节" />
          </div>
          <button className="mapply-submit" onClick={submit}>提交更正</button>
          <button className="mapply-back" style={{ marginTop: 12, textAlign: 'center', display: 'block' }} onClick={() => setShowForm(false)}>‹ 返回</button>
        </div>
      ) : (
        <>
          <button className="mapply-submit" style={{ margin: '0 0 12px' }} onClick={() => setShowForm(true)}>+ 发起更正</button>
          <div className="mcard">
            <div className="mcard-title">我的更正记录</div>
            {mine.length === 0 ? (
              <p className="mapply-empty">暂无更正记录</p>
            ) : (
              mine.map((c) => (
                <div key={c.id} className="mitem">
                  <div className="mitem-main">
                    <div className="mitem-title">{c.period_type}{c.term && c.term !== '常规' ? ` · ${c.term}` : ''} · {c.date} · 差额 {c.delta_count > 0 ? `+${c.delta_count}` : c.delta_count} 节</div>
                    <div className="mitem-sub">{c.reason} · 生效 {c.effective_date || '-'}</div>
                  </div>
                  <div className="mitem-side">
                    {isTeacher && c.status === 'pending' ? (
                      <button className="mapply-back" style={{ fontSize: 12 }} onClick={() => withdraw(c)}>撤回</button>
                    ) : (
                      <span className={`badge ${STATUS_CLS[c.status]}`}>{STATUS[c.status]}</span>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </>
      )}
    </div>
  );
}
