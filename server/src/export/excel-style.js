// ===== 共享 Excel 样式模块（财务审核包 / 收费导出包共用）=====
// 从 payroll-pack.js 抽出：设计令牌 + 表渲染器 + 通用辅助函数。
// 保证所有导出的 Excel 视觉一致（墨绿 + 琥珀金，与网页端同源）。

// ===== 设计令牌 =====
export const TOKENS = {
  primary: 'FF167D6F', primaryDark: 'FF0F5F54', primaryDeep: 'FF0A3F38',
  primarySoft: 'FFEEF4F2', zebra: 'FFF7FAF9',
  gold: 'FFC9A24B', goldSoft: 'FFF6EFDD', goldInk: 'FF9A7C35',
  onAccent: 'FFFFFFFF',
  border: 'FFB0B0B0',
  font: '微软雅黑',
};

export const STYLE = {
  headerFill: { type: 'pattern', pattern: 'solid', fgColor: { argb: TOKENS.primary } },
  headerFont: { name: TOKENS.font, bold: true, color: { argb: TOKENS.onAccent }, size: 10 },
  totalFill: { type: 'pattern', pattern: 'solid', fgColor: { argb: TOKENS.primarySoft } },
  totalFont: { name: TOKENS.font, bold: true, color: { argb: TOKENS.primaryDark }, size: 10 },
  DATE_FMT: 'yyyy-mm-dd',
  DATE_WIDTH: 11,
};

export function styleHeader(cell) {
  cell.fill = STYLE.headerFill;
  cell.font = STYLE.headerFont;
  cell.alignment = { vertical: 'middle', horizontal: 'center' };
}

export function styleTotal(cell) {
  cell.fill = STYLE.totalFill;
  cell.font = STYLE.totalFont;
  cell.alignment = { vertical: 'middle', horizontal: 'center' };
}

// ===== 通用表渲染器 =====
const NUM_FMT = { num: '0.00', money: '#,##0.00', int: '0' };
function colAlign(kind) {
  if (kind === 'num' || kind === 'money') return { vertical: 'middle', horizontal: 'right' };
  if (kind === 'seq' || kind === 'date') return { vertical: 'middle', horizontal: 'center' };
  return { vertical: 'middle', horizontal: 'left' };
}
function colNumFmt(kind) { return kind === 'money' ? NUM_FMT.money : kind === 'num' ? NUM_FMT.num : kind === 'date' ? STYLE.DATE_FMT : undefined; }

export function renderHeader(ws, row, columns) {
  columns.forEach((c, i) => {
    const cell = ws.getCell(row, i + 1);
    cell.value = c.title;
    styleHeader(cell);
    if (c.width) ws.getColumn(i + 1).width = c.width;
  });
  return row + 1;
}

export function renderRow(ws, row, columns, values, { zebra } = {}) {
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

export function renderTotal(ws, row, columns, { label = '合计', sumCols = [], fixed = {} } = {}) {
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

export function freezeAndFilter(ws, columns) {
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: columns.length } };
}

// ===== 通用辅助 =====
export function colIndex(letters) { let n = 0; for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64); return n; }
export function colName(n) { let s = ''; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; }

export function localDateTimeNow() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function utcDate(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

export function utcDateTime(dateStr, timeStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  let h = 0, min = 0;
  const t = /^(\d{1,2}):(\d{2})$/.exec(String(timeStr ?? '').trim());
  if (t) { h = Number(t[1]); min = Number(t[2]); }
  return new Date(Date.UTC(y, m - 1, d, h, min));
}

export function minutesBetween(startTime, endTime) {
  const toMin = (t) => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(t ?? '').trim()); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
  const s = toMin(startTime), e = toMin(endTime);
  if (s == null || e == null || e <= s) return null;
  return e - s;
}
