import React, { useState, useEffect } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import QRCode from 'qrcode';
import api from '../api.js';
import { ADMIN_ROLES, canEditUser, isReadonly, DIRECTOR_ROLES } from '../roles.js';

const GROUPS = [
  {
    label: '工作台',
    items: [
      { to: '/', label: '工作台', end: true },
    ],
  },
  {
    label: '课务',
    items: [
      { to: '/applications', label: '课务审核', applicationsOnly: true, hideReadonly: true },
      { to: '/monitor', label: '课务监控' },
      { to: '/adjust', label: '课务调整', hideReadonly: true },
      { to: '/correction', label: '课务更正', hideReadonly: true },
    ],
  },
  {
    label: '课表',
    items: [
      { to: '/schedules', label: '课表与调课', hideReadonly: true },
    ],
  },
  {
    label: '检查与结果',
    items: [
      { to: '/inspections', label: '常规检查' },
      { to: '/stats', label: '课酬统计' },
      { to: '/fee-summary', label: '学生收费' },
      { to: '/assessment', label: '教学业绩' },
    ],
  },
  {
    label: '资料与工具',
    items: [
      { to: '/notices', label: '通知' },
      { to: '/uploads', label: '教学计划上传', hideReadonly: true },
      { to: '/assistant', label: 'AI 助手', hideReadonly: true },
    ],
  },
  {
    label: '设置',
    items: [
      { to: '/settings', label: '课酬与报表', hideReadonly: true },
      { to: '/teachers', label: '教师信息', hideReadonly: true },
      { to: '/classes', label: '班级信息', hideReadonly: true },
      { to: '/users', label: '账号管理', editOnly: true, hideReadonly: true },
      { to: '/admin', label: '数据库管理', dbAdminOnly: true, hideReadonly: true },
    ],
  },
];

const ROLE_LABELS = {
  admin: '管理员',
  校长: '校长',
  教务主任: '教务主任',
  教务员: '教务员',
  教研组长: '教研组长',
  备课组长: '备课组长',
  年级组长: '年级组长',
  教师: '教师',
};

