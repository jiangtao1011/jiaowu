import os from 'node:os';
import { db } from './db.js';

// 取对外可访问的基础地址（生成分享链接用）。优先级：
// 1) 系统配置里的「站点域名」（app_settings key=public_base_url，管理员可在「数据库管理 → 系统设置」维护，存库免重启）
// 2) PUBLIC_BASE_URL 环境变量（部署兜底）
// 3) 当前请求 Host（IP 或域名直接用——局域网手机 / 桌面通过 IP 或域名访问，分享链接应与之保持一致）
// 4) 本机网卡 IP 兜底（无 Host 时，取第一个非回环 IPv4）
export function publicBase(req) {
  const cfg = getDomainSetting();
  if (cfg) return cfg;

  const env = process.env.PUBLIC_BASE_URL;
  if (env) return env.replace(/\/+$/, '');

  const host = (req.headers.host || '').trim();
  if (host) return `http://${host}`;

  const ip = lanIp();
  if (ip) return `http://${ip}:${process.env.PORT || '4000'}`;
  return '';
}

// 系统配置里的站点域名（app_settings key=public_base_url），规范化后返回；未配置返回空串。
// 与 admin.js 的 GET/PUT /api/admin/domain 共用同一 key。
export function getDomainSetting() {
  try {
    const row = db.prepare("SELECT value FROM app_settings WHERE key = 'public_base_url'").get();
    const v = String(row?.value || '').trim();
    return v ? v.replace(/\/+$/, '') : '';
  } catch { return ''; }
}

// 取本机第一个非回环 IPv4（兜底用）
function lanIp() {
  const ifs = os.networkInterfaces();
  for (const name of Object.keys(ifs)) {
    for (const ni of ifs[name] || []) {
      if (ni.family === 'IPv4' && !ni.internal) return ni.address;
    }
  }
  return '';
}
