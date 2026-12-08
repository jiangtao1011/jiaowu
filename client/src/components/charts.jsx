import React from 'react';
import { PieChart, Pie, Cell, BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, Legend, LabelList, ScatterChart, Scatter, ZAxis, ReferenceLine, CartesianGrid } from 'recharts';

// ===== 图表统一色板（与设计令牌主色协调）=====
export const CHART_COLORS = ['#167d6f', '#3b5bdb', '#e8590c', '#7a4fb0', '#2e8b57', '#b0731f', '#c0392b', '#0f5f54'];

// SVG 的 fill 属性不支持 CSS 变量（var(--xxx)），渲染会变黑。
// 这里把 var(--token) 解析成实际颜色值，供 recharts 的 Cell/Bar 使用。
const _colorCache = {};
function resolveColor(c) {
  if (typeof c !== 'string' || !c.startsWith('var(')) return c;
  if (_colorCache[c]) return _colorCache[c];
  try {
    const name = c.slice(4, -1).trim();
    const el = document.createElement('div');
    el.style.color = `var(${name})`;
    document.body.appendChild(el);
    const computed = getComputedStyle(el).color;
    el.remove();
    _colorCache[c] = computed;
    return computed;
  } catch {
    return '#167d6f';
  }
}

// ===== KPI 指标卡：左侧色条 + 大号数字 + 标签 =====
export function KpiCard({ value, label, to, color = 'var(--primary)', icon }) {
  const body = (
    <div className="kpi-card">
      <span className="kpi-bar" style={{ background: color }} />
      {icon && <span className="kpi-icon">{icon}</span>}
      <div className="kpi-body">
        <div className="kpi-v">{value ?? '—'}</div>
        <div className="kpi-l">{label}</div>
      </div>
    </div>
  );
  if (to) return <a href={to} className="kpi-link">{body}</a>;
  return body;
}

// ===== 环形图（≤5 类用）=====
// data: [{ name, value }]；centerLabel: { value, label } 显示在环心；unit: tooltip 数值单位
export function DonutChart({ data, colors = CHART_COLORS, height = 220, centerLabel, unit = '条' }) {
  if (!data || data.length === 0) return <ChartEmpty />;
  return (
    <div className="chart-wrap donut-wrap" style={{ height, position: 'relative' }}>
      <ResponsiveContainer width="100%" height="100%">
        <PieChart>
          <Pie data={data} dataKey="value" nameKey="name" innerRadius="58%" outerRadius="82%" paddingAngle={2} strokeWidth={0}>
            {data.map((entry, i) => (
              <Cell key={i} fill={resolveColor(colors[i % colors.length])} />
            ))}
          </Pie>
          <Tooltip formatter={(v, n) => [`${v} ${unit}`, n]} />
          <Legend verticalAlign="bottom" height={28} iconType="circle" />
        </PieChart>
      </ResponsiveContainer>
      {centerLabel && (
        <div className="donut-center">
          <div className="donut-center-v">{centerLabel.value}</div>
          <div className="donut-center-l">{centerLabel.label}</div>
        </div>
      )}
    </div>
  );
}

