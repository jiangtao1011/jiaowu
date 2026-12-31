import React, { useState } from 'react';
import { BrowserRouter, Routes, Route, Navigate, useNavigate } from 'react-router-dom';
import api, { errMsg } from './api.js';
import Layout from './components/Layout.jsx';
import { ToastProvider } from './components/feedback.jsx';
import Login from './pages/Login.jsx';
import Dashboard from './pages/Dashboard.jsx';
import Classes from './pages/Classes.jsx';
import Teachers from './pages/Teachers.jsx';
import Schedules from './pages/Schedules.jsx';
import Notices from './pages/Notices.jsx';
import UploadTasks from './pages/UploadTasks.jsx';
import Users from './pages/Users.jsx';
import NoticeView from './pages/NoticeView.jsx';
import Inspections from './pages/Inspections.jsx';
import Applications from './pages/Applications.jsx';
import Stats from './pages/Stats.jsx';
import Assessment from './pages/Assessment.jsx';
import Correction from './pages/Correction.jsx';
import Adjust from './pages/Adjust.jsx';
import Settings from './pages/Settings.jsx';
import FeeSummary from './pages/FeeSummary.jsx';
import Assistant from './pages/Assistant.jsx';
import Admin from './pages/Admin.jsx';
import Monitor from './pages/Monitor.jsx';
import MobileApply from './pages/MobileApply.jsx';
import CourseApply from './pages/CourseApply.jsx';
import ParentApply from './pages/ParentApply.jsx';
import ParentConfirm from './pages/ParentConfirm.jsx';
import MobileShell from './mobile/MobileShell.jsx';
import MobileHome from './mobile/MobileHome.jsx';
import MobileStats from './mobile/MobileStats.jsx';
import MobileNotices from './mobile/MobileNotices.jsx';
import MobileMe from './mobile/MobileMe.jsx';
import MobileTimetable from './mobile/MobileTimetable.jsx';
import MobileSubstitute from './mobile/MobileSubstitute.jsx';
import MobileInspection from './mobile/MobileInspection.jsx';
import MobileAssessment from './mobile/MobileAssessment.jsx';
import MobileCourses from './mobile/MobileCourses.jsx';
import MobileCorrection from './mobile/MobileCorrection.jsx';
import MobileDuty from './mobile/MobileDuty.jsx';
import { RESULT_VIEW_ROLES } from './roles.js';

function AuthGuard({ children }) {
  const token = localStorage.getItem('edu_token');
  if (!token) return <Navigate to="/login" replace />;
  return children;
}

// 判断是否移动设备（窄屏 / 手机 UA）
function isMobileDevice() {
  if (typeof window === 'undefined') return false;
  if (window.innerWidth < 768) return true;
  const ua = navigator.userAgent || '';
  return /Android|iPhone|iPad|iPod|Mobile/i.test(ua);
}

// 全局移动端守卫：登录用户 + 手机设备时，访问桌面端路由一律重定向到 /m 首页。
// 覆盖深链进入（/stats、/schedules 等）与登录后落地，/m 下不拦截。
function MobileGuard({ children }) {
  if (isMobileDevice()) return <Navigate to="/m" replace />;
  return children;
}

// 桌面端角色守卫：桌面端仅服务管理层（admin/校长/教务主任/教务员）。
// 教学层角色（教师/教研组长/备课组长/年级组长）一律重定向到移动端 /m，
// 与移动端能力保持一致（申报、课表、课时、通知、业绩）。
function DesktopGuard({ children }) {
  let user = null;
  try { user = JSON.parse(localStorage.getItem('edu_user')); } catch { /* 忽略 */ }
  if (user && !RESULT_VIEW_ROLES.includes(user.role)) return <Navigate to="/m" replace />;
  return children;
}

function AppRoutes() {
  const navigate = useNavigate();
  const [user, setUser] = useState(() => {
    try { return JSON.parse(localStorage.getItem('edu_user')); } catch { return null; }
  });
  const [unread, setUnread] = useState(0);

  // 登录后拉取未读通知数，供移动端底部「通知」tab 角标
  React.useEffect(() => {
    if (!user) return;
    (async () => {
      try { setUnread((await api.get('/notices/unread-count')).data.data.unread); } catch { /* 忽略 */ }
    })();
  }, [user]);

  const logout = () => {
    localStorage.removeItem('edu_token');
    localStorage.removeItem('edu_user');
    setUser(null);
    navigate('/login');
  };

  return (
    <Routes>
      <Route path="/login" element={<Login onLogin={setUser} />} />
      <Route path="/n/:token" element={<NoticeView />} />
      {/* 家长私人定制申请：独立全屏（免登录公开页） */}
      <Route path="/parent-apply" element={<ParentApply />} />
      {/* 家长课程确认：老师发起一对二/一对多后，家长点链接确认 */}
      <Route path="/confirm/:token" element={<ParentConfirm />} />
      {/* 手机自主申报页：独立全屏（无侧边栏），教师手机直达 /apply */}
      <Route path="/apply" element={<AuthGuard><MobileApply /></AuthGuard>} />
      {/* 课程申报分享填报页：老师手机扫码/点链接打开 */}
      <Route path="/course/:token" element={<AuthGuard><CourseApply /></AuthGuard>} />

      {/* 移动端（统一壳 + 底部导航） */}
      <Route path="/m" element={<AuthGuard><MobileShell user={user} unread={unread} onUnreadChange={setUnread} onLogout={logout} /></AuthGuard>}>
        <Route index element={<MobileHome />} />
        <Route path="apply" element={<MobileApply />} />
        <Route path="stats" element={<MobileStats />} />
        <Route path="timetable" element={<MobileTimetable />} />
        <Route path="substitute" element={<MobileSubstitute />} />
        <Route path="inspection" element={<MobileInspection />} />
        <Route path="assessment" element={<MobileAssessment />} />
        <Route path="courses" element={<MobileCourses />} />
        <Route path="correction" element={<MobileCorrection />} />
        <Route path="duty" element={<MobileDuty />} />
        <Route path="notices" element={<MobileNotices />} />
        <Route path="me" element={<MobileMe onLogout={logout} />} />
      </Route>

      <Route
        path="/"
        element={
          <AuthGuard>
            <MobileGuard>
              <DesktopGuard>
                <Layout user={user} onLogout={logout} />
              </DesktopGuard>
            </MobileGuard>
          </AuthGuard>
        }
      >
        <Route index element={<Dashboard />} />
        <Route path="classes" element={<Classes />} />
        <Route path="teachers" element={<Teachers />} />
        <Route path="schedules" element={<Schedules />} />
        <Route path="notices" element={<Notices />} />
        <Route path="uploads" element={<UploadTasks />} />
        <Route path="inspections" element={<Inspections />} />
        <Route path="applications" element={<Applications />} />
        <Route path="correction" element={<Correction />} />
        <Route path="adjust" element={<Adjust />} />
        <Route path="settings" element={<Settings />} />
        <Route path="fee-summary" element={<FeeSummary />} />
        <Route path="stats" element={<Stats />} />
        <Route path="assessment" element={<Assessment />} />
        <Route path="assistant" element={<Assistant />} />
        <Route path="monitor" element={<Monitor />} />
        <Route path="users" element={<Users />} />
        <Route path="admin" element={<Admin />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

export default function App() {
  return (
    <ToastProvider>
      <BrowserRouter>
        <AppRoutes />
      </BrowserRouter>
    </ToastProvider>
  );
}