export default function Layout({ user, onLogout }) {
  const initial = (user?.name || user?.username || '?').charAt(0);
  const isAdmin = ADMIN_ROLES.includes(user?.role);
  const isGradeLeader = user?.role === '年级组长';
  const readonly = isReadonly(user);
  const isDbAdmin = user?.role === 'admin';
  const showUsers = canEditUser(user);
  const showApplications = isAdmin || isGradeLeader;
  const navigate = useNavigate();
  const canReview = DIRECTOR_ROLES.includes(user?.role);
  const [scanQr, setScanQr] = useState(null);
  const [scanUrl, setScanUrl] = useState('');
  // 待办中枢：顶部「待我办 N」按钮 + 抽屉
  const [todosOpen, setTodosOpen] = useState(false);
  const [todos, setTodos] = useState({ total: 0, counts: {}, items: [] });

  useEffect(() => {
    if (!canReview) return;
    let alive = true;
    (async () => {
      try {
        const r = await api.get('/dashboard/todos');
        if (alive) setTodos(r.data.data);
      } catch { /* 忽略 */ }
    })();
    return () => { alive = false; };
  }, [user?.id]);

  const goTodo = (to) => {
    setTodosOpen(false);
    navigate(to);
  };

  // 生成扫码登录二维码：当前登录用户生成一次性 code，手机扫码直达登录
  const openScan = async () => {
    try {
      const r = await api.post('/auth/scan-code');
      const code = r.data.data.code;
      const url = `${window.location.origin}/login?code=${code}`;
      setScanUrl(url);
      setScanQr(await QRCode.toDataURL(url, { width: 220, margin: 1 }));
    } catch (e) { /* 忽略 */ }
  };
  const closeScan = () => { setScanQr(null); setScanUrl(''); };

  return (
    <div className="layout">
      <aside className="sidebar">
        <div className="brand">
          <svg className="mark-grid" viewBox="0 0 24 24" width="30" height="30" aria-hidden="true">
            {/* 周×节次网格纹：课表是教务的核心器物，用它做身份图形 */}
            <rect x="3" y="3" width="18" height="18" rx="2" fill="var(--primary)" />
            <g fill="var(--on-accent)">
              <rect x="6" y="6" width="2" height="2" /><rect x="9" y="6" width="2" height="2" /><rect x="12" y="6" width="2" height="2" /><rect x="15" y="6" width="2" height="2" />
              <rect x="6" y="9" width="2" height="2" /><rect x="12" y="9" width="2" height="2" /><rect x="15" y="9" width="2" height="2" />
              <rect x="6" y="12" width="2" height="2" /><rect x="9" y="12" width="2" height="2" /><rect x="12" y="12" width="2" height="2" /><rect x="15" y="12" width="2" height="2" />
              <rect x="9" y="15" width="2" height="2" /><rect x="12" y="15" width="2" height="2" /><rect x="15" y="15" width="2" height="2" />
            </g>
          </svg>
          <div>
            <div className="name">教务管理</div>
            <div className="sub">课程中心</div>
          </div>
        </div>
        <nav>
          {GROUPS.map((g) => (
            <React.Fragment key={g.label}>
              <div className="group">{g.label}</div>
              {g.items.filter((n) => (!n.applicationsOnly || showApplications) && (!n.dbAdminOnly || isDbAdmin) && (!n.editOnly || showUsers) && (!n.hideReadonly || !readonly)).map((n) => (
                <NavLink key={n.to} to={n.to} end={n.end} className={({ isActive }) => (isActive ? 'active' : '')}>
                  <span className="dot" />
                  {n.label}
                </NavLink>
              ))}
            </React.Fragment>
          ))}
        </nav>
        {canReview && (
          <button className="td-fab" onClick={() => setTodosOpen(true)}>
            <span className="td-fab-label">待我办</span>
            {todos.total > 0 && <span className="td-fab-count">{todos.total > 99 ? '99+' : todos.total}</span>}
          </button>
        )}
        <div className="user-box">
          <div className="who">
            <span className="avatar">{initial}</span>
            <span>{user?.name} · {ROLE_LABELS[user?.role] || user?.role}</span>
          </div>
          <button className="logout" onClick={openScan}>扫码</button>
          <button className="logout" onClick={onLogout}>退出</button>
        </div>
      </aside>
      <main className="main">
        <Outlet />
      </main>

      {scanQr && (
        <div className="modal-overlay" onClick={closeScan}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>扫码登录</h3>
              <button className="btn ghost" onClick={closeScan}>关闭</button>
            </div>
            <p className="muted" style={{ marginTop: 0 }}>用手机扫下方二维码，即可免密码登录（3 分钟内有效，一次性）。</p>
            <div style={{ textAlign: 'center' }}><img src={scanQr} alt="扫码登录二维码" style={{ width: 220, height: 220 }} /></div>
            <p className="muted" style={{ marginTop: 12, wordBreak: 'break-all', fontSize: 12 }}>{scanUrl}</p>
          </div>
        </div>
      )}

      {todosOpen && (
        <div className="td-overlay" onClick={() => setTodosOpen(false)}>
          <aside className="td-drawer" onClick={(e) => e.stopPropagation()}>
            <div className="td-head">
              <h3>待我办</h3>
              <button className="btn ghost" onClick={() => setTodosOpen(false)}>关闭</button>
            </div>
            {todos.total === 0 ? (
              <div className="td-empty">
                <svg width="64" height="64" viewBox="0 0 64 64" fill="none" aria-hidden="true">
                  <g stroke="var(--primary-100)" strokeWidth="2">
                    {[10, 20, 30, 40, 50].map((x) => [10, 20, 30, 40, 50].map((y) => <line key={`${x}-${y}`} x1={x} y1="10" x2={x} y2="50" />))}
                    {[10, 20, 30, 40, 50].map((y) => [10, 20, 30, 40, 50].map((x) => <line key={`${y}-${x}`} x1="10" y1={y} x2="50" y2={y} />))}
                  </g>
                </svg>
                <p className="muted">都处理完了，没有待办。</p>
              </div>
            ) : (
              <div className="td-list">
                {todos.items.map((it) => (
                  <button key={it.kind} className="td-item" onClick={() => goTodo(it.to)}>
                    <span className="td-item-kind">{it.title}</span>
                    <span className="td-item-meta">{it.meta}</span>
                    <span className="td-item-count">{it.count}</span>
                    <span className="td-item-arrow">→</span>
                  </button>
                ))}
              </div>
            )}
          </aside>
        </div>
      )}
    </div>
  );
}
