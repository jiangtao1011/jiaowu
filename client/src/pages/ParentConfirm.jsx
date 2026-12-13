import React, { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import api, { errMsg } from '../api.js';

// 家长确认页（老师发起的一对二/一对多）：免登录公开页 /confirm/:token
// 家长从预填名单里选自己孩子名字，填姓名+手机号确认。
export default function ParentConfirm() {
  const { token } = useParams();
  const [plan, setPlan] = useState(null);
  const [error, setError] = useState('');
  const [studentName, setStudentName] = useState('');
  const [parentName, setParentName] = useState('');
  const [parentPhone, setParentPhone] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState(false);
  const [allConfirmed, setAllConfirmed] = useState(false);

  const load = async () => {
    try {
      const { data } = await api.get(`/parent/confirm/${token}`);
      setPlan(data.data);
    } catch (e) { setError(errMsg(e)); }
  };
  useEffect(() => { load(); }, [token]);

  const submit = async () => {
    setError('');
    if (!studentName) return setError('请选择学生姓名');
    if (!/^1[3-9]\d{9}$/.test(parentPhone.trim())) return setError('请填写正确的 11 位手机号');
    setSubmitting(true);
    try {
      const { data } = await api.post(`/parent/confirm/${token}`, {
        student_name: studentName, parent_name: parentName.trim(), parent_phone: parentPhone.trim(),
      });
      setDone(true);
      setAllConfirmed(data.data.all_confirmed);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setSubmitting(false);
    }
  };

  if (error && !plan) {
    return <div className="n-share"><div className="n-card"><div className="alert error">{error}</div></div></div>;
  }
  if (!plan) return <div className="n-share"><div className="n-card"><p className="muted">加载中…</p></div></div>;

  if (done) {
    return (
      <div className="n-share">
        <div className="n-card">
          <div className="n-empty">
            <div className="n-empty-mark">✓</div>
            <p>确认成功</p>
            <p className="n-empty-sub">{allConfirmed ? '所有家长均已确认，老师将安排上课。' : '感谢确认，等待其他家长确认后老师安排上课。'}</p>
          </div>
        </div>
      </div>
    );
  }

  // 剩余可确认的学生（未确认的）
  const remaining = (plan.students || []).filter((s) => !(plan.confirmed || []).includes(s));

  return (
    <div className="n-share">
      <div className="n-card" style={{ maxWidth: 560 }}>
        <div className="n-head" style={{ marginBottom: 20 }}>
          <div className="n-brand">
            <div className="n-brand-mark">教</div>
            <div className="n-brand-name">教务管理</div>
          </div>
          <h2 className="n-title" style={{ fontSize: 20, fontFamily: 'inherit' }}>课程确认</h2>
          <p className="n-meta" style={{ marginTop: 8 }}>{plan.title}</p>
        </div>

        {error && <div className="alert error">{error}</div>}

        {remaining.length === 0 ? (
          <div className="n-empty">
            <div className="n-empty-mark">✓</div>
            <p>所有学生均已确认</p>
            <p className="n-empty-sub">该课程将进入计酬安排。</p>
          </div>
        ) : (
          <>
            <div className="form-row">
              <label>选择您的孩子 *</label>
              <div className="mapply-chips">
                {remaining.map((s) => (
                  <button key={s} type="button" className={`mapply-chip ${studentName === s ? 'on' : ''}`} onClick={() => setStudentName(s)}>{s}</button>
                ))}
              </div>
            </div>
            <div className="form-row">
              <label>家长姓名</label>
              <input value={parentName} onChange={(e) => setParentName(e.target.value)} placeholder="选填" />
            </div>
            <div className="form-row">
              <label>家长手机号 *</label>
              <input value={parentPhone} onChange={(e) => setParentPhone(e.target.value)} placeholder="用于联系" maxLength={11} />
            </div>
            <button className="mapply-submit" onClick={submit} disabled={submitting} style={{ marginTop: 8 }}>
              {submitting ? '提交中…' : '确认参加'}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
