// 阿里云实例守护 - 管理页面
const REGIONS = [
  ['cn-hongkong', '中国香港'], ['cn-hangzhou', '华东1（杭州）'], ['cn-shanghai', '华东2（上海）'], ['cn-nanjing', '华东5（南京-本地地域）'],
  ['cn-fuzhou', '华东6（福州-本地地域）'], ['cn-qingdao', '华北1（青岛）'], ['cn-beijing', '华北2（北京）'], ['cn-zhangjiakou', '华北3（张家口）'],
  ['cn-huhehaote', '华北5（呼和浩特）'], ['cn-wulanchabu', '华北6（乌兰察布）'], ['cn-shenzhen', '华南1（深圳）'], ['cn-heyuan', '华南2（河源）'],
  ['cn-guangzhou', '华南3（广州）'], ['cn-chengdu', '西南1（成都）'], ['cn-wuhan-lr', '华中1（武汉-本地地域）'], ['cn-zhongwei', '西北2（中卫）'],
  ['ap-southeast-1', '新加坡'], ['ap-northeast-1', '日本（东京）'], ['ap-northeast-2', '韩国（首尔）'], ['ap-southeast-2', '澳大利亚（悉尼）'],
  ['ap-southeast-3', '马来西亚（吉隆坡）'], ['ap-southeast-5', '印度尼西亚（雅加达）'], ['ap-southeast-6', '菲律宾（马尼拉）'], ['ap-southeast-7', '泰国（曼谷）'],
  ['ap-southeast-8', '马来西亚（柔佛州）'], ['us-west-1', '美国（硅谷）'], ['us-east-1', '美国（弗吉尼亚）'], ['us-southeast-1', '美国（亚特兰大）'],
  ['eu-central-1', '德国（法兰克福）'], ['eu-west-1', '英国（伦敦）'], ['eu-west-2', '法国（巴黎）'], ['eu-west-3', '荷兰（阿姆斯特丹）'],
  ['me-east-1', '阿联酋（迪拜）'], ['me-central-1', '沙特（利雅得）'], ['sa-east-1', '巴西（圣保罗）'], ['na-south-1', '墨西哥'],
];
const TYPES = { ecs: '云服务器 ECS', swas: '轻量应用服务器' };
const STATUS_CN = { Running: '运行中', Stopped: '已停止', Starting: '启动中', Stopping: '停止中', Pending: '准备中', NotFound: '找不到实例', Error: '查询出错', Resetting: '重置中', Upgrading: '升级中', Disabled: '不可用' };

const $ = (s) => document.querySelector(s);
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else if (k === 'checked') el.checked = !!v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat(Infinity)) if (c != null && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}
const fmt = (ts) => (ts ? new Date(ts).toLocaleString('zh-CN', { hour12: false }) : '-');
const regionName = (id) => REGIONS.find((r) => r[0] === id)?.[1] || id;

function toast(msg, cls = '') {
  const el = h('div', { class: cls }, msg);
  $('#toast').append(el);
  setTimeout(() => el.remove(), cls === 'err' ? 6000 : 3000);
}

