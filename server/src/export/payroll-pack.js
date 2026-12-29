// 财务审核包导出器：以官方模板《课酬课时统计_模板包.xlsx》为底稿，
// 读入 → 填值 → 动态调整引用范围 → 写回。
// 输出 16 张表（过程表 00~11 + 审核层 12~15），保留模板的颜色/公式/合并单元格/列宽。
//
// 审核层（12 财务汇总表 / 13 课酬明细 / 14 勾稽校验 / 15 口径参数）是财务真正读取的交付物，
// 与 /financial-check 口径一致：明细逐条课酬之和 == 汇总表课酬合计。
// 过程表（01~09）按系统 lesson_instances 尽力回填，10/11 由模板 SUMIF 公式自动取数。

import ExcelJS from 'exceljs';
import { fileURLToPath } from 'url';
import path from 'path';
import { db } from '../db.js';
import { computePay } from '../context.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TEMPLATE_PATH = path.join(__dirname, '..', '..', 'templates', '课酬课时统计_模板包.xlsx');

const round1 = (v) => Math.round((Number(v) || 0) * 10) / 10;
const round2 = (v) => Math.round((Number(v) || 0) * 100) / 100;

// ===== 设计令牌（统一视觉，与网页端「墨绿 + 琥珀金」同源）=====
// 一套颜色/字体/数字格式贯穿全部 sheet，取代原先「深蓝表头 + 浅蓝合计 + 模板自带色」的多套混用。
const TOKENS = {
  // 墨绿主色阶：表头底 / 深主色 / 最深强调
  primary: 'FF167D6F', primaryDark: 'FF0F5F54', primaryDeep: 'FF0A3F38',
  // 浅墨绿底：合计行 / 斑马纹
  primarySoft: 'FFEEF4F2', zebra: 'FFF7FAF9',
  // 琥珀金：只给「钱」和「待办」相关（金额合计、封面关键数字）
  gold: 'FFC9A24B', goldSoft: 'FFF6EFDD', goldInk: 'FF9A7C35',
  onAccent: 'FFFFFFFF',
  border: 'FFB0B0B0',
  // 字体统一微软雅黑（与官方模板/财务习惯一致）
  font: '微软雅黑',
};

// 向后兼容：现有过程表 fillSheet 代码仍引用 STYLE，这里统一指向墨绿令牌。
// 表头：墨绿底白字加粗；合计行：浅墨绿底加粗；日期列：宽到能放下 yyyy-mm-dd，避免 ######。
const STYLE = {
  headerFill: { type: 'pattern', pattern: 'solid', fgColor: { argb: TOKENS.primary } },
  headerFont: { name: TOKENS.font, bold: true, color: { argb: TOKENS.onAccent }, size: 10 },
  totalFill: { type: 'pattern', pattern: 'solid', fgColor: { argb: TOKENS.primarySoft } },
  totalFont: { name: TOKENS.font, bold: true, color: { argb: TOKENS.primaryDark }, size: 10 },
  DATE_FMT: 'yyyy-mm-dd',
  // yyyy-mm-dd 需要约 11 个字符宽度；日期列统一设 11，若合并跨 N 列则设 11*N
  DATE_WIDTH: 11,
};
// 给单元格套表头样式
function styleHeader(cell) {
  cell.fill = STYLE.headerFill;
  cell.font = STYLE.headerFont;
  cell.alignment = { vertical: 'middle', horizontal: 'center' };
}
// 给合计行单元格套样式
function styleTotal(cell) {
  cell.fill = STYLE.totalFill;
  cell.font = STYLE.totalFont;
  cell.alignment = { vertical: 'middle', horizontal: 'center' };
}

// ===== 通用表渲染器（数据驱动，无硬编码容量）=====
// 一套列定义 + 数据 → 自动表头/数据行/斑马纹/合计行/冻结/筛选/列宽。
// 列定义：{ title, width?, align?, numFmt?, kind? }；kind: 'seq'序号 'text'文字 'num'数字 'money'金额 'date'日期。
const NUM_FMT = { num: '0.00', money: '#,##0.00', int: '0' };
function colAlign(kind) {
  if (kind === 'num' || kind === 'money') return { vertical: 'middle', horizontal: 'right' };
  if (kind === 'seq' || kind === 'date') return { vertical: 'middle', horizontal: 'center' };
  return { vertical: 'middle', horizontal: 'left' };
}
function colNumFmt(kind) { return kind === 'money' ? NUM_FMT.money : kind === 'num' ? NUM_FMT.num : kind === 'date' ? STYLE.DATE_FMT : undefined; }

// 写表头行（墨绿底白字），返回下一行号
function renderHeader(ws, row, columns) {
  columns.forEach((c, i) => {
    const cell = ws.getCell(row, i + 1);
    cell.value = c.title;
    styleHeader(cell);
    if (c.width) ws.getColumn(i + 1).width = c.width;
  });
  return row + 1;
}
// 写数据行（斑马纹 + 对齐 + 数字格式），values 与 columns 对齐
function renderRow(ws, row, columns, values, { zebra } = {}) {
  columns.forEach((c, i) => {
    const cell = ws.getCell(row, i + 1);
    cell.value = values[i];
    cell.alignment = colAlign(c.kind);
    if (c.kind === 'num' || c.kind === 'money' || c.kind === 'date') cell.numFmt = colNumFmt(c.kind);
    if (zebra) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: TOKENS.zebra } };
    cell.border = { top: { style: 'thin', color: { argb: TOKENS.border } }, left: { style: 'thin', color: { argb: TOKENS.border } }, bottom: { style: 'thin', color: { argb: TOKENS.border } }, right: { style: 'thin', color: { argb: TOKENS.border } } };
  });
  return row + 1;
}
// 写合计行（浅墨绿底加粗；sum 列写 SUM 公式，其余写给定值或留空），返回下一行号
function renderTotal(ws, row, columns, { label = '合计', sumCols = [], fixed = {} } = {}) {
  columns.forEach((c, i) => {
    const cell = ws.getCell(row, i + 1);
    if (c.kind === 'seq') cell.value = label;
    else if (sumCols.includes(i)) cell.value = { formula: `SUM(${colName(i + 1)}${row - 1}:${colName(i + 1)}${row - 1})` };
    else cell.value = fixed[i] ?? '';
    styleTotal(cell);
    if (c.kind === 'num' || c.kind === 'money') cell.numFmt = colNumFmt(c.kind);
  });
  return row + 1;
}
// 冻结首行 + 开启自动筛选（列表表通用）
function freezeAndFilter(ws, columns) {
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: columns.length } };
}

function fmtDate(d) { return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }
function dowOf(dateStr) { const d = new Date(`${dateStr}T00:00:00`); return d.getDay() === 0 ? 7 : d.getDay(); }
// 本地日期时间 YYYY-MM-DD HH:MM（财务审核说明「生成日期」用）
function localDateTimeNow() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
function dateRange(from, to) {
  const out = [];
  const c = new Date(`${from}T00:00:00`);
  const e = new Date(`${to}T00:00:00`);
  while (c <= e) { out.push(fmtDate(c)); c.setDate(c.getDate() + 1); }
  return out;
}
function colIndex(letters) { let n = 0; for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64); return n; }
function colName(n) { let s = ''; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; }
// Excel 日期序列号（1900 日期系统），供写入真日期单元格
function excelDateNum(dateStr) {
  const d = new Date(`${dateStr}T00:00:00`);
  return Math.round((d.getTime() / 86400000) + 25569);
}
// 构造「该日期的 UTC 零点」Date，exceljs 序列化时 getTime() 才等于当日 00:00（避免本地时区偏移一天）
function utcDate(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}
// 构造「该日期的某时刻」UTC Date（dateStr=yyyy-mm-dd，timeStr=HH:MM，缺失视为 00:00），
// 用 UTC 拼装避免 exceljs 序列化时受本地时区偏移影响。
function utcDateTime(dateStr, timeStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  let h = 0, min = 0;
  const t = /^(\d{1,2}):(\d{2})$/.exec(String(timeStr ?? '').trim());
  if (t) { h = Number(t[1]); min = Number(t[2]); }
  return new Date(Date.UTC(y, m - 1, d, h, min));
}
// HH:MM → 分钟数（当天内，结束须晚于开始；任一无效或结束不晚于开始返回 null）
function minutesBetween(startTime, endTime) {
  const toMin = (t) => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(t ?? '').trim()); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
  const s = toMin(startTime), e = toMin(endTime);
  if (s == null || e == null || e <= s) return null;
  return e - s;
}

// 12 财务汇总表列：由系统字典 + 本期数据动态生成，不再写死 45 列。
// 列顺序：序号, 姓名, 正课(节数/折算), 折算类型(节数/折算课时), 按次计酬类型(节数/金额), 非规时段(节数/金额), 折算合计, 课酬合计, 备注。
// 返回 { cols, colCount }：cols 为 [{ name, kind, field }]，kind: core/coef/type/term。
function buildSheet12Cols(ctx, rows) {
  const cols = [];
  // 固定：序号(A) 姓名(B)
  cols.push({ name: '序号', kind: 'seq' });
  cols.push({ name: '姓名', kind: 'name' });
  // 正课
  cols.push({ name: '正课', kind: 'core', field: 'count' });
  cols.push({ name: '正课', kind: 'core', field: 'weighted' });
  // 折算类型（不计钱）
  for (const name of ctx.periodTypeCoefs.keys()) {
    cols.push({ name, kind: 'coef', field: 'count' });
    cols.push({ name, kind: 'coef', field: 'weighted' });
  }
  // 按次计酬类型（计钱）
  for (const name of ctx.periodTypePays.keys()) {
    cols.push({ name, kind: 'type', field: 'count' });
    cols.push({ name, kind: 'type', field: 'pay' });
  }
  // 非规时段（计钱）：从本期记录收集，排除「常规」
  const terms = [...new Set(rows.filter((r) => !r.cancelled && r.term !== '常规').map((r) => r.term))].sort();
  for (const name of terms) {
    cols.push({ name, kind: 'term', field: 'count' });
    cols.push({ name, kind: 'term', field: 'pay' });
  }
  // 合计
  cols.push({ name: '折算课时合计', kind: 'weighted_total' });
  cols.push({ name: '课酬合计(元)', kind: 'pay_total' });
  cols.push({ name: '备注', kind: 'note' });
  return { cols, colCount: cols.length };
}

// 表头文字：按列 kind/field 生成中文标题（与模板格式一致）
function sheet12Header(col) {
  if (col.kind === 'seq') return '序号';
  if (col.kind === 'name') return '教师姓名';
  if (col.kind === 'weighted_total') return '折算课时合计';
  if (col.kind === 'pay_total') return '课酬合计(元)';
  if (col.kind === 'note') return '备注';
  if (col.kind === 'core') return col.field === 'count' ? '正课节数' : '正课折算课时(不计钱)';
  if (col.kind === 'coef') return col.field === 'count' ? `${col.name}节数` : `${col.name}折算课时(不计钱)`;
  if (col.kind === 'type') return col.field === 'count' ? `${col.name}节数` : `${col.name}金额(元)`;
  if (col.kind === 'term') return col.field === 'count' ? `${col.name}节数` : `${col.name}金额(元)`;
  return col.name;
}

function sheet12Value(e, col) {
  if (col.kind === 'seq') return null; // 序号在 fillSheet12 里按行号填
  if (col.kind === 'name') return e.teacher_name;
  if (col.kind === 'weighted_total') return round2(e.weighted_total);
  if (col.kind === 'pay_total') return round2(e.pay_total);
  if (col.kind === 'note') return '';
  if (col.kind === 'core') return col.field === 'count' ? e.core_count : round2(e.core_weighted);
  if (col.kind === 'coef') return col.field === 'count' ? (e.coefCounts[col.name] || 0) : round2(e.coefWeighted[col.name]);
  if (col.kind === 'type') return col.field === 'count' ? (e.typeCounts[col.name] || 0) : round2(e.typePays[col.name]);
  if (col.kind === 'term') return col.field === 'count' ? (e.termCounts[col.name] || 0) : round2(e.termPays[col.name]);
  return 0;
}

// 把 buildSheet12Cols 的列定义转成通用渲染器列（kind 映射到 num/text/seq/money）
function sheet12RenderCols(cols) {
  return cols.map((col) => {
    const title = sheet12Header(col);
    if (col.kind === 'seq') return { title, kind: 'seq', width: 6 };
    if (col.kind === 'name') return { title, kind: 'text', width: 12 };
    if (col.kind === 'note') return { title, kind: 'text', width: 16 };
    if (col.kind === 'pay_total') return { title, kind: 'money', width: 13 };
    // 计钱列（type/term 的 pay 字段）= money；其余节数/折算课时 = num
    const isMoney = (col.kind === 'type' || col.kind === 'term') && col.field === 'pay';
    return { title, kind: isMoney ? 'money' : 'num', width: isMoney ? 13 : 11 };
  });
}

// 从 rows 反推教师详情（年级 / 任教班级 / 任教学科）
function buildTeacherInfo(rows) {
  const info = new Map();
  for (const r of rows) {
    if (r.cancelled) continue;
    if (!info.has(r.teacher_id)) {
      info.set(r.teacher_id, { grades: new Set(), classes: [], classSet: new Set(), subjects: new Set() });
    }
    const t = info.get(r.teacher_id);
    if (r.class_grade) t.grades.add(r.class_grade);
    // 任教班级：排除虚班（年级虚班/个人课务通用虚班等），只保留真实班级
    if (r.class_name && !r.class_is_virtual && !t.classSet.has(r.class_name)) {
      t.classSet.add(r.class_name); t.classes.push(r.class_name);
    }
    if (r.subject) t.subjects.add(r.subject);
  }
  for (const t of info.values()) {
    t.grades = [...t.grades].sort(); t.subjects = [...t.subjects].sort();
  }
  return info;
}

// 判断某明细表是否被财务报表设置关闭（cfg.sheets[name] === false）
function sheetDisabled(cfg, name) {
  return !!cfg && cfg.sheets && cfg.sheets[name] === false;
}

// ===== 封面目录：每张表一句话定位，供财务按顺序读 =====
// 读表顺序 = 财务审核说明 → 审核层（勾稽→汇总→明细→更正→口径）→ 过程表（附录抽核）。
const SHEET_DESC = {
  '财务审核说明': '本区间停课 / 放假 / 补课 / 调课事件清单，及其对计酬的影响',
  '14_勾稽校验': '明细课酬合计 与 汇总课酬合计 是否一致（第一眼对不对）',
  '12_财务汇总表': '每位教师一行，金额按「钱的来源」分列',
  '13_课酬明细': '每节课一行，可追溯来源 / 原教师 / 停课态',
  '16_课务更正': '本区间生效的更正单（补记 / 扣减）明细',
  '15_口径参数': '本包使用的单价、系数、折算标准快照',
  '00_填写说明': '填写说明',
  '01_基础名单与系数': '教师名单、任教班级与折算系数',
  '02_普通课时统计': '常规正课按班级的节数与折算课时',
  '03_早午晚': '早读 / 午练 / 晚读 / 晚晚读 逐日打点',
  '04_坐班答疑': '答疑 / 晚自习 逐日金额',
  '05_值日': '值日逐日补贴',
  '06_周末补课': '节假补课按日期分组',
  '07_监考课时': '监考折算课时明细',
  '08_私人定制': '一对一 / 一对二 明细与按教师汇总',
  '09_竞赛培优': '竞赛 / 培优 明细与按教练汇总',
  '10_课时汇总': '各教师分周折算课时 + 备课量 + 课时合计',
  '11_金额汇总': '各教师各类课酬金额合计',
};

