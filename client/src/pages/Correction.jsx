import React, { useEffect, useState } from 'react';
import api, { errMsg } from '../api.js';
import { useToast } from '../components/feedback.jsx';
import { DIRECTOR_ROLES, CLERK_ROLES } from '../roles.js';

// 课务更正：对「某日某类课务」做差额更正（误报/错报/漏记）。
// 从 Stats.jsx 迁出独立成页，挂在「课务中心 · 更正」。
export default function Correction() {
  const toast = useToast();
  const user = JSON.parse(localStorage.getItem('edu_user') || '{}');
  const canApplyCorrection = DIRECTOR_ROLES.includes(user.role) || CLERK_ROLES.includes(user.role) || user.role === '教师'; // 可发起（新建）
  const canReviewCorrection = DIRECTOR_ROLES.includes(user.role); // 可审核/撤销（仅 admin/教务主任）
  const isTeacher = user.role === '教师';

  const [corrections, setCorrections] = useState([]);
  const [teachers, setTeachers] = useState([]);
  const [classes, setClasses] = useState([]);
  const [typePays, setTypePays] = useState([]);
  const [typeCoefs, setTypeCoefs] = useState([]);
  const [coefs, setCoefs] = useState({ subjects: [], bands: [], periods: {} });
  const [corrForm, setCorrForm] = useState({ teacher_id: '', period_type: '晚自习', subject: '', grade: '', class_id: '', date: '', direction: 'add', reason: '', effective_date: '', term: '常规' });
  const [corrShow, setCorrShow] = useState(false);
  const [error, setError] = useState('');

  const loadCorrections = async () => {
    try { setCorrections((await api.get('/corrections')).data.data || []); } catch (e) { setError(errMsg(e)); }
  };
  const loadCorrOptions = async () => {
    try {
      const [t, c, tp, tc, cf] = await Promise.all([
        api.get('/teachers'), api.get('/classes'),
        api.get('/stats/type-pays'), api.get('/stats/type-coefficients'),
        api.get('/schedules/coefficients'),
      ]);
      setTeachers(t.data.data || []); setClasses(c.data.data || []);
      setTypePays(tp.data.data || []); setTypeCoefs(tc.data.data || []);
      setCoefs(cf.data.data || { subjects: [], bands: [], periods: {} });
    } catch { /* 忽略 */ }
  };
  useEffect(() => { if (canApplyCorrection) { loadCorrections(); loadCorrOptions(); } }, []);

  const submitCorrection = async () => {
    if (!corrForm.teacher_id) return toast.error('请选择教师');
    if (!corrForm.period_type) return toast.error('请选择课务类型');
    if (!corrForm.date) return toast.error('请选择被更正的课务日期');
    if (!corrForm.reason.trim()) return toast.error('请填写更正原因');
    if (!corrForm.effective_date) return toast.error('请选择生效日期');
    const delta_count = corrForm.direction === 'add' ? 1 : -1;
    try {
      const r = await api.post('/corrections', {
        teacher_id: Number(corrForm.teacher_id),
        period_type: corrForm.period_type,
        subject: corrForm.subject || undefined,
        grade: corrForm.grade || undefined,
        class_id: corrForm.class_id ? Number(corrForm.class_id) : undefined,
        date: corrForm.date,
        delta_count,
        reason: corrForm.reason.trim(),
        effective_date: corrForm.effective_date,
        term: corrForm.period_type === '正课' ? corrForm.term : undefined,
      });
      toast.success(r.data.data.status === 'approved' ? '更正已生效' : '更正申请已提交');
      setCorrShow(false);
      setCorrForm({ teacher_id: '', period_type: '晚自习', subject: '', grade: '', class_id: '', date: '', direction: 'add', reason: '', effective_date: '', term: '常规' });
      loadCorrections();
    } catch (e) { toast.error(errMsg(e)); }
  };

  const reviewCorrection = async (id, approved) => {
    try { await api.patch(`/corrections/${id}/review`, { approved }); toast.success(approved ? '已通过' : '已驳回'); loadCorrections(); } catch (e) { toast.error(errMsg(e)); }
  };
  const withdrawCorrection = async (id) => {
    if (!(await toast.confirm('确定撤销该更正？撤销后扣减的差额将还原。', { danger: true }))) return;
    try { await api.delete(`/corrections/${id}`); toast.success('已撤销'); loadCorrections(); } catch (e) { toast.error(errMsg(e)); }
  };

  return (
    <div>
      <div className="page-head">
        <h2 className="page-title">课务更正</h2>
        <p className="page-sub">对「某日某类课务」做差额更正（误报 / 错报 / 漏记），差额在生效日期所在周期单期抵扣</p>
      </div>

      {error && <div className="alert error">{error}</div>}

      <div className="card">
        <div className="card-head">
          <h3>更正记录</h3>
          {canApplyCorrection && <button className="btn primary sm" onClick={() => setCorrShow(true)}>+ 新建更正</button>}
        </div>
        {corrections.length === 0 ? (
          <p className="muted" style={{ textAlign: 'center', padding: '24px 0', margin: 0 }}>暂无更正记录</p>
        ) : (
          <table>
            <thead><tr><th>教师</th><th>类型</th><th>时段</th><th>被更正日期</th><th>节数差额</th><th>课酬差额</th><th>生效日期</th><th>原因</th><th>状态</th><th>操作</th></tr></thead>
            <tbody>
              {corrections.map((c) => (
                <tr key={c.id}>
                  <td className="strong">{c.teacher_name || '-'}</td>
                  <td><span className={`period-tag period-${c.period_type}`}>{c.period_type}</span></td>
                  <td>{c.term || '常规'}</td>
                  <td>{c.date || '-'}</td>
                  <td className="num">{c.delta_count > 0 ? `+${c.delta_count}` : c.delta_count}</td>
                  <td className="num">{c.delta_pay > 0 ? `+${c.delta_pay}` : c.delta_pay}</td>
                  <td>{c.effective_date || '-'}</td>
                  <td>{c.reason}</td>
                  <td><span className={`badge ${c.status === 'approved' ? 'ok' : c.status === 'pending' ? 'warn' : c.status === 'rejected' ? 'danger' : 'neutral'}`}>{c.status === 'approved' ? '已生效' : c.status === 'pending' ? '待审核' : c.status === 'rejected' ? '已驳回' : '已撤销'}</span></td>
                  <td>
                    <div className="toolbar" style={{ marginBottom: 0, gap: 6 }}>
                      {canReviewCorrection && c.status === 'pending' && (
                        <>
                          <button className="btn sm primary" onClick={() => reviewCorrection(c.id, true)}>通过</button>
                          <button className="btn sm danger" onClick={() => reviewCorrection(c.id, false)}>驳回</button>
                        </>
                      )}
                      {canReviewCorrection && c.status === 'approved' && (
                        <button className="btn sm danger" onClick={() => withdrawCorrection(c.id)}>撤销</button>
                      )}
                      {isTeacher && c.status === 'pending' && c.filled_by === user.id && (
                        <button className="btn sm danger" onClick={() => withdrawCorrection(c.id)}>撤回</button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/* 新建更正弹窗 */}
      {corrShow && (
        <div className="modal-overlay" onClick={() => setCorrShow(false)}>
          <div className="modal" style={{ maxWidth: 560 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>新建课务更正</h3>
              <button className="btn ghost" onClick={() => setCorrShow(false)}>关闭</button>
            </div>
            <p className="muted" style={{ marginTop: 0 }}>对课务做补记或扣减</p>
            <div className="form-grid">
              <div className="form-row">
                <label>教师 *</label>
                {isTeacher ? (
                  <input value={user.name || '本人'} disabled />
                ) : (
                  <select value={corrForm.teacher_id} onChange={(e) => setCorrForm({ ...corrForm, teacher_id: e.target.value })}>
                    <option value="">请选择</option>
                    {teachers.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                  </select>
                )}
              </div>
              <div className="form-row">
                <label>课务类型 *</label>
                <select value={corrForm.period_type} onChange={(e) => setCorrForm({ ...corrForm, period_type: e.target.value })}>
                  <optgroup label="按次计酬（计钱）">
                    {typePays.map((t) => <option key={t.name} value={t.name}>{t.name}</option>)}
                  </optgroup>
                  <optgroup label="折算类型（不计钱）">
                    {typeCoefs.map((t) => <option key={t.name} value={t.name}>{t.name}</option>)}
                  </optgroup>
                  <option value="正课">正课</option>
                </select>
              </div>
              {corrForm.period_type === '正课' && (
                <div className="form-row">
                  <label>时段（补课/正课）</label>
                  <select value={corrForm.term} onChange={(e) => setCorrForm({ ...corrForm, term: e.target.value })}>
                    <option value="常规">常规</option>
                    <option value="节假补课">节假补课</option>
                    <option value="夏令营">夏令营</option>
                    <option value="冬令营">冬令营</option>
                    <option value="全员夏令营">全员夏令营</option>
                    <option value="全员冬令营">全员冬令营</option>
                  </select>
                </div>
              )}
              <div className="form-row">
                <label>被更正日期 *</label>
                <input type="date" value={corrForm.date} onChange={(e) => setCorrForm({ ...corrForm, date: e.target.value })} />
              </div>
              <div className="form-row">
                <label>更正方向 *</label>
                <div className="seg-switch" style={{ marginBottom: 0 }}>
                  <button type="button" className={`seg-btn ${corrForm.direction === 'add' ? 'on' : ''}`} onClick={() => setCorrForm({ ...corrForm, direction: 'add' })}>补 1 节</button>
                  <button type="button" className={`seg-btn ${corrForm.direction === 'sub' ? 'on' : ''}`} onClick={() => setCorrForm({ ...corrForm, direction: 'sub' })}>扣 1 节</button>
                </div>
              </div>
              <div className="form-row">
                <label>班级（选填）</label>
                <select value={corrForm.class_id} onChange={(e) => setCorrForm({ ...corrForm, class_id: e.target.value })}>
                  <option value="">不指定</option>
                  {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </div>
              <div className="form-row">
                <label>学科（选填，正课折算用）</label>
                <select value={corrForm.subject} onChange={(e) => setCorrForm({ ...corrForm, subject: e.target.value })}>
                  <option value="">不指定</option>
                  {(coefs.subjects || []).map((s) => <option key={s.id ?? s.subject} value={s.subject}>{s.subject}</option>)}
                </select>
              </div>
              <div className="form-row">
                <label>年级（选填，按年级覆盖价用）</label>
                <select value={corrForm.grade} onChange={(e) => setCorrForm({ ...corrForm, grade: e.target.value })}>
                  <option value="">不指定</option>
                  {[...new Set(classes.map((c) => c.grade).filter(Boolean))].sort().map((g) => <option key={g} value={g}>{g}</option>)}
                </select>
              </div>
              <div className="form-row">
                <label>生效日期 *</label>
                <input type="date" value={corrForm.effective_date} onChange={(e) => setCorrForm({ ...corrForm, effective_date: e.target.value })} />
              </div>
              <div className="form-row" style={{ gridColumn: '1 / -1' }}>
                <label>更正原因 *</label>
                <input value={corrForm.reason} onChange={(e) => setCorrForm({ ...corrForm, reason: e.target.value })} placeholder="如 该日晚自习漏记了1节" />
              </div>
            </div>
            <div className="toolbar" style={{ justifyContent: 'flex-end', marginTop: 14, marginBottom: 0 }}>
              <button className="btn" onClick={() => setCorrShow(false)}>取消</button>
              <button className="btn primary" onClick={submitCorrection}>提交</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