async function api(path, method = 'GET', body) {
  const res = await fetch(path, {
    method,
    headers: method === 'GET' ? {} : { 'content-type': 'application/json' },
    body: method === 'GET' ? undefined : JSON.stringify(body || {}),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== '/api/login') {
    showLogin();
    throw new Error('请先登录');
  }
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

let S = null;
let timer = null;

// ---------- 登录 ----------

function showLogin() {
  clearInterval(timer);
  const pw = h('input', { type: 'password', placeholder: '管理员密码', autocomplete: 'current-password' });
  const form = h(
    'form',
    {
      class: 'login',
      onsubmit: async (e) => {
        e.preventDefault();
        try {
          await api('/api/login', 'POST', { password: pw.value });
          start();
        } catch (err) {
          toast(err.message, 'err');
        }
      },
    },
    h('h2', { style: 'margin:0 0 6px' }, '阿里云实例守护'),
    pw,
    h('button', { class: 'primary', type: 'submit' }, '登录'),
  );
  $('#app').replaceChildren(form);
  pw.focus();
}

// ---------- 页面 ----------

async function start() {
  try {
    S = await api('/api/state');
  } catch {
    return;
  }
  render();
  clearInterval(timer);
  timer = setInterval(refresh, 15000);
}

async function refresh() {
  try {
    S = await api('/api/state');
    renderDynamic();
  } catch {}
}

const els = {};

function render() {
  els.meta = h('span', { class: 'meta' });
  els.checkBtn = h('button', { onclick: checkNow }, '立即检查');
  els.instances = h('div');
  els.accounts = h('div');
  els.events = h('div', { class: 'events' });
  els.banner = h('div');
  $('#app').replaceChildren(
    h(
      'header',
      {},
      h('div', {}, h('b', {}, '阿里云'), ' 实例守护'),
      h('span', { class: 'sp' }),
      els.meta,
      els.checkBtn,
      h(
        'button',
        {
          onclick: async () => {
            await api('/api/logout', 'POST');
            showLogin();
          },
        },
        '退出',
      ),
    ),
    h(
      'main',
      {},
      els.banner,
      h('div', { class: 'card' }, h('h3', {}, '守护的实例', h('span', { class: 'sp' }), h('span', { class: 'muted small' }, '状态为「已停止」时会自动启动')), els.instances, addInstanceForm()),
      h('div', { class: 'card' }, h('h3', {}, '阿里云账号'), els.accounts, addAccountForm()),
      h('div', { class: 'card' }, h('h3', {}, '运行记录'), els.events),
      settingsCard(),
    ),
  );
  renderDynamic();
}

function renderDynamic() {
  els.meta.textContent = `每 ${S.intervalMinutes} 分钟检查 · 上次 ${fmt(S.lastRunAt)}`;
  els.checkBtn.disabled = S.checking;
  els.banner.replaceChildren(
    ...(S.dryRun ? [h('div', { class: 'banner' }, '当前是「试运行」模式：只记录状态，不会真正启动实例。可在下方设置中关闭。')] : []),
    ...(!S.accounts.length ? [h('div', { class: 'banner' }, '第一步：在「阿里云账号」里添加 AccessKey；第二步：在「守护的实例」里选择要守护的实例。')] : []),
  );
  renderInstances();
  renderAccounts();
  els.events.replaceChildren(
    ...(S.events.length
      ? S.events.map((e) => h('div', {}, h('span', { class: 'muted small mono' }, fmt(e.ts)), ' ', h('span', { class: `badge ${e.level}` }, { ok: '启动', warn: '注意', err: '错误', info: '信息' }[e.level] || e.level), ' ', e.text))
      : [h('div', { class: 'empty' }, '暂无记录')]),
  );
}

function renderInstances() {
  const accName = (id) => S.accounts.find((a) => a.id === id)?.name || '（已删除）';
  if (!S.instances.length) return els.instances.replaceChildren(h('div', { class: 'empty' }, '还没有守护任何实例'));
  els.instances.replaceChildren(
    h(
      'table',
      {},
      h('thead', {}, h('tr', {}, h('th', {}, '实例'), h('th', { class: 'hide-sm' }, '类型 / 地域'), h('th', { class: 'hide-sm' }, '账号'), h('th', {}, '状态'), h('th', {}, '守护'), h('th', {}))),
      h(
        'tbody',
        {},
        S.instances.map((i) =>
          h(
            'tr',
            {},
            h('td', {}, h('div', {}, i.name || i.instanceId), i.name ? h('div', { class: 'muted small mono' }, i.instanceId) : null),
            h('td', { class: 'hide-sm small' }, TYPES[i.type], h('div', { class: 'muted' }, regionName(i.region))),
            h('td', { class: 'hide-sm small' }, accName(i.accountId)),
            h(
              'td',
              {},
              i.enabled ? h('span', { class: `badge ${i.status || ''}` }, STATUS_CN[i.status] || i.status || '待检查') : h('span', { class: 'badge' }, '已暂停'),
              i.enabled && i.checkedAt ? h('div', { class: 'muted small' }, fmt(i.checkedAt)) : null,
              i.enabled && i.error ? h('div', { class: 'err-text' }, i.error) : null,
            ),
            h(
              'td',
              {},
              h('input', {
                type: 'checkbox',
                checked: i.enabled,
                title: '关闭后不再检查和自动启动（需要手动关机时先关掉）',
                onchange: async (e) => {
                  try {
                    S = await api(`/api/instances/${i.id}`, 'PUT', { enabled: e.target.checked });
                    renderDynamic();
                  } catch (err) {
                    toast(err.message, 'err');
                  }
                },
              }),
            ),
            h(
              'td',
              {},
              h(
                'button',
                {
                  class: 'link danger',
                  onclick: async () => {
                    if (!confirm(`不再守护「${i.name || i.instanceId}」？（不会影响实例本身）`)) return;
                    S = await api(`/api/instances/${i.id}`, 'DELETE');
                    renderDynamic();
                  },
                },
                '移除',
              ),
            ),
          ),
        ),
      ),
    ),
  );
}

function renderAccounts() {
  if (!S.accounts.length) return els.accounts.replaceChildren(h('div', { class: 'empty' }, '还没有添加账号'));
  els.accounts.replaceChildren(
    h(
      'table',
      {},
      h('thead', {}, h('tr', {}, h('th', {}, '名称'), h('th', {}, '站点'), h('th', {}, 'AccessKey ID'), h('th', {}))),
      h(
        'tbody',
        {},
        S.accounts.map((a) =>
          h(
            'tr',
            {},
            h('td', {}, a.name),
            h('td', {}, a.site === 'intl' ? '国际站' : '中国站'),
            h('td', { class: 'mono' }, a.accessKeyId),
            h(
              'td',
              {},
              h(
                'button',
                {
                  class: 'link danger',
                  onclick: async () => {
                    if (!confirm(`删除账号「${a.name}」？`)) return;
                    try {
                      S = await api(`/api/accounts/${a.id}`, 'DELETE');
                      render();
                    } catch (err) {
                      toast(err.message, 'err');
                    }
                  },
                },
                '删除',
              ),
            ),
          ),
        ),
      ),
    ),
  );
}

function addAccountForm() {
  const name = h('input', { placeholder: '名称，如：香港国际站', style: 'width:170px' });
  const site = h('select', {}, h('option', { value: 'intl' }, '国际站'), h('option', { value: 'cn' }, '中国站'));
  const ak = h('input', { placeholder: 'AccessKey ID', autocomplete: 'off', style: 'width:220px' });
  const sk = h('input', { type: 'password', placeholder: 'AccessKey Secret', autocomplete: 'new-password', style: 'width:220px' });
  return h(
    'div',
    { style: 'margin-top:12px' },
    h('div', { class: 'row' }, name, site, ak, sk, h(
      'button',
      {
        class: 'primary',
        onclick: async () => {
          try {
            S = await api('/api/accounts', 'POST', { name: name.value, site: site.value, accessKeyId: ak.value, accessKeySecret: sk.value });
            name.value = ak.value = sk.value = '';
            toast('账号已添加');
            render();
          } catch (e) {
            toast(e.message, 'err');
          }
        },
      },
      '添加账号',
    )),
    h('div', { class: 'muted small', style: 'margin-top:6px' }, '建议用 RAM 子账号，只授予 ecs:DescribeInstances、ecs:StartInstance、swas-open:ListInstances、swas-open:StartInstance 四个权限。'),
  );
}

function addInstanceForm() {
  const acc = h('select', {}, S.accounts.map((a) => h('option', { value: a.id }, a.name)));
  const type = h('select', {}, Object.entries(TYPES).map(([k, v]) => h('option', { value: k }, v)));
  const region = h('select', {}, REGIONS.map(([id, n]) => h('option', { value: id }, `${n}  ${id}`)));
  const manualId = h('input', { placeholder: '或直接填实例 ID', style: 'width:200px' });
  const found = h('div');
  const disabled = !S.accounts.length;

  const discover = async (btn) => {
    btn.disabled = true;
    found.replaceChildren(h('div', { class: 'muted small', style: 'margin-top:8px' }, '正在查询…'));
    try {
      const list = await api('/api/discover', 'POST', { accountId: acc.value, type: type.value, region: region.value });
      const watched = new Set(S.instances.map((i) => i.instanceId));
      if (!list.length) return found.replaceChildren(h('div', { class: 'muted small', style: 'margin-top:8px' }, '该账号在这个地域下没有此类实例'));
      const boxes = list.map((it) => ({ it, cb: h('input', { type: 'checkbox', disabled: watched.has(it.instanceId) }) }));
      found.replaceChildren(
        h(
          'table',
          { style: 'margin-top:8px' },
          h(
            'tbody',
            {},
            boxes.map(({ it, cb }) => h('tr', {}, h('td', { style: 'width:30px' }, cb), h('td', {}, it.name || '-'), h('td', { class: 'mono' }, it.instanceId), h('td', {}, h('span', { class: `badge ${it.status}` }, STATUS_CN[it.status] || it.status), watched.has(it.instanceId) ? h('span', { class: 'muted small' }, ' 已在守护') : null))),
          ),
        ),
        h(
          'button',
          {
            class: 'primary',
            style: 'margin-top:8px',
            onclick: async () => {
              const pick = boxes.filter((b) => b.cb.checked).map(({ it }) => ({ accountId: acc.value, type: type.value, region: region.value, instanceId: it.instanceId, name: it.name }));
              if (!pick.length) return toast('请勾选要守护的实例', 'err');
              try {
                S = await api('/api/instances', 'POST', { instances: pick });
                found.replaceChildren();
                toast(`已添加 ${pick.length} 台实例`);
                renderDynamic();
              } catch (e) {
                toast(e.message, 'err');
              }
            },
          },
          '守护选中的实例',
        ),
      );
    } catch (e) {
      found.replaceChildren(h('div', { class: 'err-text', style: 'margin-top:8px' }, '查询失败：' + e.message));
    } finally {
      btn.disabled = false;
    }
  };

  return h(
    'div',
    { style: 'margin-top:12px;border-top:1px solid #eef0f2;padding-top:12px' },
    h(
      'div',
      { class: 'row' },
      acc,
      type,
      region,
      h('button', { disabled, onclick: (e) => discover(e.target) }, '查询该地域的实例'),
      manualId,
      h(
        'button',
        {
          disabled,
          onclick: async () => {
            try {
              S = await api('/api/instances', 'POST', { accountId: acc.value, type: type.value, region: region.value, instanceId: manualId.value });
              manualId.value = '';
              toast('已添加');
              renderDynamic();
            } catch (e) {
              toast(e.message, 'err');
            }
          },
        },
        '添加',
      ),
    ),
    found,
  );
}

function settingsCard() {
  const interval = h('input', { type: 'number', min: 1, max: 1440, value: S.intervalMinutes, style: 'width:90px' });
  const dry = h('input', { type: 'checkbox', checked: S.dryRun });
  const ntype = h('select', {}, [['', '不通知'], ['dingtalk', '钉钉机器人'], ['wecom', '企业微信机器人'], ['feishu', '飞书机器人'], ['telegram', 'Telegram'], ['generic', '通用 JSON']].map(([v, l]) => h('option', { value: v, selected: S.notify?.type === v }, l)));
  const nurl = h('input', { placeholder: 'Webhook 地址（Telegram 填 https://api.telegram.org/bot<TOKEN>/sendMessage）', value: S.notify?.url || '', style: 'flex:1;min-width:260px' });
  const chat = h('input', { placeholder: 'Telegram chat_id', value: S.notify?.chatId || '', style: 'width:150px' });
  const oldPw = h('input', { type: 'password', placeholder: '原密码', autocomplete: 'current-password' });
  const newPw = h('input', { type: 'password', placeholder: '新密码（至少 8 位）', autocomplete: 'new-password' });
  const save = async () => {
    try {
      S = await api('/api/settings', 'PUT', { intervalMinutes: Number(interval.value), dryRun: dry.checked, notify: { type: ntype.value, url: ntype.value ? nurl.value : '', chatId: chat.value } });
      toast('设置已保存');
      renderDynamic();
    } catch (e) {
      toast(e.message, 'err');
    }
  };
  return h(
    'div',
    { class: 'card' },
    h('h3', {}, '设置'),
    h(
      'div',
      { class: 'grid' },
      h('label', {}, '检查间隔'),
      h('div', { class: 'row' }, interval, '分钟'),
      h('label', {}, '试运行'),
      h('label', { style: 'text-align:left;color:inherit' }, dry, ' 只记录、不启动'),
      h('label', {}, '通知'),
      h('div', { class: 'row' }, ntype, nurl, chat),
      h('span'),
      h(
        'div',
        { class: 'row' },
        h('button', { class: 'primary', onclick: save }, '保存设置'),
        h(
          'button',
          {
            onclick: async () => {
              try {
                await api('/api/test-notify', 'POST');
                toast('测试通知已发送');
              } catch (e) {
                toast(e.message, 'err');
              }
            },
          },
          '发送测试通知',
        ),
      ),
      h('label', {}, '修改密码'),
      h(
        'div',
        { class: 'row' },
        oldPw,
        newPw,
        h(
          'button',
          {
            onclick: async () => {
              try {
                await api('/api/password', 'POST', { oldPassword: oldPw.value, newPassword: newPw.value });
                oldPw.value = newPw.value = '';
                toast('密码已修改');
              } catch (e) {
                toast(e.message, 'err');
              }
            },
          },
          '修改',
        ),
      ),
    ),
  );
}

async function checkNow() {
  els.checkBtn.disabled = true;
  els.checkBtn.textContent = '检查中…';
  try {
    S = await api('/api/check', 'POST');
    renderDynamic();
    toast('检查完成');
  } catch (e) {
    toast(e.message, 'err');
  } finally {
    els.checkBtn.textContent = '立即检查';
    els.checkBtn.disabled = false;
  }
}

start();
