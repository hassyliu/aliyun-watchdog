// 阿里云实例守护：定时查询实例状态，发现 Stopped 就自动启动，带一个简单的 Web 管理页面。
// 支持云服务器 ECS（ecs）和轻量应用服务器（swas），中国站、国际站账号通用。
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.resolve(process.env.DATA_DIR || path.join(ROOT, 'data'));
const PORT = Number(process.env.PORT || 8080);
const COOKIE_SECURE = process.env.COOKIE_SECURE === '1';
fs.mkdirSync(DATA, { recursive: true });

const log = (...a) => console.log(new Date().toLocaleString('zh-CN', { hour12: false }), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- 持久化 ----------

const file = (n) => path.join(DATA, n);
const readJson = (f, d) => {
  try {
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch {
    return d;
  }
};
const writeJson = (f, v) => {
  fs.writeFileSync(f + '.tmp', JSON.stringify(v, null, 2), { mode: 0o600 });
  fs.renameSync(f + '.tmp', f);
};

const cfg = { intervalMinutes: 1, dryRun: false, notify: { type: '', url: '', chatId: '' }, accounts: [], instances: [], ...readJson(file('config.json'), {}) };
const saveCfg = () => writeJson(file('config.json'), cfg);
let events = readJson(file('events.json'), []);
const runtime = new Map(); // 实例配置 id -> { status, checkedAt, error }

function addEvent(level, text) {
  events.unshift({ ts: Date.now(), level, text });
  events = events.slice(0, 300);
  writeJson(file('events.json'), events);
  log(text);
}

// ---------- 阿里云 API（ACS3-HMAC-SHA256 签名） ----------

const PRODUCTS = {
  ecs: { name: 'ECS', host: (r) => `ecs.${r}.aliyuncs.com`, version: '2014-05-26', list: 'DescribeInstances', items: (d) => d.Instances?.Instance ?? [], startNeedsRegion: false },
  swas: { name: '轻量', host: (r) => `swas.${r}.aliyuncs.com`, version: '2020-06-01', list: 'ListInstances', items: (d) => d.Instances ?? [], startNeedsRegion: true },
};

const enc = (s) => encodeURIComponent(String(s)).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

async function callApi(account, host, action, version, params) {
  const query = Object.keys(params)
    .sort()
    .map((k) => `${enc(k)}=${enc(params[k])}`)
    .join('&');
  const headers = {
    host,
    'x-acs-action': action,
    'x-acs-version': version,
    'x-acs-date': new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    'x-acs-signature-nonce': crypto.randomUUID(),
    'x-acs-content-sha256': sha256(''),
  };
  const signed = Object.keys(headers).sort();
  const canonical = ['POST', '/', query, signed.map((k) => `${k}:${headers[k]}\n`).join(''), signed.join(';'), headers['x-acs-content-sha256']].join('\n');
  const signature = crypto.createHmac('sha256', account.accessKeySecret).update('ACS3-HMAC-SHA256\n' + sha256(canonical)).digest('hex');
  const { host: _, ...sendHeaders } = headers; // Host 由 fetch 按 URL 设置，与签名一致
  sendHeaders.authorization = `ACS3-HMAC-SHA256 Credential=${account.accessKeyId},SignedHeaders=${signed.join(';')},Signature=${signature}`;
  const res = await fetch(`https://${host}/?${query}`, { method: 'POST', headers: sendHeaders, signal: AbortSignal.timeout(30000) });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${body.Code || 'HTTP ' + res.status}：${body.Message || ''}`.trim());
  return body;
}

async function listInstances(account, type, region, ids) {
  const p = PRODUCTS[type];
  const out = [];
  if (ids) {
    for (let i = 0; i < ids.length; i += 100) {
      const d = await callApi(account, p.host(region), p.list, p.version, { RegionId: region, InstanceIds: JSON.stringify(ids.slice(i, i + 100)), PageSize: 100 });
      out.push(...p.items(d));
    }
    return out;
  }
  for (let page = 1; page <= 20; page++) {
    const d = await callApi(account, p.host(region), p.list, p.version, { RegionId: region, PageSize: 100, PageNumber: page });
    const items = p.items(d);
    out.push(...items);
    if (items.length < 100) break;
  }
  return out;
}

// ---------- 通知 ----------

async function notify(msg) {
  const n = cfg.notify;
  if (!n?.url) return;
  const text = `【阿里云实例守护】${msg}`; // 固定前缀，钉钉机器人可用「阿里云」作为关键词
  const body =
    n.type === 'dingtalk' || n.type === 'wecom'
      ? { msgtype: 'text', text: { content: text } }
      : n.type === 'feishu'
        ? { msg_type: 'text', content: { text } }
        : n.type === 'telegram'
          ? { chat_id: n.chatId, text }
          : { text };
  try {
    await fetch(n.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(10000) });
  } catch (e) {
    log('通知发送失败：', e.message);
  }
}

const lastAlert = new Map();
function shouldAlert(key) {
  if (Date.now() - (lastAlert.get(key) || 0) < 3600e3) return false;
  lastAlert.set(key, Date.now());
  return true;
}

// ---------- 检查与启动 ----------

let checking = null;
let lastRunAt = 0;
let nextRunAt = 0;

const errSeen = new Map(); // 同一条错误只记录一次，恢复正常后清除

function setRuntime(inst, status, error = '') {
  const prev = runtime.get(inst.id);
  if (prev?.status !== status && status !== 'Error') {
    addEvent(status === 'Stopped' || status === 'NotFound' ? 'warn' : 'info', `${label(inst)} 状态：${prev?.status && prev.status !== 'Error' ? prev.status + ' → ' : ''}${status}`);
  }
  if (status === 'Running') errSeen.delete(inst.id);
  if (error && errSeen.get(inst.id) !== error) {
    errSeen.set(inst.id, error);
    addEvent('err', `${label(inst)} ${error}`);
  }
  runtime.set(inst.id, { status, error, checkedAt: Date.now() });
}

function label(inst) {
  const acc = cfg.accounts.find((a) => a.id === inst.accountId);
  return `[${acc?.name || '?'}] ${PRODUCTS[inst.type].name} ${inst.name || inst.instanceId}（${inst.region}）`;
}

async function checkAllOnce() {
  const groups = new Map();
  for (const inst of cfg.instances.filter((i) => i.enabled)) {
    const key = `${inst.accountId}|${inst.type}|${inst.region}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(inst);
  }
  for (const list of groups.values()) {
    const { accountId, type, region } = list[0];
    const account = cfg.accounts.find((a) => a.id === accountId);
    if (!account) {
      for (const inst of list) setRuntime(inst, 'Error', '所属账号已删除');
      continue;
    }
    let items;
    try {
      items = await listInstances(account, type, region, list.map((i) => i.instanceId));
    } catch (e) {
      for (const inst of list) setRuntime(inst, 'Error', `查询失败：${e.message}`);
      if (shouldAlert(`q|${accountId}|${type}|${region}`)) await notify(`[${account.name}] 查询 ${PRODUCTS[type].name} ${region} 失败：${e.message}`);
      continue;
    }
    const byId = new Map(items.map((it) => [it.InstanceId, it]));
    for (const inst of list) {
      const st = byId.get(inst.instanceId)?.Status || 'NotFound';
      const wasStopped = runtime.get(inst.id)?.status === 'Stopped';
      setRuntime(inst, st);
      if (st === 'NotFound') {
        if (shouldAlert(inst.id)) await notify(`${label(inst)} 不存在或无权限查看`);
        continue;
      }
      if (st !== 'Stopped') continue;
      if (cfg.dryRun) {
        if (!wasStopped) addEvent('warn', `${label(inst)} 已停止（试运行模式，未执行启动）`);
        continue;
      }
      try {
        const p = PRODUCTS[type];
        const params = { InstanceId: inst.instanceId };
        if (p.startNeedsRegion) params.RegionId = region;
        await callApi(account, p.host(region), 'StartInstance', p.version, params);
        addEvent('ok', `${label(inst)} 已停止，已自动发送启动请求`);
        runtime.set(inst.id, { status: 'Starting', error: '', checkedAt: Date.now() });
        lastAlert.delete(inst.id);
        errSeen.delete(inst.id);
        await notify(`${label(inst)} 检测到已停止，已自动启动`);
      } catch (e) {
        setRuntime(inst, 'Stopped', `启动失败：${e.message}`);
        if (shouldAlert(inst.id)) await notify(`${label(inst)} 已停止，自动启动失败：${e.message}`);
      }
    }
  }
  lastRunAt = Date.now();
}

function checkAll() {
  if (!checking) {
    checking = checkAllOnce()
      .catch((e) => addEvent('err', `检查出错：${e.message}`))
      .finally(() => (checking = null));
  }
  return checking;
}

async function loop() {
  for (;;) {
    await checkAll();
    const ms = Math.max(1, Number(cfg.intervalMinutes) || 1) * 60000;
    nextRunAt = Date.now() + ms - (Date.now() % ms) + 1000; // 对齐到整分钟
    while (Date.now() < nextRunAt) await sleep(Math.min(5000, nextRunAt - Date.now()));
  }
}

// ---------- 登录 ----------

const hashPw = (pw, salt = crypto.randomBytes(16).toString('base64')) => `${salt}$${crypto.scryptSync(String(pw), salt, 32).toString('base64')}`;
const checkPw = (pw, stored) => {
  const [salt, h] = String(stored).split('$');
  const a = Buffer.from(hashPw(pw, salt).split('$')[1]);
  const b = Buffer.from(h || '');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

let auth = readJson(file('auth.json'), null);
if (!auth) {
  const pw = process.env.ADMIN_PASSWORD || crypto.randomBytes(9).toString('base64url');
  auth = { hash: hashPw(pw), secret: crypto.randomBytes(32).toString('base64') };
  writeJson(file('auth.json'), auth);
  if (!process.env.ADMIN_PASSWORD) log(`初始管理员密码：${pw}（登录后可在「设置」中修改）`);
} else if (process.env.ADMIN_PASSWORD && !checkPw(process.env.ADMIN_PASSWORD, auth.hash)) {
  auth.hash = hashPw(process.env.ADMIN_PASSWORD);
  writeJson(file('auth.json'), auth);
}

const sessionSig = (exp) => crypto.createHmac('sha256', auth.secret).update(`${exp}.${auth.hash}`).digest('base64url');
const makeSession = () => {
  const exp = Date.now() + 7 * 86400e3;
  return `${exp}.${sessionSig(exp)}`;
};
const validSession = (tok) => {
  const [exp, sig] = String(tok || '').split('.');
  if (!(Number(exp) > Date.now()) || !sig) return false;
  const a = Buffer.from(sig);
  const b = Buffer.from(sessionSig(exp));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};
const cookie = (v, age) => `sid=${v}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${COOKIE_SECURE ? '; Secure' : ''}`;
const failures = new Map();

// ---------- Web 接口 ----------

class Err extends Error {
  constructor(status, msg) {
    super(msg);
    this.status = status;
  }
}
const newId = () => crypto.randomBytes(6).toString('hex');
const mask = (s) => (s ? s.slice(0, 4) + '****' + s.slice(-4) : '');
const REGION_RE = /^[a-z]{2}-[a-z0-9-]{2,40}$/;

function publicState() {
  return {
    intervalMinutes: cfg.intervalMinutes,
    dryRun: cfg.dryRun,
    notify: cfg.notify,
    lastRunAt,
    nextRunAt,
    checking: !!checking,
    accounts: cfg.accounts.map((a) => ({ id: a.id, name: a.name, site: a.site, accessKeyId: mask(a.accessKeyId) })),
    instances: cfg.instances.map((i) => ({ ...i, ...(runtime.get(i.id) || {}) })),
    events: events.slice(0, 100),
  };
}

async function handleApi(req, method, p, body) {
  if (method === 'POST' && p === '/api/login') {
    const ip = req.socket.remoteAddress;
    const f = failures.get(ip);
    if (f && f.n >= 10 && f.until > Date.now()) throw new Err(429, '失败次数过多，请 15 分钟后再试');
    if (!checkPw(body.password || '', auth.hash)) {
      failures.set(ip, { n: (f && f.until > Date.now() ? f.n : 0) + 1, until: Date.now() + 15 * 60e3 });
      throw new Err(401, '密码错误');
    }
    failures.delete(ip);
    return { _cookie: cookie(makeSession(), 7 * 86400) };
  }
  if (!validSession(/(?:^|;\s*)sid=([^;]+)/.exec(req.headers.cookie || '')?.[1])) throw new Err(401, '请先登录');
  if (method !== 'GET' && !String(req.headers['content-type']).startsWith('application/json')) throw new Err(415, '仅接受 JSON');

  if (method === 'POST' && p === '/api/logout') return { _cookie: cookie('', 0) };
  if (method === 'GET' && p === '/api/state') return publicState();
  if (method === 'POST' && p === '/api/check') {
    await checkAll();
    return publicState();
  }

  if (method === 'POST' && p === '/api/accounts') {
    const name = String(body.name || '').trim();
    const accessKeyId = String(body.accessKeyId || '').trim();
    const accessKeySecret = String(body.accessKeySecret || '').trim();
    if (!name || !accessKeyId || !accessKeySecret) throw new Err(400, '请填写名称、AccessKey ID 和 Secret');
    cfg.accounts.push({ id: newId(), name, site: body.site === 'intl' ? 'intl' : 'cn', accessKeyId, accessKeySecret });
    saveCfg();
    return publicState();
  }
  let m = /^\/api\/accounts\/(\w+)$/.exec(p);
  if (m && method === 'DELETE') {
    if (cfg.instances.some((i) => i.accountId === m[1])) throw new Err(400, '请先删除该账号下的实例');
    cfg.accounts = cfg.accounts.filter((a) => a.id !== m[1]);
    saveCfg();
    return publicState();
  }

  if (method === 'POST' && p === '/api/discover') {
    const account = cfg.accounts.find((a) => a.id === body.accountId);
    if (!account) throw new Err(400, '请选择账号');
    if (!PRODUCTS[body.type]) throw new Err(400, '类型无效');
    if (!REGION_RE.test(body.region || '')) throw new Err(400, '地域格式不正确');
    try {
      const items = await listInstances(account, body.type, body.region);
      return items.map((it) => ({ instanceId: it.InstanceId, name: it.InstanceName || '', status: it.Status }));
    } catch (e) {
      throw new Err(502, e.message);
    }
  }
  if (method === 'POST' && p === '/api/instances') {
    const list = Array.isArray(body.instances) ? body.instances : [body];
    for (const it of list) {
      if (!cfg.accounts.some((a) => a.id === it.accountId)) throw new Err(400, '请选择账号');
      if (!PRODUCTS[it.type]) throw new Err(400, '类型无效');
      if (!REGION_RE.test(it.region || '')) throw new Err(400, '地域格式不正确');
      const instanceId = String(it.instanceId || '').trim();
      if (!/^[\w-]{4,64}$/.test(instanceId)) throw new Err(400, `实例 ID 格式不正确：${instanceId}`);
      if (cfg.instances.some((x) => x.instanceId === instanceId && x.accountId === it.accountId)) continue;
      cfg.instances.push({ id: newId(), accountId: it.accountId, type: it.type, region: it.region, instanceId, name: String(it.name || '').trim(), enabled: true });
    }
    saveCfg();
    checkAll();
    return publicState();
  }
  m = /^\/api\/instances\/(\w+)$/.exec(p);
  if (m && method === 'PUT') {
    const inst = cfg.instances.find((i) => i.id === m[1]);
    if (!inst) throw new Err(404, '实例不存在');
    if (typeof body.enabled === 'boolean') inst.enabled = body.enabled;
    if (typeof body.name === 'string') inst.name = body.name.trim();
    saveCfg();
    addEvent('info', `${label(inst)} ${inst.enabled ? '已开启守护' : '已暂停守护'}`);
    return publicState();
  }
  if (m && method === 'DELETE') {
    cfg.instances = cfg.instances.filter((i) => i.id !== m[1]);
    runtime.delete(m[1]);
    saveCfg();
    return publicState();
  }

  if (method === 'PUT' && p === '/api/settings') {
    if (body.intervalMinutes !== undefined) {
      const n = Number(body.intervalMinutes);
      if (!Number.isInteger(n) || n < 1 || n > 1440) throw new Err(400, '检查间隔应为 1-1440 的整数分钟');
      cfg.intervalMinutes = n;
    }
    if (typeof body.dryRun === 'boolean') cfg.dryRun = body.dryRun;
    if (body.notify) {
      const url = String(body.notify.url || '').trim();
      if (url && !/^https?:\/\//.test(url)) throw new Err(400, '通知地址必须是 http(s) 链接');
      cfg.notify = { type: String(body.notify.type || ''), url, chatId: String(body.notify.chatId || '').trim() };
    }
    saveCfg();
    return publicState();
  }
  if (method === 'POST' && p === '/api/test-notify') {
    if (!cfg.notify.url) throw new Err(400, '请先保存通知地址');
    await notify('测试通知，收到说明通知配置正确');
    return { ok: true };
  }
  if (method === 'POST' && p === '/api/password') {
    if (!checkPw(body.oldPassword || '', auth.hash)) throw new Err(400, '原密码错误');
    if (String(body.newPassword || '').length < 8) throw new Err(400, '新密码至少 8 位');
    auth.hash = hashPw(body.newPassword);
    writeJson(file('auth.json'), auth);
    return { _cookie: cookie(makeSession(), 7 * 86400) };
  }
  throw new Err(404, '接口不存在');
}

const STATIC = { '/': ['index.html', 'text/html; charset=utf-8'], '/app.js': ['app.js', 'text/javascript; charset=utf-8'] };

http
  .createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    res.setHeader('x-frame-options', 'DENY');
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('content-security-policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'");
    try {
      if (url.pathname === '/healthz') return void res.end('ok');
      if (!url.pathname.startsWith('/api/')) {
        const [f, type] = STATIC[url.pathname] || STATIC['/'];
        res.writeHead(200, { 'content-type': type, 'cache-control': 'no-cache' });
        return void fs.createReadStream(path.join(ROOT, 'public', f)).pipe(res);
      }
      let raw = '';
      for await (const c of req) {
        raw += c;
        if (raw.length > 1e6) throw new Err(413, '请求过大');
      }
      let body = {};
      try {
        body = raw ? JSON.parse(raw) : {};
      } catch {
        throw new Err(400, '请求不是合法 JSON');
      }
      const out = await handleApi(req, req.method, url.pathname, body);
      const headers = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
      if (out?._cookie) headers['set-cookie'] = out._cookie;
      res.writeHead(200, headers);
      res.end(JSON.stringify(out?._cookie ? { ok: true } : out));
    } catch (e) {
      if (!(e instanceof Err)) log('请求出错：', e);
      res.writeHead(e.status || 500, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: e.message }));
    }
  })
  .listen(PORT, () => {
    log(`已启动：网页端口 ${PORT}，${cfg.instances.length} 台实例，每 ${cfg.intervalMinutes} 分钟检查一次`);
    loop();
  });

for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(0));
