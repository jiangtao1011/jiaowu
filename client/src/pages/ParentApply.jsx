import React, { useEffect, useState } from 'react';
import api, { errMsg } from '../api.js';

// 家长私人定制申请：免登录公开页（/parent-apply）
// 家长填写学生/学科/指定老师等信息，提交后由教务审核。
const SUBJECTS = ['语文', '数学', '英语', '物理', '化学', '生物', '政治', '历史', '地理', '日语', '技术', '通用', '信息', '体育', '音乐', '美术', '心理', '中医'];
const PERIOD_TYPES = ['一对一', '一对二', '一对多'];

export default function ParentApply() {
  const [form, setForm] = useState({
    student_name: '', parent_name: '', parent_phone: '', subject: '', teacher_id: '',
    period_type: '一对一', lesson_count: 1, note: '',
  });
  const [teacherQuery, setTeacherQuery] = useState('');
  const [teacherOptions, setTeacherOptions] = useState([]); // 搜索到的老师候选
  const [selectedTeacher, setSelectedTeacher] = useState(null); // 已选中的老师
  const [captcha, setCaptcha] = useState(null); // { id, svg }
  const [captchaText, setCaptchaText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState('');

  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));

  // 刷新验证码
  const refreshCaptcha = async () => {
    try {
      const { data } = await api.get('/parent/captcha');
      setCaptcha(data.data);
      setCaptchaText('');
    } catch { /* 忽略 */ }
  };
  useEffect(() => { refreshCaptcha(); }, []);

  // 搜索老师（脱敏列表），按已选学科过滤
  const searchTeachers = async (q) => {
    setTeacherQuery(q);
    if (!q.trim()) { setTeacherOptions([]); return; }
    try {
      const params = { q };
      if (form.subject) params.subject = form.subject;
      const { data } = await api.get('/parent/teachers', { params });
      setTeacherOptions(data.data || []);
    } catch { setTeacherOptions([]); }
  };

  // 更换学科时：清空已选老师（学科变了，老师需重新匹配）
  const changeSubject = (v) => {
    set('subject', v);
    setSelectedTeacher(null);
    set('teacher_id', '');
    setTeacherQuery('');
    setTeacherOptions([]);
  };

  const pickTeacher = (t) => {
    setSelectedTeacher(t);
    set('teacher_id', t.id);
    setTeacherQuery('');
    setTeacherOptions([]);
  };

  const submit = async () => {
    setError('');
    const f = form;
    if (!f.student_name.trim()) return setError('请填写学生姓名');
    if (!/^1[3-9]\d{9}$/.test(f.parent_phone.trim())) return setError('请填写正确的 11 位手机号');
    if (!f.subject) return setError('请选择学科');
    if (!f.teacher_id) return setError('请指定老师');
    if (!captchaText.trim()) return setError('请输入图形验证码');

    setSubmitting(true);
    try {
      await api.post('/parent/custom-requests', {
        ...f,
        student_name: f.student_name.trim(),
        parent_name: f.parent_name.trim(),
        parent_phone: f.parent_phone.trim(),
        lesson_count: Number(f.lesson_count) || 1,
        note: f.note.trim(),
        captcha_id: captcha?.id,
        captcha_text: captchaText,
      });
      setDone(true);
    } catch (e) {
      setError(errMsg(e));
      refreshCaptcha(); // 提交失败刷新验证码
    } finally {
      setSubmitting(false);
    }
  };

  if (done) {
    return (
      <div className="n-share">
        <div className="n-card">
          <div className="n-empty">
            <div className="n-empty-mark">✓</div>
            <p>申请已提交</p>
            <p className="n-empty-sub">教务审核通过后，将通知您指定的老师联系安排上课。</p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="n-share">
      <div className="n-card" style={{ maxWidth: 560 }}>
        <div className="n-head" style={{ marginBottom: 20 }}>
          <div className="n-brand">
            <div className="n-brand-mark">教</div>
            <div className="n-brand-name">教务管理</div>
          </div>
          <h2 className="n-title" style={{ fontSize: 20, fontFamily: 'inherit' }}>私人定制课程申请</h2>
          <p className="n-meta" style={{ marginTop: 8 }}>由家长填写，指定学科与老师。教务审核通过后安排上课。</p>
        </div>

        {error && <div className="alert error">{error}</div>}

        <div className="form-row">
          <label>学生姓名 *</label>
          <input value={form.student_name} onChange={(e) => set('student_name', e.target.value)} placeholder="孩子姓名" />
        </div>
        <div className="form-row">
          <label>家长姓名</label>
          <input value={form.parent_name} onChange={(e) => set('parent_name', e.target.value)} placeholder="选填" />
        </div>
        <div className="form-row">
          <label>家长手机号 *</label>
          <input value={form.parent_phone} onChange={(e) => set('parent_phone', e.target.value)} placeholder="用于教务/老师联系" maxLength={11} />
        </div>
        <div className="form-row">
          <label>学科 *</label>
          <select value={form.subject} onChange={(e) => changeSubject(e.target.value)}>
            <option value="">请选择学科</option>
            {SUBJECTS.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </div>
        <div className="form-row">
          <label>指定老师 *</label>
          {selectedTeacher ? (
            <div className="teacher-selected">
              <span>{selectedTeacher.name}{selectedTeacher.subject ? ` · ${selectedTeacher.subject}` : ''}</span>
              <button type="button" className="btn ghost sm" onClick={() => { setSelectedTeacher(null); set('teacher_id', ''); }}>更换</button>
            </div>
          ) : (
            <>
              <input value={teacherQuery} onChange={(e) => searchTeachers(e.target.value)} placeholder={form.subject ? `搜索任教${form.subject}的老师` : '请先选择学科，再搜老师'} />
              {teacherOptions.length > 0 && (
                <div className="teacher-options">
                  {teacherOptions.map((t) => (
                    <button key={t.id} type="button" className="teacher-option" onClick={() => pickTeacher(t)}>
                      {t.name}{t.subject ? ` · ${t.subject}` : ''}
                    </button>
                  ))}
                </div>
              )}
              {teacherQuery.trim() && teacherOptions.length === 0 && (
                <p className="muted" style={{ fontSize: 12, margin: '6px 0 0' }}>未找到任教「{form.subject || '该学科'}」的老师，请检查学科或姓名</p>
              )}
            </>
          )}
        </div>
        <div className="form-row">
          <label>上课形式 *</label>
          <div className="mapply-chips">
            {PERIOD_TYPES.map((t) => (
              <button key={t} type="button" className={`mapply-chip ${form.period_type === t ? 'on' : ''}`} onClick={() => set('period_type', t)}>{t}</button>
            ))}
          </div>
        </div>
        <div className="form-row">
          <label>申请上课次数 *</label>
          <div className="mapply-stepper">
            <button type="button" onClick={() => set('lesson_count', Math.max(1, (Number(form.lesson_count) || 1) - 1))}>−</button>
            <span>{form.lesson_count}</span>
            <button type="button" onClick={() => set('lesson_count', Math.min(200, (Number(form.lesson_count) || 1) + 1))}>+</button>
          </div>
        </div>
        <div className="form-row">
          <label>备注</label>
          <textarea rows={3} value={form.note} onChange={(e) => set('note', e.target.value)} placeholder="可补充孩子情况、补课诉求等（选填）" />
        </div>
        <div className="form-row">
          <label>验证码 *</label>
          <div className="captcha-row">
            <input value={captchaText} onChange={(e) => setCaptchaText(e.target.value)} placeholder="输入图中字符" maxLength={4} style={{ flex: 1 }} />
            {captcha && <span className="captcha-svg" dangerouslySetInnerHTML={{ __html: captcha.svg }} onClick={refreshCaptcha} title="点击刷新" />}
          </div>
        </div>

        <button className="mapply-submit" onClick={submit} disabled={submitting} style={{ marginTop: 8 }}>
          {submitting ? '提交中…' : '提交申请'}
        </button>
        <p className="n-foot" style={{ marginTop: 12 }}>提交即表示同意教务使用所填信息联系安排课程。</p>
      </div>
    </div>
  );
}
