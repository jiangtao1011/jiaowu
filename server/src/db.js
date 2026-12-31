import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(__dirname, '..', 'data');
const DB_PATH = path.join(DATA_DIR, 'edu.db');
const UPLOAD_DIR = path.join(__dirname, '..', 'uploads');

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });

// 应用管理员上传的「待恢复备份」（恢复操作写入 edu.db.restore，重启后在此生效）。
// 先校验其确为含 users 表的有效 SQLite 库，通过后把当前库另存为 pre-restore 备份再替换。
const RESTORE_PENDING = path.join(DATA_DIR, 'edu.db.restore');
if (fs.existsSync(RESTORE_PENDING)) {
  try {
    const probe = new DatabaseSync(RESTORE_PENDING, { readOnly: true });
    const ok = probe.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='users'").get();
    probe.close();
    if (ok) {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      fs.copyFileSync(DB_PATH, path.join(DATA_DIR, `edu.db.pre-restore-${stamp}`));
      fs.copyFileSync(RESTORE_PENDING, DB_PATH);
    }
  } catch { /* 无效文件则忽略，不动当前库 */ }
  fs.rmSync(RESTORE_PENDING, { force: true });
}

export const db = new DatabaseSync(DB_PATH);

db.exec('PRAGMA foreign_keys = ON;');

// 迁移：为已存在的 schedules 表补充「时段」列（若缺失）
function ensureColumn(table, column, ddl) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
  }
}

