// ===== 学生收费导出包（对标财务审核包）=====
// 单文件多 sheet：封面目录（超链接）+ 收费汇总 + 逐笔明细 + 校验异常 + 口径说明。
// 复用 excel-style.js 的设计令牌与表渲染器，视觉与财务审核包一致。
import ExcelJS from 'exceljs';
import {
  TOKENS, STYLE, styleHeader, renderHeader, renderRow, renderTotal, freezeAndFilter, localDateTimeNow, utcDate,
} from './excel-style.js';

const round2 = (v) => Math.round((Number(v) || 0) * 100) / 100;

const STATUS_LABEL = { pending: '待审核', grade_approved: '待终审', approved: '已通过', rejected: '已驳回', withdrawn: '已撤回' };

const SHEET_DESC = {
  '收费汇总': '按类型 / 按老师 / 合计三块，看总收了多少钱、该发老师多少钱',
  '逐笔明细': '每笔收费一行，含学生名单与缴费、课酬两数',
  '校验异常': '逐笔勾稽「学生缴费 vs 老师课酬」的异常清单',
  '口径说明': '收费与校验的规则说明',
};

// 封面：抬头 + 区间 + 三个关键数字 + 超链接目录
function fillCover(wb, { fromDate, toDate, userName, header, s }) {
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

  ws.mergeCells(1, 1, 1, 3);
  set(1, 1, '学生收费汇总表', { font: { name: TOKENS.font, bold: true, size: 18, color: { argb: TOKENS.primaryDeep } }, align: center });
  ws.getRow(1).height = 30;

  ws.mergeCells(2, 1, 2, 3);
  set(2, 1, header || '课程中心', { font: { name: TOKENS.font, bold: true, size: 12, color: { argb: TOKENS.primaryDeep } }, align: center });

  let r = 4;
  const meta = [
    ['统计区间', `${fromDate || '不限'} ~ ${toDate || '不限'}`],
    ['填报人', userName || ''],
    ['生成日期', localDateTimeNow()],
  ];
  for (const [k, v] of meta) {
    set(r, 1, k, { font: labelFont });
    set(r, 2, v);
    ws.mergeCells(r, 2, r, 3);
    r++;
  }

  // 三个关键数字
  r += 1;
  const big = { name: TOKENS.font, bold: true, size: 16 };
  set(r, 1, '收费笔数', { font: labelFont });
  set(r, 2, s.totals.count, { font: big });
  set(r, 3, '学生缴费合计（元）', { font: labelFont, align: center });
  ws.mergeCells(r + 1, 1, r + 1, 2);
  set(r + 1, 1, `老师课酬合计 ${round2(s.totals.pay_total)} 元`, {
    font: { name: TOKENS.font, bold: true, size: 12, color: { argb: TOKENS.goldInk } },
  });
  ws.mergeCells(r + 1, 3, r + 1, 3);
  set(r + 1, 3, round2(s.totals.fee_total), { font: { ...big, color: { argb: TOKENS.goldInk } }, align: center });
  ws.getCell(r + 1, 3).numFmt = '#,##0.00';
  // 异常数色块
  r += 2;
  ws.mergeCells(r, 1, r, 3);
  set(r, 1, s.issues.length ? `✗ 发现 ${s.issues.length} 项异常待复核` : '✓ 无异常', {
    font: { name: TOKENS.font, bold: true, size: 12, color: { argb: s.issues.length ? 'FFC0392B' : 'FF2E8B57' } },
    fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: s.issues.length ? 'FFFBE0E8' : 'FFE7F4EC' } },
    align: center,
  });
  r += 2;

  // 目录
  const heads = ['#', '表', '说明'];
  heads.forEach((h, i) => set(r, i + 1, h, { font: { name: TOKENS.font, bold: true, color: { argb: TOKENS.onAccent }, size: 10 }, fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: TOKENS.primary } }, align: center }));
  r++;
  const sheets = ['收费汇总', '逐笔明细', '校验异常', '口径说明'];
  sheets.forEach((name, i) => {
    set(r, 1, i + 1, { align: center });
    set(r, 2, { formula: `HYPERLINK("#'${name}'!A1","${name}")` }, { font: linkFont });
    set(r, 3, SHEET_DESC[name] || '');
    r++;
  });

  ws.columns = [{ width: 5 }, { width: 22 }, { width: 56 }];
  return ws;
}

