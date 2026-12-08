import React, { useEffect, useState } from 'react';
import api, { errMsg } from '../api.js';
import { useToast } from '../components/feedback.jsx';
import ImportPreview from '../components/ImportPreview.jsx';

const DAYS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
const TERMS = ['常规', '夏令营', '冬令营', '全员夏令营', '全员冬令营', '节假补课'];
const FORM_LABEL = { 行政班: '行政班', 分层: '分层', 走班: '走班', 走班分层: '走班分层' };

// 今天（本地日期 YYYY-MM-DD）
function todayStr() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// 日期字符串 +1 天（把结束日转成左闭右开区间的「次日」）
function addDayLocal(dateStr) {
  const d = new Date(`${dateStr}T00:00:00`);
  d.setDate(d.getDate() + 1);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// 科目简称对照表（格子内容过多时用简称）
const ABBR = {
  政治: '政', 生物: '生', 通用技术: '通', 通用: '通', 技术: '技', 地理: '地', 历史: '史',
  物理: '物', 化学: '化', 数学: '数', 语文: '语', 英语: '英', 信息技术: '信',
  体育: '体', 音乐: '音', 美术: '美', 心理: '心',
};
const abbr = (s) => (s && ABBR[s]) || s;

// 常用科目（补录课程快捷选择）
const COMMON_SUBJECTS = ['语文', '数学', '英语', '物理', '化学', '生物', '政治', '历史', '地理', '日语', '技术', '通用', '信息', '体育', '音乐', '美术', '心理', '中医'];

// 科目 → 颜色（缩略图色块用，柔和区分）
const SUBJECT_COLORS = {
  语文: '#c0392b', 数学: '#3b5bdb', 英语: '#7a4fb0', 物理: '#167d6f', 化学: '#2e8b57',
  生物: '#e8590c', 政治: '#b0731f', 历史: '#8a5a00', 地理: '#0f5f54', 体育: '#6b7280',
  音乐: '#5b55c0', 美术: '#e67700', 信息技术: '#2c46b0', 信息: '#2c46b0', 通用技术: '#5f3dc4', 通用: '#5f3dc4', 技术: '#5f3dc4', 心理: '#c0392b',
};
const subjectColor = (s) => SUBJECT_COLORS[s] || '#8894a3';

// 从班级名中提取层标识（如 '高一(1)班数学A层' -> 'A层'）
const layerToken = (name) => {
  const m = /([A-Za-z0-9一二三四五六七八九十]+层)/.exec(name || '');
  return m ? m[1] : '';
};
// 去掉科目尾部的层标识
const baseSubject = (s) => (s || '').replace(/[A-Za-z0-9一二三四五六七八九十]+层$/, '').trim();

// 通知单打印版式（仅打印时可见）
function PrintSheet({ c, rangeLabel }) {
  const timeLabel = c.source === 'instance'
    ? `${c.date || ''} ${c.period_no ? `第 ${c.period_no} 节` : ''}`.trim()
    : `${c.day_of_week ? `星期${'一二三四五六日'[c.day_of_week - 1]}` : ''} ${c.period_no ? `第 ${c.period_no} 节` : ''}`.trim();
  const range = rangeLabel(c);
  const typeLabel = { 代课: '代课通知单', 调课: '调课通知单', 停课: '停课通知单' }[c.change_type] || `${c.change_type}通知单`;
  return (
    <div className="print-sheet">
      <div className="ps-head">
        <h1 className="ps-title">{typeLabel}</h1>
        <div className="ps-sub">课程中心 · 教务管理</div>
      </div>
      <div className="ps-meta">编号：{String(c.id).padStart(4, '0')}　签发日期：{String(c.created_at || '').slice(0, 10)}</div>
      <table className="ps-table">
        <tbody>
          <tr><th>班级</th><td>{c.class_grade ? `${c.class_grade} · ` : ''}{c.class_name || '—'}</td><th>课程</th><td>{c.subject || '—'}</td></tr>
          <tr><th>时间</th><td>{timeLabel || '—'}</td><th>类型</th><td>{c.change_type}</td></tr>
          <tr><th>原教师</th><td>{c.from_teacher_name || '—'}</td><th>{c.change_type === '停课' ? '状态' : '新教师'}</th><td>{c.change_type === '停课' ? '停课' : c.to_teacher_name || '—'}</td></tr>
          <tr><th>生效日期</th><td>{range}</td><th>原因</th><td>{c.reason || '—'}</td></tr>
        </tbody>
      </table>
      <div className="ps-foot">
        <div className="ps-sign">签发人<span className="line">{c.operator_name || '教务主任'}</span></div>
        <div className="ps-sign">相关教师签收<span className="line"></span></div>
      </div>
      <div className="ps-meta" style={{ marginTop: 10, textAlign: 'center' }}>（本通知单一式一份，交相关教师留存）</div>
    </div>
  );
}

// 课表网格表格（打印版式）：完整科目 + 教师，按节次×星期表格。供单班 / 总课表共用。
function PrintGrid({ gridRows }) {
  const maxPeriod = Math.max(1, ...gridRows.map((r) => r.period_no));
  const periods = Array.from({ length: maxPeriod }, (_, i) => i + 1);
  const daysSet = new Set(gridRows.filter((r) => r.day_of_week >= 1 && r.day_of_week <= 7).map((r) => r.day_of_week));
  const days = [1, 2, 3, 4, 5, 6, 7].filter((d) => daysSet.has(d));
  return (
    <table className="ps-table ps-sched">
      <thead>
        <tr>
          <th style={{ width: 64 }}>节次</th>
          {days.map((d) => <th key={d}>{DAYS[d - 1]}</th>)}
        </tr>
      </thead>
      <tbody>
        {periods.map((p) => (
          <tr key={p}>
            <th>第{p}节</th>
            {days.map((d) => {
              const cellRows = gridRows.filter((r) => r.period_no === p && r.day_of_week === d);
              return (
                <td key={d} className={cellRows.length === 0 ? 'ps-empty' : ''}>
                  {cellRows.length === 0 ? null : cellRows.map((r) => {
                    const layer = (r.form === '分层' || r.form === '走班分层') ? layerToken(r.class_name).replace('层', '') : '';
                    return (
                      <div key={r.id} className="ps-course">
                        <span className="subj">{baseSubject(r.subject)}{layer}</span>
                        <span className="teach">{r.teacher_name}</span>
                      </div>
                    );
                  })}
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

// 单班课表打印版式（仅打印时可见）
function PrintScheduleSheet({ title, gridRows }) {
  return (
    <div className="print-sheet">
      <div className="ps-head">
        <h1 className="ps-title">{title} 课表</h1>
        <div className="ps-sub">课程中心 · 教务管理</div>
      </div>
      <div className="ps-meta">打印日期：{todayStr()}</div>
      <PrintGrid gridRows={gridRows} />
    </div>
  );
}

// 总课表打印版式：多班连续打印，每班一页。blocks = [{ classId, title, gridRows }]
function PrintAllSchedulesSheet({ title, days, grades, maxPeriod }) {
  const periods = Array.from({ length: maxPeriod }, (_, i) => i + 1);
  // 某班级某天某节次的课
  const cellAt = (rs, d, p) => rs.filter((r) => r.period_no === p && r.day_of_week === d);
  return (
    <div className="print-sheet print-sheet-all">
      <div className="ps-head">
        <h1 className="ps-title">{title}</h1>
        <div className="ps-sub">课程中心 · 教务管理</div>
      </div>
      <div className="ps-meta">打印日期：{todayStr()} · 共 {days.length} 天</div>
      {days.map(({ day, label }) => (
        <div key={day} className="ps-day-block">
          <div className="ps-day-title">{label}</div>
          {grades.map(({ grade, classes: gcls }) => (
            <div key={grade} className="ps-grade-block">
              <div className="ps-grade-title">{grade}</div>
              <table className="ps-table ps-sched ps-sched-days">
                <thead>
                  <tr>
                    <th style={{ width: 90 }}>班级</th>
                    {periods.map((p) => <th key={p}>第{p}节</th>)}
                  </tr>
                </thead>
                <tbody>
                  {gcls.map(({ ac, rs }) => (
                    <tr key={ac.id}>
                      <th className="ps-class-cell">{ac.name}</th>
                      {periods.map((p) => {
                        const cells = cellAt(rs, day, p);
                        return (
                          <td key={p} className={cells.length === 0 ? 'ps-empty' : ''}>
                            {cells.length === 0 ? null : cells.map((r) => {
                              const layer = (r.form === '分层' || r.form === '走班分层') ? layerToken(r.class_name).replace('层', '') : '';
                              return (
                                <div key={r.id} className="ps-course">
                                  <span className="subj">{baseSubject(r.subject)}{layer}</span>
                                  <span className="teach">{r.teacher_name}</span>
                                </div>
                              );
                            })}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

// 版本时间轴：列出课表换表节点（effective_from 聚合），点节点跳到那天快照。
// 大节点（记录数 ≥ 阈值）= 一次换表；小节点 = 代课/调课等零星调整。
const VERSION_THRESHOLD = 20;

function VersionTimeline({ versions, current, onJump }) {
  const [expanded, setExpanded] = useState(false);
  if (!versions || versions.length === 0) return null;
  const sorted = [...versions].sort((a, b) => a.effective_from.localeCompare(b.effective_from));
  const cur = current || ''; // '' = 最新

  const isCurrentNode = (v, i) => {
    const big = v.count >= VERSION_THRESHOLD;
    if (!big) return false;
    // 当前日期落在哪个节点「之后」（含该节点起）→ 该节点为活跃起点
    if (!cur) return i === sorted.filter((x) => x.count >= VERSION_THRESHOLD).length - 1; // 最新=最后一个大节点
    return v.effective_from <= cur && (!sorted[i + 1] || sorted[i + 1].effective_from > cur);
  };

  const renderNode = (v, i) => {
    const big = v.count >= VERSION_THRESHOLD;
    const gradeList = Object.keys(v.grades || {}).sort();
    const scopeLabel = gradeList.length === 0 ? '' : gradeList.length >= 3 ? '全校' : gradeList.join('/');
    return (
      <button
        key={v.effective_from}
        className={`vt-node ${big ? 'big' : 'small'} ${isCurrentNode(v, i) ? 'active' : ''}`}
        onClick={() => onJump(v.effective_from)}
        title={`${v.effective_from} 生效${scopeLabel ? ' · ' + scopeLabel : ''} · ${v.count} 条`}
      >
        <span className="vt-dot" />
        <span className="vt-date">{v.effective_from.slice(5)}</span>
        {big && scopeLabel && <span className="vt-scope">{scopeLabel}</span>}
      </button>
    );
  };

  // 折叠时只显示最近 4 个版本，其余收起；展开显示全部历史
  const COLLAPSED_COUNT = 4;
  const visible = expanded ? sorted : sorted.slice(-COLLAPSED_COUNT);
  const offset = expanded ? 0 : sorted.length - visible.length;

  return (
    <div className={`version-timeline ${expanded ? 'expanded' : ''}`}>
      <div className="vt-label">课表版本</div>
      <div className="vt-track">
        {!expanded && sorted.length > COLLAPSED_COUNT && (
          <button className="vt-toggle" onClick={() => setExpanded(true)}>
            展开全部 {sorted.length} 版
          </button>
        )}
        {visible.map((v, i) => renderNode(v, i + offset))}
        <button
          className={`vt-node latest ${!cur ? 'active' : ''}`}
          onClick={() => onJump('')}
          title="当前最新课表"
        >
          <span className="vt-dot" />
          <span className="vt-date">最新</span>
        </button>
      </div>
      {expanded && (
        <button className="vt-toggle" onClick={() => setExpanded(false)}>收起</button>
      )}
    </div>
  );
}

// 拖拽调课确认弹窗：明确展示「互换上课时间」双方，选长期/某天/时间段。
function SwapConfirmModal({ swapDraft, onConfirm, onClose }) {
  const [mode, setMode] = useState('long'); // long | once | range
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');

  const { src, dst } = swapDraft || {};
  if (!src || !dst) return null;

  const DAY = ['一', '二', '三', '四', '五', '六', '日'];
  const timeLabel = (r) => `周${DAY[r.day_of_week - 1]} 第${r.period_no}节`;

  const submit = () => {
    if (mode === 'once') {
      if (!fromDate) return;
      onConfirm('once', fromDate, addDayLocal(fromDate));
    } else if (mode === 'range') {
      if (!fromDate || !toDate || fromDate > toDate) return;
      onConfirm('range', fromDate, addDayLocal(toDate));
    } else {
      onConfirm('long', null, null);
    }
  };

  const invalid = mode === 'once' ? !fromDate : mode === 'range' ? (!fromDate || !toDate || fromDate > toDate) : false;

  const card = (r) => (
    <div className="swap-card">
      <div className="swap-card-time">{timeLabel(r)}</div>
      <div className="swap-card-subject">{r.subject || '未命名'}</div>
      <div className="swap-card-teacher">{r.teacher_name}</div>
      <div className="swap-card-class">{r.class_name}</div>
    </div>
  );

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal swap-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>调课确认</h3>
          <button className="btn ghost" onClick={onClose}>关闭</button>
        </div>

        <div className="swap-cards">
          {card(src)}
          <div className="swap-cards-arrow">⇄</div>
          {card(dst)}
        </div>
        <p className="swap-note">
          两节课互换上课时间：{src.class_name} {timeLabel(src)} ⇄ {dst.class_name} {timeLabel(dst)}，科目与教师一起对调。
        </p>

        <div className="swap-duration">
          <div className="swap-duration-label">生效时长</div>
          <div className="swap-seg">
            <button type="button" className={`swap-seg-btn ${mode === 'long' ? 'on' : ''}`} onClick={() => setMode('long')}>长期</button>
            <button type="button" className={`swap-seg-btn ${mode === 'once' ? 'on' : ''}`} onClick={() => setMode('once')}>某一天</button>
            <button type="button" className={`swap-seg-btn ${mode === 'range' ? 'on' : ''}`} onClick={() => setMode('range')}>时间段</button>
          </div>
          {mode === 'once' && (
            <div className="swap-dates">
              <input type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} />
            </div>
          )}
          {mode === 'range' && (
            <div className="swap-dates">
              <input type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} />
              <span className="swap-dates-sep">至</span>
              <input type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} />
            </div>
          )}
        </div>

        <div className="toolbar" style={{ justifyContent: 'flex-end', marginTop: 16, marginBottom: 0 }}>
          <button className="btn" onClick={onClose}>取消</button>
          <button className="btn primary" onClick={submit} disabled={invalid}>确认调课</button>
        </div>
      </div>
    </div>
  );
}

export default function Schedules() {
  const toast = useToast();
  const [rows, setRows] = useState([]);
  const [classes, setClasses] = useState([]);
  const [teachers, setTeachers] = useState([]);
  const [error, setError] = useState('');
  const [classId, setClassId] = useState('');
  const [grade, setGrade] = useState('');
  const [term, setTerm] = useState('');
  const [file, setFile] = useState(null);
  const [drag, setDrag] = useState(null);
  const [detail, setDetail] = useState(null); // { title, day, period, rows: [...] }
  const [effFrom, setEffFrom] = useState('');   // 生效日期（留空=追加）
  const [effTo, setEffTo] = useState('');       // 结束日期（留空=不设终点）
  const [scope, setScope] = useState('append'); // append | all | grade | term
  const [scopeGrade, setScopeGrade] = useState('');
  const [scopeTerm, setScopeTerm] = useState('');
  const [makeupSet, setMakeupSet] = useState(''); // 补课课表套号（1/2/3…，导入节假补课时标记第几套）
  const [view, setView] = useState('grid'); // 'grid' 课表视图 | 'makeup' 补课课表列表
  const [makeupRows, setMakeupRows] = useState([]); // 补课课表（term=节假补课）明细
  const [showImport, setShowImport] = useState(false); // 导入课表弹窗
  const [importPreview, setImportPreview] = useState(null); // { token, rows, summary }
  const [changes, setChanges] = useState([]); // 课务调整记录
  const [printChange, setPrintChange] = useState(null); // 打印通知单对象
  const [printSchedule, setPrintSchedule] = useState(null); // 打印课表 { title, gridRows }
  const [printAllSchedules, setPrintAllSchedules] = useState(null); // 打印总课表 { title, blocks }
  const [focusClass, setFocusClass] = useState(''); // 下钻的单班 id（空=总览缩略图）
  const [makeupTab, setMakeupTab] = useState(null); // 补课课表当前套号（null=未选，选第一个）
  const [asOf, setAsOf] = useState(''); // 课表快照日期（空=最新）
  const [compareMode, setCompareMode] = useState(false); // 对比模式开关
  const [compareBase, setCompareBase] = useState(''); // 对比基准日期 A（对比目标=asOf）
  const [versions, setVersions] = useState([]); // 版本切换点（时间轴）
  const [baseRows, setBaseRows] = useState(null); // 对比基准日期 A 的课表（null=未拉取）
  const [swapDraft, setSwapDraft] = useState(null); // 拖拽调课待确认：{ src, dst }
  const [swapPeriods, setSwapPeriods] = useState(false); // 整节对调弹窗开关
  const [spGrade, setSpGrade] = useState('');   // 整节对调：年级
  const [spDay, setSpDay] = useState('');       // 整节对调：位置 A 星期
  const [spA, setSpA] = useState('');           // 整节对调：位置 A 节次
  const [spDayB, setSpDayB] = useState('');     // 整节对调：位置 B 星期
  const [spB, setSpB] = useState('');           // 整节对调：位置 B 节次
  // 补录遗漏课程
  const [showAddSingle, setShowAddSingle] = useState(false);
  const [addForm, setAddForm] = useState({ class_id: '', teacher_id: '', subject: '', day_of_week: '', period_no: '', period_type: '正课', term: '常规', effective_from: '' });
  const [addSaving, setAddSaving] = useState(false);

  const load = async () => {
    try {
      const [c, t] = await Promise.all([api.get('/classes'), api.get('/teachers')]);
      setClasses(c.data.data); setTeachers(t.data.data);
    } catch (e) { setError(errMsg(e)); }
  };
  useEffect(() => { load(); }, []);

  const loadChanges = async () => {
    try {
      setChanges((await api.get('/schedules/changes')).data.data);
    } catch (e) { setError(errMsg(e)); }
  };
  useEffect(() => { if (view === 'changes') loadChanges(); }, [view]);

  const revertChange = async (c) => {
    if (!(await toast.confirm(`确定撤回这条「${c.change_type}」调整？撤销后课表恢复原状。`, { danger: true }))) return;
    try {
      await api.post(`/schedules/changes/${c.id}/revert`);
      toast.success('已撤回该调整');
      loadChanges();
    } catch (e) { toast.error(errMsg(e)); }
  };

  const loadMakeup = async () => {
    try {
      const r = await api.get('/schedules', { params: { term: '节假补课', include_inactive: '1' } });
      setMakeupRows(r.data.data);
      // 默认选中第一套（含 null）
      const sets = [...new Set(r.data.data.map((x) => x.makeup_set)).values()].filter((s) => s != null).sort((a, b) => a - b);
      const hasUnmarked = r.data.data.some((x) => x.makeup_set == null);
      const first = hasUnmarked ? null : (sets[0] ?? null);
      setMakeupTab(first);
    } catch (e) { setError(errMsg(e)); }
  };
  useEffect(() => { if (view === 'makeup') loadMakeup(); }, [view]);

  // 删除补课课表：按套号（+可选年级）删除整套
  const deleteMakeupSet = async (set) => {
    if (!(await toast.confirm(
      `确定删除第 ${set} 套补课课表？将同时删除其已展开的上课记录，不可撤销。`,
      { danger: true }
    ))) return;
    try {
      const r = await api.delete('/schedules/makeup', { data: { makeup_set: set } });
      toast.success(`已删除第 ${set} 套补课课表（${r.data.data.deleted} 条课表、${r.data.data.instances} 条上课记录）`);
      loadMakeup();
    } catch (e) { toast.error(errMsg(e)); }
  };

  const loadSchedules = async () => {
    try {
      const params = {};
      if (classId) params.class_id = classId;
      if (grade) params.grade = grade;
      if (term) params.term = term;
      if (asOf) params.as_of = asOf;
      setRows((await api.get('/schedules', { params })).data.data);
    } catch (e) { setError(errMsg(e)); }
  };
  useEffect(() => { loadSchedules(); }, [classId, grade, term, asOf]);

  // 补录课程：当前所选班级+星期+节次的常规时段冲突（仅提示）
  const addConflicts = (() => {
    const { class_id, day_of_week, period_no } = addForm;
    if (!class_id || !day_of_week || !period_no) return [];
    const dow = Number(day_of_week), pno = Number(period_no);
    return rows.filter((r) => r.class_id === Number(class_id) && r.day_of_week === dow && r.period_no === pno && r.term === '常规' && r.effective_to == null);
  })();

  const submitAddSingle = async () => {
    const f = addForm;
    if (!f.class_id) return toast.error('请选择班级');
    if (!f.teacher_id) return toast.error('请选择教师');
    if (!f.subject.trim()) return toast.error('请填写科目');
    if (!f.day_of_week) return toast.error('请选择星期');
    if (!f.period_no || Number(f.period_no) < 1) return toast.error('请填写节次');
    if (!f.effective_from) return toast.error('请填写生效日期');
    setAddSaving(true);
    try {
      const r = await api.post('/schedules/add-single', {
        class_id: Number(f.class_id), teacher_id: Number(f.teacher_id),
        subject: f.subject.trim(), day_of_week: Number(f.day_of_week), period_no: Number(f.period_no),
        period_type: f.period_type, term: f.term, effective_from: f.effective_from,
      });
      const conflicts = r.data.data?.conflicts || [];
      const suffix = conflicts.length ? `（该节次已有 ${conflicts.map((c) => c.subject).join('、')}，请核对）` : '';
      toast.success(`已补录课程${suffix}。请到「统计中心」重新生成该区间的上课记录，历史计酬才会更新`);
      setShowAddSingle(false);
      setAddForm({ class_id: '', teacher_id: '', subject: '', day_of_week: '', period_no: '', period_type: '正课', term: '常规', effective_from: '' });
      loadSchedules();
    } catch (e) { toast.error(errMsg(e)); }
    setAddSaving(false);
  };

  // 拉取版本切换点（时间轴），并自动定位到「当前最新」所在的最新版本
  const loadVersions = async () => {
    try {
      const data = (await api.get('/schedules/versions')).data.data || [];
      setVersions(data);
    } catch (e) { /* 时间轴失败不影响主课表 */ }
  };
  useEffect(() => { loadVersions(); }, []);

  // 拉取对比基准日期 A 的课表
  const loadBaseRows = async () => {
    if (!compareMode || !compareBase || !asOf) { setBaseRows(null); return; }
    try {
      const params = {};
      if (classId) params.class_id = classId;
      if (grade) params.grade = grade;
      if (term) params.term = term;
      params.as_of = compareBase;
      setBaseRows((await api.get('/schedules', { params })).data.data);
    } catch (e) { setBaseRows(null); }
  };
  useEffect(() => { loadBaseRows(); }, [compareMode, compareBase, asOf, classId, grade, term]);

  const grades = [...new Set(classes.map((c) => c.grade).filter(Boolean))].sort();
  const classById = new Map(classes.map((c) => [c.id, c]));

  // 对比模式是否有效（基准与目标都选了且不同）
  const comparing = compareMode && compareBase && asOf && compareBase !== asOf;

  // 业务槽位键（与后端差异判定一致）
  const slotKey = (r) => `${r.class_id}|${r.day_of_week}|${r.period_no}|${r.period_type}|${r.term}|${r.makeup_set ?? ''}`;

  // 对比差异表：当前课表（B=asOf）每条记录 → diff 类型（新增/变更/无变化）；
  // baseOnlyKeys 收集「基准 A 有、B 无」的已删槽位，供幽灵块占位。
  const diffInfo = (() => {
    if (!comparing || !baseRows) return { byId: new Map(), baseOnly: new Map() };
    const baseByKey = new Map();
    for (const r of baseRows) {
      const k = slotKey(r);
      if (!baseByKey.has(k) || (r.effective_from ?? '') > (baseByKey.get(k).effective_from ?? '')) baseByKey.set(k, r);
    }
    const byId = new Map();
    for (const r of rows) {
      const k = slotKey(r);
      const b = baseByKey.get(k);
      if (!b) byId.set(r.id, '新增');
      else if (b.subject !== r.subject || b.teacher_id !== r.teacher_id) byId.set(r.id, '变更');
    }
    const baseOnly = new Map();
    const curKeys = new Set(rows.map(slotKey));
    for (const [k, b] of baseByKey) if (!curKeys.has(k)) baseOnly.set(k, b);
    return { byId, baseOnly };
  })();

  // 历史快照 / 对比模式下是否只读（禁止拖拽调课、代课、停课等写入操作）
  const readOnly = compareMode || (asOf && asOf !== '');
  const adminIdsOf = (r) => {
    const cls = classById.get(r.class_id);
    if (!cls) return [];
    if (cls.type === '行政班') return [cls.id];
    if (cls.type === '分层') {
      const p = cls.parent_id ? classById.get(cls.parent_id) : null;
      if (!p) return [];
      if (p.type === '走班') return (p.members || []).map((m) => m.id);
      return [p.id];
    }
    if (cls.type === '走班') return (cls.members || []).map((m) => m.id);
    return [];
  };

  const downloadTemplate = async () => {
    try {
      const token = localStorage.getItem('edu_token');
      const r = await fetch('/api/schedules/template', { headers: { Authorization: `Bearer ${token}` } });
      const blob = await r.blob();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = '课表导入模板.xlsx';
      a.click();
      URL.revokeObjectURL(a.href);
    } catch (e) { setError(errMsg(e)); }
  };

  const importFile = async () => {
    if (!file) return toast.error('请先选择课表文件（.xlsx / .csv）');
    if (scope !== 'append' && !effFrom) return toast.error('替换导入需指定生效日期');
    if (effFrom && effTo && effFrom > effTo) return toast.error('生效日期不能晚于结束日期');
    const fd = new FormData();
    fd.append('file', file);
    fd.append('scope', scope);
    if (effFrom) fd.append('effective_from', effFrom);
    if (effTo) fd.append('effective_to', effTo);
    if (scope === 'grade') fd.append('grade', scopeGrade);
    if (scope === 'term') fd.append('scope_term', scopeTerm);
    if (makeupSet !== '') fd.append('makeup_set', makeupSet);
    try {
      const { token, rows, summary } = (await api.post('/schedules/import/preview', fd)).data.data;
      setImportPreview({ token, rows, summary });
    } catch (e) { toast.error(errMsg(e)); }
  };

  const confirmImport = async (row_ids) => {
    await api.post('/schedules/import/confirm', { token: importPreview.token, row_ids });
    setFile(null);
    setShowImport(false);
    setImportPreview(null);
    loadSchedules();
  };

  const onDrop = async (targetScheduleId) => {
    if (drag == null || drag === targetScheduleId) { setDrag(null); return; }
    const src = rows.find((r) => r.id === drag);
    const dst = rows.find((r) => r.id === targetScheduleId);
    setDrag(null);
    if (!src || !dst) return;
    // 弹出确认框，选长期/短期（拖拽不再直接调接口）
    setSwapDraft({ src, dst });
  };

  // 确认执行拖拽调课。mode: 'long'=长期 | 'once'=某一天 | 'range'=时间段
  const confirmSwap = async (mode, fromDate, toDate) => {
    const { src, dst } = swapDraft || {};
    if (!src || !dst) return;
    try {
      // 互换 = 双向调课：A 换成 B 的老师+科目，B 换成 A 的老师+科目
      const payloadA = {
        schedule_id: src.id, change_type: '调课',
        to_teacher_id: dst.teacher_id, to_subject: dst.subject, reason: '拖拽调课',
      };
      const payloadB = {
        schedule_id: dst.id, change_type: '调课',
        to_teacher_id: src.teacher_id, to_subject: src.subject, reason: '拖拽调课',
      };
      if (mode === 'once') { payloadA.from_date = fromDate; payloadA.to_date = toDate; payloadB.from_date = fromDate; payloadB.to_date = toDate; }
      else if (mode === 'range') { payloadA.from_date = fromDate; payloadA.to_date = toDate; payloadB.from_date = fromDate; payloadB.to_date = toDate; }
      await api.post('/schedules/adjust', payloadA);
      await api.post('/schedules/adjust', payloadB);
      toast.success(mode === 'long' ? '调课成功（长期）' : '调课成功（临时）');
      setSwapDraft(null);
      loadSchedules();
    } catch (e) { toast.error(errMsg(e)); setSwapDraft(null); }
  };

  const substitute = async (scheduleId, teacherId, fromDate, toDate) => {
    if (!(await toast.confirm('确定代课？', { danger: true }))) return;
    try {
      await api.post('/schedules/adjust', {
        schedule_id: scheduleId, change_type: '代课', from_teacher_id: null, to_teacher_id: teacherId,
        from_date: fromDate || null, to_date: toDate || null, reason: '代课',
      });
      toast.success(toDate ? `代课成功（至 ${toDate}，之后自动换回）` : fromDate ? `代课成功（${fromDate} 起）` : '代课成功');
      loadSchedules();
    } catch (e) { toast.error(errMsg(e)); }
  };

  // 提交整节对调
  const confirmSwapPeriods = async () => {
    if (!spGrade || !spDay || !spA || !spDayB || !spB) return toast.error('请完整选择年级、两个星期和两个节次');
    if (spDay === spDayB && spA === spB) return toast.error('两个对调位置不能相同');
    const label = (d, p) => `${spGrade} 周${DAYS[Number(d) - 1]} 第${p}节`;
    if (!(await toast.confirm(`确定将 ${label(spDay, spA)} 与 ${label(spDayB, spB)} 的所有课整体互换（长期生效）？`, { danger: true }))) return;
    try {
      const r = await api.post('/schedules/swap-periods', {
        grade: spGrade, day_a: Number(spDay), period_a: Number(spA), day_b: Number(spDayB), period_b: Number(spB), reason: '整节对调',
      });
      toast.success(`已互换 ${r.data.data.swapped} 条课`);
      setSwapPeriods(false);
      loadSchedules();
    } catch (e) { toast.error(errMsg(e)); }
  };

  // 日期字符串 +1 天，用于把「结束日」转成左闭右开区间的「次日」
  const addDay = (dateStr) => {
    const d = new Date(`${dateStr}T00:00:00`);
    d.setDate(d.getDate() + 1);
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  };

  // 课务调整的生效区间显示（课表级用 from_date/to_date 左闭右开；按日级用 date）
  const rangeLabel = (c) => {
    if (c.source === 'instance') return c.date || '-';
    if (!c.from_date) return '-';
    if (!c.to_date) return `${c.from_date} 起`;
    return `${c.from_date} ~ ${dayBefore(c.to_date)}`;
  };
  const dayBefore = (dateStr) => {
    const d = new Date(`${dateStr}T00:00:00`);
    d.setDate(d.getDate() - 1);
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  };

  const stopClass = async (scheduleId) => {
    if (!(await toast.confirm('确定停课？', { danger: true }))) return;
    try {
      await api.post('/schedules/adjust', { schedule_id: scheduleId, change_type: '停课', reason: '停课' });
      toast.success('停课成功');
      loadSchedules();
    } catch (e) { toast.error(errMsg(e)); }
  };

  // 格子里一门课的紧凑显示标签
  const cellLabel = (s) => {
    const tok = layerToken(s.class_name);
    const layer = tok.replace('层', '');
    const subjAbbr = abbr(baseSubject(s.subject));
    if (s.form === '分层') return `${subjAbbr}${layer}`;
    if (s.form === '走班分层') return `${subjAbbr}${layer}`;
    if (s.form === '走班') return subjAbbr;
    return s.subject || subjAbbr; // 行政班显示完整科目
  };

  // 走班课块（简称色块）
  const renderWalk = (s) => (
    <span key={s.id} className={`abbr-chip ${comparing ? `diff-${diffInfo.byId.get(s.id) || 'same'}` : ''}`} title={`${s.class_name} · ${s.subject} · ${s.teacher_name}`}>
      {cellLabel(s)}
    </span>
  );

  // 常规/分层课块（可拖拽调课）
  const renderRegular = (s, stacked) => (
    <div
      key={s.id}
      className={`sch pt-${s.period_type} ${comparing ? `diff-${diffInfo.byId.get(s.id) || 'same'}` : ''}`}
      draggable={!readOnly}
      onDragStart={() => { if (!readOnly) setDrag(s.id); }}
      onDragOver={(e) => e.preventDefault()}
      onDrop={() => { if (!readOnly) onDrop(s.id); }}
      title={`${s.class_name} · ${s.subject} · ${s.teacher_name}${s.term && s.term !== '常规' ? ' · ' + s.term : ''}`}
      style={drag === s.id ? { opacity: 0.5 } : undefined}
    >
      <span className="sub">{cellLabel(s)}</span>
      {!stacked && <span className="teacher">{s.teacher_name}</span>}
      {s.term && s.term !== '常规' && <span className="term-tag">{s.term}</span>}
    </div>
  );

  // 已删课的幽灵块（对比模式下，基准日期有、目标日期无的课）
  const renderGhost = (s) => (
    <div key={`ghost-${s.id}`} className="sch ghost" title={`${s.class_name} · ${s.subject} · ${s.teacher_name}（已删）`}>
      <span className="sub">{cellLabel(s)}</span>
      <span className="ghost-tag">已删</span>
    </div>
  );

  // 某个 (day, period) 格子的内容
  const isWalk = (r) => r.form === '走班' || r.form === '走班分层';
  const renderCell = (cellRows, ghostRows) => {
    const walk = cellRows.filter(isWalk);
    const regular = cellRows.filter((r) => !isWalk(r));
    return (
      <React.Fragment>
        {regular.length === 1
          ? renderRegular(regular[0], false)
          : regular.length > 1
            ? <div className="sch-stack">{regular.map((r) => renderRegular(r, true))}</div>
            : null}
        {walk.length > 0 && <div className="abbr-chips">{walk.map(renderWalk)}</div>}
        {ghostRows && ghostRows.length > 0 && <div className="ghost-chips">{ghostRows.map(renderGhost)}</div>}
      </React.Fragment>
    );
  };

  // 计算某班课表中「有课的天」（1-7），整天没课的天不显示这一列
  const activeDays = (gridRows) => {
    const days = new Set(gridRows.filter((r) => r.day_of_week >= 1 && r.day_of_week <= 7).map((r) => r.day_of_week));
    return [1, 2, 3, 4, 5, 6, 7].filter((d) => days.has(d));
  };

  // 渲染一张完整网格
  const renderGrid = (gridRows, title, adminClassId = null) => {
    const maxPeriod = Math.max(1, ...gridRows.map((r) => r.period_no));
    const periods = Array.from({ length: maxPeriod }, (_, i) => i + 1);
    const days = activeDays(gridRows);
    // 对比模式下，找出属于该行政班、且已被删（基准有、目标无）的课，用于幽灵块占位
    const ghostByCell = new Map();
    if (comparing && adminClassId != null) {
      for (const b of diffInfo.baseOnly.values()) {
        if (adminIdsOf(b).includes(adminClassId)) {
          const k = `${b.day_of_week}|${b.period_no}`;
          if (!ghostByCell.has(k)) ghostByCell.set(k, []);
          ghostByCell.get(k).push(b);
        }
      }
    }
    return (
      <div>
        <div className="grid-title">{title}</div>
        <div className="schedule-grid" style={{ gridTemplateColumns: `52px repeat(${days.length}, 1fr)` }}>
          <div className="cell head">节次</div>
          {days.map((d) => <div key={d} className="cell head">{DAYS[d - 1]}</div>)}
          {periods.map((p) => (
            <React.Fragment key={p}>
              <div className="cell head">第{p}节</div>
              {days.map((d) => {
                const cellRows = gridRows.filter((r) => r.period_no === p && r.day_of_week === d);
                const ghosts = ghostByCell.get(`${d}|${p}`) || [];
                if (!cellRows.length && !ghosts.length) return <div key={d} className="cell"><span className="muted">空</span></div>;
                return (
                  <div key={d} className={`cell ${readOnly ? '' : 'clickable'}`}
                    onClick={() => !readOnly && setDetail({ title, day: d - 1, period: p, rows: cellRows })}>
                    {renderCell(cellRows, ghosts)}
                  </div>
                );
              })}
            </React.Fragment>
          ))}
        </div>
      </div>
    );
  };

  // 缩略图：某班迷你周课表（只显示科目色块，不显示教师）
  const renderThumbnail = (ac) => {
    const gridRows = rows.filter((r) => adminIdsOf(r).includes(ac.id));
    const maxPeriod = Math.max(1, ...gridRows.map((r) => r.period_no));
    const periods = Array.from({ length: maxPeriod }, (_, i) => i + 1);
    const days = activeDays(gridRows);
    return (
      <div className="thumb-grid">
        <div className="thumb-row">
          <div className="thumb-period" />
          {days.map((d) => <div key={d} className="thumb-day">{DAYS[d - 1]}</div>)}
        </div>
        {periods.map((p) => (
          <div key={p} className="thumb-row">
            <div className="thumb-period">{p}</div>
            {days.map((d) => {
              const cell = gridRows.filter((r) => r.period_no === p && r.day_of_week === d);
              const ghostCount = comparing ? [...diffInfo.baseOnly.values()].filter((b) => adminIdsOf(b).includes(ac.id) && b.day_of_week === d && b.period_no === p).length : 0;
              if (!cell.length && !ghostCount) return <div key={d} className="thumb-cell empty" />;
              return (
                <div key={d} className="thumb-cell">
                  {cell.slice(0, 2).map((s) => {
                    const diff = diffInfo.byId.get(s.id);
                    const bg = comparing && diff ? (diff === '新增' ? '#d8f0d8' : diff === '变更' ? '#f8e9bd' : subjectColor(s.subject)) : subjectColor(s.subject);
                    const color = comparing && diff ? '#333' : '#fff';
                    return (
                      <span key={s.id} className="thumb-chip" style={{ background: bg, color }} title={`${s.subject} · ${s.teacher_name}${comparing && diff ? ' · ' + diff : ''}`}>
                        {abbr(baseSubject(s.subject))}
                      </span>
                    );
                  })}
                  {ghostCount > 0 && <span className="thumb-chip thumb-ghost" title="已删">{ghostCount > 1 ? `-${ghostCount}` : '—'}</span>}
                  {cell.length > 2 && <span className="thumb-more">+{cell.length - 2}</span>}
                </div>
              );
            })}
          </div>
        ))}
      </div>
    );
  };

  // 按年级分组渲染缩略图总览
  const renderOverview = () => {
    const adminClasses = classes
      .filter((c) => c.type === '行政班' && (!grade || c.grade === grade))
      .sort((a, b) => String(a.name).localeCompare(String(b.name), 'zh', { numeric: true }));
    const byGrade = {};
    for (const ac of adminClasses) (byGrade[ac.grade || '未分年级'] ||= []).push(ac);
    const gradeOrder = [...new Set(classes.map((c) => c.grade).filter(Boolean))].sort();
    const keys = [...gradeOrder, '未分年级'].filter((g) => byGrade[g]?.length);

    return (
      <div>
        {keys.map((g) => (
          <div key={g} className="thumb-grade">
            <div className="thumb-grade-title">{g}</div>
            <div className="thumb-cards">
              {byGrade[g].map((ac) => (
                <button key={ac.id} className="thumb-card" onClick={() => { setFocusClass(String(ac.id)); setClassId(String(ac.id)); }}>
                  <div className="thumb-name">{ac.name}</div>
                  {renderThumbnail(ac)}
                </button>
              ))}
            </div>
          </div>
        ))}
        {adminClasses.length === 0 && <p className="muted">暂无行政班，请先在「班级信息」建班。</p>}
      </div>
    );
  };

  // 打印总课表：每天一页，页内按年级分区列出所有班级当天的课（行=班级，列=节次），防止溢出。
  const openPrintAllSchedules = async () => {
    try {
      const params = {};
      if (grade) params.grade = grade;
      if (term) params.term = term;
      if (asOf) params.as_of = asOf;
      const all = (await api.get('/schedules', { params })).data.data;
      const adminClasses = classes
        .filter((c) => c.type === '行政班' && (!grade || c.grade === grade))
        .sort((a, b) => String(a.name).localeCompare(String(b.name), 'zh', { numeric: true }));
      if (adminClasses.length === 0) return toast.error('当前筛选下没有行政班可打印');

      // 每个行政班 → 其当天的课（按星期、节次归位）
      const classRows = adminClasses.map((ac) => {
        const rs = all.filter((r) => adminIdsOf(r).includes(ac.id));
        return { ac, rs };
      });
      // 按年级分组
      const gradeOrder = [...new Set(adminClasses.map((c) => c.grade).filter(Boolean))].sort();
      const grades = gradeOrder
        .filter((g) => classRows.some((x) => x.ac.grade === g))
        .map((g) => ({
          grade: g,
          classes: classRows.filter((x) => x.ac.grade === g),
        }));

      // 每天一页
      const days = [1, 2, 3, 4, 5, 6, 7]
        .filter((d) => all.some((r) => r.day_of_week === d))
        .map((d) => ({ day: d, label: DAYS[d - 1] }));

      if (days.length === 0) return toast.error('当前筛选下没有可打印的课程');
      const scope = [grade || '全部年级', term ? `时段·${term}` : '', asOf ? `快照·${asOf}` : ''].filter(Boolean).join(' · ');
      setPrintAllSchedules({ title: `总课表${scope ? '（' + scope + '）' : ''}`, days, grades, maxPeriod: Math.max(1, ...all.map((r) => r.period_no)) });
    } catch (e) {
      toast.error(errMsg(e));
    }
  };

  // 单班下钻：左侧年级导航 + 右侧完整课表
  const renderFocus = () => {
    const ac = classById.get(Number(focusClass));
    if (!ac) { setFocusClass(''); return null; }
    const gridRows = rows.filter((r) => adminIdsOf(r).includes(ac.id));
    // 同年级行政班导航
    const siblings = classes
      .filter((c) => c.type === '行政班' && c.grade === ac.grade)
      .sort((a, b) => String(a.name).localeCompare(String(b.name), 'zh', { numeric: true }));
    return (
      <div className="focus-wrap">
        <div className="focus-nav">
          <button className="btn sm" onClick={() => { setFocusClass(''); setClassId(''); }}>‹ 返回总览</button>
          <div className="focus-nav-title">{ac.grade || '未分年级'}</div>
          {siblings.map((s) => (
            <button key={s.id} className={`focus-nav-item ${String(s.id) === focusClass ? 'on' : ''}`} onClick={() => { setFocusClass(String(s.id)); setClassId(String(s.id)); }}>
              {s.name}
            </button>
          ))}
        </div>
        <div className="focus-main">
          <div className="toolbar" style={{ marginBottom: 8 }}>
            <span className="hint">{ac.name} · {readOnly ? '历史/对比只读' : '点击格子看详情 · 拖拽调课'}</span>
            <span className="spacer" />
            <button className="btn sm" onClick={() => setPrintSchedule({ title: `${ac.name}${ac.grade ? ' · ' + ac.grade : ''}${asOf ? ' · ' + asOf : ''}`, gridRows })}>打印课表</button>
          </div>
          {renderGrid(gridRows, `${ac.name}${ac.grade ? ' · ' + ac.grade : ''}`, ac.id)}
        </div>
      </div>
    );
  };

  // 补课课表：按套号分组，每套内每个行政班一张卡片；卡片内按节次纵向列出课程（分层/走班折叠进所属行政班）。
  // 注：套号型补课课表 day_of_week=0（一整套独立课表，补课日整套使用、不看星期），故不能套星期网格，改为按节次纵向。
  const renderMakeupGrids = () => {
    const sets = [...new Set(makeupRows.map((r) => r.makeup_set)).values()]
      .filter((s) => s != null)
      .sort((a, b) => a - b);
    // 若存在无套号的补课课表，归为一组「未标记套号」
    const hasUnmarked = makeupRows.some((r) => r.makeup_set == null);
    const setKeys = [...sets];
    if (hasUnmarked) setKeys.push(null);

    // 一门课程的显示标签：行政班显示完整科目；分层/走班补层标识
    const courseLabel = (r) => {
      const tok = layerToken(r.class_name);
      const layer = tok.replace('层', '');
      const subj = baseSubject(r.subject || '');
      if (r.form === '分层' || r.form === '走班分层') return `${subj}${layer}`;
      return r.subject || subj;
    };

    const renderClassCard = (ac, setRows) => {
      const gridRows = setRows.filter((r) => adminIdsOf(r).includes(ac.id));
      const maxPeriod = Math.max(1, ...gridRows.map((r) => r.period_no));
      const periods = Array.from({ length: maxPeriod }, (_, i) => i + 1);
      return (
        <div className="grid-card" key={ac.id}>
          <div className="grid-title">{ac.name}</div>
          <div className="makeup-periods">
            {periods.map((p) => {
              const cellRows = gridRows.filter((r) => r.period_no === p);
              if (!cellRows.length) return null;
              return (
                <div className="makeup-row" key={p}>
                  <div className="makeup-period">第{p}节</div>
                  <div className="makeup-courses">
                    {cellRows.map((r) => (
                      <span key={r.id} className="makeup-course" title={`${r.class_name} · ${r.subject} · ${r.teacher_name}`}>
                        <span className="makeup-course-subj">{courseLabel(r)}</span>
                        <span className="makeup-course-teacher">{r.teacher_name}</span>
                      </span>
                    ))}
                  </div>
                </div>
              );
            })}
            {gridRows.length === 0 && <p className="muted">该班暂无补课安排</p>}
          </div>
        </div>
      );
    };

    return (
      <div>
        {setKeys.length > 0 && (
          <div className="makeup-tabs">
            {setKeys.map((set) => {
              const setRows = makeupRows.filter((r) => (set == null ? r.makeup_set == null : r.makeup_set === set));
              const setGrade = [...new Set(setRows.map((r) => r.grade).filter(Boolean))].sort();
              const label = set == null ? '未标套号' : `第 ${set} 套${setGrade.length ? ' · ' + setGrade.join('/') : ''}`;
              return (
                <button key={String(set)} className={`btn sm ${makeupTab === set ? 'primary' : ''}`} onClick={() => setMakeupTab(set)}>{label}</button>
              );
            })}
          </div>
        )}

        {setKeys.map((set) => {
          if (makeupTab !== null && makeupTab !== set) return null;
          const setRows = makeupRows.filter((r) => (set == null ? r.makeup_set == null : r.makeup_set === set));
          const setGrade = [...new Set(setRows.map((r) => r.grade).filter(Boolean))].sort();
          const adminClasses = classes
            .filter((c) => c.type === '行政班' && setRows.some((r) => adminIdsOf(r).includes(c.id)))
            .sort((a, b) => String(a.name).localeCompare(String(b.name), 'zh', { numeric: true }));
          const setTitle = set == null ? '补课课表 · 未标记套号' : `第 ${set} 套补课课表${setGrade.length ? ' · ' + setGrade.join('/') : ''}`;
          return (
            <div key={String(set)} className="makeup-set">
              <div className="makeup-set-title">
                <span>{setTitle}</span>
                <span className="makeup-set-count">{adminClasses.length} 个班</span>
                {set != null && (
                  <button className="btn sm danger makeup-set-del" onClick={() => deleteMakeupSet(set)}>删除本套</button>
                )}
              </div>
              <div className="grids">
                {adminClasses.map((ac) => renderClassCard(ac, setRows))}
              </div>
            </div>
          );
        })}
        {makeupRows.length === 0 && <p className="muted">暂无补课课表，请先在上方「导入课表」时段选「节假补课」导入。</p>}
      </div>
    );
  };

  return (
    <div>
      <div className="page-head">
        <h2 className="page-title">课表与调课</h2>
        <p className="page-sub">点击格子看详情 · 拖拽课块调课</p>
      </div>

      {error && <div className="alert error">{error}</div>}

      <div className="card">
        <div className="card-head" style={{ marginBottom: 12 }}>
          <div className="seg-switch" style={{ marginBottom: 0 }}>
            <button className={`seg-btn ${view === 'grid' ? 'on' : ''}`} onClick={() => setView('grid')}>课表视图</button>
            <button className={`seg-btn ${view === 'makeup' ? 'on' : ''}`} onClick={() => setView('makeup')}>补课课表</button>
            <button className={`seg-btn ${view === 'changes' ? 'on' : ''}`} onClick={() => setView('changes')}>课务调整</button>
          </div>
          <div className="toolbar" style={{ marginBottom: 0 }}>
            <button className="btn" onClick={() => setSwapPeriods(true)}>整节对调</button>
            <button className="btn" onClick={() => setShowAddSingle(true)}>补录课程</button>
            <button className="btn" onClick={openPrintAllSchedules}>打印总课表</button>
            <button className="btn primary" onClick={() => setShowImport(true)}>导入课表</button>
          </div>
        </div>
      </div>

      {swapPeriods && (
        <div className="modal-overlay" onClick={() => setSwapPeriods(false)}>
          <div className="modal" style={{ maxWidth: 480 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>整节对调</h3>
              <button className="btn ghost" onClick={() => setSwapPeriods(false)}>关闭</button>
            </div>
            <p className="muted" style={{ marginTop: 0 }}>
              把某年级两个节次（可同一天或不同星期）的全部课整体互换，长期生效。
            </p>
            <div className="form-grid">
              <div className="form-row">
                <label>年级</label>
                <select value={spGrade} onChange={(e) => setSpGrade(e.target.value)}>
                  <option value="">选择年级</option>
                  {grades.map((g) => <option key={g} value={g}>{g}</option>)}
                </select>
              </div>
            </div>
            <div className="swap-pos">
              <div className="form-grid">
                <div className="form-row">
                  <label>位置 A · 星期</label>
                  <select value={spDay} onChange={(e) => setSpDay(e.target.value)}>
                    <option value="">选择星期</option>
                    {DAYS.map((d, i) => <option key={i + 1} value={i + 1}>{d}</option>)}
                  </select>
                </div>
                <div className="form-row">
                  <label>位置 A · 节次</label>
                  <input type="number" min="1" step="1" value={spA} onChange={(e) => setSpA(e.target.value)} placeholder="如 7" />
                </div>
              </div>
              <div className="swap-arrow">⇄</div>
              <div className="form-grid">
                <div className="form-row">
                  <label>位置 B · 星期</label>
                  <select value={spDayB} onChange={(e) => setSpDayB(e.target.value)}>
                    <option value="">选择星期</option>
                    {DAYS.map((d, i) => <option key={i + 1} value={i + 1}>{d}</option>)}
                  </select>
                </div>
                <div className="form-row">
                  <label>位置 B · 节次</label>
                  <input type="number" min="1" step="1" value={spB} onChange={(e) => setSpB(e.target.value)} placeholder="如 8" />
                </div>
              </div>
            </div>
            <div className="toolbar" style={{ justifyContent: 'flex-end', marginTop: 16, marginBottom: 0 }}>
              <button className="btn" onClick={() => setSwapPeriods(false)}>取消</button>
              <button className="btn primary" onClick={confirmSwapPeriods}>确认对调</button>
            </div>
          </div>
        </div>
      )}

      {showAddSingle && (
        <div className="modal-overlay" onClick={() => setShowAddSingle(false)}>
          <div className="modal" style={{ maxWidth: 560 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>补录课程</h3>
              <button className="btn ghost" onClick={() => setShowAddSingle(false)}>关闭</button>
            </div>
            <p className="muted" style={{ marginTop: 0 }}>
              用于补回课表导入时遗漏的课程。填「生效日期」后，该课从该日期起长期生效；保存后请到「统计中心」重新生成上课记录，历史计酬才会更新。
            </p>
            <div className="form-grid">
              <div className="form-row">
                <label>班级 *</label>
                <select value={addForm.class_id} onChange={(e) => setAddForm({ ...addForm, class_id: e.target.value })}>
                  <option value="">选择班级</option>
                  {classes
                    .filter((c) => c.type === '行政班' || c.type === '分层' || (c.type === '走班' && (c.members || []).length > 0))
                    .sort((a, b) => (String(a.grade || '').localeCompare(String(b.grade || ''), 'zh')) || String(a.name).localeCompare(String(b.name), 'zh', { numeric: true }))
                    .map((c) => <option key={c.id} value={c.id}>{c.grade ? `${c.grade} · ` : ''}{c.name}{c.type !== '行政班' ? `（${c.type}）` : ''}</option>)}
                </select>
              </div>
              <div className="form-row">
                <label>教师 *</label>
                <select value={addForm.teacher_id} onChange={(e) => setAddForm({ ...addForm, teacher_id: e.target.value })}>
                  <option value="">选择教师</option>
                  {teachers.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
              </div>
              <div className="form-row">
                <label>科目 *</label>
                <input list="add-subject-list" value={addForm.subject} onChange={(e) => setAddForm({ ...addForm, subject: e.target.value })} placeholder="如 日语" />
                <datalist id="add-subject-list">
                  {COMMON_SUBJECTS.map((s) => <option key={s} value={s} />)}
                </datalist>
              </div>
              <div className="form-row">
                <label>星期 *</label>
                <select value={addForm.day_of_week} onChange={(e) => setAddForm({ ...addForm, day_of_week: e.target.value })}>
                  <option value="">选择星期</option>
                  {DAYS.map((d, i) => <option key={i + 1} value={i + 1}>{d}</option>)}
                </select>
              </div>
              <div className="form-row">
                <label>节次 *</label>
                <input type="number" min="1" step="1" value={addForm.period_no} onChange={(e) => setAddForm({ ...addForm, period_no: e.target.value })} placeholder="如 6" />
              </div>
              <div className="form-row">
                <label>类型</label>
                <select value={addForm.period_type} onChange={(e) => setAddForm({ ...addForm, period_type: e.target.value })}>
                  <option value="正课">正课</option>
                  <option value="早自习">早自习</option>
                  <option value="晚自习">晚自习</option>
                  <option value="答疑">答疑</option>
                </select>
              </div>
              <div className="form-row">
                <label>时段</label>
                <select value={addForm.term} onChange={(e) => setAddForm({ ...addForm, term: e.target.value })}>
                  {TERMS.map((t) => <option key={t} value={t}>{t}</option>)}
                </select>
              </div>
              <div className="form-row">
                <label>生效日期 *</label>
                <input type="date" value={addForm.effective_from} onChange={(e) => setAddForm({ ...addForm, effective_from: e.target.value })} title="从该日期起长期生效" />
              </div>
            </div>

            {addConflicts.length > 0 && (
              <div className="alert warn" style={{ marginTop: 12 }}>
                该班该节次（常规时段）已有课：{addConflicts.map((c) => `${c.subject}${c.teacher_name ? `（${c.teacher_name}）` : ''}`).join('、')}。仍可保存，请人工确认是否共置。
              </div>
            )}

            <div className="toolbar" style={{ justifyContent: 'flex-end', marginTop: 16, marginBottom: 0 }}>
              <button className="btn" onClick={() => setShowAddSingle(false)}>取消</button>
              <button className="btn primary" onClick={submitAddSingle} disabled={addSaving}>{addSaving ? '保存中…' : '保存'}</button>
            </div>
          </div>
        </div>
      )}

      {showImport && (
        <div className="modal-overlay" onClick={() => setShowImport(false)}>
          <div className="modal" style={{ maxWidth: 560 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>导入课表</h3>
              <button className="btn ghost" onClick={() => setShowImport(false)}>关闭</button>
            </div>
            <div className="toolbar">
              <input type="file" accept=".xlsx,.xls,.csv" onChange={(e) => setFile(e.target.files[0])} style={{ width: 'auto' }} />
              <select value={scope} onChange={(e) => setScope(e.target.value)} style={{ width: 140 }}>
                <option value="append">追加（不改旧表）</option>
                <option value="all">整体替换（全校）</option>
                <option value="grade">替换某年级</option>
                <option value="term">替换某时段</option>
              </select>
              <input type="date" value={effFrom} onChange={(e) => setEffFrom(e.target.value)} title="生效日期（可选）" />
              {effFrom && (
                <input type="date" value={effTo} onChange={(e) => setEffTo(e.target.value)} title="结束日期（留空=不设终点）" />
              )}
              {scope === 'grade' && (
                <select value={scopeGrade} onChange={(e) => setScopeGrade(e.target.value)} style={{ width: 130 }}>
                  <option value="">选择年级</option>
                  {grades.map((g) => <option key={g} value={g}>{g}</option>)}
                </select>
              )}
              {scope === 'term' && (
                <select value={scopeTerm} onChange={(e) => setScopeTerm(e.target.value)} style={{ width: 140 }}>
                  <option value="">选择时段</option>
                  {TERMS.map((t) => <option key={t} value={t}>{t}</option>)}
                </select>
              )}
              <input type="number" min="1" step="1" value={makeupSet} onChange={(e) => setMakeupSet(e.target.value)} placeholder="套号(补课)" style={{ width: 100 }} title="补课课表套号：导入「节假补课」时填 1/2/3 区分多套轮换" />
              <button className="btn primary" onClick={importFile} disabled={!file}>预览</button>
              <button className="btn" onClick={downloadTemplate}>下载导入模板</button>
            </div>
            <p className="muted" style={{ margin: '12px 0 0', fontSize: 12.5 }}>
              追加保留旧表；替换从生效日期起启用新表（历史数据保留，统计不受影响）。
            </p>
            <p className="muted" style={{ margin: '4px 0 0', fontSize: 12.5 }}>
              补课课表：时段选「节假补课」，套号填 1/2/3 区分多套轮换，之后在校历标「补课 + 第几套」。
            </p>
          </div>
        </div>
      )}

      {importPreview && (
        <ImportPreview
          title="导入课表"
          columns={['班级', '星期', '节次', '类型', '时段', '课程名称', '教师']}
          rows={importPreview.rows}
          summary={importPreview.summary}
          onConfirm={confirmImport}
          onClose={() => setImportPreview(null)}
        />
      )}

      <div className="card">
        {view === 'grid' && (
          <>
            <div className="toolbar">
              <div className="tb-group">
                <span className="tb-label">筛选</span>
                <select value={grade} onChange={(e) => { setGrade(e.target.value); setFocusClass(''); setClassId(''); }} style={{ width: 130 }}>
                  <option value="">全部年级</option>
                  {grades.map((g) => <option key={g} value={g}>{g}</option>)}
                </select>
                <select value={term} onChange={(e) => setTerm(e.target.value)} style={{ width: 150 }}>
                  <option value="">全部时段</option>
                  {TERMS.map((t) => <option key={t} value={t}>{t}</option>)}
                </select>
              </div>
              <span className="tb-divider" />
              <div className="tb-group">
                <span className="tb-label">视图</span>
                <button className={`btn sm ${!asOf && !compareMode ? 'primary' : ''}`} onClick={() => { setAsOf(''); setCompareMode(false); setCompareBase(''); }} title="显示当前最新课表">最新</button>
                <button className={`btn sm ${asOf === todayStr() && !compareMode ? 'primary' : ''}`} onClick={() => { setCompareMode(false); setAsOf(todayStr()); }}>今天</button>
                <input type="date" value={asOf} onChange={(e) => setAsOf(e.target.value)} title="课表快照日期（留空=最新）" />
                <button className={`btn sm ${compareMode ? 'primary' : ''}`} onClick={() => setCompareMode(!compareMode)} title="对比两个日期的课表差异">对比</button>
              </div>
              <span className="spacer" />
            </div>

            {compareMode && (
              <div className="toolbar" style={{ marginTop: 6 }}>
                <span className="hint">对比基准（A）</span>
                <input type="date" value={compareBase} onChange={(e) => setCompareBase(e.target.value)} />
                <span className="hint">对比目标（B = 上方所选日期）</span>
                {compareBase && asOf && compareBase === asOf && <span className="hint warn">基准与目标日期相同</span>}
                {compareBase && asOf && compareBase > asOf && <span className="hint warn">A 晚于 B，差异方向为「B 相对 A」</span>}
                <span className="spacer" />
                {comparing && (
                  <span className="hint">
                    图例：
                    <span className="legend-chip diff-新增">新增</span>
                    <span className="legend-chip diff-变更">变更</span>
                    <span className="legend-chip diff-已删">已删</span>
                  </span>
                )}
              </div>
            )}

            {/* 版本时间轴 */}
            <VersionTimeline versions={versions} current={asOf} onJump={(d) => { setCompareMode(false); setAsOf(d); }} />

            {readOnly && !compareMode && (
              <p className="muted" style={{ margin: '6px 0 0', fontSize: 12.5 }}>当前为历史快照（{asOf}），只读；回到「最新」才能调整。</p>
            )}
            {focusClass && <span className="hint" style={{ display: 'block', marginTop: 6 }}>{classById.get(Number(focusClass))?.name} · {readOnly ? '历史/对比只读' : '点击格子看详情 · 拖拽调课'}</span>}
            {!focusClass && <span className="hint" style={{ display: 'block', marginTop: 6 }}>点击班级缩略图查看完整课表</span>}

            {rows.length === 0 && !baseRows ? <p className="muted">该日期无生效课表。</p> : (focusClass ? renderFocus() : renderOverview())}
          </>
        )}

        {view === 'makeup' && (
          <>
            <p className="muted" style={{ marginTop: 0 }}>按套号分组展示，导入时在「套号」填 1/2/3 区分多套轮换。</p>
            {renderMakeupGrids()}
          </>
        )}

        {view === 'changes' && (
          <>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr><th>类型</th><th>年级</th><th>班级</th><th>课程</th><th>生效</th><th>节次</th><th>原教师</th><th>新教师</th><th>原因</th><th>操作人</th><th>时间</th><th>操作</th></tr>
                </thead>
                <tbody>
                  {changes.map((c) => {
                    // 调课：课程列显示「原科目 → 新科目」；代课/停课只显示原科目
                    const subjectCell = c.change_type === '调课' && c.to_subject && c.to_subject !== c.subject
                      ? `${c.subject || '-'} → ${c.to_subject}`
                      : (c.subject || '-');
                    // 生效：课表级显示日期段（长期=某日起；临时=某日~某日）；按日级显示具体日期
                    const rangeCell = c.source === 'instance'
                      ? (c.date || '-')
                      : (c.date ? (c.to_date ? `${c.date} ~ ${dayBefore(c.to_date)}` : `${c.date} 起`) : '-');
                    return (
                      <tr key={`${c.source}-${c.id}`}>
                        <td><span className={`badge ${c.change_type === '代课' ? 'warn' : c.change_type === '停课' ? 'danger' : 'info'}`}>{c.change_type}{c.reverted ? '·已撤回' : ''}</span></td>
                        <td>{c.class_grade || '-'}</td>
                        <td>{c.class_name || '-'}</td>
                        <td>{subjectCell}</td>
                        <td>{rangeCell}</td>
                        <td>{c.period_no ? `第${c.period_no}节` : '-'}</td>
                        <td>{c.from_teacher_name || '-'}</td>
                        <td>{c.to_teacher_name || '-'}</td>
                        <td>{c.reason || '-'}</td>
                        <td>{c.operator_name || '-'}</td>
                        <td>{String(c.created_at || '').replace('T', ' ').slice(0, 16)}</td>
                        <td>
                          <div className="toolbar" style={{ marginBottom: 0, gap: 6 }}>
                            <button className="btn sm" onClick={() => setPrintChange(c)}>打印通知单</button>
                            {c.source === 'schedule' && !c.reverted && (
                              <button className="btn sm" onClick={() => revertChange(c)}>撤回</button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                  {changes.length === 0 && <tr><td colSpan={12} className="muted">暂无课务调整记录</td></tr>}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>

      {printChange && (
        <div className="modal-overlay" onClick={() => setPrintChange(null)}>
          <div className="modal" style={{ maxWidth: 640 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head no-print">
              <h3>打印通知单</h3>
              <div className="toolbar" style={{ marginBottom: 0, gap: 8 }}>
                <button className="btn primary sm" onClick={() => window.print()}>打印</button>
                <button className="btn ghost sm" onClick={() => setPrintChange(null)}>关闭</button>
              </div>
            </div>
            <PrintSheet c={printChange} rangeLabel={rangeLabel} />
          </div>
        </div>
      )}

      {printSchedule && (
        <div className="modal-overlay" onClick={() => setPrintSchedule(null)}>
          <div className="modal" style={{ maxWidth: 820 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head no-print">
              <h3>打印课表</h3>
              <div className="toolbar" style={{ marginBottom: 0, gap: 8 }}>
                <button className="btn primary sm" onClick={() => window.print()}>打印</button>
                <button className="btn ghost sm" onClick={() => setPrintSchedule(null)}>关闭</button>
              </div>
            </div>
            <PrintScheduleSheet title={printSchedule.title} gridRows={printSchedule.gridRows} />
          </div>
        </div>
      )}

      {printAllSchedules && (
        <div className="modal-overlay" onClick={() => setPrintAllSchedules(null)}>
          <div className="modal" style={{ maxWidth: 900 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head no-print">
              <h3>打印总课表</h3>
              <div className="toolbar" style={{ marginBottom: 0, gap: 8 }}>
                <button className="btn primary sm" onClick={() => window.print()}>打印</button>
                <button className="btn ghost sm" onClick={() => setPrintAllSchedules(null)}>关闭</button>
              </div>
            </div>
            <PrintAllSchedulesSheet title={printAllSchedules.title} days={printAllSchedules.days} grades={printAllSchedules.grades} maxPeriod={printAllSchedules.maxPeriod} />
          </div>
        </div>
      )}

      {swapDraft && (
        <SwapConfirmModal
          swapDraft={swapDraft}
          onConfirm={confirmSwap}
          onClose={() => setSwapDraft(null)}
        />
      )}

      {detail && (
        <div className="modal-overlay" onClick={() => setDetail(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>{detail.title} · {DAYS[detail.day]} 第{detail.period}节</h3>
              <button className="btn ghost" onClick={() => setDetail(null)}>关闭</button>
            </div>
            <table>
              <thead><tr><th>课程</th><th>形式</th><th>班级</th><th>教师</th><th>类型</th><th style={{ width: 250 }}>操作</th></tr></thead>
              <tbody>
                {detail.rows.map((r) => (
                  <tr key={r.id}>
                    <td className="strong">{r.subject || '-'}</td>
                    <td><span className={`badge ${r.form === '走班' || r.form === '走班分层' ? 'warn' : r.form === '分层' ? 'info' : ''}`}>{FORM_LABEL[r.form] || r.form}</span></td>
                    <td>{r.class_name}</td>
                    <td>{r.teacher_name}</td>
                    <td>
                      <span className={`period-tag period-${r.period_type}`}>{r.period_type}</span>
                      {r.term && r.term !== '常规' && <span className="period-tag period-晚自习" style={{ marginLeft: 3 }}>{r.term}</span>}
                    </td>
                    <td>
                      {readOnly ? (
                        <span className="muted">历史快照只读</span>
                      ) : (
                        <div className="toolbar" style={{ marginBottom: 0, alignItems: 'center' }}>
                          <select id={`sub-${r.id}`} defaultValue="">
                            <option value="" disabled>代课教师</option>
                            {teachers.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                          </select>
                          <input type="date" id={`sub-from-${r.id}`} title="开始日期（留空=立即起）" style={{ width: 140 }} />
                          <input type="date" id={`sub-to-${r.id}`} title="结束日期（留空=长期；填了则到该日自动换回）" style={{ width: 140 }} />
                          <button className="btn sm primary" onClick={() => {
                            const sel = document.getElementById(`sub-${r.id}`).value;
                            if (!sel) return setError('请选择代课教师');
                            const from = document.getElementById(`sub-from-${r.id}`).value;
                            const to = document.getElementById(`sub-to-${r.id}`).value;
                            // 结束日 → 左闭右开「次日」；未填结束=长期
                            const toDate = to ? addDay(to) : null;
                            substitute(r.id, Number(sel), from || null, toDate);
                          }}>代课</button>
                          <button className="btn sm danger" onClick={() => stopClass(r.id)}>停课</button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