// 封面：抬头 + 区间 + 三个关键数字 + 带超链接的目录
function fillCover(wb, { fromDate, toDate, term, userName, header, payTotal, teacherCount, balanced, sheetItems }) {
  const ws = wb.addWorksheet('目录');
  const linkFont = { name: TOKENS.font, size: 10, underline: true, color: { argb: TOKENS.primaryDark } };
  const labelFont = { name: TOKENS.font, size: 10, bold: true, color: { argb: TOKENS.primaryDeep } };
  const center = { vertical: 'middle', horizontal: 'center' };
  const set = (r, c, v, opts = {}) => {
    const cell = ws.getCell(r, c);
    cell.value = v;
    if (opts.font) cell.font = opts.font;
    if (opts.align) cell.alignment = { vertical: 'middle', ...opts.align };
    if (opts.fill) cell.fill = opts.fill;
  };

  // 标题
  ws.mergeCells(1, 1, 1, 3);
  set(1, 1, '课酬财务审核包', { font: { name: TOKENS.font, bold: true, size: 18, color: { argb: TOKENS.primaryDeep } }, align: center });
  ws.getRow(1).height = 30;

  // 抬头（学校/部门）
  ws.mergeCells(2, 1, 2, 3);
  set(2, 1, header || '课程中心', { font: { name: TOKENS.font, bold: true, size: 12, color: { argb: TOKENS.primaryDeep } }, align: center });

  // 基本信息
  let r = 4;
  const meta = [
    ['统计区间', `${fromDate} ~ ${toDate}`],
    ['学段', term || '常规'],
    ['填报人', userName || ''],
    ['生成日期', localDateTimeNow()],
  ];
  for (const [k, v] of meta) {
    set(r, 1, k, { font: labelFont });
    set(r, 2, v);
    ws.mergeCells(r, 2, r, 3);
    r++;
  }

  // 三个关键数字：课酬总额 / 计酬教师 / 勾稽结论
  r += 1;
  const big = { name: TOKENS.font, bold: true, size: 16 };
  set(r, 1, '课酬总额（元）', { font: labelFont });
  set(r, 2, payTotal, { font: { ...big, color: { argb: TOKENS.goldInk } } });
  ws.getCell(r, 2).numFmt = '#,##0.00';
  set(r, 3, '计酬教师', { font: labelFont, align: center });
  ws.mergeCells(r + 1, 3, r + 1, 3);
  set(r + 1, 3, teacherCount, { font: big, align: center });
  // 勾稽结论色块
  const ok = balanced;
  ws.mergeCells(r + 1, 1, r + 1, 2);
  const verdict = ok ? '✓ 金额勾稽一致' : '✗ 金额勾稽不一致';
  set(r + 1, 1, verdict, {
    font: { name: TOKENS.font, bold: true, size: 12, color: { argb: ok ? 'FF2E8B57' : 'FFC0392B' } },
    fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: ok ? 'FFE7F4EC' : 'FFFBE0E8' } },
    align: center,
  });
  r += 2;

  // 目录表头
  const heads = ['#', '表', '说明'];
  heads.forEach((h, i) => set(r, i + 1, h, { font: { name: TOKENS.font, bold: true, color: { argb: TOKENS.onAccent }, size: 10 }, fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: TOKENS.primary } }, align: center }));
  r++;
  sheetItems.forEach((it, i) => {
    set(r, 1, i + 1, { align: center });
    // 内部跳转用 HYPERLINK 公式（#'sheet'!A1 是 Excel 原生内部链接语法）。
    // 不用 { text, hyperlink } 单元格对象——exceljs 会把内部链接误写成 TargetMode=External 的关系，导致点击失效。
    set(r, 2, { formula: `HYPERLINK("#'${it.name}'!A1","${it.name}")` }, { font: linkFont });
    set(r, 3, it.desc);
    r++;
  });

  ws.columns = [{ width: 5 }, { width: 26 }, { width: 56 }];
  return ws;
}

// 主入口：返回 xlsx Buffer
export async function buildPayrollPack({ rows, allRows, ctx, fin, fromDate, toDate, term, userName, cfg, dedupeCount }) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(TEMPLATE_PATH);

  const teacherInfo = buildTeacherInfo(rows);
  const teachers = fin.teachers; // 已按姓名排序、仅计酬教师

  // 15 口径参数表先填，产出「项目名 → 行号」映射，供 03/04/09/10 表公式运行时定位（去硬编码）
  const rowMap = fillSheet15(wb, { ctx });

  // 被关闭的过程明细表：先算出 sheet 名集合，跳过填充；审核层（10/11）对其跨表引用置 0。
  const off = new Set();
  for (const name of ['03_早午晚', '04_坐班答疑', '05_值日', '06_周末补课', '07_监考课时', '08_私人定制', '09_竞赛培优', '16_课务更正']) {
    if (sheetDisabled(cfg, name)) off.add(name);
  }

  fillFinanceNote(wb, { fromDate, toDate, term, userName, header: cfg?.header });
  fillSheet00(wb, { fromDate, toDate, term, userName, cfg });
  fillSheet01(wb, { teachers, teacherInfo, rows, ctx });
  fillSheet02(wb, { rows, teachers, teacherInfo, ctx, fromDate, toDate });
  const s03 = off.has('03_早午晚') ? null : fillSheet03(wb, { rows, teachers, teacherInfo, ctx, fromDate, toDate });
  const s04 = off.has('04_坐班答疑') ? null : fillSheet04(wb, { rows, teachers, teacherInfo, ctx, fromDate, toDate, rowMap });
  const s06 = off.has('06_周末补课') ? null : fillSheet06(wb, { rows, teachers, teacherInfo });
  const s05 = off.has('05_值日') ? null : fillSheet05(wb, { rows, teachers, teacherInfo, fromDate, toDate });
  const jkLastRow = off.has('07_监考课时') ? 0 : fillSheet07(wb, { rows, ctx }).lastRow; // 07 明细区最后一行（含合计）
  if (!off.has('08_私人定制')) fillSheet08(wb, { rows, ctx });
  const compSummary = off.has('09_竞赛培优') ? null : fillSheet09(wb, { rows, ctx });
  fillSheet10(wb, { rows, teachers, ctx, jkLastRow, compSummary, s03, off, fromDate, toDate });
  fillSheet11(wb, { teachers, s03, s04, s05, s06, off, ctx });
  const sumRes = fillSheet12(wb, { teachers, fin, rows, ctx, cfg });
  fillSheet13(wb, { allRows, ctx });

  // 明细口径课酬之和（供勾稽表 + 封面共用，与 /financial-check 同口径）
  let detailPay = 0;
  for (const r of allRows) {
    if (r.cancelled) continue;
    detailPay += computePay(ctx, { ...r, count: r.unit_count ?? 1 }).pay;
  }
  detailPay = round2(detailPay);
  const balanced = detailPay === round2(fin.totals.pay_total);
  fillSheet14(wb, { allRows, ctx, fin, fromDate, toDate, detailPay, balanced, dedupeCount });
  if (!off.has('16_课务更正')) fillSheet16(wb, { fromDate, toDate });

  // 删除被关闭的过程表（审核层 10/11 已被置 0，跨表引用不再依赖这些表）
  for (const name of off) {
    const ws = wb.getWorksheet(name);
    if (ws) wb.removeWorksheet(ws.id);
  }

  // ===== 重排 sheet 顺序：财务审核说明 → 审核层 → 过程表（附录）=====
  const reviewOrder = ['14_勾稽校验', '12_财务汇总表', '13_课酬明细', '16_课务更正', '15_口径参数'].filter((n) => !off.has(n));
  const processOrder = ['00_填写说明', '01_基础名单与系数', '02_普通课时统计', '03_早午晚', '04_坐班答疑', '05_值日', '06_周末补课', '07_监考课时', '08_私人定制', '09_竞赛培优', '10_课时汇总', '11_金额汇总'].filter((n) => !off.has(n));
  const orderedNames = ['财务审核说明', ...reviewOrder, ...processOrder];
  orderedNames.forEach((name, i) => {
    const ws = wb.getWorksheet(name);
    if (ws) ws.orderNo = i + 1; // 封面占 orderNo 0
  });

  // ===== 封面目录（最后生成，此时勾稽结论已知）=====
  const cover = fillCover(wb, {
    fromDate, toDate, term, userName, header: cfg?.header,
    payTotal: round2(fin.totals.pay_total), teacherCount: teachers.length, balanced,
    sheetItems: orderedNames.map((name) => ({ name, desc: SHEET_DESC[name] || '' })),
  });
  cover.orderNo = 0;

  return Buffer.from(await wb.xlsx.writeBuffer());
}

// 把二维数组写入某 sheet 的锚定区域
function writeRows(ws, startRow, startColLetters, dataRows) {
  const sc = colIndex(startColLetters);
  for (let i = 0; i < dataRows.length; i++) {
    const row = dataRows[i];
    for (let j = 0; j < row.length; j++) ws.getCell(startRow + i, sc + j).value = row[j];
  }
}

// 清空区间（保样式）
function clearRange(ws, r1, c1, r2, c2) {
  const c1n = typeof c1 === 'string' ? colIndex(c1) : c1;
  const c2n = typeof c2 === 'string' ? colIndex(c2) : c2;
  for (let r = r1; r <= r2; r++) for (let c = c1n; c <= c2n; c++) ws.getCell(r, c).value = null;
}

// 从 srcRow 复制单元格级样式（边框/填充/字体/对齐/数字格式）到 dstRow 的指定列区间。
// exceljs insertRows 只复制行样式，单元格级边框/填充会丢，插入明细行后必须手动补。
function copyRowStyle(ws, srcRow, dstRow, c1, c2) {
  const c1n = typeof c1 === 'string' ? colIndex(c1) : c1;
  const c2n = typeof c2 === 'string' ? colIndex(c2) : c2;
  for (let c = c1n; c <= c2n; c++) {
    const s = ws.getCell(srcRow, c);
    const d = ws.getCell(dstRow, c);
    d.border = { ...s.border };
    d.fill = { ...s.fill };
    d.font = { ...s.font };
    d.alignment = { ...s.alignment };
    d.numFmt = s.numFmt;
  }
}

// 复制单单元格样式（边框/填充/字体/对齐/数字格式），供动态插入的列补样式
function cloneStyle(src, dst) {
  dst.border = src.border ? { ...src.border } : undefined;
  dst.fill = src.fill ? { ...src.fill } : undefined;
  dst.font = src.font ? { ...src.font } : undefined;
  dst.alignment = src.alignment ? { ...src.alignment } : undefined;
  dst.numFmt = src.numFmt;
}

// 确保某 sheet 从 startRow 起有 need 行「带样式」的数据行。
// 数据量超模板预置行数时，在数据区末尾插入差额行，并从模板最后一个数据行复制样式，
// 使超出的行与预置行格式统一（黄色填充 + 边框 + 对齐）。
// 参数：ws、startRow（数据区首行）、need（需要的行数）、tplCapacity（模板预置行数）、colRange（列范围字母，如 'L'）。
function ensureRows(ws, startRow, need, tplCapacity, colRange) {
  if (need <= tplCapacity) return;
  const extra = need - tplCapacity;
  const insertAt = startRow + tplCapacity; // 在最后一个预置数据行之后插入
  ws.insertRows(insertAt, Array.from({ length: extra }, () => []), 'i');
  const srcRow = insertAt - 1; // 模板最后一个数据行
  for (let k = 0; k < extra; k++) {
    copyRowStyle(ws, srcRow, insertAt + k, 'A', colRange);
  }
}

// ===== 财务审核说明（排最前，供财务复核直接读） =====
// 依据区间内上课日历（school_calendar 的 停课/放假/补课/调课）逐条生成「事件清单 + 计酬影响」说明。
// 只列区间内实际落在日历上的日期；区间外或未标记的普通上课日不逐条列出，只在「正课概览」里给总量。
function fillFinanceNote(wb, { fromDate, toDate, term, userName, header }) {
  // 区间内日历事件（按日期升序），grade 空=全校，非空=仅该年级
  const cal = db.prepare(`
    SELECT date, grade, type, make_up_for, make_up_set, note
    FROM school_calendar
    WHERE date >= ? AND date <= ? AND type IN ('停课','放假','补课','调课')
    ORDER BY date, COALESCE(grade, ''), type`).all(fromDate, toDate);

  // 区间自然日数（周六周日计为周末）
  const totalDays = dateRange(fromDate, toDate).length;
  const weekendDays = dateRange(fromDate, toDate).filter((d) => { const w = dowOf(d); return w === 6 || w === 7; }).length;
  const weekdayDays = totalDays - weekendDays;

  // 类别统计：
  // - 停课/放假按「日期」去重（同一天多个年级各自停课仍算一个停课日），并区分「全校（grade 空）」与「仅部分年级」。
  // - 补课/调课按「日期+年级」逐条列出（同一天各年级可能补不同套）。
  const fullOffDays = new Set();    // 全校停课/放假的日期
  const partialOffDays = new Set(); // 仅部分年级停课/放假的日期
  const makeupCount = { 补课: 0, 调课: 0 };
  for (const c of cal) {
    if (c.type === '补课' || c.type === '调课') { makeupCount[c.type]++; continue; }
    if (c.grade) partialOffDays.add(c.date); else fullOffDays.add(c.date);
  }

  // 停课影响的正课节数（区间内被取消的「常规正课」记录），供「实际应发」口径参考
  const cancelledCore = db.prepare(`
    SELECT COUNT(*) AS c FROM lesson_instances
    WHERE date >= ? AND date <= ? AND cancelled = 1 AND period_type = '正课' AND term = '常规'`).get(fromDate, toDate).c;

  // 学段/统计区间（表头用，不改校历口径）
  const season = term || '常规';
  const num = (v) => Number(v) || 0;

  const ws = wb.addWorksheet('财务审核说明');
  // 顺序由 buildPayrollPack 末尾统一重排（封面→财务审核说明→审核层→过程表），此处不再单独设 orderNo。

  const th = { bold: true, color: { argb: TOKENS.onAccent }, name: TOKENS.font, size: 11 };
  const hdrFill = { type: 'pattern', pattern: 'solid', fgColor: { argb: TOKENS.primaryDark } };
  const thin = { style: 'thin', color: { argb: TOKENS.border } };
  const box = (c) => { c.border = { top: thin, left: thin, bottom: thin, right: thin }; c.alignment = { vertical: 'middle' }; };
  const center = { vertical: 'middle', horizontal: 'center', wrapText: true };

  const set = (row, col, val, opts = {}) => {
    const c = ws.getCell(row, col);
    c.value = val;
    if (opts.fill) c.fill = opts.fill;
    if (opts.font) c.font = { name: '微软雅黑', size: 10, ...opts.font };
    if (opts.align) c.alignment = { vertical: 'middle', ...opts.align };
    if (opts.border) box(c);
    if (opts.numFmt) c.numFmt = opts.numFmt;
  };

  // ===== 标题 =====
  ws.mergeCells(1, 1, 1, 6);
  const t = ws.getCell(1, 1);
  t.value = '课酬财务审核说明';
  t.font = { name: '微软雅黑', bold: true, size: 16, color: { argb: TOKENS.primaryDeep } };
  t.alignment = { vertical: 'middle', horizontal: 'center' };
  ws.getRow(1).height = 28;

  // ===== 基本信息 =====
  ws.mergeCells(3, 1, 3, 6);
  ws.getCell(3, 1).value = header || '课程中心';
  ws.getCell(3, 1).font = { name: '微软雅黑', bold: true, size: 12, color: { argb: TOKENS.primaryDeep } };
  ws.getCell(3, 1).alignment = center;
  ws.getRow(3).height = 20;

  const meta = [
    ['统计区间', `${fromDate} ~ ${toDate}`],
    ['学段', season],
    ['填报人', userName || ''],
    ['生成日期', localDateTimeNow()],
    ['区间自然日', `${totalDays} 天（工作日 ${weekdayDays}、周末 ${weekendDays}）`],
  ];
  let mr = 4;
  for (const [k, v] of meta) {
    set(mr, 1, k, { font: { bold: true, color: { argb: TOKENS.primaryDeep } } });
    set(mr, 2, v);
    ws.mergeCells(mr, 2, mr, 6);
    mr++;
  }

  // ===== 校历概览 =====
  mr += 1;
  ws.mergeCells(mr, 1, mr, 6);
  set(mr, 1, '一、本区间上课日历概览（校历）', { font: { bold: true, size: 12, color: { argb: TOKENS.primaryDeep } } });
  mr++;
  const overview = [
    ['全校停课/放假天数', `${fullOffDays.size} 天`],
    ['仅部分年级停课天数', `${partialOffDays.size} 天（详见下方清单）`],
    ['补课/调课事件', `${num(makeupCount['补课']) + num(makeupCount['调课'])} 条（详见下方清单）`],
    ['停课影响的正课节数', `${cancelledCore} 节（区间内已取消的常规正课记录）`],
  ];
  for (const [k, v] of overview) {
    set(mr, 1, k, { border: true, fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: TOKENS.zebra } }, font: { bold: true } });
    set(mr, 2, v, { border: true });
    ws.mergeCells(mr, 2, mr, 6);
    mr++;
  }

  // ===== 事件清单表头 =====
  mr += 1;
  ws.mergeCells(mr, 1, mr, 6);
  set(mr, 1, '二、区间内日历事件清单（按日期升序）', { font: { bold: true, size: 12, color: { argb: TOKENS.primaryDeep } } });
  mr++;
  const heads = ['日期', '星期', '年级', '类型', '计酬影响', '备注'];
  heads.forEach((h, i) => set(mr, 1 + i, h, { fill: hdrFill, font: th, align: center, border: true }));
  const headRow = mr;

  // 类型 → 计酬影响文案
  const impact = {
    '放假': '全体停课，课表固定排班（答疑/晚自习等）一并停，不计酬',
    '停课': '只停计划正课（不计酬）；固定排班答疑/晚自习照常计酬',
    '补课': '补课日，按节假补课标准计酬',
    '调课': '调课日，按常规课时计酬',
  };

  if (cal.length === 0) {
    mr++;
    ws.mergeCells(mr, 1, mr, 6);
    set(mr, 1, '本区间校历无停课/放假/补课/调课标记，按常规课表正常计酬。', { align: { horizontal: 'left', wrapText: true } });
    mr++;
  } else {
    for (const c of cal) {
      mr++;
      const dowName = ['', '周一', '周二', '周三', '周四', '周五', '周六', '周日'][dowOf(c.date)] || '';
      set(mr, 1, c.date, { border: true, align: center, numFmt: STYLE.DATE_FMT });
      set(mr, 2, dowName, { border: true, align: center });
      set(mr, 3, c.grade || '全校', { border: true, align: center });
      // 类型色块（便于财务一眼扫出放假/停课/补课/调课）
      const typeColor = { '放假': 'FFC00000', '停课': 'FFED7D31', '补课': 'FF4472C4', '调课': 'FF70AD47' }[c.type] || 'FF808080';
      set(mr, 4, c.type, { border: true, align: center, font: { bold: true, color: { argb: 'FFFFFFFF' } }, fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: typeColor } } });
      let effect = impact[c.type] || '';
      if ((c.type === '补课' || c.type === '调课') && c.make_up_set != null) effect += `（用第 ${c.make_up_set} 套补课课表）`;
      set(mr, 5, effect, { border: true, align: { horizontal: 'left', wrapText: true } });
      set(mr, 6, c.note || '', { border: true, align: { horizontal: 'left', wrapText: true } });
    }
  }

  // ===== 审核口径要点 =====
  mr += 2;
  ws.mergeCells(mr, 1, mr, 6);
  set(mr, 1, '三、财务审核口径要点', { font: { bold: true, size: 12, color: { argb: TOKENS.primaryDeep } } });
  mr++;
  const notes = [
    '1. 本说明仅反映「上课日历」对课酬的影响，最终金额以 12_财务汇总表 / 13_课酬明细 / 14_勾稽校验 为准。',
    '2. 「停课」只停计划正课；答疑、晚自习、值日等按次计酬课是否计酬由申报/课务更正决定，不随校历停课一刀切。',
    '3. 「放假」连固定排班的答疑/晚自习也一并停；临时单次申报不经过校历展开，不受影响。',
    '4. 「补课」按节假补课标准计酬；「调课」按常规课时计酬。',
    '5. 多套补课课表按套号区分，套号对应各年级独立的补课课表（见校历事件清单的套号）。',
  ];
  for (const n of notes) {
    ws.mergeCells(mr, 1, mr, 6);
    set(mr, 1, n, { align: { horizontal: 'left', wrapText: true } });
    ws.getRow(mr).height = 16;
    mr++;
  }

  // ===== 签字栏 =====
  mr += 1;
  const signs = [['制表人（教务员）', ''], ['审核人（教务主任）', ''], ['财务复核', ''], ['校长审批', '']];
  for (const [label, _name] of signs) {
    set(mr, 1, label, { font: { bold: true } });
    set(mr, 2, '', { border: { bottom: thin } });
    mr++;
  }

  // ===== 列宽 =====
  ws.columns = [
    { width: 14 }, { width: 8 }, { width: 10 }, { width: 10 },
    { width: 46 }, { width: 22 },
  ];
}

