import React, { useEffect, useMemo, useState } from 'react';
import api, { errMsg } from '../api.js';
import { useToast } from '../components/feedback.jsx';
import { DIRECTOR_ROLES } from '../roles.js';

const DOW_LABELS = ['', '周一', '周二', '周三', '周四', '周五', '周六', '周日'];
const DOW_SHORT = ['', '一', '二', '三', '四', '五', '六', '日'];
const STATUS_LABEL = { pending: '待一审', grade_approved: '待终审', approved: '已通过', rejected: '已驳回', withdrawn: '已撤回' };
const STATUS_CLS = { pending: 'warn', grade_approved: 'info', approved: 'ok', rejected: 'danger', withdrawn: 'info' };

// 单元格状态 → 底色 class + 徽标文案
const CELL_STATUS = {
  normal: { cls: 'ok', label: '正常' },
  missing: { cls: 'danger', label: '漏报' },
  over: { cls: 'warn', label: '多报' },
  holiday: { cls: 'info', label: '放假' },
  unconfigured: { cls: 'warn', label: '未设应报' },
  disabled: { cls: 'neutral', label: '已停用' },
};

// 监控项目配置里，把「日常周期型」课务排前面，便于快速配置
const PREFERRED_TYPES = ['早自习', '午练', '晚练', '晚晚练', '晚自习', '答疑'];