// 收费汇总 sheet：按类型 + 按老师 + 合计
function fillSummary(wb, { s }) {
  const ws = wb.addWorksheet('收费汇总');
  // 按类型
  const typeCols = [
    { title: '类型', kind: 'text', width: 14 },
    { title: '笔数', kind: 'num', width: 8 },
    { title: '学生缴费（元）', kind: 'money', width: 15 },
    { title: '老师课酬（元）', kind: 'money', width: 15 },
  ];
  let r = 1;
  ws.mergeCells(r, 1, r, 4);
  ws.getCell(r, 1).value = '一、按类型汇总';
  ws.getCell(r, 1).font = { name: TOKENS.font, bold: true, size: 12, color: { argb: TOKENS.primaryDeep } };
  r++;
  r = renderHeader(ws, r, typeCols);
  s.byType.forEach((t, i) => { r = renderRow(ws, r, typeCols, [t.period_type, t.count, t.fee_total, t.pay_total], { zebra: i % 2 === 1 }); });

  // 按老师
  r += 1;
  ws.mergeCells(r, 1, r, 4);
  ws.getCell(r, 1).value = '二、按老师汇总';
  ws.getCell(r, 1).font = { name: TOKENS.font, bold: true, size: 12, color: { argb: TOKENS.primaryDeep } };
  r++;
  const teacherCols = [
    { title: '老师', kind: 'text', width: 14 },
    { title: '笔数', kind: 'num', width: 8 },
    { title: '学生缴费（元）', kind: 'money', width: 15 },
    { title: '老师课酬（元）', kind: 'money', width: 15 },
  ];
  r = renderHeader(ws, r, teacherCols);
  s.byTeacher.forEach((t, i) => { r = renderRow(ws, r, teacherCols, [t.teacher_name, t.count, t.fee_total, t.pay_total], { zebra: i % 2 === 1 }); });

  // 合计行
  renderTotal(ws, r, teacherCols, { label: '合计', sumCols: [1, 2, 3] });
  return ws;
}

// 逐笔明细 sheet
function fillDetail(wb, { s }) {
  const ws = wb.addWorksheet('逐笔明细');
  const cols = [
    { title: '日期', kind: 'date', width: 11 },
    { title: '类型', kind: 'text', width: 10 },
    { title: '老师', kind: 'text', width: 12 },
    { title: '学生名单', kind: 'text', width: 24 },
    { title: '学生数', kind: 'num', width: 8 },
    { title: '学生缴费（元）', kind: 'money', width: 14 },
    { title: '老师课酬（元）', kind: 'money', width: 14 },
    { title: '状态', kind: 'text', width: 10 },
    { title: '课程', kind: 'text', width: 22 },
  ];
  let r = renderHeader(ws, 1, cols);
  s.detail.forEach((d, i) => {
    r = renderRow(ws, r, cols, [utcDate(d.date), d.period_type, d.teacher_name, d.students, d.student_count, d.charge_amount, d.teacher_pay, STATUS_LABEL[d.status] || d.status, d.task_title], { zebra: i % 2 === 1 });
  });
  renderTotal(ws, r, cols, { label: '合计', sumCols: [5, 6] });
  freezeAndFilter(ws, cols);
  return ws;
}

// 校验异常 sheet
function fillIssues(wb, { s }) {
  const ws = wb.addWorksheet('校验异常');
  const cols = [
    { title: '级别', kind: 'text', width: 10 },
    { title: '说明', kind: 'text', width: 80 },
  ];
  let r = renderHeader(ws, 1, cols);
  if (s.issues.length === 0) {
    r = renderRow(ws, r, cols, ['—', '未发现异常']);
  } else {
    s.issues.forEach((it, i) => {
      const level = it.level === 'error' ? '错误' : it.level === 'warn' ? '警告' : '提示';
      r = renderRow(ws, r, cols, [level, it.msg], { zebra: i % 2 === 1 });
    });
  }
  return ws;
}

// 口径说明 sheet
function fillNotes(wb) {
  const ws = wb.addWorksheet('口径说明');
  const notes = [
    ['学生收费汇总 —— 口径说明'],
    [],
    ['1. 学生缴费 = 向家长收取的总金额；老师课酬 = 发给老师的金额，两者独立录入，差价即学校留存。'],
    ['2. 收费课不计折算课时，只计钱。'],
    ['3. 覆盖范围：竞赛、私人定制（一对一/一对二/一对多）的收费记录。'],
    ['4. 校验规则：'],
    ['   · 学生缴费为 0（可能漏录）'],
    ['   · 老师课酬为 0（可能漏录）'],
    ['   · 老师课酬 > 学生缴费（倒贴，需重点核对）'],
    ['   · 收费但未录学生名单'],
    ['   · 缴费不能按学生数整除（均摊有尾差）'],
  ];
  notes.forEach((line, i) => {
    ws.getCell(i + 1, 1).value = line[0];
    ws.getCell(i + 1, 1).font = { name: TOKENS.font, size: i === 0 ? 14 : 10, bold: i === 0, color: { argb: i === 0 ? TOKENS.primaryDeep : TOKENS.primaryDeep } };
  });
  ws.columns = [{ width: 90 }];
  return ws;
}

// 主入口：返回 xlsx Buffer
export async function buildFeePack({ fromDate, toDate, userName, header, summary }) {
  const wb = new ExcelJS.Workbook();

  // 封面目录（orderNo 0）
  const cover = fillCover(wb, { fromDate, toDate, userName, header, s: summary });
  cover.orderNo = 0;

  // 四个数据 sheet
  fillSummary(wb, { s: summary }).orderNo = 1;
  fillDetail(wb, { s: summary }).orderNo = 2;
  fillIssues(wb, { s: summary }).orderNo = 3;
  fillNotes(wb).orderNo = 4;

  return Buffer.from(await wb.xlsx.writeBuffer());
}