// ===== 00 填写说明 =====
function fillSheet00(wb, { fromDate, toDate, term, userName, cfg }) {
  const ws = wb.getWorksheet('00_填写说明');
  for (let r = 1; r <= ws.rowCount; r++) {
    for (let c = 1; c <= ws.columnCount; c++) {
      const v = ws.getCell(r, c).value;
      if (typeof v === 'string' && v.includes('统计区间')) {
        ws.getCell(r, c + 1).value = `${fromDate} ~ ${toDate}${term ? '（时段：' + term + '）' : ''}`;
      }
      if (typeof v === 'string' && v.trim() === '填表人') {
        ws.getCell(r, c + 1).value = userName || '';
      }
      // 「生成部门」列填入报表抬头/学校名称（财务报表设置）
      if (typeof v === 'string' && v.trim() === '生成部门' && cfg?.header) {
        ws.getCell(r, c + 1).value = cfg.header;
      }
    }
  }
}

// ===== 01 基础名单与系数：A姓名 B年级 C任教班级 D任教学科；E/G/I/K=各班人数，F/H/J/L=各班系数 =====
// 「课型人数」= 该教师各任课班级的班额；「系数」= 学科系数 + 班额系数（不计班额学科只学科系数），
// 与 02 表 F/H/J/L 口径一致。超过 4 个班时第 5 个班起并入第 4 组（人数累加、系数取折算÷人数近似）。
function fillSheet01(wb, { teachers, teacherInfo, rows, ctx }) {
  const ws = wb.getWorksheet('01_基础名单与系数');
  // 每教师各班级的「班额」与「折算系数」
  const byClass = new Map(); // teacher_id -> [{ cn, size, coef }]
  for (const r of rows) {
    if (r.cancelled) continue;
    if (r.class_is_virtual) continue; // 跳过虚班
    if (!byClass.has(r.teacher_id)) byClass.set(r.teacher_id, []);
    const arr = byClass.get(r.teacher_id);
    if (arr.find((x) => x.cn === r.class_name)) continue; // 去重
    const cls = ctx.classMap.get(r.class_id);
    const size = cls?.student_count || 0;
    const subj = String(r.subject || '').replace(/[A-Za-z0-9一二三四五六七八九十]+层$/, '').trim();
    const subjCoef = ctx.subjCoef.get(subj) ?? 1.0;
    const sizeCoef = ctx.noSizeSubjects.has(subj) ? 0 : ctx.sizeCoefOf(size);
    arr.push({ cn: r.class_name, size, coef: round2(subjCoef + sizeCoef) });
  }

  for (let i = 0; i < teachers.length; i++) {
    const rowIdx = 4 + i;
    const e = teachers[i];
    const info = teacherInfo.get(e.teacher_id) || { grades: [], classes: [], subjects: [] };
    const arr = byClass.get(e.teacher_id) || [];
    arr.sort((a, b) => (b.size - a.size) || a.cn.localeCompare(b.cn, 'zh'));

    ws.getCell(rowIdx, 1).value = e.teacher_name;
    ws.getCell(rowIdx, 2).value = info.grades.join('/');
    ws.getCell(rowIdx, 3).value = info.classes.join('/');
    ws.getCell(rowIdx, 4).value = info.subjects.join('/');

    // E/G/I/K=人数，F/H/J/L=系数（4 组，超出并入第 4 组）
    const groups = [{ size: 0, coef: 0, n: 0 }, { size: 0, coef: 0, n: 0 }, { size: 0, coef: 0, n: 0 }, { size: 0, coef: 0, n: 0 }];
    arr.forEach((c, idx) => {
      const g = groups[Math.min(idx, 3)];
      g.size += c.size; g.coef += c.coef; g.n++;
    });
    const sizeCols = [5, 7, 9, 11];   // E,G,I,K
    const coefCols = [6, 8, 10, 12]; // F,H,J,L
    for (let gi = 0; gi < 4; gi++) {
      const g = groups[gi];
      if (g.n > 0) {
        ws.getCell(rowIdx, sizeCols[gi]).value = g.size;
        ws.getCell(rowIdx, coefCols[gi]).value = round2(g.coef / g.n); // 组内多班时取平均系数
      } else {
        ws.getCell(rowIdx, sizeCols[gi]).value = null;
        ws.getCell(rowIdx, coefCols[gi]).value = null;
      }
    }
  }
}

// ===== 02 普通课时统计：B年级 C任教班级 D任教学科；正课按「班级」拆到 E/G/I/K 四组节数，
//       F/H/J/L 填对应班级的加权系数（=该班折算课时÷该班节数），使 M=E*F+G*H+I*J+K*L = 总折算课时。
//       超过 4 个班的教师，第 5 个班起并入 K/L 组（节数累加、系数按折算÷总节数重算）。
//       底部两个核对区（模板标记「手填」）由系统自动生成，取代人工核对：
//       · 「按日期核对」：每个常规正课上课日一行，B=日期、C=当日常规正课节数，最后一行合计（C=SUM 逐日）。
//       · 「分年级核对」：高一/高二/高三各一行（C=该年级常规正课节数，从 lesson_instances.class_grade 聚合），
//         最后一行合计；「实际表中数据」= 数据区全部节数（逐日汇总的分母），差异 = 实际 - 分年级合计（应为 0）。 =====
function fillSheet02(wb, { rows, teachers, teacherInfo, ctx, fromDate, toDate }) {
  const ws = wb.getWorksheet('02_普通课时统计');
  // 每教师每个班级的「常规正课」节数与折算课时
  const byClass = new Map(); // teacher_id -> [{ cn, count, weighted }]
  for (const r of rows) {
    if (r.cancelled) continue;
    if (r.term !== '常规' || r.period_type !== '正课') continue;
    if (!byClass.has(r.teacher_id)) byClass.set(r.teacher_id, []);
    const arr = byClass.get(r.teacher_id);
    let c = arr.find((x) => x.cn === r.class_name);
    if (!c) { c = { cn: r.class_name, count: 0, weighted: 0 }; arr.push(c); }
    const { weighted } = computePay(ctx, { ...r, count: r.unit_count ?? 1 });
    c.count = round1(c.count + (r.unit_count ?? 1));
    c.weighted = round2(c.weighted + weighted);
  }

  for (let i = 0; i < teachers.length; i++) {
    const rowIdx = 4 + i;
    const e = teachers[i];
    const info = teacherInfo.get(e.teacher_id) || { grades: [], classes: [], subjects: [] };
    const arr = byClass.get(e.teacher_id) || [];
    // 稳定排序：按节数降序，节数相同按班名
    arr.sort((a, b) => (b.count - a.count) || a.cn.localeCompare(b.cn, 'zh'));

    ws.getCell(rowIdx, 1).value = e.teacher_name;          // A
    ws.getCell(rowIdx, 2).value = info.grades.join('/');    // B 年级
    ws.getCell(rowIdx, 3).value = info.classes.join('/');   // C 任教班级
    ws.getCell(rowIdx, 4).value = info.subjects.join('/');  // D 任教学科

    // 4 组：E/G/I/K=节数，F/H/J/L=系数
    const groups = [{ count: 0, weighted: 0 }, { count: 0, weighted: 0 }, { count: 0, weighted: 0 }, { count: 0, weighted: 0 }];
    arr.forEach((c, idx) => {
      const g = groups[Math.min(idx, 3)];
      g.count = round1(g.count + c.count);
      g.weighted = round2(g.weighted + c.weighted);
    });
    const cntCols = [5, 7, 9, 11];   // E,G,I,K
    const coefCols = [6, 8, 10, 12]; // F,H,J,L
    for (let gi = 0; gi < 4; gi++) {
      const g = groups[gi];
      if (g.count > 0) {
        ws.getCell(rowIdx, cntCols[gi]).value = g.count;
        ws.getCell(rowIdx, coefCols[gi]).value = round2(g.weighted / g.count);
      } else {
        ws.getCell(rowIdx, cntCols[gi]).value = null;
        ws.getCell(rowIdx, coefCols[gi]).value = null;
      }
    }
  }

  // ===== 底部核对区自动生成（模板标记「手填」） =====
  // 模板固定行：R67 标题「按日期核对」、R73 合计（SUM(C68:C72)）、
  //             R75 标题「分年级核对」、R78 合计（SUM(C75:C77)）、R80 实际/差异。
  // 上课日超过模板预留 5 行时，在 R73 前插入差额行（复制日期行黄色样式），合计行随之下移。
  const normalRows = rows.filter((r) => !r.cancelled && r.term === '常规' && r.period_type === '正课');
  const dayCount = new Map(); // date -> 节数
  for (const r of normalRows) {
    dayCount.set(r.date, round1((dayCount.get(r.date) || 0) + (r.unit_count ?? 1)));
  }
  const days = [...dayCount.keys()].sort();

  const TPL_DAY_ROWS = 5;         // 模板预置日期行 R68~R72
  const TITLE_ROW = 67;           // 「按日期核对」标题行
  const DAY_START = TITLE_ROW + 1; // 首行日期 = R68
  const need = days.length;
  // 日期区至少占满模板预置 5 行（少于 5 天时空行留白，合计行仍固定 R73）
  const totalDateRows = Math.max(need, TPL_DAY_ROWS);
  const extra = totalDateRows - TPL_DAY_ROWS;
  if (extra > 0) {
    const insertAt = DAY_START + TPL_DAY_ROWS; // 在最后一个预置日期行之后插入 = R73
    ws.insertRows(insertAt, Array.from({ length: extra }, () => []), 'i');
    // 复制日期行的黄色填充与边框样式（exceljs insertRows 不复制单元格样式）
    const srcRow = insertAt - 1; // 模板最后一个日期行 R72
    for (let k = 0; k < extra; k++) copyRowStyle(ws, srcRow, insertAt + k, 'A', 'E');
  }

  // 1) 按日期核对：B=日期（真日期）、C=当日节数，首行 DAY_START 起共 need 行
  for (let i = 0; i < need; i++) {
    const rowIdx = DAY_START + i;
    const b = ws.getCell(rowIdx, 2);
    b.value = utcDate(days[i]);
    b.numFmt = 'yyyy-mm-dd';
    ws.getCell(rowIdx, 3).value = dayCount.get(days[i]);
  }
  const daySumRow = DAY_START + totalDateRows; // 合计行：R73（或插入 extra 后下移）
  // 合计行：B=合计（保留原样式），C=SUM 逐日，覆盖模板「SUM(C68:C72)」硬编码范围
  ws.getCell(daySumRow, 2).value = '合计';
  ws.getCell(daySumRow, 3).value = { formula: `SUM(C${DAY_START}:C${DAY_START + totalDateRows - 1})` };
  // 标题去掉「（手填）」，标注由系统自动汇总
  ws.getCell(TITLE_ROW, 1).value = '按日期核对（自动汇总）';

  // 2) 分年级核对：按 class_grade 聚合常规正课节数，只填「高一/高二/高三」三行 + 合计
  const gradeCount = new Map(); // grade -> 节数
  for (const r of normalRows) {
    const g = r.class_grade || '未分年级';
    gradeCount.set(g, round1((gradeCount.get(g) || 0) + (r.unit_count ?? 1)));
  }
  // 分年级标题行 R75 下移 daySumRow - 73 行（与插入行数一致）
  const GRADE_TITLE_ROW = 75 + (daySumRow - 73);
  // 模板「高一总节数/高二总节数/高三总节数」标签分别占 R75/R76/R77 的 B 列，
  // 「分年级核对（手填）」标题在 R75 的 A 列（与「高一」同行），故高一数据填 R75。
  const GRADE_ROWS = ['高一', '高二', '高三'];
  GRADE_ROWS.forEach((g, i) => {
    ws.getCell(GRADE_TITLE_ROW + i, 3).value = gradeCount.get(g) || 0;
  });
  const gradeSumRow = GRADE_TITLE_ROW + GRADE_ROWS.length;
  // 分年级合计：C=SUM 三行（不依赖 C75:C77 硬编码）
  ws.getCell(gradeSumRow, 2).value = '合计';
  ws.getCell(gradeSumRow, 3).value = { formula: `SUM(C${GRADE_TITLE_ROW}:C${GRADE_TITLE_ROW + GRADE_ROWS.length - 1})` };
  // 标题去掉「（手填）」，标注由系统自动汇总
  ws.getCell(GRADE_TITLE_ROW, 1).value = '分年级核对（自动汇总）';

  // 3) 实际表中数据 = 数据区全部节数（E/G/I/K + N/P 六列），差异 = 实际 - 分年级合计（应为 0）
  const diffRow = GRADE_TITLE_ROW + GRADE_ROWS.length + 2; // 模板 R80，随插入下移
  const dataLast = 3 + teachers.length; // 数据区最后一行 = R(3+教师数)
  ws.getCell(diffRow, 2).value = '实际表中数据';
  ws.getCell(diffRow, 3).value = { formula: `SUM(E4:E${dataLast},G4:G${dataLast},I4:I${dataLast},K4:K${dataLast},N4:N${dataLast},P4:P${dataLast})` };
  ws.getCell(diffRow, 4).value = '差异（应为 0）';
  ws.getCell(diffRow, 5).value = { formula: `C${diffRow}-C${gradeSumRow}` };
}

