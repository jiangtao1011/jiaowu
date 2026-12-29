import React, { useEffect, useState } from 'react';
import api, { errMsg } from '../api.js';
import { useToast } from '../components/feedback.jsx';

// 课务调整：代课 / 停课 / 调课 的调整记录与通知单打印。
// 从 Schedules.jsx 迁出独立成页，挂在「课务中心 · 调整」。
// 代课/停课/调课的实际操作仍发生在课表视图（拖拽调课、格子详情代课/停课），
// 本页集中展示调整记录、可撤回、可打印通知单。

const dayBefore = (dateStr) => {
  const d = new Date(`${dateStr}T00:00:00`);
  d.setDate(d.getDate() - 1);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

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

export default function Adjust() {
  const toast = useToast();
  const [changes, setChanges] = useState([]);
  const [printChange, setPrintChange] = useState(null);
  const [error, setError] = useState('');

  const loadChanges = async () => {
    try {
      setChanges((await api.get('/schedules/changes')).data.data);
    } catch (e) { setError(errMsg(e)); }
  };
  useEffect(() => { loadChanges(); }, []);

  const revertChange = async (c) => {
    if (!(await toast.confirm(`确定撤回这条「${c.change_type}」调整？撤销后课表恢复原状。`, { danger: true }))) return;
    try {
      await api.post(`/schedules/changes/${c.id}/revert`);
      toast.success('已撤回该调整');
      loadChanges();
    } catch (e) { toast.error(errMsg(e)); }
  };

  const rangeLabel = (c) => {
    if (c.source === 'instance') return c.date || '-';
    if (!c.from_date) return '-';
    if (!c.to_date) return `${c.from_date} 起`;
    return `${c.from_date} ~ ${dayBefore(c.to_date)}`;
  };

  return (
    <div>
      <div className="page-head">
        <h2 className="page-title">课务调整</h2>
        <p className="page-sub">代课 / 停课 / 调课 记录 · 可撤回 · 打印通知单</p>
      </div>

      {error && <div className="alert error">{error}</div>}

      <div className="card">
        <div className="card-head"><h3>调整记录</h3></div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr><th>类型</th><th>年级</th><th>班级</th><th>课程</th><th>生效</th><th>节次</th><th>原教师</th><th>新教师</th><th>原因</th><th>操作人</th><th>时间</th><th>操作</th></tr>
            </thead>
            <tbody>
              {changes.map((c) => {
                const subjectCell = c.change_type === '调课' && c.to_subject && c.to_subject !== c.subject
                  ? `${c.subject || '-'} → ${c.to_subject}`
                  : (c.subject || '-');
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
    </div>
  );
}
