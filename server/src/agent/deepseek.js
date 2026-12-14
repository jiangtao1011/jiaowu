// DeepSeek 调用（OpenAI 兼容接口），只做「意图理解」：把用户自然语言转成结构化工具调用参数。
// 安全原则：本模块只把「运行时上下文（今天日期、年级列表、教师姓名列表）+ 用户输入 + 工具 schema」发给模型，
// 不发送任何课时/课酬等业务数据。
import { db } from '../db.js';

const BASE_URL = process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com';
const MODEL = process.env.DEEPSEEK_MODEL || 'deepseek-chat';
const TIMEOUT_MS = 30000;

// 运行时上下文：让模型知道「今天」「有哪些年级/教师/时段」，避免瞎猜。
function buildRuntimeContext() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  const today = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  const year = d.getFullYear(), month = d.getMonth() + 1;
  const monthStart = `${year}-${p(month)}-01`;
  // 上月：月初回退
  const prev = new Date(year, month - 2, 1);
  const prevMonthStart = `${prev.getFullYear()}-${p(prev.getMonth() + 1)}-01`;
  const prevMonthEnd = `${year}-${p(month)}-00`.replace(/-00$/, '-01'); // 占位，下面用真实算法
  const lastDayPrev = new Date(year, month - 1, 0).getDate();
  const prevMonthEndReal = `${prev.getFullYear()}-${p(prev.getMonth() + 1)}-${p(lastDayPrev)}`;

  const grades = db.prepare("SELECT DISTINCT grade FROM classes WHERE grade IS NOT NULL AND grade != '' ORDER BY grade").all().map((r) => r.grade);
  const teacherNames = db.prepare('SELECT name FROM teachers WHERE active = 1 ORDER BY name').all().map((r) => r.name);
  const terms = db.prepare("SELECT DISTINCT term FROM schedules WHERE term IS NOT NULL AND term != ''").all().map((r) => r.term);
  const periodTypes = db.prepare("SELECT DISTINCT period_type FROM lesson_instances WHERE period_type IS NOT NULL AND period_type != '' ORDER BY period_type").all().map((r) => r.period_type);

  return {
    today,
    monthStart,
    prevMonthStart,
    prevMonthEnd: prevMonthEndReal,
    grades,
    teacherNames,
    terms,
    periodTypes,
  };
}