// ===== 03 早午晚：逐日打点矩阵。模板每日占 4 列（早读/午练/晚读/晚晚读），28 天 = D~DK（列4~115）。
//      日期写 R2（每 4 列的第 1 列），R4 是「早读/午练/晚读/晚晚读」分组标题，数据区 R5 起。
//      有记录打点（unit_count 累计），汇总列 DN~EA 由公式自动求和。
//      早读=早自习，晚读=晚练，晚晚读=晚晚练，午练=午练（计酬类型但按次）。
//      动态扩列：区间超 28 天时，在日期区末尾按 4 列一组插入差额组，摘要列整体右移并重写全部汇总公式。 =====
function fillSheet03(wb, { rows, teachers, teacherInfo, ctx, fromDate, toDate }) {
  const ws = wb.getWorksheet('03_早午晚');
  const days = dateRange(fromDate, toDate);
  const PER_DAY = 4; // 早读/午练/晚读/晚晚读
  const START_COL = 4; // D
  const TPL_DAYS = 28; // 模板预置 28 天

  // 摘要列（模板固定）：列号 1 基。扩列后统一加 delta 得真实列号。
  const SUM = {
    name: 117,       // DM 姓名（供 10/11 表 SUMIF 回链）
    zaoduCount: 118, // DN 早读节数
    zaoduHours: 119, // DO 早读课时数
    wulianCount: 121, // DQ 午练节数
    totalHours: 124, // DT 总课时
    wanlianCount: 125, // DU 晚练次数
    wanlianPay: 126,  // DV 晚练补贴金额
    wanwanCount: 128, // DX 晚晚练次数
    wanwanPay: 129,   // DY 晚晚练补贴金额
    totalAmount: 131, // EA 总金额
  };
  // 日期区各槽位首列（0 基偏移）：早读/午练/晚读/晚晚读，供 SUM 公式按列号拼区间
  const SLOT_COL = { zaodu: 0, wulian: 1, wanlian: 2, wanwan: 3 };

  // 动态扩列：超出 28 天时，在日期区末尾（第 29 天起始 = START_COL + TPL_DAYS*4）插入差额组。
  // spliceColumns 会把插入位右侧的单元格右移（公式引用随之自动右移），但合并单元格不动，故摘要列合并需重做。
  const extraDays = Math.max(0, days.length - TPL_DAYS);
  const delta = extraDays * PER_DAY; // 摘要列右移量
  if (extraDays > 0) {
    // 先解除摘要区 R1 的 4 个三列合并（旧位置，随 spliceColumns 不右移），避免与新增日期组合并冲突
    for (const base of [SUM.zaoduCount, SUM.wulianCount, SUM.wanlianCount, SUM.wanwanCount]) {
      ws.unMergeCells(`${colName(base)}1:${colName(base + 2)}1`);
    }
    ws.spliceColumns(START_COL + TPL_DAYS * PER_DAY, 0, ...Array.from({ length: delta }, () => []));
  }

  // 教师行超模板 57 行（R5~R61）时，在合计行（R62）前插入差额行并复制样式，合计行自动下移
  const TPL_ROWS = 57;
  ensureRows(ws, 5, teachers.length, TPL_ROWS, colName(SUM.totalAmount + delta));

  // 1) 写星期行（R1）+ 日期行（R2）；R3/R4 扩出的日期组需要重新合并 4 列
  const DOW_NAMES = ['', '周一', '周二', '周三', '周四', '周五', '周六', '周日'];
  for (let di = 0; di < days.length; di++) {
    const col = START_COL + di * PER_DAY;
    const cell = ws.getCell(2, col);
    cell.value = utcDate(days[di]);
    cell.numFmt = 'yyyy-mm-dd';
    ws.getCell(1, col).value = DOW_NAMES[dowOf(days[di])];
    if (di >= TPL_DAYS) {
      // 模板预设 28 组已有 R1/R3/R4 的合并，扩出的组需补合并与标题样式
      const c1 = col, c2 = col + PER_DAY - 1;
      ws.mergeCells(1, c1, 1, c2);   // R1 星期
      ws.mergeCells(3, c1, 3, c2);   // R3 日期栏
      // R4 四槽标题：早读/午练/晚读/晚晚读（复制模板首组样式）
      const slotNames = ['早读', '午练', '晚读', '晚晚读'];
      for (let s = 0; s < PER_DAY; s++) {
        const tgt = ws.getCell(4, col + s);
        tgt.value = slotNames[s];
        cloneStyle(ws.getCell(4, START_COL + s), tgt);
      }
    }
  }

  // 2) 按「教师 × 日期 × 时段」聚合成打点次数
  //    slot: 0=早读(早自习) 1=午练 2=晚读(晚练) 3=晚晚读(晚晚练)
  const slotOf = { '早自习': 0, '午练': 1, '晚练': 2, '晚晚练': 3 };
  const dot = new Map(); // `${tid}|${date}|${slot}` -> count
  for (const r of rows) {
    if (r.cancelled) continue;
    const slot = slotOf[r.period_type];
    if (slot == null) continue;
    const key = `${r.teacher_id}|${r.date}|${slot}`;
    dot.set(key, (dot.get(key) || 0) + (r.unit_count ?? 1));
  }

  // 午练计酬口径：命中「折算字典」= 系数折算（节数×系数出折算课时、不计钱）；否则按「按次计酬」处理（单价×节数出金额）。
  const wulianIsCoef = ctx.periodTypeCoefs.has('午练');

  // 3) 填教师行（姓名 A/B/C + DM，打点区，参数列，汇总公式）
  for (let i = 0; i < teachers.length; i++) {
    const rowIdx = 5 + i;
    const e = teachers[i];
    const info = teacherInfo.get(e.teacher_id) || { grades: [], subjects: [] };
    ws.getCell(rowIdx, 1).value = e.teacher_name;
    ws.getCell(rowIdx, 2).value = info.grades.join('/');
    ws.getCell(rowIdx, 3).value = info.subjects.join('/');
    // 汇总区 DM 姓名列必须与 A 列一致，否则 10/11 表 SUMIF 引用 A 列而 DM 显示旧名单，明细与汇总对不上
    ws.getCell(rowIdx, SUM.name + delta).value = e.teacher_name;

    // 打点区
    for (let di = 0; di < days.length; di++) {
      for (let s = 0; s < PER_DAY; s++) {
        const key = `${e.teacher_id}|${days[di]}|${s}`;
        const c = dot.get(key);
        if (c) ws.getCell(rowIdx, START_COL + di * PER_DAY + s).value = c;
      }
    }

    // 参数列（扩列后右移 delta）
    ws.getCell(rowIdx, SUM.zaoduHours + delta).value = ctx.periodTypeCoefs.get('早自习') ?? 0.5; // 早读课时数
    // 午练：按次计酬出「单价」，折算型出「系数」；DR 列语义随口径切换，DS 列公式两种口径相同（DQ×DR）。
    ws.getCell(rowIdx, SUM.wulianCount + delta + 1).value = wulianIsCoef
      ? (ctx.periodTypeCoefs.get('午练') ?? 0)
      : (ctx.periodTypePays.get('午练') ?? 0);
    ws.getCell(rowIdx, SUM.wanlianPay + delta).value = ctx.periodTypePays.get('晚练') ?? 0;      // 晚练单价
    ws.getCell(rowIdx, SUM.wanwanPay + delta).value = ctx.periodTypePays.get('晚晚练') ?? 0;     // 晚晚练单价

    // 汇总公式：逐日槽位求和（覆盖模板 28 天硬编码 SUM，改为按实际天数/列号生成）
    const sumOf = (slot) => {
      const terms = [];
      for (let di = 0; di < days.length; di++) {
        terms.push(`${colName(START_COL + di * PER_DAY + SLOT_COL[slot])}${rowIdx}`);
      }
      return `SUM(${terms.join(',')})`;
    };
    // DN 早读节数 = 逐日早读打点之和
    ws.getCell(rowIdx, SUM.zaoduCount + delta).value = { formula: sumOf('zaodu') };
    // DP 早读合计 = DN×DO
    ws.getCell(rowIdx, SUM.zaoduCount + delta + 2).value = { formula: `${colName(SUM.zaoduCount + delta)}${rowIdx}*${colName(SUM.zaoduHours + delta)}${rowIdx}` };
    // DQ 午练节数 = 逐日午练打点之和
    ws.getCell(rowIdx, SUM.wulianCount + delta).value = { formula: sumOf('wulian') };
    // DS 午练合计 = DQ×DR（按次计酬=金额；折算型=折算课时，数值都是节数×率）
    ws.getCell(rowIdx, SUM.wulianCount + delta + 2).value = { formula: `${colName(SUM.wulianCount + delta)}${rowIdx}*${colName(SUM.wulianCount + delta + 1)}${rowIdx}` };
    // DT 总课时 = 早读折算课时 +（午练仅当折算型时并入折算课时；按次计酬时午练只出金额、不占课时）
    ws.getCell(rowIdx, SUM.totalHours + delta).value = wulianIsCoef
      ? { formula: `SUM(${colName(SUM.zaoduCount + delta + 2)}${rowIdx},${colName(SUM.wulianCount + delta + 2)}${rowIdx})` }
      : { formula: `${colName(SUM.zaoduCount + delta + 2)}${rowIdx}` };
    // DU 晚练次数 = 逐日晚读打点之和
    ws.getCell(rowIdx, SUM.wanlianCount + delta).value = { formula: sumOf('wanlian') };
    // DW 晚练合计 = DU×DV
    ws.getCell(rowIdx, SUM.wanlianCount + delta + 2).value = { formula: `${colName(SUM.wanlianCount + delta)}${rowIdx}*${colName(SUM.wanlianPay + delta)}${rowIdx}` };
    // DX 晚晚练次数 = 逐日晚晚读打点之和
    ws.getCell(rowIdx, SUM.wanwanCount + delta).value = { formula: sumOf('wanwan') };
    // DZ 晚晚练合计 = DX×DY
    ws.getCell(rowIdx, SUM.wanwanCount + delta + 2).value = { formula: `${colName(SUM.wanwanCount + delta)}${rowIdx}*${colName(SUM.wanwanPay + delta)}${rowIdx}` };
    // EA 总金额 = 晚练(DW) + 晚晚练(DZ) +（午练仅按次计酬时并入金额 DS；折算型午练不计钱、不并入总金额）
    ws.getCell(rowIdx, SUM.totalAmount + delta).value = wulianIsCoef
      ? { formula: `SUM(${colName(SUM.wanlianCount + delta + 2)}${rowIdx},${colName(SUM.wanwanCount + delta + 2)}${rowIdx})` }
      : { formula: `SUM(${colName(SUM.wanlianCount + delta + 2)}${rowIdx},${colName(SUM.wanwanCount + delta + 2)}${rowIdx},${colName(SUM.wulianCount + delta + 2)}${rowIdx})` };
  }

  // 4) 重做摘要列 R1 合并（扩列后右移 delta）：仅扩列时旧合并已解除，需在右移后位置重新合并
  const D = delta;
  if (D > 0) {
    for (const base of [SUM.zaoduCount, SUM.wulianCount, SUM.wanlianCount, SUM.wanwanCount]) {
      ws.mergeCells(1, base + D, 1, base + D + 2);
    }
  }
  // 早读/午练/晚练/晚晚练的 R2 表头已随单元格右移，仅「午练」两列表头需随口径切换：
  // 按次计酬 → 补贴金额/合计金额（与晚练同构）；折算型 → 课时数/合计（与早读同构，出折算课时不计钱）。
  ws.getCell(2, SUM.wulianCount + D + 1).value = wulianIsCoef ? '课时数' : '补贴金额';
  ws.getCell(2, SUM.wulianCount + D + 2).value = wulianIsCoef ? '合计' : '合计金额/元';
  ws.getCell(1, SUM.totalAmount + D).value = '总金额/元';

  // 5) 清空超出实际教师数的预置数据行（模板预置 R5~R61 = 57 行）
  const lastDataRow = 4 + teachers.length; // 最后数据行 = R(4+n)
  const TPL_END = 61; // 模板预置最后一行
  if (lastDataRow < TPL_END) {
    for (let r = lastDataRow + 1; r <= TPL_END; r++) {
      ws.getCell(r, 1).value = null;   // A 姓名
      ws.getCell(r, 2).value = null;   // B 年级
      ws.getCell(r, 3).value = null;   // C 学科
      ws.getCell(r, SUM.name + D).value = null;          // 姓名
      ws.getCell(r, SUM.zaoduHours + D).value = null;    // 早读课时数
      ws.getCell(r, SUM.wulianCount + D + 1).value = null; // 午练补贴金额
      ws.getCell(r, SUM.wanlianPay + D).value = null;    // 晚练单价
      ws.getCell(r, SUM.wanwanPay + D).value = null;     // 晚晚练单价
      ws.getCell(r, SUM.totalAmount + D).value = null;   // 总金额
    }
  }

  // 6) 合计行：扩行后随之下移，位置 = 数据区之后一行（模板固定 R62，扩行后自动 +extra）
  const SUMROW = 5 + Math.max(teachers.length, TPL_ROWS);
  ws.getCell(SUMROW, SUM.wulianCount + D + 1).value = '合计';
  ws.getCell(SUMROW, SUM.wulianCount + D + 2).value = { formula: `SUM(${colName(SUM.wulianCount + D + 2)}5:${colName(SUM.wulianCount + D + 2)}${lastDataRow})` };
  ws.getCell(SUMROW, SUM.wanlianPay + D).value = '合计';
  ws.getCell(SUMROW, SUM.wanlianCount + D + 2).value = { formula: `SUM(${colName(SUM.wanlianCount + D + 2)}5:${colName(SUM.wanlianCount + D + 2)}${lastDataRow})` };
  ws.getCell(SUMROW, SUM.wanwanPay + D).value = '合计';
  ws.getCell(SUMROW, SUM.wanwanCount + D + 2).value = { formula: `SUM(${colName(SUM.wanwanCount + D + 2)}5:${colName(SUM.wanwanCount + D + 2)}${lastDataRow})` };
  ws.getCell(SUMROW, SUM.totalAmount + D).value = { formula: `SUM(${colName(SUM.totalAmount + D)}5:${colName(SUM.totalAmount + D)}${lastDataRow})` };
  // 合计行统一浅蓝底加粗（A~总金额列）
  for (let c = 1; c <= SUM.totalAmount + D; c++) styleTotal(ws.getCell(SUMROW, c));

  // 返回摘要列字母，供 10/11 表 SUMIF 跨表引用（扩列后列号右移，不能写死 DT/EA）
  return { totalHoursCol: colName(SUM.totalHours + D), totalAmountCol: colName(SUM.totalAmount + D) };
}

