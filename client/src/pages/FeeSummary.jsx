import React, { useEffect, useState } from 'react';
import api, { errMsg } from '../api.js';
import { useToast } from '../components/feedback.jsx';

// 学生收费汇总：汇总竞赛/私人定制等收费项目，逐笔勾稽「学生缴费 vs 老师课酬」。
const STATUS_LABEL = { pending: '待审核', grade_approved: '待终审', approved: '已通过', rejected: '已驳回', withdrawn: '已撤回' };
const STATUS_CLS = { pending: 'warn', grade_approved: 'info', approved: 'ok', rejected: 'danger', withdrawn: 'info' };

function monthRange() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return [`${y}-${m}-01`, `${y}-${m}-${d}`];
}

export default function FeeSummary() {
  const toast = useToast();
  const [defFrom, defTo] = monthRange();
  const [fromDate, setFromDate] = useState(defFrom);
  const [toDate, setToDate] = useState(defTo);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  const load = async () => {
    setError('');
    try {
      const params = {};
      if (fromDate) params.from_date = fromDate;
      if (toDate) params.to_date = toDate;
      const r = await api.get('/stats/fee-summary', { params });
      setData(r.data.data);
    } catch (e) { setError(errMsg(e)); }
  };
  useEffect(() => { load(); }, [fromDate, toDate]);

  const exportExcel = async () => {
    try {
      const token = localStorage.getItem('edu_token');
      const params = new URLSearchParams();
      if (fromDate) params.set('from_date', fromDate);
      if (toDate) params.set('to_date', toDate);
      const r = await fetch(`/api/stats/fee-summary/export?${params}`, { headers: { Authorization: `Bearer ${token}` } });
      if (!r.ok) { toast.error('导出失败'); return; }
      const blob = await r.blob();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `学生收费汇总_${fromDate || '全部'}_${toDate || '全部'}.xlsx`;
      a.click();
      URL.revokeObjectURL(a.href);
    } catch (e) { toast.error(errMsg(e)); }
  };

  const money = (v) => (v == null ? '—' : v.toLocaleString('zh-CN', { minimumFractionDigits: 0, maximumFractionDigits: 2 }));

  return (
    <div>
      <div className="page-head">
        <h2 className="page-title">学生收费汇总</h2>
        <p className="page-sub">竞赛 / 私人定制收费 · 逐笔勾稽学生缴费与老师课酬</p>
      </div>

      {error && <div className="alert error">{error}</div>}

      {/* 日期区间 */}
      <div className="card">
        <div className="toolbar" style={{ marginBottom: 0 }}>
          <div>
            <label style={{ marginBottom: 2 }}>开始日期</label>
            <input type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} style={{ width: 160 }} />
          </div>
          <div>
            <label style={{ marginBottom: 2 }}>结束日期</label>
            <input type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} style={{ width: 160 }} />
          </div>
          <span className="spacer" />
          <button className="btn primary" onClick={exportExcel}>导出 Excel</button>
        </div>
      </div>

      {data && (
        <>
          {/* 汇总卡 */}
          <div className="stat-row">
            <div className="stat-card"><div className="v">{data.totals.count}</div><div className="l">收费笔数</div></div>
            <div className="stat-card"><div className="v" style={{ color: 'var(--gold-ink)' }}>{money(data.totals.fee_total)}</div><div className="l">学生缴费合计（元）</div></div>
            <div className="stat-card"><div className="v" style={{ color: 'var(--gold-ink)' }}>{money(data.totals.pay_total)}</div><div className="l">老师课酬合计（元）</div></div>
            <div className="stat-card" style={{ borderColor: data.issues.length ? 'var(--danger)' : 'var(--ok)' }}>
              <div className="v" style={{ color: data.issues.length ? 'var(--danger)' : 'var(--ok)' }}>{data.issues.length}</div>
              <div className="l">{data.issues.length ? '异常待复核' : '无异常'}</div>
            </div>
          </div>

          {/* 异常清单（置顶） */}
          {data.issues.length > 0 && (
            <div className="card">
              <div className="card-head"><h3>校验异常</h3><span className="hint">{data.issues.length} 项待复核</span></div>
              <div className="alert warn" style={{ marginBottom: 0 }}>
                <ul style={{ margin: 0, paddingLeft: 18 }}>
                  {data.issues.map((it, i) => (
                    <li key={i} style={{ margin: '4px 0', color: it.level === 'error' ? 'var(--danger)' : it.level === 'warn' ? 'var(--warn-ink)' : 'var(--muted)' }}>
                      {it.msg}
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          )}

          {/* 双小计表 */}
          <div className="dash-home" style={{ marginBottom: 0 }}>
            <div className="dash-col">
              <div className="card">
                <div className="card-head"><h3>按类型小计</h3></div>
                <table>
                  <thead><tr><th>类型</th><th className="num">笔数</th><th className="num">学生缴费</th><th className="num">老师课酬</th></tr></thead>
                  <tbody>
                    {data.byType.map((t) => (
                      <tr key={t.period_type}>
                        <td className="strong">{t.period_type}</td>
                        <td className="num">{t.count}</td>
                        <td className="num" style={{ color: 'var(--gold-ink)', fontWeight: 600 }}>{money(t.fee_total)}</td>
                        <td className="num" style={{ color: 'var(--gold-ink)', fontWeight: 600 }}>{money(t.pay_total)}</td>
                      </tr>
                    ))}
                    {data.byType.length === 0 && <tr><td colSpan={4} className="muted">暂无收费记录</td></tr>}
                  </tbody>
                </table>
              </div>
            </div>
            <div className="dash-col">
              <div className="card">
                <div className="card-head"><h3>按老师小计</h3></div>
                <table>
                  <thead><tr><th>老师</th><th className="num">笔数</th><th className="num">学生缴费</th><th className="num">老师课酬</th></tr></thead>
                  <tbody>
                    {data.byTeacher.map((t) => (
                      <tr key={t.teacher_name}>
                        <td className="strong">{t.teacher_name}</td>
                        <td className="num">{t.count}</td>
                        <td className="num" style={{ color: 'var(--gold-ink)', fontWeight: 600 }}>{money(t.fee_total)}</td>
                        <td className="num" style={{ color: 'var(--gold-ink)', fontWeight: 600 }}>{money(t.pay_total)}</td>
                      </tr>
                    ))}
                    {data.byTeacher.length === 0 && <tr><td colSpan={4} className="muted">暂无收费记录</td></tr>}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          {/* 逐笔明细 */}
          <div className="card">
            <div className="card-head"><h3>逐笔明细</h3><span className="hint">{data.detail.length} 笔</span></div>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr><th>日期</th><th>类型</th><th>老师</th><th>学生</th><th>状态</th><th className="num">学生缴费</th><th className="num">老师课酬</th></tr>
                </thead>
                <tbody>
                  {data.detail.map((d) => (
                    <tr key={d.id}>
                      <td>{d.date}</td>
                      <td><span className={`period-tag period-${d.period_type}`}>{d.period_type}</span></td>
                      <td className="strong">{d.teacher_name}</td>
                      <td>{d.students || <span className="muted">未录名单</span>}</td>
                      <td><span className={`badge ${STATUS_CLS[d.status] || 'neutral'}`}>{STATUS_LABEL[d.status] || d.status}</span></td>
                      <td className="num" style={{ color: 'var(--gold-ink)', fontWeight: 600 }}>{money(d.charge_amount)}</td>
                      <td className="num" style={{ color: d.teacher_pay > d.charge_amount ? 'var(--danger)' : 'var(--gold-ink)', fontWeight: 600 }}>{money(d.teacher_pay)}</td>
                    </tr>
                  ))}
                  {data.detail.length === 0 && <tr><td colSpan={7} className="muted">区间内暂无收费记录</td></tr>}
                </tbody>
              </table>
            </div>
            <p className="muted" style={{ margin: '10px 0 0' }}>
              学生缴费 = 向家长收取的总金额；老师课酬 = 发给老师的金额，两者独立录入，差价即学校留存。收费课不计折算课时。
            </p>
          </div>
        </>
      )}
    </div>
  );
}