function todayStr() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function addDays(dateStr, n) {
  const d = new Date(`${dateStr}T00:00:00`);
  d.setDate(d.getDate() + n);
  const p = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export default function Monitor() {
  const toast = useToast();
  const user = JSON.parse(localStorage.getItem('edu_user') || '{}');
  const canEdit = DIRECTOR_ROLES.includes(user.role);

  const [date, setDate] = useState(todayStr());
  const [daily, setDaily] = useState(null);
  const [meta, setMeta] = useState({ grades: [], period_types: [] });
  const [templates, setTemplates] = useState([]); // 已保存的监控项目
  const [detail, setDetail] = useState(null); // 下钻弹窗 { grade, period_type, rows }
  const [configOpen, setConfigOpen] = useState(false);
  const [draft, setDraft] = useState({}); // 配置草稿 key=`grade|type` -> { enabled, counts:{dow:count} }
  const [saving, setSaving] = useState(false);

  const loadDaily = async (d) => {
    try {
      const r = await api.get('/monitor/daily', { params: { date: d } });
      setDaily(r.data.data);
    } catch (e) { toast.error(errMsg(e)); }
  };
  const loadMeta = async () => {
    try { setMeta((await api.get('/monitor/meta')).data.data); } catch { /* 忽略 */ }
  };
  const loadTemplates = async () => {
    try { setTemplates((await api.get('/monitor/templates')).data.data || []); } catch { /* 忽略 */ }
  };

  useEffect(() => { loadMeta(); loadTemplates(); }, []);
  useEffect(() => { loadDaily(date); }, [date]);

  // 类型排序：日常周期型在前，其余按拼音
  const orderedTypes = useMemo(() => {
    const list = [...meta.period_types];
    const rank = (t) => { const i = PREFERRED_TYPES.indexOf(t); return i < 0 ? 999 : i; };
    list.sort((a, b) => (rank(a) - rank(b)) || a.localeCompare(b, 'zh'));
    return list;
  }, [meta.period_types]);

  // 打开配置弹窗时，把「全部项目矩阵」与已保存数据合并成草稿
  const openConfig = () => {
    const d = {};
    for (const g of meta.grades) for (const t of meta.period_types) d[`${g}|${t}`] = { enabled: false, counts: {} };
    for (const r of templates) {
      const k = `${r.grade}|${r.period_type}`;
      const counts = {};
      for (const [dow, c] of Object.entries(r.counts || {})) counts[Number(dow)] = c;
      d[k] = { enabled: !!r.enabled, counts };
    }
    setDraft(d);
    setConfigOpen(true);
  };

  const itemKey = (g, t) => `${g}|${t}`;

  const toggleItem = (g, t) => {
    const k = itemKey(g, t);
    setDraft((prev) => ({ ...prev, [k]: { ...(prev[k] || { enabled: false, counts: {} }), enabled: !(prev[k]?.enabled) } }));
  };

  const setCount = (g, t, dow, val) => {
    const k = itemKey(g, t);
    const n = Number(val);
    setDraft((prev) => {
      const cur = prev[k] || { enabled: false, counts: {} };
      const counts = { ...cur.counts };
      if (Number.isFinite(n) && n > 0) counts[dow] = n;
      else delete counts[dow];
      return { ...prev, [k]: { ...cur, counts } };
    });
  };

  const toggleType = (t, on) => {
    setDraft((prev) => {
      const next = { ...prev };
      for (const g of meta.grades) {
        const k = itemKey(g, t);
        const cur = next[k] || { enabled: false, counts: {} };
        next[k] = { ...cur, enabled: on };
      }
      return next;
    });
  };

  // 保存（全量替换）
  const saveTemplates = async () => {
    const items = [];
    for (const [k, v] of Object.entries(draft)) {
      const [grade, periodType] = k.split('|');
      const counts = {};
      for (const [dow, c] of Object.entries(v.counts || {})) counts[String(dow)] = c;
      items.push({ grade, period_type: periodType, enabled: !!v.enabled, counts });
    }
    setSaving(true);
    try {
      await api.put('/monitor/templates', { items });
      toast.success('监控项目已保存');
      setConfigOpen(false);
      loadTemplates();
      loadDaily(date);
    } catch (e) { toast.error(errMsg(e)); } finally { setSaving(false); }
  };

  const openDetail = async (grade, periodType) => {
    try {
      const rows = (await api.get('/monitor/detail', { params: { date, grade, period_type: periodType } })).data.data || [];
      setDetail({ grade, periodType, rows });
    } catch (e) { toast.error(errMsg(e)); }
  };

  const calBadge = useMemo(() => {
    if (!daily?.calendar?.length) return null;
    const first = daily.calendar[0];
    if (daily.skip_all) return <span className="badge danger">放假</span>;
    if (first.type === '停课') return <span className="badge warn">停课（只停正课）</span>;
    if (first.type === '补课') return <span className="badge info">补课</span>;
    if (first.type === '调课') return <span className="badge info">调课</span>;
    return <span className="badge ok">上课</span>;
  }, [daily]);

  const dow = daily ? daily.day_of_week : 0;

  return (
    <div>
      <div className="page-head">
        <h2 className="page-title">课务监控</h2>
        <p className="page-sub">盯每日申报类课务的申报与审核进度，抓漏报 / 多报 / 误报</p>
      </div>

      {/* 日期条 */}
      <div className="monitor-bar">
        <button className="btn sm" onClick={() => setDate(addDays(date, -1))}>前一天</button>
        <input type="date" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} />
        <button className="btn sm" onClick={() => setDate(addDays(date, 1))}>后一天</button>
        <span className="monitor-dow">{dow ? DOW_LABELS[dow] : ''}</span>
        {calBadge}
        <span style={{ flex: 1 }} />
        {canEdit && <button className="btn sm" onClick={openConfig}>监控项目设置</button>}
      </div>

      {/* 汇总卡片 */}
      {daily && (
        <div className="stat-row">
          <div className="stat-card"><div className="v">{daily.summary.expected_items}</div><div className="l">应报项</div></div>
          <div className="stat-card" style={{ borderColor: 'var(--danger)' }}><div className="v" style={{ color: 'var(--danger)' }}>{daily.summary.missing}</div><div className="l">漏报项</div></div>
          <div className="stat-card" style={{ borderColor: 'var(--warn)' }}><div className="v" style={{ color: 'var(--warn-strong)' }}>{daily.summary.over}</div><div className="l">多报 / 未设应报</div></div>
          <div className="stat-card"><div className="v">{daily.summary.pending}</div><div className="l">待审节数</div></div>
          <div className="stat-card"><div className="v">{daily.summary.rejected}</div><div className="l">已驳回节数</div></div>
        </div>
      )}

      {/* 监控矩阵 */}
      {daily && (
        <div className="card">
          <div className="card-head"><h3>{date} 申报监控</h3></div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>年级</th><th>类型</th>
                  <th className="num">应报</th><th className="num">实报</th>
                  <th className="num">待一审</th><th className="num">待终审</th><th className="num">已通过</th>
                  <th className="num">驳回</th><th className="num">撤回</th>
                  <th className="num">差异</th><th>状态</th><th>明细</th>
                </tr>
              </thead>
              <tbody>
                {daily.matrix.length === 0 && (
                  <tr><td colSpan={12} className="muted" style={{ textAlign: 'center', padding: 24 }}>当日暂无监控数据（可能未配置监控项目，或当天无申报）。</td></tr>
                )}
                {daily.matrix.map((m, i) => {
                  const cs = CELL_STATUS[m.status] || { cls: 'neutral', label: m.status };
                  return (
                    <tr key={i} className={`mon-row-${m.status}`}>
                      <td>{m.grade}</td><td>{m.period_type}</td>
                      <td className="num">{m.expected || '—'}</td>
                      <td className="num strong">{m.actual}</td>
                      <td className="num">{m.pending || '—'}</td>
                      <td className="num">{m.grade_approved || '—'}</td>
                      <td className="num">{m.approved || '—'}</td>
                      <td className="num" style={{ color: m.rejected ? 'var(--danger)' : 'inherit' }}>{m.rejected || '—'}</td>
                      <td className="num" style={{ color: m.withdrawn ? 'var(--muted)' : 'inherit' }}>{m.withdrawn || '—'}</td>
                      <td className="num" style={{ color: m.diff < 0 ? 'var(--danger)' : m.diff > 0 ? 'var(--warn-strong)' : 'inherit' }}>{m.diff > 0 ? `+${m.diff}` : m.diff || 0}</td>
                      <td><span className={`badge ${cs.cls}`}>{cs.label}</span></td>
                      <td>
                        {(m.actual > 0 || m.pending || m.grade_approved || m.approved || m.rejected || m.withdrawn) ? (
                          <button className="btn xs ghost" onClick={() => openDetail(m.grade, m.period_type)}>明细</button>
                        ) : <span className="muted">—</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* 未配置监控项目但有实报的课务 */}
          {daily.unconfigured.length > 0 && (
            <div style={{ marginTop: 16 }}>
              <div className="muted" style={{ fontSize: 13, marginBottom: 8 }}>以下课务当天有申报，但未配置对应监控项目（可能多报 / 漏配）：</div>
              <div className="table-wrap">
                <table>
                  <thead><tr><th>年级</th><th>类型</th><th className="num">实报</th><th className="num">待一审</th><th className="num">待终审</th><th className="num">已通过</th><th className="num">驳回</th><th className="num">撤回</th><th>明细</th></tr></thead>
                  <tbody>
                    {daily.unconfigured.map((u, i) => (
                      <tr key={i}>
                        <td>{u.grade}</td><td>{u.period_type}</td>
                        <td className="num strong">{u.actual}</td>
                        <td className="num">{u.pending || '—'}</td><td className="num">{u.grade_approved || '—'}</td>
                        <td className="num">{u.approved || '—'}</td>
                        <td className="num">{u.rejected || '—'}</td><td className="num">{u.withdrawn || '—'}</td>
                        <td><button className="btn xs ghost" onClick={() => openDetail(u.grade, u.period_type)}>明细</button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* 监控项目配置弹窗：按课务类型分组，每个「年级×类型」一行带开关 */}
      {configOpen && (
        <div className="modal-overlay" onClick={() => setConfigOpen(false)}>
          <div className="modal wide" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>监控项目设置</h3>
              <button className="btn ghost" onClick={() => setConfigOpen(false)}>关闭</button>
            </div>
            <p className="muted" style={{ marginTop: 0 }}>
              每个「年级 × 课务类型」是一个监控项目：打开开关即监控，填各星期几的「应报节数」（可小数）。停用或留空则该天不比对。
            </p>
            <div style={{ maxHeight: '62vh', overflowY: 'auto' }}>
              {orderedTypes.map((t) => {
                const rows = meta.grades.map((g) => {
                  const it = draft[itemKey(g, t)] || { enabled: false, counts: {} };
                  return { g, it };
                });
                const enabledN = rows.filter((r) => r.it.enabled).length;
                const allOn = enabledN === meta.grades.length && meta.grades.length > 0;
                return (
                  <div className="monitor-item-group" key={t}>
                    <div className="monitor-item-group-head">
                      <span className="strong">{t}</span>
                      <span className="muted">{enabledN}/{meta.grades.length} 启用</span>
                      <span style={{ flex: 1 }} />
                      <button className="btn xs ghost" onClick={() => toggleType(t, !allOn)}>{allOn ? '全部停用' : '全部启用'}</button>
                    </div>
                    <div className="monitor-days-head">
                      <span>年级 / 开关</span>
                      {[1, 2, 3, 4, 5, 6, 7].map((d) => <span key={d} className="num">{DOW_SHORT[d]}</span>)}
                    </div>
                    {rows.map(({ g, it }) => (
                      <div className={`monitor-item-row ${it.enabled ? '' : 'off'}`} key={g}>
                        <div className="monitor-grade-cell">
                          <label className="switch" title={it.enabled ? '点击停用' : '点击启用'}>
                            <input type="checkbox" checked={it.enabled} onChange={() => toggleItem(g, t)} />
                            <span className="switch-track"><span className="switch-thumb" /></span>
                          </label>
                          <span className="monitor-grade-name">{g}</span>
                        </div>
                        {[1, 2, 3, 4, 5, 6, 7].map((d) => (
                          <input key={d} type="number" min="0" step="0.5" disabled={!it.enabled}
                            value={it.counts?.[d] ?? ''} placeholder="—"
                            onChange={(e) => setCount(g, t, d, e.target.value)} />
                        ))}
                      </div>
                    ))}
                  </div>
                );
              })}
            </div>
            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 16 }}>
              <button className="btn" onClick={() => setConfigOpen(false)}>取消</button>
              <button className="btn primary" disabled={saving} onClick={saveTemplates}>{saving ? '保存中…' : '保存'}</button>
            </div>
          </div>
        </div>
      )}

      {/* 明细下钻弹窗 */}
      {detail && (
        <div className="modal-overlay" onClick={() => setDetail(null)}>
          <div className="modal wide" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>{detail.grade} · {detail.periodType} · {date}</h3>
              <button className="btn ghost" onClick={() => setDetail(null)}>关闭</button>
            </div>
            <div className="table-wrap">
              <table>
                <thead><tr><th>教师</th><th>班级</th><th>学科</th><th className="num">节数</th><th>状态</th><th>一审</th><th>终审</th></tr></thead>
                <tbody>
                  {detail.rows.length === 0 && <tr><td colSpan={7} className="muted" style={{ textAlign: 'center', padding: 20 }}>无申报记录</td></tr>}
                  {detail.rows.map((r) => (
                    <tr key={r.id}>
                      <td>{r.teacher_name || '—'}</td>
                      <td>{r.class_name || '—'}</td>
                      <td>{r.subject || '—'}</td>
                      <td className="num">{r.period_count}</td>
                      <td><span className={`badge ${STATUS_CLS[r.status] || 'neutral'}`}>{STATUS_LABEL[r.status] || r.status}</span></td>
                      <td>{r.grade_reviewed_by_name || '—'}</td>
                      <td>{r.reviewed_by_name || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