// ===== 04 坐班答疑：逐日金额打点。D 列起每天一列，日期写 R1，数据行 R4+ 填「当日答疑/晚自习金额合计」。
//      金额直接取系统设置（答疑/晚自习按次计酬单价 + 分年级覆盖价），不再用写死的「档位 100/150/180」。
//      同日多场直接在当日单元格累加，合计 = SUM 主区，不丢场次。
//      动态扩列：区间天数超过模板预置 28 天时，在日期区末尾插入差额列，合计列右移并重写公式。 =====
function fillSheet04(wb, { rows, teachers, teacherInfo, ctx, fromDate, toDate, rowMap }) {
  const ws = wb.getWorksheet('04_坐班答疑');
  const days = dateRange(fromDate, toDate);
  const START_COL = 4; // D（每天一列）
  const TPL_DAYS = 28; // 模板预置 28 天

  // 动态扩列：超出 28 天时，在日期区末尾（第 29 天位置 = START_COL+TPL_DAYS）插入差额列
  const extra = Math.max(0, days.length - TPL_DAYS);
  if (extra > 0) {
    // spliceColumns(start, count, ...inserts)：每个 insert 是一列，需展开传递
    ws.spliceColumns(START_COL + TPL_DAYS, 0, ...Array.from({ length: extra }, () => []));
  }

  // 合计列 = 日期区之后第一列（≤28 天固定 AF，>28 天右移）
  const sumCol = Math.max(START_COL + days.length, START_COL + TPL_DAYS);
  const noteCol = sumCol + 2; // 口径说明列（原「档位口径」列位）

  // 档位口径说明：改为「金额 = 系统单价」，废弃写死的 1=100/2=150/3=180
  ws.getCell(1, noteCol).value = '金额口径';
  ws.getCell(2, noteCol).value = '每格 = 当日答疑/晚自习金额合计（按系统设置 + 分年级覆盖价）';

  // 1) 日期行 R1（加宽列，避免 yyyy-mm-dd 挤成 ####）
  for (let di = 0; di < days.length; di++) {
    const col = START_COL + di;
    const cell = ws.getCell(1, col);
    cell.value = utcDate(days[di]);
    cell.numFmt = STYLE.DATE_FMT;
    ws.getColumn(col).width = STYLE.DATE_WIDTH;
  }

  // 2) 按「教师 × 日期」聚合答疑/晚自习当日金额总和（跟随系统单价，不丢同日多场）
  const per = new Map(); // teacher_id -> Map<date, 金额合计>
  for (const r of rows) {
    if (r.cancelled) continue;
    if (r.period_type !== '答疑' && r.period_type !== '晚自习') continue;
    const pay = ctx.gradePayOf(r.period_type, r.class_grade) ?? ctx.periodTypePays.get(r.period_type) ?? 0;
    const unit = r.unit_count ?? 1;
    if (!per.has(r.teacher_id)) per.set(r.teacher_id, new Map());
    const m = per.get(r.teacher_id);
    m.set(r.date, round2((m.get(r.date) || 0) + pay * unit));
  }

  // 3) 填数据行
  for (let i = 0; i < teachers.length; i++) {
    const rowIdx = 4 + i;
    const e = teachers[i];
    const info = teacherInfo.get(e.teacher_id) || { grades: [], subjects: [] };
    ws.getCell(rowIdx, 1).value = e.teacher_name;
    ws.getCell(rowIdx, 2).value = info.grades.join('/');
    ws.getCell(rowIdx, 3).value = info.subjects.join('/');

    const m = per.get(e.teacher_id) || new Map();
    for (let di = 0; di < days.length; di++) {
      const amt = m.get(days[di]);
      if (amt) ws.getCell(rowIdx, START_COL + di).value = amt; // 主列 = 当日金额合计
    }

    // 合计 = SUM 主区（金额直接相加，跟随系统设置，不丢同日多场）
    const mainEndCol = START_COL + days.length - 1;
    const mainRng = `${colName(START_COL)}${rowIdx}:${colName(mainEndCol)}${rowIdx}`;
    ws.getCell(rowIdx, sumCol).value = { formula: `SUM(${mainRng})` };
  }

  // 返回合计列字母，供 11 表 D 列 SUMIF 跨表引用（扩列后右移，不能写死 AF）
  return { sumCol: colName(sumCol) };
}

// ===== 05 值日：按「教师 × 日期」打点金额（来自 lesson_instances period_type='值日'），逐日区 D~AG（30天），AH 合计公式自动 =====
//      动态扩列：区间超 30 天时，在日期区末尾插入差额列，合计列（AH）与「当日总数」行右移并重写公式/合并。 =====
function fillSheet05(wb, { rows, teachers, teacherInfo, fromDate, toDate }) {
  const ws = wb.getWorksheet('05_值日');
  const days = dateRange(fromDate, toDate);
  const START_COL = 4; // D（每天一列）
  const TPL_DAYS = 30; // 模板预置 30 天（D~AG）
  const SUM_BASE = 34; // 合计列 AH 的模板列号（1 基）

  const extraDays = Math.max(0, days.length - TPL_DAYS);
  const delta = extraDays; // 合计列右移量（每天 1 列）
  const sumCol = SUM_BASE + delta;

  // 动态扩列：spliceColumns 右移单元格与公式引用，但合并单元格不动，故合计列合并需重做
  if (extraDays > 0) {
    ws.spliceColumns(SUM_BASE, 0, ...Array.from({ length: delta }, () => []));
  }

  // 写星期（R1）+ 日期（R2）（加宽列，避免 yyyy-mm-dd 挤成 ####）
  const dowNames = ['', '周一', '周二', '周三', '周四', '周五', '周六', '周日'];
  for (let di = 0; di < days.length; di++) {
    const col = START_COL + di;
    ws.getCell(1, col).value = dowNames[dowOf(days[di])];
    const cell = ws.getCell(2, col);
    cell.value = utcDate(days[di]);
    cell.numFmt = STYLE.DATE_FMT;
    ws.getColumn(col).width = STYLE.DATE_WIDTH;
  }

  // 值日记录：按「教师 × 日期」聚合金额（manual_pay 是值日档位金额）
  const duty = new Map(); // `${teacher_id}|${date}` -> 金额
  for (const r of rows) {
    if (r.cancelled) continue;
    if (r.period_type !== '值日') continue;
    const amt = r.manual_pay != null && r.manual_pay !== '' ? Number(r.manual_pay) : 0;
    const key = `${r.teacher_id}|${r.date}`;
    duty.set(key, round2((duty.get(key) || 0) + amt));
  }

  // 有值日记录的教师（按姓名排序），填到 05 表数据区（R5 起，模板预置 23 行）
  const dutyTeachers = [...new Set(rows.filter((r) => !r.cancelled && r.period_type === '值日').map((r) => r.teacher_id))]
    .map((tid) => ({ id: tid, name: rows.find((r) => r.teacher_id === tid)?.teacher_name }))
    .sort((a, b) => (a.name || '').localeCompare(b.name || '', 'zh'));

  dutyTeachers.forEach((t, i) => {
    const rowIdx = 5 + i;
    const info = teacherInfo.get(t.id) || { grades: [], subjects: [] };
    // A 年级 B 科目 C 姓名
    ws.getCell(rowIdx, 1).value = info.grades.join('/');
    ws.getCell(rowIdx, 2).value = info.subjects.join('/');
    ws.getCell(rowIdx, 3).value = t.name;
    // 逐日金额打点
    for (let di = 0; di < days.length; di++) {
      const amt = duty.get(`${t.id}|${days[di]}`);
      if (amt) ws.getCell(rowIdx, START_COL + di).value = amt;
    }
    // 合计列公式：SUM(首日~末日)
    const firstCol = colName(START_COL);
    const lastCol = colName(START_COL + days.length - 1);
    ws.getCell(rowIdx, sumCol).value = { formula: `SUM(${firstCol}${rowIdx}:${lastCol}${rowIdx})` };
  });

  // 清空超出值日教师数的预置名单行（R(5+n) ~ R27）
  for (let r = 5 + dutyTeachers.length; r <= 27; r++) {
    ws.getCell(r, 1).value = null;
    ws.getCell(r, 2).value = null;
    ws.getCell(r, 3).value = null;
    ws.getCell(r, sumCol).value = null; // 合计列（模板预置的 SUM 公式，若该行无数据应清掉）
  }

  // 合计列表头：AH1:AH2 合并随 spliceColumns 不动，需重做（模板合并 AH1:AH2，右移后应为 sumCol）
  const sumLetter = colName(sumCol);
  ws.unMergeCells('AH1:AH2');
  ws.mergeCells(1, sumCol, 2, sumCol);
  ws.getCell(1, sumCol).value = '合计';
  ws.getCell(2, sumCol).value = '合计';
  styleHeader(ws.getCell(1, sumCol));
  // 合计列总计：SUM(合计列 数据区)。dataEnd 下限 5，避免 0 教师时 SUM(5:4) 倒序区间导致循环引用
  const dataStart = 5;
  const dataEnd = Math.max(dataStart, 4 + dutyTeachers.length);
  ws.getCell(3, sumCol).value = { formula: `SUM(${sumLetter}${dataStart}:${sumLetter}${dataEnd})` };
  styleTotal(ws.getCell(3, sumCol));

  // 当日总数行（R4）：逐日 SUM 公式（模板硬编码 SUM(D5:D27) 等），扩列后需重写 + 补新列
  ws.getCell(4, 2).value = '当日总数';
  ws.getCell(4, 3).value = '当日总数';
  for (let di = 0; di < days.length; di++) {
    const col = START_COL + di;
    const letter = colName(col);
    ws.getCell(4, col).value = { formula: `SUM(${letter}${dataStart}:${letter}${dataEnd})` };
  }
  // 当日总数行统一浅蓝底加粗（A~合计列）
  for (let c = 1; c <= sumCol; c++) styleTotal(ws.getCell(4, c));

  // 返回合计列字母，供 11 表 E 列 SUMIF 跨表引用（扩列后右移，不能写死 AH）
  return { sumCol: colName(sumCol) };
}

// ===== 06 周末补课：节假补课按「教师 × 日期」分布到若干组，每组 7 列（节数1~4/总节数/补贴/合计），
//      组数 = 区间内节假补课日期数，动态扩列：模板预置 5 组，超 5 组时在末尾追加同构组。
//      底部核对区每「组日期」一行（B 列日期 + C 列该组节数 SUM），总计列（AN）随扩列右移并重写公式。 =====
function fillSheet06(wb, { rows, teachers, teacherInfo }) {
  const ws = wb.getWorksheet('06_周末补课');
  // 组结构：节数1/2/3/4/总节数/补贴/合计 = 7 列，模板组1 从 E(5) 起
  const GROUP_WIDTH = 7;
  const GROUP_1_START = 5; // 组1 起始列 E
  const TPL_GROUPS = 5;
  const TOTAL_BASE = 40; // 总计列 AN 模板列号（1 基）

  // 节假补课记录：教师 → { 单价, Map<date, count> }
  const payStd = new Map();
  const perDate = new Map(); // teacher_id -> Map<date, count>
  for (const r of rows) {
    if (r.cancelled || r.term !== '节假补课') continue;
    if (!payStd.has(r.teacher_id)) {
      let p = {};
      try { p = JSON.parse(r.pay_standard || '{}') || {}; } catch { p = {}; }
      payStd.set(r.teacher_id, Number(p['节假补课']) || 0);
    }
    if (!perDate.has(r.teacher_id)) perDate.set(r.teacher_id, new Map());
    const m = perDate.get(r.teacher_id);
    m.set(r.date, (m.get(r.date) || 0) + (r.unit_count ?? 1));
  }
  const dates = [...new Set(rows.filter((r) => !r.cancelled && r.term === '节假补课').map((r) => r.date))].sort();
  const groupCount = Math.max(dates.length, 1); // 至少 1 组占位

  // 组偏移表：组 g 的 7 列起始列号（1 基）。组 0~4 在 E/L/S/Z/AG，组 5 起正好落在插入的空白列上，
  // 插入位 TOTAL_BASE(40)=GROUP_1_START+5*GROUP_WIDTH，故对所有 g 恒为 GROUP_1_START + g*GROUP_WIDTH。
  const groupCol = (g) => GROUP_1_START + g * GROUP_WIDTH;

  // 动态扩列：超模板 5 组时，在总计列（AN）前插入差额组（每组 7 列）。
  // spliceColumns 右移右侧单元格/公式引用，但合并不动，故总计列合并（AN1:AN3）需先解除、扩列后重做。
  const extraGroups = Math.max(0, groupCount - TPL_GROUPS);
  const delta = extraGroups * GROUP_WIDTH;
  const totalCol = TOTAL_BASE + delta;
  if (extraGroups > 0) {
    ws.unMergeCells('AN1:AN3');
    ws.spliceColumns(TOTAL_BASE, 0, ...Array.from({ length: delta }, () => []));
  }

  // 为追加的组写表头（R1 组标题 + R2 七列名，复制模板组样式）
  if (extraGroups > 0) {
    for (let g = TPL_GROUPS; g < groupCount; g++) {
      const c1 = groupCol(g);
      const c2 = c1 + GROUP_WIDTH - 1;
      ws.mergeCells(1, c1, 1, c2); // R1 组标题（「第N周」语义，模板为空合并，保持空）
      const labels = ['节数1', '节数2', '节数3', '节数4', '总节数', '补贴/元', '合计/元'];
      for (let k = 0; k < GROUP_WIDTH; k++) {
        const tgt = ws.getCell(2, c1 + k);
        tgt.value = labels[k];
        cloneStyle(ws.getCell(2, GROUP_1_START + k), tgt);
      }
    }
  }

  // 填教师行
  for (let i = 0; i < teachers.length; i++) {
    const rowIdx = 4 + i;
    const e = teachers[i];
    const info = teacherInfo.get(e.teacher_id) || { grades: [], classes: [], subjects: [] };
    ws.getCell(rowIdx, 1).value = e.teacher_name;
    ws.getCell(rowIdx, 2).value = info.grades.join('/');
    ws.getCell(rowIdx, 3).value = info.classes.join('/');
    ws.getCell(rowIdx, 4).value = info.subjects.join('/');

    const m = perDate.get(e.teacher_id);
    const pay = payStd.get(e.teacher_id) || 0;
    for (let g = 0; g < dates.length; g++) {
      const cnt = m ? (m.get(dates[g]) || 0) : 0;
      const base = groupCol(g);
      if (cnt) ws.getCell(rowIdx, base).value = cnt;           // 节数1（当日节数）
      // 组内公式（每组都要写，覆盖模板 5 组固定公式 + 追加组无公式）。
      // 组列结构：base+0~3 节数1~4，base+4 总节数(I)，base+5 补贴/元(J)，base+6 合计(K)=总节数×补贴
      ws.getCell(rowIdx, base + 4).value = { formula: `SUM(${colName(base)}${rowIdx}:${colName(base + 3)}${rowIdx})` }; // 总节数 I
      ws.getCell(rowIdx, base + 5).value = pay;                // 补贴/元（恒写单价，模板即如此）
      ws.getCell(rowIdx, base + 6).value = { formula: `${colName(base + 4)}${rowIdx}*${colName(base + 5)}${rowIdx}` }; // 合计 K
    }
    // 总计 AN = 各组合计之和
    const parts = [];
    for (let g = 0; g < groupCount; g++) parts.push(`${colName(groupCol(g) + 6)}${rowIdx}`);
    ws.getCell(rowIdx, totalCol).value = { formula: `SUM(${parts.join(',')})` };
  }

  // 总计列表头合并随 spliceColumns 不动，扩列后重做（值已随单元格右移，仅补名实）
  if (extraGroups > 0) {
    ws.mergeCells(1, totalCol, 3, totalCol);
  }
  ws.getCell(1, totalCol).value = '总计/元';

  // 底部核对区（R79~R83 组日期 + R84 合计）：扩列后组数可能 >5，需下移合计行。
  // 模板核对区标题行 R78，5 组数据 R79~R83，合计 R84。
  const TITLE_ROW = 78;
  const CHK_START = 79;
  const TPL_CHK_ROWS = 5;
  if (groupCount > TPL_CHK_ROWS) {
    const extra = groupCount - TPL_CHK_ROWS;
    ws.insertRows(CHK_START + TPL_CHK_ROWS, Array.from({ length: extra }, () => []), 'i');
    const srcRow = CHK_START + TPL_CHK_ROWS - 1;
    for (let k = 0; k < extra; k++) copyRowStyle(ws, srcRow, CHK_START + TPL_CHK_ROWS + k, 'A', 'D');
  }
  for (let g = 0; g < groupCount; g++) {
    const rowIdx = CHK_START + g;
    // B 列组日期（模板 B 列「日期」标签在 R78，数据从 R79）
    const bCell = ws.getCell(rowIdx, 2);
    if (g < dates.length) { bCell.value = utcDate(dates[g]); bCell.numFmt = 'yyyy-mm-dd'; }
    else bCell.value = null;
    // C 列 = 该组当日全体教师节数 = SUM(组节数1 列 数据区)
    const dataEnd = 3 + teachers.length;
    const cntCol = colName(groupCol(g));
    ws.getCell(rowIdx, 3).value = { formula: `SUM(${cntCol}4:${cntCol}${dataEnd})` };
  }
  const chkSumRow = CHK_START + groupCount;
  ws.getCell(chkSumRow, 2).value = '合计';
  ws.getCell(chkSumRow, 3).value = { formula: `SUM(C${CHK_START}:C${CHK_START + groupCount - 1})` };

  // 返回总计列字母，供 11 表 C 列 SUMIF 跨表引用（扩列后右移，不能写死 AN）
  return { totalCol: colName(totalCol) };
}