// ===== 横向条形（排行，适合达标率/覆盖率高亮异常）=====
// data: [{ name, value, color?, rawValue? }]，value 为 0-100 或任意数值
// rawValue 用于标签/tooltip 显示真实值（如 0 值用 value=2 占位宽度时，标签仍显示 0）
export function HBarChart({ data, height = 220, color = 'var(--primary)', maxValue, valueLabel, barSize = 16 }) {
  if (!data || data.length === 0) return <ChartEmpty />;
  const fmt = (v, entry) => {
    const real = entry?.payload?.rawValue ?? v;
    return valueLabel ? `${real}${valueLabel}` : real;
  };
  return (
    <div className="chart-wrap" style={{ height }}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} layout="vertical" margin={{ left: 4, right: 44, top: 4, bottom: 4 }}>
          <XAxis type="number" hide={!maxValue} domain={maxValue ? [0, maxValue] : [0, 'auto']} />
          <YAxis type="category" dataKey="name" width={110} tick={{ fontSize: 12, fill: 'var(--text-soft)' }} />
          <Tooltip formatter={(v, n, entry) => [fmt(v, entry), n]} />
          <Bar dataKey="value" radius={[0, 6, 6, 0]} barSize={barSize}>
            {data.map((entry, i) => (
              <Cell key={i} fill={resolveColor(entry.color || color)} />
            ))}
            {valueLabel && <LabelList dataKey="rawValue" position="right" formatter={(v) => `${v ?? 0}${valueLabel}`} style={{ fontSize: 12, fill: 'var(--text-soft)', fontWeight: 600 }} />}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

// ===== 横向堆积条（类型构成，多类友好，图例 + 百分比）=====
// data: [{ name, value }]
export function StackedBar({ data, colors = CHART_COLORS, height = 200 }) {
  if (!data || data.length === 0) return <ChartEmpty />;
  const total = data.reduce((s, d) => s + (d.value || 0), 0);
  const pct = (v) => (total ? Math.round((v / total) * 100) : 0);
  return (
    <div className="stacked-bar">
      <div className="sb-track">
        {data.map((d, i) => (
          <div key={i} className="sb-seg" style={{ width: `${pct(d.value)}%`, background: colors[i % colors.length] }} title={`${d.name} ${d.value} 节 (${pct(d.value)}%)`} />
        ))}
      </div>
      <div className="sb-legend">
        {data.map((d, i) => (
          <div key={i} className="sb-legend-item">
            <span className="sb-dot" style={{ background: colors[i % colors.length] }} />
            <span className="sb-name">{d.name}</span>
            <span className="sb-val">{d.value} 节 · {pct(d.value)}%</span>
          </div>
        ))}
      </div>
    </div>
  );
}

// ===== 空态 =====
export function ChartEmpty({ text = '暂无数据' }) {
  return <div className="chart-empty">{text}</div>;
}

// ===== 备课组达标气泡图 =====
// X=组平均分（连续），Y=组达标率（离散三档，数据层已做蜂群 Y 向错开），气泡大小=平均分
// 达标线画在 X 轴（平均分 = passLine 的垂直线）
// data: [{ name, x: 平均分, y: 达标率, z: 平均分, rawX, rawY, color? }]
export function BubbleChart({ data, passLine = 90, height = 200 }) {
  if (!data || data.length === 0) return <ChartEmpty />;
  const renderShape = (props) => {
    const { cx, cy, payload } = props;
    // 气泡半径 5~13：保留「大小=分值」语义
    const r = 5 + Math.max(0, (payload.z - 70)) * 0.3;
    const fill = resolveColor(payload.color || CHART_COLORS[0]);
    return <circle cx={cx} cy={cy} r={r} fill={fill} fillOpacity={0.45} stroke={fill} strokeOpacity={0.8} strokeWidth={1} />;
  };
  return (
    <div className="chart-wrap" style={{ height }}>
      <ResponsiveContainer width="100%" height="100%">
        <ScatterChart margin={{ left: 8, right: 24, top: 10, bottom: 28 }}>
          <CartesianGrid strokeDasharray="3 3" />
          <XAxis
            type="number" dataKey="x" name="平均分"
            domain={[70, 100]}
            label={{ value: '组平均分', position: 'insideBottom', offset: -14, fontSize: 12, fill: 'var(--text-soft)' }}
            tick={{ fontSize: 12, fill: 'var(--muted)' }}
          />
          <YAxis
            type="number" dataKey="y" name="达标率"
            domain={[-40, 140]}
            ticks={[0, 50, 100]}
            label={{ value: '组达标率 %', angle: -90, position: 'insideLeft', fontSize: 12, fill: 'var(--text-soft)' }}
            tick={{ fontSize: 12, fill: 'var(--muted)' }}
          />
          <ReferenceLine x={passLine} stroke="var(--danger)" strokeDasharray="4 4" label={{ value: `达标线 ${passLine} 分`, position: 'top', fontSize: 11, fill: 'var(--danger)' }} />
          <Tooltip
            cursor={{ strokeDasharray: '3 3' }}
            content={({ active, payload }) => {
              if (!active || !payload || !payload.length) return null;
              const p = payload[0].payload;
              return (
                <div style={{ background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 8, padding: '8px 12px', fontSize: 12 }}>
                  <div style={{ fontWeight: 600 }}>{p.name}</div>
                  <div>平均分：{p.rawX ?? p.x}</div>
                  <div>达标率：{p.rawY ?? p.y}%</div>
                  {p._count > 1 && <div style={{ color: 'var(--muted)' }}>此处 {p._count} 个组</div>}
                </div>
              );
            }}
          />
          <Scatter data={data} shape={renderShape} isAnimationActive={false} />
        </ScatterChart>
      </ResponsiveContainer>
    </div>
  );
}

// ===== 骨架屏 =====
export function ChartSkeleton({ height = 200 }) {
  return <div className="chart-skeleton" style={{ height }} />;
}
