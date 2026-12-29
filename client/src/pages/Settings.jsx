import React, { useEffect, useState } from 'react';
import api, { errMsg } from '../api.js';
import { useToast } from '../components/feedback.jsx';

// 设置页：收敛低频配置。目前含「课酬配置」（课时系数/班额系数/按次计酬/折算类型/分年级价）
// 与「财务报表」两块，从 Stats.jsx 迁出独立成页，挂在侧栏「设置」。
export default function Settings() {
  const toast = useToast();
  const [tab, setTab] = useState('coef'); // coef | finance
  const [cat, setCat] = useState(null); // 当前打开的配置分类
  const [edit, setEdit] = useState(null); // 条目编辑弹窗 { key, index, data }
  const [error, setError] = useState('');

  const [coefs, setCoefs] = useState({ subjects: [], bands: [], periods: {} });
  const [typePays, setTypePays] = useState([]);
  const [typeCoefs, setTypeCoefs] = useState([]);
  const [gradePays, setGradePays] = useState([]);

  // 财务报表设置
  const [finCfg, setFinCfg] = useState(null);

  const CFG = {
    subject: { title: '课时系数', desc: '正课折算 = 节数 ×（学科系数 + 班额系数）；勾选「不计班额」的学科只按学科系数折算。', add: '添加学科' },
    band: { title: '班额系数', desc: '按统计班额匹配最高分档：走班取合班人数之和，分层取分层班人数，行政班取本班人数。', add: '添加分档' },
    typePay: { title: '按次计酬类型', desc: '晚自习 / 答疑 / 晚练 / 自定义，每节固定课酬，不参与学科/班额折算。', add: '添加类型' },
    typeCoef: { title: '折算类型', desc: '早自习等，节数 × 系数折算，不计钱（供教学业绩考核用）。', add: '添加折算类型' },
    gradePay: { title: '分年级课酬', desc: '类型 × 年级覆盖价，未设年级回退类型基准价；年级名需与班级信息一致。', add: '添加分年级价' },
  };

  const load = async () => {
    try {
      const [cf, tp, tc, gp] = await Promise.all([
        api.get('/schedules/coefficients'),
        api.get('/stats/type-pays'),
        api.get('/stats/type-coefficients'),
        api.get('/stats/type-pays/grade-pays'),
      ]);
      setCoefs(cf.data.data || { subjects: [], bands: [], periods: {} });
      setTypePays(tp.data.data || []);
      setTypeCoefs(tc.data.data || []);
      setGradePays(gp.data.data || []);
    } catch (e) { setError(errMsg(e)); }
  };
  useEffect(() => { load(); }, []);

  const getArr = (k) => k === 'subject' ? coefs.subjects : k === 'band' ? coefs.bands : k === 'typePay' ? typePays : k === 'typeCoef' ? typeCoefs : gradePays;
  const setArr = (k, arr) => {
    if (k === 'subject') setCoefs((c) => ({ ...c, subjects: arr }));
    else if (k === 'band') setCoefs((c) => ({ ...c, bands: arr }));
    else if (k === 'typePay') setTypePays(arr);
    else if (k === 'typeCoef') setTypeCoefs(arr);
    else setGradePays(arr);
  };
  const editDefaults = (k) => k === 'subject' ? { subject: '', coefficient: 1.0, no_size: 0 }
    : k === 'band' ? { min_size: '', coefficient: 1.0 }
    : k === 'typePay' ? { name: '', pay: 0 }
    : k === 'typeCoef' ? { name: '', coefficient: 0.5 }
    : { period_type: '', grade: '', pay: 0 };

  const persist = async (k, arr) => {
    if (k === 'subject' || k === 'band') {
      await api.put('/schedules/coefficients', {
        subjects: k === 'subject' ? arr : coefs.subjects,
        bands: k === 'band' ? arr : coefs.bands,
        periods: coefs.periods,
      });
      toast.success('系数已保存');
    } else if (k === 'typePay') {
      await api.put('/stats/type-pays', { items: arr });
      toast.success('类型已保存');
    } else if (k === 'typeCoef') {
      await api.put('/stats/type-coefficients', { items: arr });
      toast.success('折算类型已保存');
    } else {
      await api.put('/stats/type-pays/grade-pays', { items: arr });
      toast.success('分年级价已保存');
    }
    load();
  };

  const openCat = (k) => { setCat(k); setEdit(null); };
  const closeCat = () => { setCat(null); setEdit(null); };
  const openEdit = (k, index) => {
    setEdit({ key: k, index, data: { ...(index >= 0 ? getArr(k)[index] : editDefaults(k)) } });
  };
  const setData = (field, v) => setEdit((e) => ({ ...e, data: { ...e.data, [field]: v } }));
  const saveEdit = async () => {
    const { key, index, data } = edit;
    const arr = [...getArr(key)];
    if (index >= 0) arr[index] = data; else arr.push(data);
    setArr(key, arr);
    setEdit(null);
    try { await persist(key, arr); } catch (e) { toast.error(errMsg(e)); }
  };
  const delItem = async (k, index) => {
    const arr = getArr(k);
    const item = arr[index];
    if (!(await toast.confirm('确定删除该条目？', { danger: true }))) return;
    if (k === 'subject' || k === 'band') {
      const next = arr.filter((_, i) => i !== index);
      setArr(k, next);
      try { await persist(k, next); } catch (e) { toast.error(errMsg(e)); }
      return;
    }
    if (item?.id == null) { setArr(k, arr.filter((_, i) => i !== index)); return; }
    const url = k === 'typePay' ? `/stats/type-pays/${item.id}` : k === 'typeCoef' ? `/stats/type-coefficients/${item.id}` : `/stats/type-pays/grade-pays/${item.id}`;
    try { await api.delete(url); toast.success('已删除'); load(); } catch (e) { toast.error(errMsg(e)); }
  };

  // 财务报表设置
  const loadFinCfg = async () => {
    try { setFinCfg((await api.get('/stats/financial-config')).data.data); } catch (e) { toast.error(errMsg(e)); }
  };
  // 切到「财务报表」tab 时加载
  useEffect(() => { if (tab === 'finance') loadFinCfg(); }, [tab]);
  const setFinField = (field, v) => setFinCfg((c) => ({ ...c, [field]: v }));
  const toggleFinSheet = (name, enabled) => {
    setFinCfg((c) => ({ ...c, sheets: c.sheets.map((s) => (s.name === name ? { ...s, enabled } : s)) }));
  };
  const saveFinCfg = async () => {
    try {
      const sheets = Object.fromEntries(finCfg.sheets.filter((s) => !s.fixed).map((s) => [s.name, s.enabled]));
      await api.put('/stats/financial-config', {
        sheets,
        header: finCfg.header,
        sign_maker: finCfg.sign_maker,
        sign_reviewer: finCfg.sign_reviewer,
        sign_finance: finCfg.sign_finance,
        sign_principal: finCfg.sign_principal,
        show_notes: finCfg.show_notes,
        remark: finCfg.remark,
      });
      toast.success('财务报表设置已保存');
    } catch (e) { toast.error(errMsg(e)); }
  };

  return (
    <div>
      <div className="page-head">
        <h2 className="page-title">设置</h2>
        <p className="page-sub">课酬系数 · 财务报表等低频配置</p>
      </div>

      {error && <div className="alert error">{error}</div>}

      <div className="toolbar" style={{ marginBottom: 16 }}>
        <button className={`btn ${tab === 'coef' ? 'primary' : ''}`} onClick={() => setTab('coef')}>课酬配置</button>
        <button className={`btn ${tab === 'finance' ? 'primary' : ''}`} onClick={() => setTab('finance')}>财务报表</button>
      </div>

      {/* 课酬配置：5 类 tile + 财务报表入口 */}
      {tab === 'coef' && (
        <div className="cfg-grid">
          {Object.entries(CFG).map(([k, c]) => (
            <button type="button" key={k} className="cfg-tile" onClick={() => openCat(k)}>
              <div className="cfg-tile-title">{c.title}</div>
              <div className="cfg-tile-desc">{c.desc}</div>
              <div className="cfg-tile-count">{getArr(k).length} 项</div>
            </button>
          ))}
          <button type="button" className="cfg-tile" onClick={() => setTab('finance')}>
            <div className="cfg-tile-title">财务报表</div>
            <div className="cfg-tile-desc">明细表开关 · 抬头 · 签字栏 · 口径说明</div>
          </button>
        </div>
      )}

      {/* 财务报表设置（内联） */}
      {tab === 'finance' && (
        <div className="card">
          <div className="card-head"><h3>财务报表设置</h3><button className="btn primary sm" onClick={saveFinCfg} disabled={!finCfg}>保存</button></div>
          {!finCfg ? (
            <p className="muted" style={{ padding: '16px' }}>加载中…</p>
          ) : (
            <div style={{ padding: '0 16px 16px' }}>
              <p className="muted" style={{ margin: '0 0 8px' }}>设置财务审核包导出的内容</p>

              <h4 style={{ margin: '12px 0 6px' }}>明细表开关（审核包内）</h4>
              <p className="muted" style={{ margin: '0 0 8px' }}>带「固定」标记的表不可关闭。</p>
              <div className="cfg-sheet-list">
                {finCfg.sheets.map((s) => (
                  <div key={s.name} className="cfg-sheet-row">
                    <div className="cfg-sheet-info">
                      <span className="cfg-sheet-name">{s.label}</span>
                      <span className="muted" style={{ fontSize: 12 }}>{s.name}</span>
                      {s.fixed && <span className="badge info">固定</span>}
                    </div>
                    <label className="switch" title={s.fixed ? '审核层固定表，不可关闭' : (s.enabled ? '点击关闭' : '点击开启')}>
                      <input type="checkbox" checked={s.enabled} disabled={s.fixed} onChange={(e) => toggleFinSheet(s.name, e.target.checked)} />
                      <span className="switch-track"><span className="switch-thumb" /></span>
                    </label>
                  </div>
                ))}
              </div>

              <h4 style={{ margin: '16px 0 6px' }}>报表抬头 / 签字栏</h4>
              <div className="form-grid">
                <div className="form-row" style={{ gridColumn: '1 / -1' }}>
                  <label>报表抬头（学校/部门名称）</label>
                  <input value={finCfg.header || ''} onChange={(e) => setFinField('header', e.target.value)} placeholder="如 XX 学校教务处" />
                </div>
                <div className="form-row"><label>制表人（教务员）</label><input value={finCfg.sign_maker || ''} onChange={(e) => setFinField('sign_maker', e.target.value)} /></div>
                <div className="form-row"><label>审核人（教务主任）</label><input value={finCfg.sign_reviewer || ''} onChange={(e) => setFinField('sign_reviewer', e.target.value)} /></div>
                <div className="form-row"><label>财务复核</label><input value={finCfg.sign_finance || ''} onChange={(e) => setFinField('sign_finance', e.target.value)} /></div>
                <div className="form-row"><label>校长审批</label><input value={finCfg.sign_principal || ''} onChange={(e) => setFinField('sign_principal', e.target.value)} /></div>
              </div>

              <h4 style={{ margin: '16px 0 6px' }}>其它</h4>
              <div className="switch-row">
                <div className="switch-info">
                  <div className="switch-info-title">附「口径说明」页</div>
                  <div className="switch-info-desc">导出时附单价/系数快照说明页</div>
                </div>
                <label className="switch" title="点击切换">
                  <input type="checkbox" checked={finCfg.show_notes !== false} onChange={(e) => setFinField('show_notes', e.target.checked)} />
                  <span className="switch-track"><span className="switch-thumb" /></span>
                </label>
              </div>
              <div className="form-row" style={{ gridColumn: '1 / -1', marginTop: 12 }}>
                <label>报表备注（自定义文字，导出时追加到报表末尾）</label>
                <textarea rows={3} value={finCfg.remark || ''} onChange={(e) => setFinField('remark', e.target.value)} placeholder="如 本表经教务主任审核后报财务…" />
              </div>
            </div>
          )}
        </div>
      )}

      {/* 分类弹窗（条目列表） */}
      {cat && (
        <div className="modal-overlay" onClick={closeCat}>
          <div className="modal" style={{ maxWidth: 620 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>{CFG[cat].title}</h3>
              <button className="btn ghost" onClick={closeCat}>返回</button>
            </div>
            <p className="muted" style={{ marginTop: 0 }}>{CFG[cat].desc}</p>
            <table className="coef-table">
              <thead>
                <tr>
                  {cat === 'subject' && <><th>学科</th><th className="num">系数</th><th>班额</th></>}
                  {cat === 'band' && <><th>最低人数</th><th className="num">系数</th></>}
                  {cat === 'typePay' && <><th>类型名称</th><th className="num">固定课酬（元/节）</th></>}
                  {cat === 'typeCoef' && <><th>类型名称</th><th className="num">系数</th></>}
                  {cat === 'gradePay' && <><th>类型</th><th>年级</th><th className="num">单价（元/节）</th></>}
                  <th style={{ width: 110 }}>操作</th>
                </tr>
              </thead>
              <tbody>
                {getArr(cat).length === 0 && <tr><td colSpan={6} className="muted">暂无条目，点下方「{CFG[cat].add}」添加。</td></tr>}
                {getArr(cat).map((it, i) => (
                  <tr key={it.id ?? i}>
                    {cat === 'subject' && <td>{it.subject || <span className="muted">未命名</span>}</td>}
                    {cat === 'band' && <td>≥{it.min_size || 0}</td>}
                    {cat === 'typePay' && <td>{it.name || <span className="muted">未命名</span>}</td>}
                    {cat === 'typeCoef' && <td>{it.name || <span className="muted">未命名</span>}</td>}
                    {cat === 'gradePay' && <td>{it.period_type || <span className="muted">未选</span>}</td>}
                    {cat === 'gradePay' && <td>{it.grade || <span className="muted">未填</span>}</td>}
                    {cat === 'subject' && <td className="num">{it.coefficient}</td>}
                    {cat === 'band' && <td className="num">{it.coefficient}</td>}
                    {cat === 'typePay' && <td className="num">{it.pay}</td>}
                    {cat === 'typeCoef' && <td className="num">{it.coefficient}</td>}
                    {cat === 'gradePay' && <td className="num">{it.pay}</td>}
                    {cat === 'subject' && <td>{it.no_size ? <span className="badge info">不计班额</span> : <span className="muted">按班额</span>}</td>}
                    <td>
                      <div className="toolbar" style={{ marginBottom: 0, gap: 6 }}>
                        <button className="btn sm" onClick={() => openEdit(cat, i)}>编辑</button>
                        <button className="btn sm danger" onClick={() => delItem(cat, i)}>删除</button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <button type="button" className="btn sm" style={{ marginTop: 12 }} onClick={() => openEdit(cat, -1)}>+ {CFG[cat].add}</button>
          </div>
        </div>
      )}

      {/* 条目编辑弹窗 */}
      {edit && (
        <div className="modal-overlay" onClick={() => setEdit(null)}>
          <div className="modal" style={{ maxWidth: 460 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>{edit.index >= 0 ? '编辑条目' : CFG[edit.key].add}</h3>
              <button className="btn ghost" onClick={() => setEdit(null)}>取消</button>
            </div>
            <div className="form-grid">
              {edit.key === 'subject' && (
                <>
                  <div><label>学科</label><input value={edit.data.subject} onChange={(e) => setData('subject', e.target.value)} placeholder="如 数学" /></div>
                  <div><label>系数</label><input type="number" step="0.1" value={edit.data.coefficient} onChange={(e) => setData('coefficient', e.target.value)} /></div>
                  <div className="switch-row" style={{ gridColumn: '1 / -1' }}>
                    <div className="switch-info">
                      <div className="switch-info-title">不计班额系数</div>
                      <div className="switch-info-desc">音乐 / 美术 / 体育等只按学科系数折算，不叠加班额系数</div>
                    </div>
                    <label className="switch" title={edit.data.no_size ? '点击改为按班额' : '点击改为不计班额'}>
                      <input type="checkbox" checked={!!edit.data.no_size} onChange={(e) => setData('no_size', e.target.checked ? 1 : 0)} />
                      <span className="switch-track"><span className="switch-thumb" /></span>
                    </label>
                  </div>
                </>
              )}
              {edit.key === 'band' && (
                <>
                  <div><label>最低人数</label><input type="number" value={edit.data.min_size} onChange={(e) => setData('min_size', e.target.value)} /></div>
                  <div><label>系数</label><input type="number" step="0.1" value={edit.data.coefficient} onChange={(e) => setData('coefficient', e.target.value)} /></div>
                </>
              )}
              {edit.key === 'typePay' && (
                <>
                  <div><label>类型名称</label><input value={edit.data.name} onChange={(e) => setData('name', e.target.value)} placeholder="如 晚自习" /></div>
                  <div><label>固定课酬（元/节）</label><input type="number" step="1" value={edit.data.pay} onChange={(e) => setData('pay', e.target.value)} /></div>
                </>
              )}
              {edit.key === 'typeCoef' && (
                <>
                  <div><label>类型名称</label><input value={edit.data.name} onChange={(e) => setData('name', e.target.value)} placeholder="如 早自习" /></div>
                  <div><label>系数</label><input type="number" step="0.1" value={edit.data.coefficient} onChange={(e) => setData('coefficient', e.target.value)} /></div>
                </>
              )}
              {edit.key === 'gradePay' && (
                <>
                  <div><label>类型</label>
                    <select value={edit.data.period_type} onChange={(e) => setData('period_type', e.target.value)}>
                      <option value="">选择类型</option>
                      {typePays.map((x) => <option key={x.id} value={x.name}>{x.name}</option>)}
                    </select>
                  </div>
                  <div><label>年级</label><input value={edit.data.grade} onChange={(e) => setData('grade', e.target.value)} placeholder="如 高一" /></div>
                  <div><label>单价（元/节）</label><input type="number" step="1" value={edit.data.pay} onChange={(e) => setData('pay', e.target.value)} /></div>
                </>
              )}
            </div>
            <div className="toolbar" style={{ justifyContent: 'flex-end', marginTop: 14 }}>
              <button className="btn" onClick={() => setEdit(null)}>取消</button>
              <button className="btn primary" onClick={saveEdit}>保存</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