// ===== 07 监考课时：E~J 明细区逐条（E日期 F教师 G折算课时），超出模板 40 行容量时扩行，合计行下移 =====
function fillSheet07(wb, { rows, ctx }) {
  const ws = wb.getWorksheet('07_监考课时');
  // 修复：模板 A~C「学科时长对照区」的 B 列（监考分钟数）底层样式含日期格式，
  // exceljs 写回时会丢失 t="n" 导致数字被 Excel 解析成日期。这里把 B 列重建为文本值，彻底绕开歧义。
  // 学科时长对照（分钟 → 折算课时）：从监考折算系数反推标准时长档位。
  // 监考折算系数来自系统字典 period_type_coefficients（监考·标准/加时/长时）。
  const jkStd = ctx.periodTypeCoefs.get('监考·标准') ?? 1;
  const jkLong = ctx.periodTypeCoefs.get('监考·加时') ?? 1.25;
  const jkLongest = ctx.periodTypeCoefs.get('监考·长时') ?? 1.5;
  // 学科时长对照：语文/数学 120min(加时)、英语 120min、其余 90min(标准)；150min 对应长时(语文卷面时长)
  const subjectDurationMap = { 语文: 150, 地理: 90, 物理: 90, 英语: 120, 化学: 90, 历史: 90, 生物: 90, 政治: 90, 技术: 90, 数学: 120 };
  let di = 0;
  for (const [subject, mins] of Object.entries(subjectDurationMap)) {
    const row = 2 + di;
    ws.getCell(row, 1).value = subject;             // A 学科
    ws.getCell(row, 2).value = String(mins);        // B 监考时间（文本，避免日期歧义）
    // C 折算课时：按分钟映射到字典系数（150→长时，120→加时，90→标准）
    const coef = mins >= 150 ? jkLongest : mins >= 120 ? jkLong : jkStd;
    ws.getCell(row, 3).value = coef;
    di++;
  }
  // 监考折算系数：从系统字典读，不再写死 1/1.25/1.5
  const coefMap = {
    '监考·标准': jkStd,
    '监考·加时': jkLong,
    '监考·长时': jkLongest,
  };
  const recs = rows.filter((r) => !r.cancelled && coefMap[r.period_type]).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : (a.teacher_name < b.teacher_name ? -1 : 1)));
  // 模板明细区 R2 起（共 40 行至 R41），合计行 R42
  const START = 2;
  const TPL_CAPACITY = 40;
  const need = recs.length;
  // 若超容量，在合计行(R42)前插入差额行（复制上一行样式 'i'，合计行自动下移）
  if (need > TPL_CAPACITY) {
    const extra = need - TPL_CAPACITY;
    ws.insertRows(START + TPL_CAPACITY, Array.from({ length: extra }, () => []), 'i');
    // 手动补单元格级样式（exceljs insertRows 不复制边框/填充）
    const srcRow = START + TPL_CAPACITY - 1; // 最后一个模板数据行 R41
    for (let k = 0; k < extra; k++) {
      copyRowStyle(ws, srcRow, START + TPL_CAPACITY + k, 'A', 'L');
    }
  }
  // 写明细
  for (let i = 0; i < recs.length; i++) {
    const rowIdx = START + i;
    const r = recs[i];
    ws.getCell(rowIdx, 5).value = utcDate(r.date); // E 日期
    ws.getCell(rowIdx, 5).numFmt = 'yyyy-mm-dd';
    ws.getCell(rowIdx, 6).value = r.teacher_name;  // F 教师
    ws.getCell(rowIdx, 7).value = round2((r.unit_count ?? 1) * coefMap[r.period_type]); // G 监考1
    // J 合计课时 = SUM(G:I)——插入的行没有公式，需给每一行显式补（10 表 SUMIF 依赖 J 列）
    ws.getCell(rowIdx, 10).value = { formula: `SUM(G${rowIdx}:I${rowIdx})` };
  }
  // 合计行：E=合计, J=SUM(G2:G{last})
  const lastRow = START + recs.length - 1;
  const totRow = START + recs.length;
  const tot = ws.getRow(totRow);
  tot.getCell('E').value = '合计';
  tot.getCell('J').value = { formula: `SUM(G${START}:G${lastRow})` };
  return { lastRow }; // 明细区最后一行（供 10 表更新 SUMIF 引用范围）
}

// ===== 08 私人定制：A~I 明细区逐条（A教师 B类型 C学生 D课时数 E开始时间 F结束时间 G时长 H学科 I补贴）+ K~L 按教师汇总区 =====
function fillSheet08(wb, { rows, ctx }) {
  const ws = wb.getWorksheet('08_私人定制');
  // 表头名实相符：D 列存的是课时数（按次计酬次数，可小数），模板写「学生人数」有误
  ws.getCell(1, 4).value = '课时数';
  const recs = rows.filter((r) => !r.cancelled && (r.period_type === '一对一' || r.period_type === '一对二')).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  for (let i = 0; i < recs.length; i++) {
    const rowIdx = 2 + i;
    const r = recs[i];
    const pay = (r.unit_count ?? 1) * (ctx.periodTypePays.get(r.period_type) ?? 0);
    // 学生姓名：优先 applications.form_data.students（数组，一对二/一对多准确），兼容旧 student_name 字符串
    let studentName = '';
    if (r.form_data) {
      try {
        const fd = typeof r.form_data === 'string' ? JSON.parse(r.form_data) : r.form_data;
        if (Array.isArray(fd.students) && fd.students.length) {
          studentName = fd.students.map((s) => String(s).trim()).filter(Boolean).join('、');
        } else {
          studentName = String(fd.student_name || '').trim();
        }
      } catch { /* 解析失败留空 */ }
    }
    // 起止时间：优先 applications.form_data.start_time / end_time（HH:MM，按次计酬必填）
    let startTime = '', endTime = '';
    if (r.form_data) {
      try {
        const fd = typeof r.form_data === 'string' ? JSON.parse(r.form_data) : r.form_data;
        startTime = String(fd?.start_time ?? '').trim();
        endTime = String(fd?.end_time ?? '').trim();
      } catch { /* 解析失败留空 */ }
    }
    ws.getCell(rowIdx, 1).value = r.teacher_name; // A 授课教师
    ws.getCell(rowIdx, 2).value = r.period_type;  // B 课程类型
    ws.getCell(rowIdx, 3).value = studentName;    // C 学生姓名
    ws.getCell(rowIdx, 4).value = r.unit_count ?? 1; // D 课时数（按次计酬=次数，保留2位小数）
    ws.getCell(rowIdx, 4).numFmt = '0.00'; // 2位小数显示，避免 0.67 被四舍五入成 1
    ws.getCell(rowIdx, 5).value = utcDateTime(r.date, startTime); // E 开始时间
    ws.getCell(rowIdx, 5).numFmt = 'yyyy-mm-dd hh:mm';
    ws.getCell(rowIdx, 6).value = utcDateTime(r.date, endTime);   // F 结束时间
    ws.getCell(rowIdx, 6).numFmt = 'yyyy-mm-dd hh:mm';
    ws.getCell(rowIdx, 7).value = minutesBetween(startTime, endTime); // G 课程时长/min（无有效起止时间留空）
    ws.getCell(rowIdx, 8).value = r.subject || ''; // H 学科
    ws.getCell(rowIdx, 9).value = round2(pay);    // I 补贴
  }

  // 右侧 K~L 按教师汇总区：K 教师名（去重），L=SUMIF(A列, K, I列)，模板预置 R4~R14（11 行），R15 合计
  const teachers = [...new Set(recs.map((r) => r.teacher_name))].sort((a, b) => a.localeCompare(b, 'zh'));
  const detailLast = 1 + recs.length; // 明细最后一行（A 列范围 2~detailLast）
  for (let i = 0; i < teachers.length; i++) {
    const rowIdx = 4 + i; // R4 起
    ws.getCell(rowIdx, 11).value = teachers[i]; // K 教师
    ws.getCell(rowIdx, 12).value = { formula: `SUMIF($A$2:$A$${detailLast},K${rowIdx},$I$2:$I$${detailLast})` }; // L
  }
  // 清空超出实际教师数的预置汇总行（R(4+n)~R14）
  for (let r = 4 + teachers.length; r <= 14; r++) {
    ws.getCell(r, 11).value = null;
    ws.getCell(r, 12).value = null;
  }
  // 合计行 R15 引用范围按实际教师数收缩
  ws.getCell(15, 12).value = { formula: `SUM(L4:L${3 + teachers.length})` };
}

// ===== 09 竞赛培优：A~G 明细区逐条 + I~M 按教练汇总区（I教师 J节数 K系数 L总课时 M补贴） =====
function fillSheet09(wb, { rows, ctx }) {
  const ws = wb.getWorksheet('09_竞赛培优');
  const recs = rows.filter((r) => !r.cancelled && (r.period_type === '竞赛' || r.period_type === '培优')).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  // 模板明细区 R2~R31（30 行），竞赛记录可能超，先扩行复制样式
  ensureRows(ws, 2, recs.length, 30, 'M');
  // 明细区 A~G
  for (let i = 0; i < recs.length; i++) {
    const rowIdx = 2 + i;
    const r = recs[i];
    ws.getCell(rowIdx, 1).value = r.period_type;   // A 项目
    ws.getCell(rowIdx, 2).value = r.teacher_name;  // B 教练
    ws.getCell(rowIdx, 3).value = utcDate(r.date); // C 日期
    ws.getCell(rowIdx, 3).numFmt = 'yyyy-mm-dd';
    ws.getCell(rowIdx, 4).value = r.term;          // D 时段
    ws.getCell(rowIdx, 5).value = r.source;        // E 学生(用来源近似)
    ws.getCell(rowIdx, 6).value = r.unit_count ?? 1; // F 课时
    // G 收费/元 = 学生缴费（applications.charge_amount，经 source_id 回链）；无则为 0
    ws.getCell(rowIdx, 7).value = (r.charge_amount != null && r.charge_amount !== '') ? Number(r.charge_amount) : 0;
  }

  // 汇总区 I~M：按「教练 × 项目」聚合（竞赛与培优折算系数不同，必须分开计）。
  // 收费课（manual_pay 非空）走手工课酬、折算课时为 0，故 J 节数/L 总课时只累计「不收费课」，
  // 收费课只进 M 补贴。这样 10 表 G 列（竞赛/培优课时）不会把收费课折算进去。
  const byCoachType = new Map(); // `${teacher_id}|${period_type}` -> { name, type, count, pay }
  for (const r of recs) {
    const key = `${r.teacher_id}|${r.period_type}`;
    if (!byCoachType.has(key)) byCoachType.set(key, { name: r.teacher_name, type: r.period_type, count: 0, pay: 0 });
    const t = byCoachType.get(key);
    const isCharge = r.manual_pay != null && r.manual_pay !== '';
    if (isCharge) {
      // 收费课：只计补贴（manual_pay × unit_count），不计折算节数
      t.pay = round2(t.pay + Number(r.manual_pay) * (r.unit_count ?? 1));
    } else {
      // 不收费课：计折算节数
      t.count = round1(t.count + (r.unit_count ?? 1));
    }
  }
  // 同一教练先按名字排，再按项目排（竞赛在前、培优在后），同名两行相邻
  const coachRows = [...byCoachType.values()].sort((a, b) => a.name.localeCompare(b.name, 'zh') || a.type.localeCompare(b.type, 'zh'));
  for (let i = 0; i < coachRows.length; i++) {
    const rowIdx = 2 + i; // 汇总区与明细区同起始行 R2 起（模板结构如此）
    const c = coachRows[i];
    // K 列系数：直接写该项目的折算系数（竞赛 2.0、培优 1.5），不再统一引用「竞赛折算」行
    const coef = ctx.periodTypeCoefs.get(c.type) ?? 1;
    ws.getCell(rowIdx, 9).value = c.name;   // I 教师
    ws.getCell(rowIdx, 10).value = c.count; // J 节数
    ws.getCell(rowIdx, 11).value = coef;    // K 折算系数（按项目）
    ws.getCell(rowIdx, 12).value = { formula: `J${rowIdx}*K${rowIdx}` }; // L 总课时
    ws.getCell(rowIdx, 13).value = c.pay;   // M 补贴（收费课金额汇总）
  }
  // 合计行：教练×项目数超过模板 10 行(R2~R11)时，把合计行下移；否则清掉多余预置行
  const TPL_SUMMARY_ROWS = 10;
  const sumRow = 2 + Math.max(coachRows.length, 0);
  const tot = ws.getRow(12); // 模板合计行 R12
  if (coachRows.length <= TPL_SUMMARY_ROWS) {
    // 清空 R(2+n)~R11 的预置汇总行
    for (let r = 2 + coachRows.length; r <= 11; r++) {
      ws.getCell(r, 9).value = null;
      ws.getCell(r, 10).value = null;
      ws.getCell(r, 11).value = null;
      ws.getCell(r, 12).value = null;
      ws.getCell(r, 13).value = null;
    }
  }
  // 合计行始终在 R12（教练×项目 ≤10 时够用；>10 时本实现截断，够用）
  tot.getCell('I').value = '合计';
  tot.getCell('J').value = { formula: `SUM(J2:J${Math.max(11, 1 + coachRows.length)})` };
  tot.getCell('L').value = { formula: `SUM(L2:L${Math.max(11, 1 + coachRows.length)})` };
  tot.getCell('M').value = { formula: `SUM(M2:M${Math.max(11, 1 + coachRows.length)})` };
  void sumRow;

  // ===== 右侧「按学生收费」区（N/O 列）：每个学生一行，金额 = 各次收费课 charge_amount 按学生人数均摊后累计 =====
  // 数据源：applications.form_data.students（学生名单）+ charge_amount（该次总收费）。
  const studentFee = new Map(); // 学生名 -> 累计均摊金额
  for (const r of recs) {
    const fee = r.charge_amount != null && r.charge_amount !== '' ? Number(r.charge_amount) : 0;
    if (!fee) continue;
    let names = [];
    if (r.form_data) {
      try {
        const fd = typeof r.form_data === 'string' ? JSON.parse(r.form_data) : r.form_data;
        if (Array.isArray(fd.students)) names = fd.students.map((s) => String(s).trim()).filter(Boolean);
      } catch { /* form_data 解析失败则跳过该条学生明细 */ }
    }
    if (!names.length) continue;
    const per = round2(fee / names.length);
    for (const n of names) studentFee.set(n, round2((studentFee.get(n) || 0) + per));
  }
  const feeStudents = [...studentFee.entries()].sort((a, b) => a[0].localeCompare(b[0], 'zh'));
  const N_COL = 14, O_COL = 15;
  // 标题 + 表头（占用 R1/R2 右侧，避开 I~M 汇总区的表头区）
  ws.getCell(1, N_COL).value = '按学生收费（均摊）';
  ws.getCell(2, N_COL).value = '学生';
  ws.getCell(2, O_COL).value = '收费/元';
  for (let i = 0; i < feeStudents.length; i++) {
    const rowIdx = 3 + i;
    ws.getCell(rowIdx, N_COL).value = feeStudents[i][0];
    ws.getCell(rowIdx, O_COL).value = feeStudents[i][1];
  }
  // 合计行：仅在确有收费学生时写 SUM（学生数据区 O3 起），否则留空避免 O3 自身引用（SUM(O3:O2) 倒序区间）
  if (feeStudents.length > 0) {
    const feeTotRow = 3 + feeStudents.length;
    ws.getCell(feeTotRow, N_COL).value = '合计';
    ws.getCell(feeTotRow, O_COL).value = { formula: `SUM(O3:O${2 + feeStudents.length})` };
  }

  // 返回汇总区教练行范围（R2 ~ R(1+教练×项目数)），供 10 表 G 列引用 I 列教练名 → L 列折算课时。
  return { coachesLastRow: 1 + coachRows.length };
}

