import React, { useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkBreaks from 'remark-breaks';
import api, { errMsg } from '../api.js';
import { useToast } from '../components/feedback.jsx';
import { DIRECTOR_ROLES } from '../roles.js';

const EXAMPLES = [
  '生成这个月的课酬汇总',
  '生成高一总课表',
  '生成徐卫华老师的课表',
  '写一份本月课酬情况说明',
  '校验这个月的课酬有没有问题',
  '检查课表有没有冲突',
  '检查一下数据是否完整',
  '今天有什么待办',
  '列出11月的早自习记录',
];

const pad = (n) => String(n).padStart(2, '0');
const todayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

// 生成内容打印版式：HTML 材料或 Markdown 报告，复用全局 .print-sheet 打印隔离
function PrintAgentSheet({ title, html, markdown }) {
  return (
    <div className="print-sheet print-agent">
      <div className="ps-head">
        <h1 className="ps-title">{title || 'AI 生成内容'}</h1>
        <div className="ps-sub">教务管理 · AI 助手</div>
      </div>
      <div className="ps-meta">打印日期：{todayStr()}</div>
      {html
        ? <div className="mat-html" dangerouslySetInnerHTML={{ __html: html }} />
        : <div className="md-preview"><ReactMarkdown remarkPlugins={[remarkGfm, remarkBreaks]}>{markdown || ''}</ReactMarkdown></div>}
    </div>
  );
}

export default function Assistant() {
  const toast = useToast();
  const [messages, setMessages] = useState(() => {
    try { return JSON.parse(localStorage.getItem('edu_agent_messages') || '[]'); } catch { return []; }
  });
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [configured, setConfigured] = useState(null); // null=加载中
  const [showConfig, setShowConfig] = useState(false);
  const [apiKey, setApiKey] = useState('');
  const [context, setContext] = useState(() => localStorage.getItem('edu_agent_context') || '');
  const [printMsg, setPrintMsg] = useState(null); // 待打印的消息 { title, html | markdown }
  const listRef = useRef(null);

  const user = JSON.parse(localStorage.getItem('edu_user') || '{}');
  const isDirector = DIRECTOR_ROLES.includes(user.role);

  const checkStatus = async () => {
    try {
      setConfigured((await api.get('/agent/status')).data.data.configured);
    } catch { setConfigured(false); }
  };
  useEffect(() => { checkStatus(); }, []);

  // 会话记忆：消息和上下文持久化到 localStorage（刷新恢复）
  useEffect(() => {
    try { localStorage.setItem('edu_agent_messages', JSON.stringify(messages.slice(-50))); } catch { /* 忽略 */ }
  }, [messages]);
  useEffect(() => {
    try { localStorage.setItem('edu_agent_context', context); } catch { /* 忽略 */ }
  }, [context]);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages, loading]);

  const send = async (text) => {
    const q = (text ?? input).trim();
    if (!q || loading) return;
    setInput('');
    setMessages((m) => [...m, { role: 'user', text: q }]);
    setLoading(true);
    try {
      const r = await api.post('/agent/query', { prompt: q, context: context || undefined });
      const d = r.data.data;
      if (d.kind === 'chat') {
        setMessages((m) => [...m, { role: 'assistant', text: d.reply }]);
      } else if (d.kind === 'text_report') {
        setMessages((m) => [...m, { role: 'assistant', report: d }]);
      } else if (d.kind === 'diagnosis') {
        setMessages((m) => [...m, { role: 'assistant', diagnosis: d }]);
        if (d.context) setContext(d.context);
      } else if (d.kind === 'pick') {
        // 歧义候选：渲染成可点击按钮
        setMessages((m) => [...m, { role: 'assistant', pick: d }]);
      } else {
        setMessages((m) => [...m, { role: 'assistant', material: d }]);
        if (d.context) setContext(d.context);
      }
    } catch (e) {
      const msg = errMsg(e);
      setMessages((m) => [...m, { role: 'assistant', text: msg, error: true }]);
      if (msg.includes('API Key') && isDirector) setShowConfig(true);
    } finally {
      setLoading(false);
    }
  };

  // 点选歧义候选：用完整姓名重新发一次（带回上一轮上下文）
  const pickCandidate = (name) => {
    send(`${name}老师`);
  };

  const download = async (msg) => {
    if (!msg.material?.download_token) return;
    try {
      const token = localStorage.getItem('edu_token');
      const res = await fetch(`/api/agent/download/${msg.material.download_token}`, { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) throw new Error('下载失败');
      const blob = await res.blob();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `${msg.material.title || '材料'}.xlsx`;
      a.click();
      URL.revokeObjectURL(a.href);
    } catch (e) { toast.error(errMsg(e)); }
  };

  // 打印生成的材料（HTML）或报告（Markdown）
  const printMsgItem = (msg) => {
    if (msg.material) setPrintMsg({ title: msg.material.title, html: msg.material.html });
    else if (msg.report) setPrintMsg({ title: msg.report.title, markdown: msg.report.text });
    else if (msg.diagnosis) setPrintMsg({ title: msg.diagnosis.title, html: msg.diagnosis.html });
  };

  const saveKey = async () => {
    if (!apiKey.trim()) return toast.error('请输入 API Key');
    try {
      await api.put('/agent/config', { api_key: apiKey.trim() });
      toast.success('已保存');
      setApiKey('');
      setShowConfig(false);
      checkStatus();
    } catch (e) { toast.error(errMsg(e)); }
  };

  return (
    <div>
      <div className="page-head">
        <h2 className="page-title">AI 助手</h2>
        <p className="page-sub">用自然语言生成课时汇总、总课表等材料</p>
      </div>

      <div className="card agent-card">
        <div className="agent-list" ref={listRef}>
          {messages.length === 0 && (
            <div className="agent-welcome">
              <div className="agent-welcome-ico">AI</div>
              <div className="agent-welcome-title">你好，我能帮你生成材料</div>
              <div className="agent-welcome-sub">试试下面这些，或直接描述你的需求</div>
              <div className="agent-examples">
                {EXAMPLES.map((e) => (
                  <button key={e} className="agent-example" onClick={() => send(e)}>{e}</button>
                ))}
              </div>
            </div>
          )}
          {messages.map((m, i) => (
            <div key={i} className={`agent-msg ${m.role}`}>
              {m.role === 'user' ? (
                <div className="agent-bubble user">{m.text}</div>
              ) : m.material ? (
                <div className="agent-material">
                  <div className="agent-material-head">
                    <span className="agent-material-title">{m.material.title}</span>
                    <div className="toolbar" style={{ marginBottom: 0, gap: 8 }}>
                      <button className="btn sm" onClick={() => printMsgItem(m)}>打印</button>
                      {m.material.download_token && <button className="btn sm primary" onClick={() => download(m)}>下载 Excel</button>}
                    </div>
                  </div>
                  <div className="agent-material-body mat-html" dangerouslySetInnerHTML={{ __html: m.material.html }} />
                </div>
              ) : m.report ? (
                <div className="agent-material agent-report">
                  <div className="agent-material-head">
                    <span className="agent-material-title">{m.report.title}</span>
                    <div className="toolbar" style={{ marginBottom: 0, gap: 8 }}>
                      <button className="btn sm" onClick={() => printMsgItem(m)}>打印</button>
                    </div>
                  </div>
                  <div className="agent-material-body md-preview">
                    <ReactMarkdown remarkPlugins={[remarkGfm, remarkBreaks]}>{m.report.text}</ReactMarkdown>
                  </div>
                </div>
              ) : m.diagnosis ? (
                <div className="agent-material">
                  <div className="agent-material-head">
                    <span className="agent-material-title">{m.diagnosis.title}</span>
                    <div className="toolbar" style={{ marginBottom: 0, gap: 8 }}>
                      <button className="btn sm" onClick={() => printMsgItem(m)}>打印</button>
                    </div>
                  </div>
                  <div className="agent-material-body mat-html" dangerouslySetInnerHTML={{ __html: m.diagnosis.html }} />
                </div>
              ) : m.pick ? (
                <div className="agent-material">
                  <div className="agent-material-head">
                    <span className="agent-material-title">请选择</span>
                  </div>
                  <div className="agent-material-body agent-pick">
                    <p className="muted" style={{ margin: '0 0 8px' }}>匹配到多位，请点选一位：</p>
                    <div className="agent-pick-list">
                      {m.pick.candidates.map((name) => (
                        <button key={name} className="agent-example" onClick={() => pickCandidate(name)}>{name}</button>
                      ))}
                    </div>
                  </div>
                </div>
              ) : (
                <div className={`agent-bubble assistant ${m.error ? 'error' : ''}`}>{m.text}</div>
              )}
            </div>
          ))}
          {loading && <div className="agent-msg assistant"><div className="agent-bubble assistant typing">正在生成…</div></div>}
        </div>

        <div className="agent-input-bar">
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }}
            placeholder="描述你要生成的材料，如「生成11月课酬汇总」"
            disabled={loading}
          />
          <button className="btn primary" onClick={() => send()} disabled={loading || !input.trim()}>发送</button>
          {messages.length > 0 && (
            <button className="btn" onClick={() => { setMessages([]); setContext(''); }} title="清空对话">清空</button>
          )}
          {isDirector && configured === false && (
            <button className="btn" onClick={() => setShowConfig(true)} title="配置 API Key">设置</button>
          )}
        </div>
      </div>

      {showConfig && (
        <div className="modal-overlay" onClick={() => setShowConfig(false)}>
          <div className="modal" style={{ maxWidth: 480 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>配置 AI 助手</h3>
              <button className="btn ghost" onClick={() => setShowConfig(false)}>关闭</button>
            </div>
            <p className="muted" style={{ marginTop: 0 }}>Key 只保存在服务器，不会下发到浏览器</p>
            <div className="form-row">
              <label>DeepSeek API Key</label>
              <input type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder="sk-..." />
            </div>
            <div className="toolbar" style={{ justifyContent: 'flex-end', marginTop: 14, marginBottom: 0 }}>
              <button className="btn" onClick={() => setShowConfig(false)}>取消</button>
              <button className="btn primary" onClick={saveKey}>保存</button>
            </div>
          </div>
        </div>
      )}

      {printMsg && (
        <div className="modal-overlay" onClick={() => setPrintMsg(null)}>
          <div className="modal" style={{ maxWidth: 820 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head no-print">
              <h3>打印</h3>
              <div className="toolbar" style={{ marginBottom: 0, gap: 8 }}>
                <button className="btn primary sm" onClick={() => window.print()}>打印</button>
                <button className="btn ghost sm" onClick={() => setPrintMsg(null)}>关闭</button>
              </div>
            </div>
            <PrintAgentSheet title={printMsg.title} html={printMsg.html} markdown={printMsg.markdown} />
          </div>
        </div>
      )}
    </div>
  );
}