// 初始化表结构（IF NOT EXISTS，幂等）
db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'teacher',
  phone TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS classes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL DEFAULT '行政班',
  student_count INTEGER NOT NULL DEFAULT 0,
  grade TEXT,
  parent_id INTEGER,
  subject TEXT,
  effective_from TEXT,
  effective_to TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS class_members (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  class_id INTEGER NOT NULL REFERENCES classes(id),
  member_class_id INTEGER NOT NULL REFERENCES classes(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS subject_coefficients (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  subject TEXT NOT NULL,
  coefficient REAL NOT NULL DEFAULT 1.0,
  no_size INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS size_bands (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  min_size INTEGER NOT NULL DEFAULT 0,
  coefficient REAL NOT NULL DEFAULT 1.0,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS period_settings (
  key TEXT PRIMARY KEY,
  value REAL NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS teachers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  phone TEXT,
  subject TEXT,
  pay_standard TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS teacher_classes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  teacher_id INTEGER NOT NULL REFERENCES teachers(id),
  class_id INTEGER NOT NULL REFERENCES classes(id),
  subject TEXT,
  effective_from TEXT,
  effective_to TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS schedules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  class_id INTEGER NOT NULL REFERENCES classes(id),
  teacher_id INTEGER NOT NULL REFERENCES teachers(id),
  subject TEXT,
  course_type TEXT NOT NULL DEFAULT '行政班',
  day_of_week INTEGER NOT NULL,
  period_no INTEGER NOT NULL,
  period_type TEXT NOT NULL DEFAULT '正课',
  term TEXT NOT NULL DEFAULT '常规',
  effective_from TEXT,
  effective_to TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS schedule_changes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  schedule_id INTEGER REFERENCES schedules(id),
  change_type TEXT NOT NULL,
  from_teacher_id INTEGER,
  to_teacher_id INTEGER,
  from_date TEXT,
  to_date TEXT,
  reason TEXT,
  operator_id INTEGER REFERENCES users(id),
  inserted_schedule_ids TEXT,
  prev_effective_to TEXT,
  reverted INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS substitute_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  schedule_id INTEGER NOT NULL REFERENCES schedules(id),
  type TEXT NOT NULL DEFAULT '代课',
  from_teacher_id INTEGER,
  to_teacher_id INTEGER,
  date TEXT,
  reason TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  requested_by INTEGER REFERENCES users(id),
  reviewed_by INTEGER REFERENCES users(id),
  reviewed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS notices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT '其他',
  content TEXT,
  share_token TEXT NOT NULL UNIQUE,
  publish_status TEXT NOT NULL DEFAULT 'draft',
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  published_at TEXT
);

CREATE TABLE IF NOT EXISTS notice_reads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  notice_id INTEGER NOT NULL REFERENCES notices(id),
  user_id INTEGER REFERENCES users(id),
  visitor_name TEXT,
  visitor_phone TEXT,
  read_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_notice_reads_notice ON notice_reads(notice_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_notice_reads_user ON notice_reads(notice_id, COALESCE(user_id, 0), COALESCE(visitor_name, ''));

CREATE TABLE IF NOT EXISTS notice_attachments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  notice_id INTEGER NOT NULL REFERENCES notices(id),
  filename TEXT NOT NULL,
  stored_path TEXT NOT NULL,
  size INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_notice_attachments_notice ON notice_attachments(notice_id);

-- 通知正文图片（图文混排用）：独立于通知，正文 Markdown 里以 /api/notices/images/:id 引用
CREATE TABLE IF NOT EXISTS notice_images (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  filename TEXT NOT NULL,
  stored_path TEXT NOT NULL,
  size INTEGER NOT NULL DEFAULT 0,
  uploaded_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS notice_replies (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  notice_id INTEGER NOT NULL REFERENCES notices(id),
  user_id INTEGER REFERENCES users(id),
  author_name TEXT,
  content TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  reviewed_by INTEGER REFERENCES users(id),
  reviewed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_notice_replies_notice ON notice_replies(notice_id);

CREATE TABLE IF NOT EXISTS notice_likes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  notice_id INTEGER NOT NULL REFERENCES notices(id),
  user_id INTEGER REFERENCES users(id),
  visitor_name TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_notice_likes_notice ON notice_likes(notice_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_notice_likes_user ON notice_likes(notice_id, COALESCE(user_id, 0), COALESCE(visitor_name, ''));

CREATE TABLE IF NOT EXISTS upload_tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  description TEXT,
  target_role TEXT,
  target_user_ids TEXT,
  requirement TEXT,
  deadline TEXT,
  allow_file_types TEXT,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS uploads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id INTEGER NOT NULL REFERENCES upload_tasks(id),
  uploader_id INTEGER REFERENCES users(id),
  filename TEXT NOT NULL,
  stored_path TEXT NOT NULL,
  uploaded_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id),
  action TEXT NOT NULL,
  target TEXT,
  detail TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS inspection_templates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT '课堂常规',
  items TEXT NOT NULL,
  description TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS inspections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  template_id INTEGER NOT NULL REFERENCES inspection_templates(id),
  class_id INTEGER REFERENCES classes(id),
  teacher_id INTEGER REFERENCES teachers(id),
  subject TEXT,
  day_of_week INTEGER,
  period_no INTEGER,
  data TEXT NOT NULL,
  checker_id INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS inspection_photos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  inspection_id INTEGER NOT NULL REFERENCES inspections(id),
  filename TEXT NOT NULL,
  stored_path TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS inspection_score_settings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  label TEXT NOT NULL,
  weight INTEGER NOT NULL DEFAULT 1,
  position INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS qna_lessons (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  grade TEXT,
  subject TEXT,
  teacher_id INTEGER REFERENCES teachers(id),
  class_id INTEGER REFERENCES classes(id),
  day_of_week INTEGER,
  period_no INTEGER,
  content TEXT,
  date TEXT,
  period_count INTEGER NOT NULL DEFAULT 1,
  period_type TEXT NOT NULL DEFAULT '答疑',
  status TEXT NOT NULL DEFAULT 'pending',
  filled_by INTEGER REFERENCES users(id),
  reviewed_by INTEGER REFERENCES users(id),
  reviewed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS period_type_pays (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  pay REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS period_type_coefficients (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  coefficient REAL NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

-- 按次计酬类型的分年级覆盖价：某类型（如晚自习）在不同年级可用不同单价。
-- 无覆盖价时回退 period_type_pays.pay 基准价。grade 为空表示全局覆盖（当前主要用「按年级」维度）。
CREATE TABLE IF NOT EXISTS period_type_grade_pays (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  period_type TEXT NOT NULL,
  grade TEXT NOT NULL,
  pay REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_period_type_grade_pays ON period_type_grade_pays(period_type, grade);

CREATE TABLE IF NOT EXISTS application_tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT '私人定制课',
  course_type TEXT,
  time_desc TEXT,
  duration TEXT,
  content_desc TEXT,
  deadline TEXT,
  filler_role TEXT NOT NULL DEFAULT '教师',
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS applications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id INTEGER NOT NULL REFERENCES application_tasks(id),
  teacher_id INTEGER REFERENCES teachers(id),
  course_name TEXT,
  course_content TEXT,
  schedule_time TEXT,
  duration TEXT,
  remark TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  filled_by INTEGER REFERENCES users(id),
  reviewed_by INTEGER REFERENCES users(id),
  reviewed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS application_attachments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  application_id INTEGER NOT NULL REFERENCES applications(id),
  filename TEXT NOT NULL,
  stored_path TEXT NOT NULL,
  size INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_application_attachments_app ON application_attachments(application_id);

CREATE TABLE IF NOT EXISTS work_plan (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL,
  title TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT '工作',
  note TEXT,
  remind INTEGER NOT NULL DEFAULT 0,
  done INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_work_plan_date ON work_plan(date);

CREATE TABLE IF NOT EXISTS school_calendar (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL,
  grade TEXT,
  type TEXT NOT NULL DEFAULT '上课',
  make_up_for TEXT,
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS lesson_instances (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  schedule_id INTEGER REFERENCES schedules(id),
  class_id INTEGER NOT NULL REFERENCES classes(id),
  teacher_id INTEGER NOT NULL REFERENCES teachers(id),
  subject TEXT,
  date TEXT NOT NULL,
  period_no INTEGER NOT NULL,
  period_type TEXT NOT NULL DEFAULT '正课',
  term TEXT NOT NULL DEFAULT '常规',
  source TEXT NOT NULL DEFAULT 'schedule',
  source_id INTEGER,
  parent_id INTEGER,
  cancelled INTEGER NOT NULL DEFAULT 0,
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_lesson_instances_date ON lesson_instances(date);
CREATE INDEX IF NOT EXISTS idx_lesson_instances_teacher ON lesson_instances(teacher_id);
`);

// ===== 值日（独立于自主申报）：排班 + 履职日报（截图） + 两级审批后计酬 =====
// 值日老师是早自习出勤、晚自习答疑考勤的主要执行角色；管理员/组长安排值日，
// 老师履职后上传「其它系统日报截图」交日报，日报通过后才按档位金额计酬。
db.exec(`
CREATE TABLE IF NOT EXISTS duty_assignments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  teacher_id INTEGER NOT NULL REFERENCES teachers(id),
  grade TEXT,
  duty_date TEXT NOT NULL,
  pay_amount REAL NOT NULL DEFAULT 0,
  note TEXT,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_duty_assignments_teacher ON duty_assignments(teacher_id);
CREATE INDEX IF NOT EXISTS idx_duty_assignments_date ON duty_assignments(duty_date);

CREATE TABLE IF NOT EXISTS duty_reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  assignment_id INTEGER NOT NULL REFERENCES duty_assignments(id),
  teacher_id INTEGER NOT NULL REFERENCES teachers(id),
  duty_date TEXT NOT NULL,
  content TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  filled_by INTEGER REFERENCES users(id),
  grade_reviewed_by INTEGER REFERENCES users(id),
  grade_reviewed_at TEXT,
  reviewed_by INTEGER REFERENCES users(id),
  reviewed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_duty_reports_assignment ON duty_reports(assignment_id);
CREATE INDEX IF NOT EXISTS idx_duty_reports_status ON duty_reports(status);

CREATE TABLE IF NOT EXISTS duty_report_attachments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  report_id INTEGER NOT NULL REFERENCES duty_reports(id),
  filename TEXT NOT NULL,
  stored_path TEXT NOT NULL,
  size INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_duty_report_attachments_report ON duty_report_attachments(report_id);
`);

// ===== 值日笔记：值日老师当天的随手记录（时间 + 发现 + 可选照片），作为写日报的素材 =====
// 挂在某次值日排班（duty_assignments）下，仅本人可见（不与审核流耦合）。
// 照片存磁盘，duty_note_photos.stored_path 回链笔记。
db.exec(`
CREATE TABLE IF NOT EXISTS duty_notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  assignment_id INTEGER NOT NULL REFERENCES duty_assignments(id),
  teacher_id INTEGER NOT NULL REFERENCES teachers(id),
  note_time TEXT NOT NULL,             -- 发现时间（YYYY-MM-DD HH:MM，可自由填）
  content TEXT NOT NULL,               -- 值日发现
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_duty_notes_assignment ON duty_notes(assignment_id);

CREATE TABLE IF NOT EXISTS duty_note_photos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  note_id INTEGER NOT NULL REFERENCES duty_notes(id),
  filename TEXT NOT NULL,
  stored_path TEXT NOT NULL,
  size INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_duty_note_photos_note ON duty_note_photos(note_id);
`);

// ===== 课务更正（更正单）：对「原申报记录之外」的课务（某日某类的晚自习/答疑等）做差额更正，
// 差额在「生效日期」所在周期单期抵扣。自由登记，不关联原申报记录。 =====

// 迁移：correction_orders 从「关联原申报记录」（source_type/source_id）重构为「自由登记」（date/grade）。
// 旧库的表无 grade/date 列，CREATE TABLE IF NOT EXISTS 不会补列，需重建并迁移数据：
// source_type/source_id 丢弃；date 用 effective_date 兜底（旧结构无「被更正日期」）。
{
  const corrCols = db.prepare('PRAGMA table_info(correction_orders)').all();
  if (corrCols.length > 0 && !corrCols.some((c) => c.name === 'grade')) {
    db.exec(`
      ALTER TABLE correction_orders RENAME TO correction_orders_old;
      CREATE TABLE correction_orders (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        teacher_id INTEGER NOT NULL,
        period_type TEXT NOT NULL,
        subject TEXT,
        grade TEXT,
        class_id INTEGER,
        date TEXT NOT NULL,
        delta_count REAL NOT NULL DEFAULT 0,
        delta_pay REAL NOT NULL DEFAULT 0,
        reason TEXT NOT NULL,
        effective_date TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        filled_by INTEGER REFERENCES users(id),
        reviewed_by INTEGER REFERENCES users(id),
        reviewed_at TEXT,
        instance_id INTEGER,
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
      );
      INSERT INTO correction_orders (id, teacher_id, period_type, subject, grade, class_id, date, delta_count, delta_pay, reason, effective_date, status, filled_by, reviewed_by, reviewed_at, instance_id, created_at)
        SELECT id, teacher_id, COALESCE(period_type, '晚自习'), subject, NULL, class_id,
               COALESCE(effective_date, ''), delta_count, delta_pay, reason, COALESCE(effective_date, ''),
               status, filled_by, reviewed_by, reviewed_at, instance_id, created_at
        FROM correction_orders_old;
      DROP TABLE correction_orders_old;
    `);
  }
}

db.exec(`
CREATE TABLE IF NOT EXISTS correction_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  teacher_id INTEGER NOT NULL,
  period_type TEXT NOT NULL,          -- 更正的类型：晚自习/答疑/晚练/早自习/正课等
  subject TEXT,                       -- 学科（选填，用于折算类型）
  grade TEXT,                         -- 年级（选填）
  class_id INTEGER,                   -- 班级（选填，用于班额系数/年级单价）
  date TEXT NOT NULL,                 -- 被更正的课务日期（YYYY-MM-DD）
  delta_count REAL NOT NULL DEFAULT 0, -- 节数差额（正补负扣）
  delta_pay REAL NOT NULL DEFAULT 0,   -- 课酬差额（正补负扣）
  reason TEXT NOT NULL,                -- 更正原因
  effective_date TEXT NOT NULL,        -- 生效日期（负数记录落在这天，单期抵扣）
  status TEXT NOT NULL DEFAULT 'pending', -- pending(教师申请待审) | approved(已生效) | rejected | withdrawn
  filled_by INTEGER REFERENCES users(id),
  reviewed_by INTEGER REFERENCES users(id),
  reviewed_at TEXT,
  instance_id INTEGER,                 -- 生成的负数 lesson_instances id（撤销时联动删除）
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_correction_orders_teacher ON correction_orders(teacher_id);
CREATE INDEX IF NOT EXISTS idx_correction_orders_status ON correction_orders(status);
`);

// 课务更正支持「时段」：补课（节假补课）及夏/冬令营等非规时段按教师课酬标准计酬，
// 与常规正课（按系数折算不计钱）区分。默认「常规」兼容历史更正单。
ensureColumn('correction_orders', 'term', "TEXT NOT NULL DEFAULT '常规'");

// ===== 课务监控：应报模板（数量级：年级 × 课务类型 = 一个监控项目）=====
// 供监控看板比对「应报 vs 实报」抓漏报/多报。实报不落库，实时从 qna_lessons 按日期聚合。
// 每个「监控项目」一行：enabled 开关 + counts JSON（周几 -> 应报节数）。
db.exec(`
CREATE TABLE IF NOT EXISTS monitor_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  grade TEXT NOT NULL,
  period_type TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,   -- 监控开关：1 监控 / 0 停用
  counts TEXT,                          -- JSON {"1":3,"2":3,...}：周几(1-7) -> 应报节数
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT,
  UNIQUE(grade, period_type)
);
`);

// 迁移：旧 monitor_templates（grade × type × 周几 各一行）→ monitor_items（grade × type 一行 + counts JSON）。
// 旧表若无数据则直接丢弃；有数据按 (grade, period_type) 归并进 counts。
{
  const old = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='monitor_templates'").get();
  if (old) {
    const rows = db.prepare('SELECT grade, period_type, day_of_week, expected_count FROM monitor_templates').all();
    if (rows.length) {
      const items = new Map(); // key -> { grade, period_type, counts }
      for (const r of rows) {
        const k = `${r.grade}|${r.period_type}`;
        if (!items.has(k)) items.set(k, { grade: r.grade, period_type: r.period_type, counts: {} });
        items.get(k).counts[String(r.day_of_week)] = r.expected_count;
      }
      const ins = db.prepare('INSERT INTO monitor_items (grade, period_type, enabled, counts) VALUES (?,?,1,?)');
      for (const v of items.values()) ins.run(v.grade, v.period_type, JSON.stringify(v.counts));
      console.log(`已迁移 ${items.size} 个监控项目从 monitor_templates 到 monitor_items`);
    }
    db.exec('DROP TABLE monitor_templates');
  }
}


// 迁移：为旧库补充 schedules.term 列
ensureColumn('schedules', 'term', "TEXT NOT NULL DEFAULT '常规'");
// 迁移：为旧库补充 schedules.course_type 列，并按班级类型回填走班
ensureColumn('schedules', 'course_type', "TEXT NOT NULL DEFAULT '行政班'");
db.exec(`
  UPDATE schedules
  SET course_type = CASE
    WHEN subject LIKE '%层' THEN '分层'
    WHEN (SELECT type FROM classes WHERE classes.id = schedules.class_id) = '走班' THEN '走班'
    ELSE '行政班'
  END
  WHERE course_type = '行政班'
    AND (subject LIKE '%层' OR class_id IN (SELECT id FROM classes WHERE type = '走班'));
`);

// 迁移：classes 增加 parent_id / subject（分层归属、走班学科）
ensureColumn('classes', 'parent_id', 'INTEGER');
ensureColumn('classes', 'subject', 'TEXT');

// 迁移：qna_lessons 增加 date / period_count（按日答疑填报）
ensureColumn('qna_lessons', 'date', 'TEXT');
ensureColumn('qna_lessons', 'period_count', 'INTEGER NOT NULL DEFAULT 1');
// 迁移：qna_lessons 增加 period_type（按次计酬类型，默认答疑）
ensureColumn('qna_lessons', 'period_type', "TEXT NOT NULL DEFAULT '答疑'");
// 迁移：qna_lessons 两级审批——年级组长一审人与时间（pending→grade_approved 由年级组长操作）
ensureColumn('qna_lessons', 'grade_reviewed_by', 'INTEGER REFERENCES users(id)');
ensureColumn('qna_lessons', 'grade_reviewed_at', 'TEXT');
// 迁移：qna_lessons 增加 pay_amount（值日档位固定金额，其它类型为 NULL）
ensureColumn('qna_lessons', 'pay_amount', 'REAL');
// 迁移：schedules 增加 makeup_set（补课课表套号，用于多套补课课表轮换；NULL=普通课表或旧补课课表）
ensureColumn('schedules', 'makeup_set', 'INTEGER');
// 迁移：schedule_changes 增加 to_subject（调课时换成的科目；代课/停课为 NULL）
ensureColumn('schedule_changes', 'to_subject', 'TEXT');
// 迁移：school_calendar 增加 make_up_set（补课日指定用第几套补课课表）
ensureColumn('school_calendar', 'make_up_set', 'INTEGER');

// 迁移：inspections 增加 lesson_date（被检查课的日期，课表联动定位用）
ensureColumn('inspections', 'lesson_date', 'TEXT');
// 迁移：inspections 增加 score_total / score_max / score_data（检查打分：实得/满分/维度快照）
ensureColumn('inspections', 'score_total', 'INTEGER');
ensureColumn('inspections', 'score_max', 'INTEGER');
ensureColumn('inspections', 'score_data', 'TEXT');

// 迁移：lesson_instances 增加 cancelled（停课软标记）
ensureColumn('lesson_instances', 'cancelled', 'INTEGER NOT NULL DEFAULT 0');
// 迁移：lesson_instances 增加 source_id（回链来源业务记录，如 qna_lessons.id）
ensureColumn('lesson_instances', 'source_id', 'INTEGER');

// 迁移：users 增加 teacher_id（账号↔教师档案绑定，自主申报的身份前提）
ensureColumn('users', 'teacher_id', 'INTEGER REFERENCES teachers(id)');
// 迁移：users 增加 managed_grade（负责年级，仅「年级组长」角色使用，用于批量申报年级范围限定）
ensureColumn('users', 'managed_grade', 'TEXT');
// 迁移：users 增加 deleted（软删除标记，账号删除后保留历史引用，列表不再显示）
ensureColumn('users', 'deleted', 'INTEGER NOT NULL DEFAULT 0');
// 迁移：substitute_requests 增加 to_date（临时代课结束日期，左闭右开；空=长期）
ensureColumn('substitute_requests', 'to_date', 'TEXT');
// 迁移：schedule_changes 增加 inserted_schedule_ids / reverted（课务调整撤回支持）
ensureColumn('schedule_changes', 'inserted_schedule_ids', 'TEXT');
ensureColumn('schedule_changes', 'reverted', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('schedule_changes', 'prev_effective_to', 'TEXT');
// 迁移：classes 增加 is_virtual（年级虚拟班标记，答疑「年级级计酬」用）
ensureColumn('classes', 'is_virtual', 'INTEGER NOT NULL DEFAULT 0');
// 迁移：notices 增加 target_teacher_ids（定向通知：JSON 教师 id 数组字符串，空=全校广播）
ensureColumn('notices', 'target_teacher_ids', 'TEXT');
// 迁移：duty_assignments 增加 duty_type（值日类型：年级值日 / 行政值日）
// 行政值日老师才有早自习/晚自习等「检查（替人申报课务）」权限；年级值日老师没有。
ensureColumn('duty_assignments', 'duty_type', "TEXT NOT NULL DEFAULT '年级值日'");

// 迁移（2026-12-15）：值日类型重构——duty_type 取值统一为「行政 / 高一 / 高二 / 高三」。
// 「行政」= 行政值日（有早自习/晚自习检查权限）；「高一/高二/高三」= 对应年级值日（仅履职交日报）。
// 年级信息从 duty_type 反推，废弃 duty_assignments.grade 字段。
// 幂等迁移规则：grade 存在 → 该年级；旧「行政值日」→「行政」；旧「年级值日」无 grade → 回退该老师任教的第一个年级，取不到 →「行政」。
{
  db.prepare(`
    UPDATE duty_assignments
    SET duty_type = CASE
      WHEN grade IS NOT NULL AND grade != '' THEN grade
      WHEN duty_type = '行政值日' THEN '行政'
      WHEN duty_type = '年级值日' THEN COALESCE(
        (SELECT c.grade FROM schedules s JOIN classes c ON c.id = s.class_id
         WHERE s.teacher_id = duty_assignments.teacher_id AND c.grade IS NOT NULL AND c.grade != ''
         ORDER BY c.grade LIMIT 1),
        '行政'
      )
      ELSE duty_type
    END
    WHERE duty_type IN ('行政值日', '年级值日')
  `).run();
}

// 迁移：课程申报改造（自定义表单 + 分享填报 + 审核计酬）
ensureColumn('application_tasks', 'form_schema', 'TEXT');           // JSON 自定义字段定义 [{key,label,type,required,options}]
ensureColumn('application_tasks', 'pay_mode', "TEXT NOT NULL DEFAULT '按次计酬'"); // 按次计酬 | 折算
ensureColumn('application_tasks', 'pay_rate', 'REAL');             // 按次计酬=单价(元/节)，折算=系数（冗余快照，实际以字典为准）
ensureColumn('application_tasks', 'period_type', 'TEXT');          // 计酬类型名（命中 period_type_pays 或 period_type_coefficients）
ensureColumn('application_tasks', 'subject', 'TEXT');              // 学科
ensureColumn('application_tasks', 'grade', 'TEXT');                // 年级（计酬挂年级虚班 + 统计归类）
ensureColumn('application_tasks', 'share_token', 'TEXT');          // 分享 token
ensureColumn('application_tasks', 'chargeable', 'INTEGER NOT NULL DEFAULT 0'); // 是否支持收费（竞赛课勾上，填报时可选收费/不收费）
ensureColumn('applications', 'form_data', 'TEXT');                 // JSON 教师填报值
ensureColumn('applications', 'period_count', 'INTEGER NOT NULL DEFAULT 1'); // 课时数
ensureColumn('applications', 'date', 'TEXT');                      // 上课日期（计酬必需）
ensureColumn('applications', 'class_id', 'INTEGER REFERENCES classes(id)'); // 正课折算挂班（心理/音乐等非周期课）
ensureColumn('applications', 'period_no', 'INTEGER');              // 节次（心理课记录第几节，不参与量）
ensureColumn('applications', 'subject', 'TEXT');                   // 正课折算学科快照（任务未预设时由老师填报选）
ensureColumn('applications', 'is_charge', 'INTEGER NOT NULL DEFAULT 0'); // 本次填报是否收费（1=收费，需填学生名单）
ensureColumn('applications', 'charge_amount', 'REAL');             // 学生缴费金额（审核时人工输入）
ensureColumn('applications', 'teacher_pay', 'REAL');              // 老师课酬金额（审核时人工输入，与缴费分离）

// 课程申报按比例折算：unit_count = 折算次数（可小数，如一对一 45 分钟÷90 = 0.5 次）。
// 按次计酬在提交时算好存此；固定折算/正课折算恒为 1。前端「我的记录/申报列表」按次计酬显示此列。
ensureColumn('applications', 'unit_count', 'REAL NOT NULL DEFAULT 1');

// 上课记录按比例折算：unit_count = 折算次数/节数（可为小数，如一对一 100 分钟÷90 = 1.11 次）。
// 常规/折算/正课等按整数节生成时 unit_count=1；按次计酬按「时长÷一次时长」写入小数次数。
ensureColumn('lesson_instances', 'unit_count', 'REAL NOT NULL DEFAULT 1');

// 迁移：家长私人定制申请 —— 专属老师 + 任务来源
ensureColumn('application_tasks', 'assigned_teacher_id', 'INTEGER'); // 专属老师（NULL=不限/全体可填）
ensureColumn('application_tasks', 'source', "TEXT NOT NULL DEFAULT 'manual'"); // manual(教务发) | parent(家长申请)

// 家长私人定制申请（免登录公开渠道提交，教务审核通过后生成专属课程任务）
db.exec(`
CREATE TABLE IF NOT EXISTS parent_custom_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  student_name TEXT NOT NULL,
  parent_name TEXT,
  parent_phone TEXT NOT NULL,
  subject TEXT NOT NULL,
  teacher_id INTEGER NOT NULL,
  period_type TEXT NOT NULL DEFAULT '一对一',
  lesson_count INTEGER NOT NULL DEFAULT 1,
  note TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  task_id INTEGER,
  reviewed_by INTEGER REFERENCES users(id),
  reviewed_at TEXT,
  review_note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_pcr_status ON parent_custom_requests(status);
`);

// 迁移：家长申请字段变更 —— 期望上课时间 → 申请上课次数
ensureColumn('parent_custom_requests', 'lesson_count', 'INTEGER NOT NULL DEFAULT 1');

// 迁移：老师发起的私人定制（一对二/一对多）——任务状态 + 预填学生名单
ensureColumn('application_tasks', 'status', "TEXT NOT NULL DEFAULT 'active'"); // active | pending | approved | confirmed | rejected
ensureColumn('application_tasks', 'student_list', 'TEXT'); // JSON 学生姓名数组（老师发起一对二/一对多预填）
ensureColumn('application_tasks', 'lesson_count', 'INTEGER NOT NULL DEFAULT 1'); // 计划上课次数（老师发起时填，审核参考）
ensureColumn('application_tasks', 'review_note', 'TEXT'); // 驳回理由（老师发起计划被驳回时填写，老师端可见）

// 数据迁移（2026-12-30）：私人定制（一对一/一对二/一对多）默认支持收费，
// 把历史按次计酬的私人定制任务模板 chargeable 置 1。
db.exec(`
  UPDATE application_tasks SET chargeable = 1
  WHERE period_type IN ('一对一','一对二','一对多') AND pay_mode = '按次计酬'`);

// 家长确认记录（老师发起的一对二/一对多，家长点链接确认）
db.exec(`
CREATE TABLE IF NOT EXISTS teacher_custom_confirmations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id INTEGER NOT NULL REFERENCES application_tasks(id),
  student_name TEXT NOT NULL,
  parent_name TEXT,
  parent_phone TEXT NOT NULL,
  confirmed_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_tcc_task ON teacher_custom_confirmations(task_id);
`);

// 手工课酬金额：收费竞赛课等由教务主任审核时人工输入，优先于一切折算/单价计算。
ensureColumn('lesson_instances', 'manual_pay', 'REAL');

// 学科系数「不计班额」标记：音乐/美术/体育/中医等学科只按学科系数折算，不叠加班额系数。
ensureColumn('subject_coefficients', 'no_size', 'INTEGER NOT NULL DEFAULT 0');

// 迁移：school_calendar 支持「年级级停课」——加 grade 列，并把唯一约束从 date 改为 (date, grade)。
// 旧表是 date UNIQUE，需重建（该表本次会话刚建、生产无真实数据，重建安全）。
if (!db.prepare(`PRAGMA table_info(school_calendar)`).all().some((c) => c.name === 'grade')) {
  db.exec(`
    ALTER TABLE school_calendar RENAME TO school_calendar_old;
    CREATE TABLE school_calendar (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      date TEXT NOT NULL,
      grade TEXT,
      type TEXT NOT NULL DEFAULT '上课',
      make_up_for TEXT,
      note TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
    );
    CREATE UNIQUE INDEX idx_school_calendar_date_grade ON school_calendar(date, COALESCE(grade, ''));
    INSERT INTO school_calendar (id, date, grade, type, make_up_for, note, created_at)
      SELECT id, date, NULL, type, make_up_for, note, created_at FROM school_calendar_old;
    DROP TABLE school_calendar_old;
  `);
}
// 唯一索引兜底（幂等）：旧库/新库都保证 (date, grade) 唯一
db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_school_calendar_date_grade ON school_calendar(date, COALESCE(grade, ''));`);

// 迁移：角色岗位制重构（2026-11-05）——「教务处」正名为「教务主任」，现有账号自动继承。
// 幂等：已迁移过的库无「教务处」角色，不会重复执行。
db.prepare("UPDATE users SET role = '教务主任' WHERE role = '教务处'").run();

// 迁移（2026-11-06）：角色「分管领导」改名为「校长」，现有账号自动继承。
db.prepare("UPDATE users SET role = '校长' WHERE role = '分管领导'").run();

// 迁移（2026-11-09）：按次计酬课务（qna/course）生成的上课记录，节次统一记 0（无节次），
// 不再从第 1 节起递增——避免与正课第 1 节等冲突。幂等回填历史记录（仅 source IN qna/course 且 period_no>0 的置 0）。
db.prepare("UPDATE lesson_instances SET period_no = 0 WHERE source IN ('qna','course') AND period_no > 0").run();

// 迁移（2026-12-03）：历史通知正文里写死的图片绝对链接（早期用 IP 访问后台时按 window.location.origin 拼入）
// 改回相对路径 /api/notices/images/N，让图片随当前访问的域名/IP 自适应，配置域名后分享到手机也能打开。
// 幂等：改写成相对路径后不再含 http:// 前缀，不会重复匹配。
{
  const rows = db.prepare("SELECT id, content FROM notices WHERE content LIKE '%/api/notices/images/%'").all();
  const upd = db.prepare('UPDATE notices SET content = ? WHERE id = ?');
  let changed = 0;
  for (const r of rows) {
    const next = String(r.content).replace(/https?:\/\/[^\s)\]]*(\/api\/notices\/images\/\d+)/g, '$1');
    if (next !== r.content) { upd.run(next, r.id); changed++; }
  }
  if (changed > 0) console.log(`已修正 ${changed} 条通知正文里的图片链接为相对路径`);
}

// 初始化系数表：课时系数、班额系数（仅常规时段使用）
function seedIfEmpty(table, insert) {
  if (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n === 0) insert();
}
seedIfEmpty('subject_coefficients', () => {
  const st = db.prepare('INSERT INTO subject_coefficients (subject, coefficient) VALUES (?,?)');
  for (const [s, c] of [['语文', 1.2], ['数学', 1.2], ['英语', 1.2], ['物理', 1.1], ['化学', 1.1], ['生物', 1.1], ['政治', 1.0], ['历史', 1.0], ['地理', 1.0], ['体育', 0.9], ['音乐', 0.9], ['美术', 0.9], ['通用技术', 0.9], ['信息技术', 0.9]]) {
    st.run(s, c);
  }
});
seedIfEmpty('size_bands', () => {
  const st = db.prepare('INSERT INTO size_bands (min_size, coefficient) VALUES (?,?)');
  // 加数语义：折算 = 节数 ×（学科系数 + 班额系数），班额系数为小增量（可负，小班减算）
  for (const [m, c] of [[0, 0], [46, 0.1], [56, 0.2]]) st.run(m, c);
});

// 课时类型设置：早自习系数、晚自习固定课酬（默认值，可在统计中心改）
function seedPeriodSetting(key, value) {
  if (!db.prepare('SELECT 1 FROM period_settings WHERE key = ?').get(key)) {
    db.prepare('INSERT INTO period_settings (key, value) VALUES (?,?)').run(key, value);
  }
}
seedPeriodSetting('early_coefficient', 0.5);   // 早自习折算系数
seedPeriodSetting('late_pay', 40);             // 晚自习固定课酬（元/节）
seedPeriodSetting('qa_pay', 30);               // 答疑固定课酬（元/节）

// 按次计酬类型字典：把 period_settings 里的晚自习/答疑固定课酬迁移进来（幂等）
function seedPeriodTypePay(name, key, fallback) {
  if (db.prepare('SELECT 1 FROM period_type_pays WHERE name = ?').get(name)) return;
  const v = Number(db.prepare('SELECT value FROM period_settings WHERE key = ?').get(key)?.value ?? fallback);
  db.prepare('INSERT INTO period_type_pays (name, pay) VALUES (?,?)').run(name, Number.isFinite(v) ? v : fallback);
}
seedPeriodTypePay('晚自习', 'late_pay', 40);
seedPeriodTypePay('答疑', 'qa_pay', 30);

// 私人定制课（一对一/一对二/一对多）：按次计酬，单价为默认值，可在「统计中心」修改。
// 幂等：已存在则不重复插入。
function seedCustomType(name, fallback) {
  if (db.prepare('SELECT 1 FROM period_type_pays WHERE name = ?').get(name)) return;
  db.prepare('INSERT INTO period_type_pays (name, pay) VALUES (?,?)').run(name, fallback);
}
seedCustomType('一对一', 100);
seedCustomType('一对二', 150);
seedCustomType('一对多', 200);

// 折算类型字典：把 period_settings 里的早自习折算系数迁移进来（幂等）
function seedPeriodTypeCoef(name, key, fallback) {
  if (db.prepare('SELECT 1 FROM period_type_coefficients WHERE name = ?').get(name)) return;
  const v = Number(db.prepare('SELECT value FROM period_settings WHERE key = ?').get(key)?.value ?? fallback);
  db.prepare('INSERT INTO period_type_coefficients (name, coefficient) VALUES (?,?)').run(name, Number.isFinite(v) ? v : fallback);
}
seedPeriodTypeCoef('早自习', 'early_coefficient', 0.5);

// 年级虚拟班：为每个年级建一个「走班」虚班（is_virtual=1），成员挂该年级所有行政班。
// 用途：答疑「针对年级、不针对班」，而 lesson_instances.class_id 是 NOT NULL，答疑计酬挂到年级虚班，
//       使统计/导出的 JOIN classes 不丢记录。按次计酬类型在 computePay 短路「单价×节数」，不吃班额系数，
//       故虚班班额不影响答疑课酬。幂等：按 name 是否已存在判断。
function seedGradeVirtualClasses() {
  const grades = db.prepare("SELECT DISTINCT grade FROM classes WHERE grade IS NOT NULL AND grade != '' ORDER BY grade").all();
  const existsName = db.prepare('SELECT id FROM classes WHERE name = ?');
  const insertCls = db.prepare('INSERT INTO classes (name, type, student_count, grade, parent_id, subject, is_virtual) VALUES (?,?,?,?,?,?,1)');
  const insertMem = db.prepare('INSERT INTO class_members (class_id, member_class_id) VALUES (?,?)');
  for (const { grade } of grades) {
    const name = `${grade}年级`;
    const existing = existsName.get(name);
    let vid;
    if (existing) {
      vid = existing.id;
      db.prepare('UPDATE classes SET is_virtual = 1 WHERE id = ?').run(vid);
    } else {
      const info = insertCls.run(name, '走班', 0, grade, null, null);
      vid = Number(info.lastInsertRowid);
    }
    // 同步成员：该年级全部行政班
    const adminClasses = db.prepare("SELECT id FROM classes WHERE type = '行政班' AND grade = ? ORDER BY id").all(grade);
    db.prepare('DELETE FROM class_members WHERE class_id = ?').run(vid);
    for (const ac of adminClasses) insertMem.run(vid, ac.id);
  }
}
seedGradeVirtualClasses();

// 通用虚班：面向「学生个人」的课务（一对一/竞赛等），不依赖年级班级。
// lesson_instances.class_id 是 NOT NULL，个人课务挂此通用虚班占位；computePay 对按次计酬/固定折算
// 不读班级（仅分年级覆盖价读 gradeOf，通用虚班 grade 为空 → 回退基准价），故不影响计酬。
function seedUniversalVirtualClass() {
  const name = '个人课务';
  const existing = db.prepare('SELECT id FROM classes WHERE name = ?').get(name);
  if (!existing) {
    db.prepare("INSERT INTO classes (name, type, student_count, grade, parent_id, subject, is_virtual) VALUES (?, '走班', 0, NULL, NULL, NULL, 1)")
      .run(name);
  } else {
    db.prepare('UPDATE classes SET is_virtual = 1 WHERE id = ?').run(existing.id);
  }
}
seedUniversalVirtualClass();

// ===== 常规检查重构（2026-10-06）：两级归类 + 按类型维度 + 周期标记 + 备课组/教研组建模 =====
db.exec(`
CREATE TABLE IF NOT EXISTS inspection_categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  position INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS teacher_groups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT '备课组',
  subject TEXT,
  grade TEXT,
  leader_id INTEGER REFERENCES teachers(id),
  is_auto INTEGER NOT NULL DEFAULT 1,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS teacher_group_members (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id INTEGER NOT NULL REFERENCES teacher_groups(id),
  teacher_id INTEGER NOT NULL REFERENCES teachers(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
`);

// 课酬财务快照：财务审核通过后固化区间数据，之后重新生成上课记录/改课表/改单价均不影响已归档月份。
// snapshot JSON 存 { from_date, to_date, term, teachers, totals, typeColumns, termColumns, checked_at, checked_by }
db.exec(`
CREATE TABLE IF NOT EXISTS payroll_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  from_date TEXT NOT NULL,
  to_date TEXT NOT NULL,
  term TEXT,
  label TEXT,
  snapshot TEXT NOT NULL,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_payroll_snapshots_range ON payroll_snapshots(from_date, to_date);
`);

// ===== 教学业绩考核（2026-10-07）：考试类型字典 + 考试 + 备课组各率 + 成绩文件 + 教师档案 =====
db.exec(`
CREATE TABLE IF NOT EXISTS exam_types (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  weight REAL NOT NULL DEFAULT 0,
  position INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS exams (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  semester TEXT NOT NULL,
  exam_type TEXT NOT NULL,
  grade TEXT,
  exam_date TEXT,
  note TEXT,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS exam_scores (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  exam_id INTEGER NOT NULL REFERENCES exams(id),
  group_key TEXT NOT NULL,
  group_name TEXT NOT NULL,
  rate_a REAL NOT NULL DEFAULT 0,
  rate_b REAL NOT NULL DEFAULT 0,
  rate_c REAL NOT NULL DEFAULT 0,
  rate_d REAL NOT NULL DEFAULT 0,
  rate_e REAL NOT NULL DEFAULT 0,
  total_count INTEGER,
  avg_score REAL,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  UNIQUE(exam_id, group_key)
);
CREATE INDEX IF NOT EXISTS idx_exam_scores_exam ON exam_scores(exam_id);

CREATE TABLE IF NOT EXISTS exam_files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  exam_id INTEGER NOT NULL REFERENCES exams(id),
  group_key TEXT NOT NULL,
  filename TEXT NOT NULL,
  stored_path TEXT NOT NULL,
  uploaded_by INTEGER REFERENCES users(id),
  uploaded_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_exam_files_exam ON exam_files(exam_id);

CREATE TABLE IF NOT EXISTS teacher_assessment_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  teacher_id INTEGER NOT NULL REFERENCES teachers(id),
  group_key TEXT NOT NULL,
  semester TEXT NOT NULL,
  score REAL NOT NULL DEFAULT 0,
  detail TEXT,
  locked_by INTEGER REFERENCES users(id),
  locked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  UNIQUE(teacher_id, semester, group_key)
);
CREATE INDEX IF NOT EXISTS idx_tar_semester ON teacher_assessment_records(semester);
`);

// 预置考试类型（幂等按 name；weight 为学期考核归一化权重，0=仅留档不参与考核）
function seedExamType(name, weight, position) {
  if (!db.prepare('SELECT 1 FROM exam_types WHERE name = ?').get(name)) {
    db.prepare('INSERT INTO exam_types (name, weight, position) VALUES (?,?,?)').run(name, weight, position);
  }
}
seedExamType('期末', 1.0, 0);
seedExamType('期中', 0, 1);
seedExamType('月考', 0, 2);
seedExamType('学考', 0.5, 3);

// 迁移：exams 增加 grade（考试限定年级；空=全校）
ensureColumn('exams', 'grade', 'TEXT');

// 检查模板升格为「检查类型」：增列大类 category_id、周期属性 cycle
ensureColumn('inspection_templates', 'category_id', 'INTEGER');
ensureColumn('inspection_templates', 'cycle', "TEXT NOT NULL DEFAULT 'daily'");
// 检查类型是否启用「课表联动」（选日期/班级/节次自动带出课程信息）；材料类检查（备课本/听课本）无需联动，默认 1=需要
ensureColumn('inspection_templates', 'schedule_link', 'INTEGER NOT NULL DEFAULT 1');
// 打分维度按类型：增列 type_id
ensureColumn('inspection_score_settings', 'type_id', 'INTEGER');
// 检查记录增列周期标记 cycle_label（如「第 5 周」）
ensureColumn('inspections', 'cycle_label', 'TEXT');

// 预置检查大类（幂等按 name）
function seedInspectionCategory(name, position) {
  if (!db.prepare('SELECT 1 FROM inspection_categories WHERE name = ?').get(name)) {
    db.prepare('INSERT INTO inspection_categories (name, position) VALUES (?,?)').run(name, position);
  }
}
seedInspectionCategory('课堂常规', 0);
seedInspectionCategory('教学常规', 1);

// 归一化旧模板 name（去尾随空格），便于按 name 幂等复用
db.prepare('UPDATE inspection_templates SET name = TRIM(name)').run();

// 迁移旧模板 category 文本 -> category_id（课堂常规/先听后上 -> 课堂常规；教学常规 -> 教学常规）
{
  const cats = {};
  for (const c of db.prepare('SELECT id, name FROM inspection_categories').all()) cats[c.name] = c.id;
  const map = { 课堂常规: cats['课堂常规'], 先听后上: cats['课堂常规'], 教学常规: cats['教学常规'] };
  for (const r of db.prepare('SELECT id, category, category_id FROM inspection_templates').all()) {
    if (r.category_id == null) {
      db.prepare('UPDATE inspection_templates SET category_id = ? WHERE id = ?').run(map[r.category] ?? cats['课堂常规'], r.id);
    }
  }
}

// 迁移旧全局维度 -> 挂到「课堂常规检查」类型（旧维度语义=课堂纪律/教学准备，属课堂常规巡查）
{
  const globals = db.prepare('SELECT id FROM inspection_score_settings WHERE type_id IS NULL').all();
  if (globals.length) {
    const type = db.prepare("SELECT id FROM inspection_templates WHERE name = '课堂常规检查'").get()
      || db.prepare("SELECT id FROM inspection_templates WHERE category_id = (SELECT id FROM inspection_categories WHERE name='课堂常规') ORDER BY id LIMIT 1").get();
    if (type) db.prepare('UPDATE inspection_score_settings SET type_id = ? WHERE type_id IS NULL').run(type.id);
  }
}

// 预置检查类型 + 各自打分维度（幂等按 name；existing 只补缺失维度）
function seedInspectionType(name, categoryName, cycle, items, dims, scheduleLink = 1) {
  const cat = db.prepare('SELECT id FROM inspection_categories WHERE name = ?').get(categoryName);
  if (!cat) return;
  let type = db.prepare('SELECT id, cycle, schedule_link FROM inspection_templates WHERE name = ?').get(name);
  let typeId;
  if (type) {
    typeId = type.id;
    if (type.cycle !== cycle) db.prepare('UPDATE inspection_templates SET cycle = ? WHERE id = ?').run(cycle, typeId);
    // 材料类检查（scheduleLink=0）强制无需课表联动；联动类默认 1，可自由关闭，不强制覆盖
    if (!scheduleLink && type.schedule_link !== 0) db.prepare('UPDATE inspection_templates SET schedule_link = 0 WHERE id = ?').run(typeId);
  } else {
    const info = db.prepare('INSERT INTO inspection_templates (name, category, category_id, cycle, items, schedule_link) VALUES (?,?,?,?,?,?)')
      .run(name, categoryName, cat.id, cycle, JSON.stringify(items), scheduleLink ? 1 : 0);
    typeId = Number(info.lastInsertRowid);
  }
  const hasDim = db.prepare('SELECT 1 FROM inspection_score_settings WHERE type_id = ? LIMIT 1').get(typeId);
  if (!hasDim) {
    const ins = db.prepare('INSERT INTO inspection_score_settings (name, label, weight, position, type_id) VALUES (?,?,?,?,?)');
    dims.forEach((d, i) => ins.run(d.name, d.label, d.weight, i, typeId));
  }
}
seedInspectionType('课堂常规检查', '课堂常规', 'daily', [{ key: 'discipline', label: '课堂纪律', type: 'select', options: ['好', '良', '一般', '差'] }], [
  { name: 'discipline', label: '课堂纪律', weight: 1 },
  { name: 'teaching', label: '教学准备', weight: 2 },
]);
seedInspectionType('先听后上', '课堂常规', 'daily', [{ key: 'objective', label: '教学目标', type: 'text' }], [
  { name: 'objective', label: '教学目标', weight: 1 },
  { name: 'process', label: '教学过程', weight: 2 },
  { name: 'effect', label: '教学效果', weight: 2 },
  { name: 'quality', label: '教师素养', weight: 1 },
]);
seedInspectionType('备课本检查', '教学常规', 'periodic', [{ key: 'notes', label: '检查说明', type: 'textarea' }], [
  { name: 'writing', label: '书写规范', weight: 1 },
  { name: 'complete', label: '内容完整', weight: 1 },
  { name: 'reflect', label: '教学反思', weight: 1 },
  { name: 'schedule', label: '进度匹配', weight: 1 },
], 0);
seedInspectionType('听课本检查', '教学常规', 'periodic', [{ key: 'notes', label: '检查说明', type: 'textarea' }], [
  { name: 'record', label: '记录完整', weight: 1 },
  { name: 'comment', label: '评析质量', weight: 1 },
  { name: 'advice', label: '建议价值', weight: 1 },
], 0);

export function logAudit(userId, action, target, detail) {
  db.prepare(
    'INSERT INTO audit_logs (user_id, action, target, detail) VALUES (?,?,?,?)'
  ).run(userId ?? null, action, target ?? null, detail ?? null);
}

// 导入草稿暂存表（预览确认两阶段）：token 关联一批「已解析+已校验」的归一化行。
// confirm 阶段直接读快照写库，不重解析、不重校验。TTL 由 import-stage.js 控制清理。
db.exec(`
CREATE TABLE IF NOT EXISTS import_drafts (
  token TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  user_id INTEGER,
  payload TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_import_drafts_expires ON import_drafts(expires_at);
`);

// 迁移（2026-12）：清理存量「答疑 + 晚自习」同日同年级冲突。
// 规则：同一老师同一天同年级同时申报答疑和晚自习属重复计酬；保留答疑，删除晚自习（只留一条）。
// 删除晚自习（qna_lessons）及其已生成的上课记录（lesson_instances），避免同一晚课务重复计酬。
// 幂等：只处理「活跃」（非 rejected/withdrawn）且确有答疑同存冲突的晚自习记录。
{
  // 逐条找冲突晚自习：同 teacher_id + date + grade，存在活跃答疑记录
  const conflicts = db.prepare(`
    SELECT e.id AS evening_id
    FROM qna_lessons e
    JOIN qna_lessons q
      ON q.teacher_id = e.teacher_id AND q.date = e.date AND q.grade = e.grade
     AND q.period_type = '答疑' AND q.id != e.id
     AND q.status IN ('pending','grade_approved','approved')
    WHERE e.period_type = '晚自习' AND e.date IS NOT NULL
      AND e.status IN ('pending','grade_approved','approved')
    ORDER BY e.id`).all();

  const delQna = db.prepare('DELETE FROM qna_lessons WHERE id = ?');
  const delInst = db.prepare("DELETE FROM lesson_instances WHERE source = 'qna' AND source_id = ?");
  let changed = 0;
  for (const c of conflicts) {
    delInst.run(c.evening_id);
    delQna.run(c.evening_id);
    changed++;
  }
  if (changed > 0) console.log(`已清理 ${changed} 条「答疑+晚自习」重复计酬冲突（删除晚自习，保留答疑）`);
}

export { UPLOAD_DIR, DB_PATH, DATA_DIR };