// ===== 备课量自动计算（月备课工作量） =====
// 依据（教务口径）：
//   1. 月备课工作量 = max(0, (周备课数 × N − 扣减基数) × 折算比例)，其中周备课数 × N = 周期内打折课次总和 S。
//   2. 课次 = 同一老师同日期同节次同学科（同步教多个平行班计 1 课次）；打折：班额 ≤ 小班门槛 → ×(班额/满班基准)，否则 ×1；
//      同一课次涉及 k 个班时，每班权重 1/k。
//   3. 分年级分别计算（各年级各自 max(0,…)）。
//   4. N = 上课周数 = (周期内工作日数 − 该年级停课/放假天数) ÷ 5；周日补课不计入备课数、也不计入 N。
// 参数（满班基准/小班门槛/扣减基数/折算比例）从 app_settings 读，缺省用括号默认值。
function prepSetting(key, fallback) {
  const row = db.prepare('SELECT value FROM app_settings WHERE key = ?').get(key);
  const n = Number(row?.value);
  return Number.isFinite(n) ? n : fallback;
}
function computePrepWorkload(rows, ctx, fromDate, toDate) {
  const FULL_CLASS = prepSetting('prep_full_class_size', 21); // 满班基准
  const SMALL = prepSetting('prep_small_class', 10);          // 小班门槛
  const DEDUCT = prepSetting('prep_deduct_base', 22);         // 扣减基数
  const RATIO = prepSetting('prep_ratio', 0.5);               // 折算比例

  // 校历停课/放假：grade 空=全校，其余=仅该年级
  const offByGrade = new Map(); // grade -> Set<date>
  for (const c of db.prepare("SELECT date, grade FROM school_calendar WHERE date >= ? AND date <= ? AND type IN ('停课','放假')").all(fromDate, toDate)) {
    const g = c.grade || '';
    if (!offByGrade.has(g)) offByGrade.set(g, new Set());
    offByGrade.get(g).add(c.date);
  }
  // 周期内工作日（周一~周五）
  const workdays = dateRange(fromDate, toDate).filter((d) => { const w = dowOf(d); return w >= 1 && w <= 5; });
  const workdayCount = workdays.length;

  // 1) 按「老师 × 年级 × 学科 × 班级」统计各班的节数（date|period_no 去重）
  //    同一老师同年级同学科教多个平行班时，取课时最多的那个班作为备课数（同一份备课，不累加）。
  const byTeacher = new Map(); // teacher_id -> Map<grade, Map<subject, Map<class_id, Set<课次key>>>>
  for (const r of rows) {
    if (r.cancelled || r.period_type !== '正课' || r.term !== '常规' || !r.class_grade) continue;
    if (!byTeacher.has(r.teacher_id)) byTeacher.set(r.teacher_id, new Map());
    const gmap = byTeacher.get(r.teacher_id);
    if (!gmap.has(r.class_grade)) gmap.set(r.class_grade, new Map());
    const subjMap = gmap.get(r.class_grade);
    const subj = r.subject || '';
    if (!subjMap.has(subj)) subjMap.set(subj, new Map());
    const classMap = subjMap.get(subj);
    if (!classMap.has(r.class_id)) classMap.set(r.class_id, new Set());
    classMap.get(r.class_id).add(`${r.date}|${r.period_no}`);
  }

  // 2) 计算结果：teacher_id -> { weeklyPrep, perGrade: Map<grade, {weekly, monthly}> }
  const result = new Map();
  for (const [tid, gmap] of byTeacher) {
    const perGrade = new Map();
    let weeklySum = 0;
    for (const [grade, subjMap] of gmap) {
      let S = 0; // 周期内备课课时总和（已按多班取高、单班小班打折）
      for (const [, classMap] of subjMap) {
        const classes = [...classMap.entries()].map(([cid, keys]) => ({ cid, count: keys.size }));
        if (classes.length === 1) {
          // 单班：班额 ≤ 小班门槛 → 课时 × 班额/满班基准；否则按原始课时
          const { cid, count } = classes[0];
          const size = ctx.effSize(cid);
          S += size <= SMALL ? count * (size / FULL_CLASS) : count;
        } else {
          // 多班：取课时最多的班，不打折（同一份备课，不因多班累加，也不因小班再打折）
          S += Math.max(...classes.map((c) => c.count));
        }
      }
      const off = new Set();
      for (const g of ['', grade]) if (offByGrade.has(g)) offByGrade.get(g).forEach((d) => off.add(d));
      let offCount = 0;
      for (const d of workdays) if (off.has(d)) offCount++;
      const N = (workdayCount - offCount) / 5;
      const weekly = N > 0 ? S / N : 0;
      const monthly = Math.max(0, (S - DEDUCT) * RATIO);
      perGrade.set(grade, { weekly, monthly });
      weeklySum += weekly;
    }
    result.set(tid, { weeklyPrep: weeklySum, perGrade });
  }
  return result;
}

// ===== 10 课时汇总：B~E=统计周期按自然周（周一~周日）拆分的常规正课折算课时（不含节假补课），
//      F=早读午练 G=竞赛 H=监考，J=备课数 K~=分年级月备课量，课时合计自动 =====
function fillSheet10(wb, { rows, teachers, ctx, jkLastRow, compSummary, s03, off, fromDate, toDate }) {
  const ws = wb.getWorksheet('10_课时汇总');
  const START = 3; // 数据区 R3 起
  const TPL_CAPACITY = 66; // 模板预置 66 行（R3~R68），合计行 R69
  writeRows(ws, START, 'A', teachers.map((e) => [e.teacher_name]));
  // F 列名随午练口径：折算型午练并入折算课时（早读午练课时）；按次计酬午练只出金额、不计课时（早读课时）。
  const wulianIsCoef = ctx.periodTypeCoefs.has('午练');
  ws.getCell(1, 6).value = wulianIsCoef ? '早读午练课时' : '早读课时';
  ws.getCell(2, 6).value = wulianIsCoef ? '早读午练课时' : '早读课时';

  // ===== 备课量：J=周备课数，K 起按年级分列月备课工作量 =====
  const prep = computePrepWorkload(rows, ctx, fromDate, toDate);
  const gradeOrder = ['高一', '高二', '高三'];
  const gradeCols = gradeOrder.map((g, i) => ({ grade: g, col: 11 + i })); // K(11), L(12), M(13)
  const totalCol = 11 + gradeOrder.length; // 课时合计列 = 14

  // 解除模板表头合并：J1:K1（备课量横跨 J/K）→ 释放 K；L1:L2（课时合计纵向）→ 释放 L 的 R2。
  try { ws.unMergeCells('J1:K1'); } catch {}
  try { ws.unMergeCells('L1:L2'); } catch {}
  // 先记住模板「课时合计」(L=12) 的表头样式，供右移后的总列复用
  const totalHead1 = ws.getCell(1, 12);
  const totalHead2 = ws.getCell(2, 12);
  ws.getCell(1, 10).value = '备课量';
  ws.getCell(2, 10).value = '周备课数';
  gradeCols.forEach(({ grade, col }) => {
    ws.getCell(1, col).value = '备课量';
    ws.getCell(2, col).value = `月备课量·${grade}`;
    cloneStyle(ws.getCell(2, 11), ws.getCell(2, col));
    cloneStyle(ws.getCell(1, 11), ws.getCell(1, col));
  });
  ws.getCell(1, totalCol).value = '课时合计';
  ws.getCell(2, totalCol).value = '课时合计';
  cloneStyle(totalHead1, ws.getCell(1, totalCol));
  cloneStyle(totalHead2, ws.getCell(2, totalCol));
  // 「课时合计」列纵向合并 R1:R2，与模板 L1:L2 一致
  ws.mergeCells(1, totalCol, 2, totalCol);
  // 新增的两列（M 高三、N 课时合计）数据区补边框/填充（模板无这两列）
  for (let r = START; r <= START + teachers.length - 1; r++) {
    cloneStyle(ws.getCell(r, 11), ws.getCell(r, 13));
    cloneStyle(ws.getCell(r, 12), ws.getCell(r, 14));
  }

  // 每周起始周一（自然周）——分段边界
  const mondayOf = (dateStr) => {
    const d = new Date(`${dateStr}T00:00:00`);
    const diff = (d.getDay() + 6) % 7; // 周一=0
    d.setDate(d.getDate() - diff);
    return fmtDate(d);
  };
  // 常规正课按教师 × 周聚合折算课时（不含节假补课）
  const segByTeacher = new Map(); // teacher_id -> Map<weekMonday, weighted>
  for (const r of rows) {
    if (r.cancelled) continue;
    if (r.term !== '常规' || r.period_type !== '正课') continue;
    const wk = mondayOf(r.date);
    const { weighted } = computePay(ctx, { ...r, count: r.unit_count ?? 1 });
    if (!segByTeacher.has(r.teacher_id)) segByTeacher.set(r.teacher_id, new Map());
    const m = segByTeacher.get(r.teacher_id);
    m.set(wk, round2((m.get(wk) || 0) + weighted));
  }
  // 全部周（按时间排序）
  const weeks = [...new Set([...segByTeacher.values()].flatMap((m) => [...m.keys()]))].sort();
  // 统计周期跨的自然周可能超过模板固定 4 段。前 3 段各占 1 周，第 4 段 = 第 4 周起所有周合并，
  // 保证 B~E 合计 = 02 表 M 列（全区常规正课折算课时），不因超 4 周丢数。
  const overflow = weeks.length > 4;

  for (let i = 0; i < teachers.length; i++) {
    const rowIdx = START + i;
    const e = teachers[i];
    const name = e.teacher_name;
    const m = segByTeacher.get(e.teacher_id) || new Map();
    // B~E = 分段1~4：前 3 段各一周，第 4 段合并第 4 周及以后
    for (let s = 0; s < 4; s++) {
      if (s < 3) {
        const wk = weeks[s];
        ws.getCell(rowIdx, 2 + s).value = wk ? round2(m.get(wk) || 0) : null;
      } else {
        // 第 4 段：第 4 周起全部累加（无第 4 周时留空）
        if (weeks.length <= 3) {
          ws.getCell(rowIdx, 5).value = null;
        } else {
          let sum = 0;
          for (let w = 3; w < weeks.length; w++) sum += m.get(weeks[w]) || 0;
          ws.getCell(rowIdx, 5).value = round2(sum);
        }
      }
    }
    // F 早读午练课时 = SUMIF(03表 A列教师 → DT列总课时)。03 表扩列后 DT 列右移，用 s03.totalHoursCol。
    // 03 表被关闭时置 0（否则引用已删除的表报错）。
    if (off.has('03_早午晚')) {
      ws.getCell(rowIdx, 6).value = 0;
    } else {
      const dtCol = s03?.totalHoursCol ?? 'DT';
      ws.getCell(rowIdx, 6).value = { formula: `SUMIF('03_早午晚'!$A$5:$A$61,${JSON.stringify(name)},'03_早午晚'!$${dtCol}$5:$${dtCol}$61)` };
    }
    // G 竞赛课时 = 09 表汇总区 I列教练名 → L列总课时（已折算、只含不收费课，收费课不计折算）。
    if (off.has('09_竞赛培优')) {
      ws.getCell(rowIdx, 7).value = 0;
    } else {
      const compLast = compSummary?.coachesLastRow ?? 11;
      ws.getCell(rowIdx, 7).value = { formula: `SUMIF('09_竞赛培优'!$I$2:$I$${compLast},${JSON.stringify(name)},'09_竞赛培优'!$L$2:$L$${compLast})` };
    }
    // H 监考课时 = SUMIF(07表 F列教师, J列合计)
    if (off.has('07_监考课时')) {
      ws.getCell(rowIdx, 8).value = 0;
    } else {
      ws.getCell(rowIdx, 8).value = { formula: `SUMIF('07_监考课时'!$F$2:$F$${jkLastRow},${JSON.stringify(name)},'07_监考课时'!$J$2:$J$${jkLastRow})` };
    }

    // 备课量：J=周备课数（各年级 weekly 之和），K~ 分年级月备课量
    const pr = prep.get(e.teacher_id);
    ws.getCell(rowIdx, 10).value = pr ? round2(pr.weeklyPrep) : 0;
    gradeCols.forEach(({ grade, col }) => {
      const pg = pr?.perGrade.get(grade);
      ws.getCell(rowIdx, col).value = pg ? round2(pg.monthly) : null;
    });
    // 课时合计 = 分段折算课时(B~I) + 分年级月备课量(K~M)；备课数(J)不计入课时合计。
    ws.getCell(rowIdx, totalCol).value = { formula: `SUM(B${rowIdx}:I${rowIdx},K${rowIdx}:M${rowIdx})` };
  }

  // 溢出合并时，把第 4 段表头改为「分段4及以后」提示财务该段含多周
  if (overflow) {
    ws.getCell(2, 5).value = '分段4及以后总课时';
  }

  // 清空超出实际教师数的预置数据行（R(3+n) ~ R68）
  const lastDataRow = START + teachers.length - 1;
  clearRange(ws, lastDataRow + 1, 'A', START + TPL_CAPACITY - 1, 'N');

  // 合计行 R69 引用范围收缩到实际数据行；备课量列也求和
  const totRow = START + TPL_CAPACITY; // R69
  const tot = ws.getRow(totRow);
  const totCols = ['B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', ...gradeCols.map((g) => colName(g.col)), colName(totalCol)];
  for (const col of totCols) {
    tot.getCell(col).value = { formula: `SUM(${col}${START}:${col}${lastDataRow})` };
  }
}
function fillSheet11(wb, { teachers, s03, s04, s05, s06, off, ctx }) {
  const ws = wb.getWorksheet('11_金额汇总');
  const START = 2; // 数据区 R2 起
  const TPL_CAPACITY = 66; // 模板预置 66 行（R2~R67），合计行 R68
  writeRows(ws, START, 'A', teachers.map((e) => [e.teacher_name]));
  // B 列名随午练口径：按次计酬含「午练+晚练+晚晚练」；折算型午练不计钱、EA 列只含「晚练+晚晚练」。
  const wulianIsCoef = ctx.periodTypeCoefs.has('午练');
  ws.getCell(1, 2).value = wulianIsCoef ? '晚练+晚晚练补贴' : '午练+晚练+晚晚练补贴';
  ws.getCell(2, 12).value = wulianIsCoef
    ? 'B ← 03_早午晚 EA 列（晚练 + 晚晚练金额）'
    : 'B ← 03_早午晚 EA 列（午练 + 晚练 + 晚晚练金额）';

  // 跨表 SUMIF 引用列随 03/04/05/06 扩列而右移，不能用模板写死的 DT/EA/AF/AN，改用各表返回的新列号
  const dtCol = s03?.totalAmountCol ?? 'EA'; // 03 总金额列
  const afCol = s04?.sumCol ?? 'AF';          // 04 合计列
  const anCol = s06?.totalCol ?? 'AN';        // 06 总计列
  const ahCol = s05?.sumCol ?? 'AH';          // 05 合计列

  // 列 -> 是否关闭（关闭则置 0，避免引用已删除的表）
  const colOff = {
    2: off.has('03_早午晚'),   // B 早午晚
    3: off.has('06_周末补课'), // C 周末补课
    4: off.has('04_坐班答疑'), // D 坐班答疑
    5: off.has('05_值日'),     // E 值日
    6: off.has('08_私人定制'), // F 私人定制
    7: off.has('09_竞赛培优'), // G 竞赛补贴
  };

  teachers.forEach((e, i) => {
    const rowIdx = START + i;
    const name = e.teacher_name;
    // B 早午晚金额 = SUMIF(03 表 A列教师 → 总金额列)
    ws.getCell(rowIdx, 2).value = colOff[2] ? 0 : { formula: `SUMIF('03_早午晚'!$A$5:$A$61,${JSON.stringify(name)},'03_早午晚'!$${dtCol}$5:$${dtCol}$61)` };
    // C 周末补课金额 = SUMIF(06 表 A列教师 → 总计列)
    ws.getCell(rowIdx, 3).value = colOff[3] ? 0 : { formula: `SUMIF('06_周末补课'!$A$4:$A$60,${JSON.stringify(name)},'06_周末补课'!$${anCol}$4:$${anCol}$60)` };
    // D 坐班答疑金额 = SUMIF(04 表 A列教师 → 合计列)
    ws.getCell(rowIdx, 4).value = colOff[4] ? 0 : { formula: `SUMIF('04_坐班答疑'!$A$4:$A$60,${JSON.stringify(name)},'04_坐班答疑'!$${afCol}$4:$${afCol}$60)` };
    // E 值日金额 = SUMIF(05 表 C列姓名 → 合计列)
    ws.getCell(rowIdx, 5).value = colOff[5] ? 0 : { formula: `SUMIF('05_值日'!$C$5:$C$27,${JSON.stringify(name)},'05_值日'!$${ahCol}$5:$${ahCol}$27)` };
    // F 私人定制 / G 竞赛补贴：模板预置 SUMIF 引用 08/09 表，关闭时置 0 覆盖
    if (colOff[6]) ws.getCell(rowIdx, 6).value = 0;
    if (colOff[7]) ws.getCell(rowIdx, 7).value = 0;
  });

  // 清空超出实际教师数的预置数据行
  const lastDataRow = START + teachers.length - 1;
  clearRange(ws, lastDataRow + 1, 'A', START + TPL_CAPACITY - 1, 'L');
  // 合计行 R68 引用范围收缩
  const totRow = START + TPL_CAPACITY; // R68
  const tot = ws.getRow(totRow);
  for (const col of ['B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J']) {
    tot.getCell(col).value = { formula: `SUM(${col}${START}:${col}${lastDataRow})` };
  }
}