export const AGENT_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'gen_payroll_summary',
      description: '生成课时/课酬汇总表。用户要「课时汇总、课酬汇总、课时统计、工资、课酬表」，或「某老师的课时总数/课酬」时调用。',
      parameters: {
        type: 'object',
        properties: {
          from_date: { type: 'string', description: '开始日期 YYYY-MM-DD' },
          to_date: { type: 'string', description: '结束日期 YYYY-MM-DD' },
          group_by: { type: 'string', enum: ['teacher', 'grade', 'subject'], description: '汇总维度：按教师/按年级/按学科，默认按教师' },
          term: { type: 'string', description: '时段筛选，从上下文的时段列表里选，用户没说则留空' },
          teacher_name: { type: 'string', description: '若用户问的是某一位老师的课时/课酬（如「姜涛11月的课时」），填该老师姓名，从上下文教师列表精确匹配；若是全体汇总则留空' },
        },
        required: ['from_date', 'to_date'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'gen_schedule_table',
      description: '生成总课表。用户要「总课表、全校课表、某年级课表、年级总表」等（针对年级或全校）时调用。',
      parameters: {
        type: 'object',
        properties: {
          grade: { type: 'string', description: '年级，从上下文的年级列表里选；用户没指定则留空=全部年级' },
          term: { type: 'string', description: '时段，从上下文时段列表里选，默认常规' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'gen_teacher_schedule',
      description: '生成某位老师的个人课表（按星期×节次）。用户要「某老师/某教师的课表、排班」等针对具体教师时调用。',
      parameters: {
        type: 'object',
        properties: {
          teacher_name: { type: 'string', description: '老师姓名，必须从上下文的教师列表里精确匹配；若用户只说了姓氏或简称，选最可能的完整姓名' },
          term: { type: 'string', description: '时段，从上下文时段列表里选，默认常规' },
        },
        required: ['teacher_name'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'gen_text_report',
      description: '写一份文字总结材料（不是表格）。用户要「写总结、情况说明、文字报告、书面材料、课酬情况说明、检查考核总结」等时调用。',
      parameters: {
        type: 'object',
        properties: {
          report_type: { type: 'string', enum: ['payroll', 'inspection'], description: '总结类型：payroll=课酬/课时总结，inspection=常规检查考核总结' },
          from_date: { type: 'string', description: '开始日期 YYYY-MM-DD' },
          to_date: { type: 'string', description: '结束日期 YYYY-MM-DD' },
        },
        required: ['report_type', 'from_date', 'to_date'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'gen_teacher_detail',
      description: '生成某位老师某月（或区间）的课酬/课时「逐条明细」表。用户要「某老师的课酬明细、课时明细、逐条记录、每一节课」等（要看每一笔，不是汇总）时调用。',
      parameters: {
        type: 'object',
        properties: {
          teacher_name: { type: 'string', description: '老师姓名，从上下文教师列表精确匹配' },
          from_date: { type: 'string', description: '开始日期 YYYY-MM-DD' },
          to_date: { type: 'string', description: '结束日期 YYYY-MM-DD' },
        },
        required: ['teacher_name', 'from_date', 'to_date'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'gen_grade_teachers',
      description: '查询某个年级的教师名单（姓名+学科）。用户要「某年级有哪些老师、某年级的老师名单」时调用。',
      parameters: {
        type: 'object',
        properties: {
          grade: { type: 'string', description: '年级，从上下文年级列表里选' },
        },
        required: ['grade'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'gen_teacher_overview',
      description: '生成某位老师某月的综合概览：课时/课酬汇总 + 检查得分 + 教学业绩。用户要「某老师的情况、某老师的绩效、某老师这个月怎么样」等整体查询时调用。',
      parameters: {
        type: 'object',
        properties: {
          teacher_name: { type: 'string', description: '老师姓名，从上下文教师列表精确匹配' },
          from_date: { type: 'string', description: '开始日期 YYYY-MM-DD' },
          to_date: { type: 'string', description: '结束日期 YYYY-MM-DD' },
        },
        required: ['teacher_name', 'from_date', 'to_date'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'run_financial_check',
      description: '对某区间的课酬做勾稽校验：明细与汇总金额是否一致，以及无价类型、缺课酬标准、代课不对成、单人偏高。用户要「校验课酬、核对课酬、检查课酬有没有问题、财务对账」时调用。',
      parameters: {
        type: 'object',
        properties: {
          from_date: { type: 'string', description: '开始日期 YYYY-MM-DD' },
          to_date: { type: 'string', description: '结束日期 YYYY-MM-DD' },
          term: { type: 'string', description: '时段筛选，从上下文时段列表选；用户没说则留空' },
        },
        required: ['from_date', 'to_date'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'check_schedule_conflicts',
      description: '体检课表冲突：教师同节次撞课、班级同节次排多课、缺教师、缺科目。用户要「检查课表有没有冲突、课表体检、撞课、排课冲突」时调用。',
      parameters: {
        type: 'object',
        properties: {
          grade: { type: 'string', description: '年级，从上下文年级列表选；用户没说则留空=全部年级' },
          term: { type: 'string', description: '时段，从上下文时段列表选，默认常规' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'check_data_completeness',
      description: '体检基础数据完整性：缺学科的教师、缺课酬标准的教师、缺年级的班级、无上课记录的月份、未绑定账号的教师。用户要「检查数据是否完整、数据体检、缺什么数据、数据有没有问题」时调用。',
      parameters: {
        type: 'object',
        properties: {
          from_date: { type: 'string', description: '可选：开始日期，用于顺带检查该区间是否有上课记录' },
          to_date: { type: 'string', description: '可选：结束日期' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'ask_overview',
      description: '回答「今日/本周/系统概览」类问题：今天多少课、待审核的申报/回复、逾期任务、工作提醒、班级/教师/账号总数。用户要「今天有什么、待办、系统概况、现在有什么要处理」时调用。',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_lesson_records',
      description: '列出某个日期区间内的上课记录明细（逐条，不是汇总）。用户要「列出/查看 某时间段 某类型（早自习/晚自习/答疑/正课等）的记录、有哪些早自习、某老师某时间段的课」时调用。',
      parameters: {
        type: 'object',
        properties: {
          from_date: { type: 'string', description: '开始日期 YYYY-MM-DD' },
          to_date: { type: 'string', description: '结束日期 YYYY-MM-DD' },
          period_type: { type: 'string', description: '类型筛选：早自习/晚自习/答疑/午练/晚练/正课/竞赛/监考等，从上下文类型里选；用户没指定则留空=全部类型' },
          teacher_name: { type: 'string', description: '若用户问某位老师，填老师姓名（从上下文教师列表精确匹配）；否则留空' },
          grade: { type: 'string', description: '年级筛选，从上下文年级列表选；用户没指定则留空' },
        },
        required: ['from_date', 'to_date'],
      },
    },
  },
];

// 用 fetch 调 DeepSeek 的 chat.completions + tools
// 返回 { tool, args } 或 { tool: null, reply }
// context：可选的「上一轮对话结果摘要」，用于多轮追问（如「换成高二」时模型知道之前生成了课酬汇总）
export async function callDeepSeek(prompt, apiKey, context) {
  const ctx = buildRuntimeContext();
  let systemPrompt =
    '你是教务管理系统的智能助手。根据用户需求，调用合适的工具：既能生成课时/课酬/课表等材料，也能做课酬勾稽校验、课表冲突体检、数据完整性体检，还能回答今日待办与系统概览。\n' +
    '只输出工具调用，不要自己编造数据。如果用户需求不属于任何工具，不要调用工具，用普通回复说明能做什么。\n\n' +
    `当前日期：${ctx.today}\n` +
    `本月范围：${ctx.monthStart} ~ ${ctx.today}\n` +
    `上月范围：${ctx.prevMonthStart} ~ ${ctx.prevMonthEnd}\n` +
    `系统内的年级：${ctx.grades.join('、') || '（无）'}\n` +
    `系统内的时段：${ctx.terms.join('、') || '常规'}\n` +
    `系统内的课务类型：${ctx.periodTypes.join('、') || '（无）'}\n` +
    `系统内的教师姓名（共 ${ctx.teacherNames.length} 位）：${ctx.teacherNames.join('、')}\n\n` +
    '注意：日期必须填 YYYY-MM-DD；「这个月」= 本月范围，「上月」= 上月范围；年级、教师姓名、时段、课务类型都要从上面列表里取，不要臆造。';

  // 多轮：把上一轮的识别结果拼进上下文，让模型理解省略的追问
  if (context) {
    systemPrompt += `\n\n上一轮对话：\n${context}\n\n如果用户本轮是简短追问（如「按学科分」「换成高二」「只要晚自习」），请基于上一轮的工具和参数补充/修改，而不是当作全新需求。`;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: MODEL,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: prompt },
        ],
        tools: AGENT_TOOLS,
        tool_choice: 'auto',
        temperature: 0,
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`大模型调用失败（HTTP ${res.status}）${body ? '：' + body.slice(0, 200) : ''}`);
    }

    const data = await res.json();
    const msg = data.choices?.[0]?.message;
    if (msg?.tool_calls?.length) {
      const tc = msg.tool_calls[0];
      let args = {};
      try { args = JSON.parse(tc.function.arguments || '{}'); } catch { /* 解析失败用空 */ }
      return { tool: tc.function.name, args };
    }
    return { tool: null, reply: msg?.content || '' };
  } finally {
    clearTimeout(timer);
  }
}

// 让 DeepSeek 基于「统计摘要」写文字总结。这里接收的是后端算好的摘要（非明细），
// 返回一段正式、可读的文字材料（markdown 文本）。
export async function composeText(summary, instruction, apiKey) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: MODEL,
        messages: [
          {
            role: 'system',
            content:
              '你是教务管理系统的文字材料撰写助手。请根据下面提供的统计摘要，写一份正式、简洁、客观的文字总结材料。' +
              '使用规范的中文，分段落，适当使用小标题。不要编造摘要里没有的数据。',
          },
          { role: 'user', content: `撰写要求：${instruction}\n\n统计摘要：\n${summary}` },
        ],
        temperature: 0.3,
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`大模型调用失败（HTTP ${res.status}）${body ? '：' + body.slice(0, 200) : ''}`);
    }

    const data = await res.json();
    return data.choices?.[0]?.message?.content || '';
  } finally {
    clearTimeout(timer);
  }
}