// ===== 12 财务汇总表：数据驱动重建（删模板底稿，摆脱预置 56 行/45 列）=====
function fillSheet12(wb, { teachers, fin, rows, ctx, cfg }) {
  const old = wb.getWorksheet('12_财务汇总表');
  if (old) wb.removeWorksheet(old.id);
  const ws = wb.addWorksheet('12_财务汇总表');

  const { cols } = buildSheet12Cols(ctx, rows);
  const renderCols = sheet12RenderCols(cols);

  // 表头
  let r = renderHeader(ws, 1, renderCols);

  // 数据行（斑马纹）
  teachers.forEach((e, i) => {
    const values = cols.map((col, j) => {
      let v = sheet12Value(e, col);
      if (col.kind === 'seq') v = i + 1;
      return v;
    });
    renderRow(ws, r, renderCols, values, { zebra: i % 2 === 1 });
    r++;
  });

  // 合计行：数值列写 SUM 公式，name/note 留空
  const totalRow = r;
  const sumCols = [];
  const fixed = {};
  cols.forEach((col, i) => {
    if (col.kind !== 'seq' && col.kind !== 'name' && col.kind !== 'note') sumCols.push(i);
    else fixed[i] = col.kind === 'seq' ? '合计' : '';
  });
  renderTotal(ws, totalRow, renderCols, { sumCols, fixed });
  r = totalRow + 1;

  // 冻结 + 筛选
  freezeAndFilter(ws, renderCols);

  // 签字栏 + 备注
  r += 1;
  const sign = cfg || {};
  const signs = [
    ['制表人（教务员）：', sign.sign_maker || ''],
    ['审核人（教务主任）：', sign.sign_reviewer || ''],
    ['财务复核：', sign.sign_finance || ''],
    ['校长审批：', sign.sign_principal || ''],
  ];
  for (const [label, name] of signs) {
    ws.getCell(r, 1).value = label;
    ws.getCell(r, 2).value = name;
    r += 1;
  }
  if (sign.remark) {
    r += 1;
    ws.getCell(r, 1).value = '备注：';
    for (const line of String(sign.remark).split('\n')) {
      r += 1;
      ws.getCell(r, 1).value = line;
    }
  }

  return { totalRow };
}

// ===== 13 课酬明细：数据驱动重建（逐条一行，摆脱预置 30 行）=====
function fillSheet13(wb, { allRows, ctx }) {
  const old = wb.getWorksheet('13_课酬明细');
  if (old) wb.removeWorksheet(old.id);
  const ws = wb.addWorksheet('13_课酬明细');

  const cols = [
    { title: '日期', kind: 'date', width: 11 },
    { title: '教师', kind: 'text', width: 12 },
    { title: '班级', kind: 'text', width: 14 },
    { title: '学科', kind: 'text', width: 8 },
    { title: '节次', kind: 'text', width: 6 },
    { title: '类型', kind: 'text', width: 10 },
    { title: '时段', kind: 'text', width: 10 },
    { title: '来源', kind: 'text', width: 9 },
    { title: '原教师', kind: 'text', width: 10 },
    { title: '状态', kind: 'text', width: 8 },
    { title: '折算课时', kind: 'num', width: 9 },
    { title: '课酬(元)', kind: 'money', width: 10 },
  ];
  let r = renderHeader(ws, 1, cols);

  const srcLabel = { schedule: '课表', adjust: '代课/调课', extra: '加课', qna: '申报', course: '个人课务' };
  allRows.forEach((row, i) => {
    let weighted = 0, pay = 0;
    if (!row.cancelled) {
      const w = computePay(ctx, { ...row, count: row.unit_count ?? 1 });
      weighted = w.weighted; pay = w.pay;
    }
    const values = [
      utcDate(row.date),
      row.teacher_name, row.class_name, row.subject ?? '', row.period_no > 0 ? String(row.period_no) : '—',
      row.period_type, row.term, srcLabel[row.source] || row.source,
      (row.source === 'adjust' ? row.parent_teacher_name : '') || '',
      row.cancelled ? '已停课' : '', round2(weighted), round2(pay),
    ];
    renderRow(ws, r, cols, values, { zebra: i % 2 === 1 });
    r++;
  });

  // 合计行：金额/折算课时求和
  const totalRow = r;
  renderTotal(ws, totalRow, cols, { sumCols: [10, 11] });
  freezeAndFilter(ws, cols);
}

// ===== 14 勾稽校验：纯 JS 值填充（不依赖跨表 SUMIF / IF 公式）=====
// 财务第一眼看的表：明细课酬之和 是否等于 汇总课酬合计，附按来源/年级/学科交叉汇总。
// 值全部由 fin.totals 与 allRows 遍历算出，与 /financial-check 端点同口径，天然对平。
function fillSheet14(wb, { allRows, ctx, fin, fromDate, toDate, detailPay, balanced, dedupeCount }) {
  // 删除模板原表，重建为数据驱动表
  const old = wb.getWorksheet('14_勾稽校验');
  if (old) wb.removeWorksheet(old.id);
  const ws = wb.addWorksheet('14_勾稽校验');

  const summaryPay = round2(fin.totals.pay_total);
  const diff = round2(detailPay - summaryPay);
  const set = (r, c, v, opts = {}) => {
    const cell = ws.getCell(r, c);
    cell.value = v;
    if (opts.font) cell.font = { name: TOKENS.font, size: 10, ...opts.font };
    if (opts.fill) cell.fill = opts.fill;
    if (opts.align) cell.alignment = { vertical: 'middle', ...opts.align };
    if (opts.bold) cell.font = { name: TOKENS.font, size: 10, bold: true, ...(opts.font || {}) };
    if (opts.numFmt) cell.numFmt = opts.numFmt;
    cell.border = { top: { style: 'thin', color: { argb: TOKENS.border } }, left: { style: 'thin', color: { argb: TOKENS.border } }, bottom: { style: 'thin', color: { argb: TOKENS.border } }, right: { style: 'thin', color: { argb: TOKENS.border } } };
  };
  const section = (r, text) => {
    ws.mergeCells(r, 1, r, 3);
    set(r, 1, text, { bold: true, font: { size: 12, color: { argb: TOKENS.primaryDeep } } });
    return r + 1;
  };
  const kv = (r, k, v, opts = {}) => { set(r, 1, k, { bold: true }); ws.mergeCells(r, 2, r, 3); set(r, 2, v, opts); return r + 1; };
  const kvMoney = (r, k, v) => { set(r, 1, k); set(r, 2, v, { numFmt: '#,##0.00' }); set(r, 3, '元', { font: { color: { argb: TOKENS.goldInk } } }); return r + 1; };

  let r = 1;
  // 标题
  ws.mergeCells(r, 1, r, 3);
  set(r, 1, '课酬勾稽校验', { bold: true, font: { size: 16, color: { argb: TOKENS.primaryDeep } } });
  ws.getRow(r).height = 26;
  r += 2;
  r = kv(r, '统计区间', `${fromDate} ~ ${toDate}`);
  r = kv(r, '生成时间', localDateTimeNow());
  r += 1;

  // 一、金额勾稽
  r = section(r, '一、金额勾稽（明细 = 汇总）');
  r = kvMoney(r, '明细逐条课酬之和', detailPay);
  r = kvMoney(r, '汇总课酬合计', summaryPay);
  // 结论色块
  const verdict = balanced ? '✓ 一致' : '✗ 不一致';
  set(r, 1, '结论', { bold: true });
  set(r, 2, balanced ? (diff === 0 ? '✓ 明细 = 汇总，金额对平' : `✓ 一致`) : `差额 ${diff} 元，请核对明细与汇总`, {
    bold: true,
    font: { size: 12, color: { argb: balanced ? 'FF2E8B57' : 'FFC0392B' } },
    fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: balanced ? 'FFE7F4EC' : 'FFFBE0E8' } },
  });
  ws.mergeCells(r, 2, r, 3);
  r += 2;

  // 二、按课酬来源小计（计钱类型）
  r = section(r, '二、按课酬来源小计（计钱）');
  const srcRows = [];
  for (const t of fin.typeColumns) {
    const pay = round2(fin.totals.typePays[t]);
    if (pay) srcRows.push([`${t}（按次计酬）`, pay]);
  }
  for (const t of fin.termColumns) {
    const pay = round2(fin.totals.termPays[t]);
    if (pay) srcRows.push([`${t}（非规时段）`, pay]);
  }
  // 手工课酬类型
  for (const t of fin.manualColumns) {
    const pay = round2(fin.totals.manualPays[t]);
    if (pay) srcRows.push([`${t}（手工课酬）`, pay]);
  }
  if (srcRows.length === 0) {
    r = kv(r, '（无计钱课务）', '');
  } else {
    for (const [k, v] of srcRows) r = kvMoney(r, k, v);
  }
  r += 1;

  // 三、按年级 / 学科交叉汇总
  const byGrade = new Map();
  const bySubject = new Map();
  for (const rr of allRows) {
    if (rr.cancelled) continue;
    const { pay } = computePay(ctx, { ...rr, count: rr.unit_count ?? 1 });
    if (!pay) continue;
    const g = rr.class_grade || '未分年级';
    const s = rr.subject || '未填学科';
    byGrade.set(g, round2((byGrade.get(g) || 0) + pay));
    bySubject.set(s, round2((bySubject.get(s) || 0) + pay));
  }
  r = section(r, '三、按年级小计（金额）');
  for (const [g, v] of [...byGrade.entries()].sort((a, b) => a[0].localeCompare(b[0], 'zh'))) r = kvMoney(r, g, v);
  r += 1;
  r = section(r, '四、按学科小计（金额）');
  for (const [s, v] of [...bySubject.entries()].sort((a, b) => a[0].localeCompare(b[0], 'zh'))) r = kvMoney(r, s, v);
  r += 1;

  // 去重提示
  if (dedupeCount > 0) {
    ws.mergeCells(r, 1, r, 3);
    set(r, 1, `说明：本次导出已自动去重 ${dedupeCount} 条「同天多次答疑/晚自习」重复计酬（保留答疑优先、金额最高的一条）。`, {
      font: { italic: true, color: { argb: 'FF888888' } },
    });
  }

  ws.columns = [{ width: 26 }, { width: 22 }, { width: 8 }];
  return { detailPay, summaryPay, balanced };
}

// ===== 15 口径参数：从系统字典写值 + 返回「项目名 → 行号」映射 =====
// 供其它表公式运行时定位 15 表行号（去硬编码 $C$14/$C$18 等）。
function fillSheet15(wb, { ctx }) {
  const ws = wb.getWorksheet('15_口径参数');

  // 先扫模板既有行，建「项目名 → 行号」映射（B 列=项目名）
  const rowMap = new Map();
  for (let r = 1; r <= ws.rowCount; r++) {
    const b = ws.getCell(r, 2).value;
    if (typeof b === 'string' && b.trim()) rowMap.set(b.trim(), r);
  }

  // 系统字典 → 15 表「项目名」的取值（显式命名，避免碰运气）
  const assigns = new Map();
  // 按次计酬类型：项目名 = 类型名（晚自习/答疑/晚练/晚晚练/一对一/一对二/一对多/午练）
  for (const [name, pay] of ctx.periodTypePays.entries()) assigns.set(name, pay);
  // 折算类型：项目名 = 类型名（早自习/竞赛/培优/监考·标准/监考·加时/监考·长时）
  for (const [name, coef] of ctx.periodTypeCoefs.entries()) assigns.set(name, coef);
  // 折算系数区的「竞赛折算」别名（模板 B 列写「竞赛折算」，字典名是「竞赛」）
  const aliasCoef = {
    '早自习': '早自习折算',
    '竞赛': '竞赛折算',
    '培优': '培优折算',
  };
  for (const [src, dst] of Object.entries(aliasCoef)) {
    const v = ctx.periodTypeCoefs.get(src);
    if (v != null) assigns.set(dst, v);
  }
  // 分年级覆盖价（答疑@高一=100 等）→ 追加到 15 表（项目名 = `${type}@${grade}`）
  for (const [type, gmap] of ctx.periodTypeGradePays.entries()) {
    for (const [grade, pay] of gmap.entries()) assigns.set(`${type}@${grade}`, pay);
  }
  // 备课量参数：满班基准/小班门槛/扣减基数/折算比例（与 computePrepWorkload 同源，保证 15 表与计算一致）
  assigns.set('满班基准', prepSetting('prep_full_class_size', 21));
  assigns.set('小班门槛', prepSetting('prep_small_class', 10));
  assigns.set('扣减基数', prepSetting('prep_deduct_base', 22));
  assigns.set('折算比例', prepSetting('prep_ratio', 0.5));

  // 写值：已有行覆盖 C 列；缺失行追加（A=类别、B=项目名、C=取值）
  const insRow = (name, val) => {
    const r = ws.rowCount + 1;
    ws.getCell(r, 1).value = '备课工作量'; // 类别
    ws.getCell(r, 2).value = name;
    ws.getCell(r, 3).value = val;
    rowMap.set(name, r);
    return r;
  };
  for (const [name, val] of assigns.entries()) {
    const r = rowMap.get(name);
    if (r) ws.getCell(r, 3).value = val;
    else insRow(name, val);
  }
  // 清理模板残留的「备课倍数」（旧公式写死 3，现 N=动态上课周数，已不引用；置空并标注）
  const oldMult = rowMap.get('备课倍数');
  if (oldMult) ws.getCell(oldMult, 3).value = null;
  // 清理模板残留的「档位1/2/3」（04 表已改按系统单价直接计酬，不再用写死档位）
  for (const t of ['档位1', '档位2', '档位3']) {
    const rr = rowMap.get(t);
    if (rr) ws.getCell(rr, 3).value = null;
  }

  return rowMap;
}

// ===== 16 课务更正：区间内生效的更正单明细（教师/类型/被更正日期/差额/原因/生效日期） =====
function fillSheet16(wb, { fromDate, toDate }) {
  const ws = wb.addWorksheet('16_课务更正');
  // 表头样式
  const headerFill = { type: 'pattern', pattern: 'solid', fgColor: { argb: TOKENS.primaryDark } };
  const headerFont = { bold: true, color: { argb: 'FFFFFFFF' } };
  const thinBorder = { style: 'thin', color: { argb: TOKENS.border } };
  const border = { top: thinBorder, left: thinBorder, bottom: thinBorder, right: thinBorder };

  // 查询：生效日期落在区间内的已生效更正单
  const rows = db.prepare(`
    SELECT c.*, t.name AS teacher_name
    FROM correction_orders c
    LEFT JOIN teachers t ON t.id = c.teacher_id
    WHERE c.status = 'approved' AND c.effective_date >= ? AND c.effective_date <= ?
    ORDER BY c.effective_date, c.id`).all(fromDate, toDate);

  const headers = ['序号', '教师', '课务类型', '时段', '被更正日期', '节数差额', '课酬差额(元)', '生效日期', '更正原因'];
  headers.forEach((h, i) => {
    const cell = ws.getCell(1, i + 1);
    cell.value = h;
    cell.fill = headerFill;
    cell.font = headerFont;
    cell.border = border;
    cell.alignment = { vertical: 'middle', horizontal: 'center' };
  });

  rows.forEach((c, idx) => {
    const r = idx + 2;
    const vals = [
      idx + 1,
      c.teacher_name || '-',
      c.period_type,
      c.term || '常规',
      c.date,
      c.delta_count > 0 ? `+${c.delta_count}` : c.delta_count,
      c.delta_pay > 0 ? `+${c.delta_pay}` : c.delta_pay,
      c.effective_date,
      c.reason,
    ];
    vals.forEach((v, i) => {
      const cell = ws.getCell(r, i + 1);
      cell.value = v;
      cell.border = border;
      cell.alignment = { vertical: 'middle' };
    });
  });

  // 列宽
  ws.columns = [
    { width: 6 }, { width: 12 }, { width: 12 }, { width: 12 }, { width: 14 },
    { width: 10 }, { width: 14 }, { width: 14 }, { width: 40 },
  ];

  // 合计行
  if (rows.length > 0) {
    const totalRow = rows.length + 2;
    const t1 = ws.getCell(totalRow, 4);
    t1.value = '合计';
    t1.font = { bold: true };
    t1.border = border;
    const t2 = ws.getCell(totalRow, 5);
    t2.value = { formula: `SUM(E2:E${totalRow - 1})` };
    t2.border = border;
    t2.font = { bold: true };
    const t3 = ws.getCell(totalRow, 6);
    t3.value = { formula: `SUM(F2:F${totalRow - 1})` };
    t3.border = border;
    t3.font = { bold: true };
  } else {
    const cell = ws.getCell(2, 1);
    cell.value = '本区间无课务更正';
    cell.font = { italic: true, color: { argb: 'FF888888' } };
  }
}
