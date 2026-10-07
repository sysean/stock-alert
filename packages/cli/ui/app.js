import { buildRows, formatPct, positionPct, scaleFor } from './model.js';

const REFRESH_MS = 3000;
const REPEAT = { once: '只提醒一次', rearm: '回落后再提醒', every: '每次穿越' };
const STATE = { armed: '待触发', fired: '已触发', disarmed: '等待回落', expired: '已用完' };
const KIND = { fired: '触发', skipped: '跳过', error: '错误', test: '测试' };
const TABS = ['board', 'alerts', 'events', 'channels'];

const state = {
  tab: 'board',
  status: null,
  quotes: [],
  alerts: [],
  watchlist: [],
  events: [],
  channels: [],
  expanded: new Set(),
  testResults: {},
  lastPrices: new Map(),
};

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function api(method, path, body) {
  const res = await fetch(`/api${path}`, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data;
  try {
    data = text === '' ? undefined : JSON.parse(text);
  } catch {
    data = undefined;
  }
  if (!res.ok) {
    throw new ApiError(res.status, (data && data.error) || `请求失败（${res.status}）`);
  }
  return data;
}

function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key === 'text') el.textContent = value;
    else el.setAttribute(key, value === true ? '' : value);
  }
  for (const kid of kids.flat()) {
    if (kid === undefined || kid === null || kid === false) continue;
    el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

const $ = (selector) => document.querySelector(selector);
const dirArrow = (d) => (d === 'up' ? '↑' : '↓');
const num = (n) => String(n);

let toastTimer;
function toast(message) {
  const el = $('#toast');
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
}

function signClass(value) {
  if (value === null || value === 0) return 'flat';
  return value > 0 ? 'up' : 'down';
}

/* ---------- vitals & banner ---------- */

function renderVitals() {
  const s = state.status;
  const dot = $('#v-dot');
  $('#v-daemon-text').textContent = s ? '后台服务运行中' : '后台服务未连接';
  dot.className = `dot ${s ? 'ok' : 'bad'}`;
  $('#v-market').textContent = s ? (s.marketOpen ? '交易时段' : '休市中，不拉取行情') : '';
  $('#v-poll').textContent = s ? `开市时每 ${s.pollIntervalSec} 秒检查一次` : '';
}

function setBanner(offline) {
  const banner = $('#banner');
  banner.hidden = !offline;
  if (offline) {
    banner.replaceChildren(
      '连不上后台服务。在终端运行 ',
      h('code', { text: 'sa daemon start' }),
      ' 后，这里会自动恢复。',
    );
  }
}

/* ---------- board ---------- */

const rowParts = new Map();

function ladderFor(row) {
  if (row.liveAlerts.length === 0) {
    return h('div', { class: 'ladder is-empty' }, h('span', { class: 'ladder-empty', text: '没有生效的提醒价位' }));
  }
  const wrap = h('div', { class: 'ladder' });
  const shown = row.alerts.filter((a) => a.state !== 'expired' || a.enabled);
  const scale = scaleFor(row.price, shown.map((a) => a.level));
  for (const a of shown) {
    const dead = !a.enabled || a.state === 'expired';
    wrap.append(
      h(
        'span',
        { class: `tick ${a.direction}${dead ? ' dead' : ''}`, style: `left:${positionPct(a.level, scale)}%` },
        h('span', { class: 'lab', text: `${dirArrow(a.direction)}${num(a.level)}` }),
      ),
    );
  }
  const needle = h('span', { class: 'needle', 'aria-hidden': 'true' });
  if (row.price === null) needle.hidden = true;
  else needle.style.left = `${positionPct(row.price, scale)}%`;
  wrap.append(needle);
  return wrap;
}

function ladderSignature(row) {
  return JSON.stringify(row.alerts.map((a) => [a.level, a.direction, a.enabled, a.state]));
}

function nextText(row) {
  if (row.price === null) return h('span', { class: 'muted', text: '等待行情' });
  if (!row.nearest) return h('span', { class: 'muted', text: '没有待触发的提醒' });
  const { alert, distancePct } = row.nearest;
  return h(
    'span',
    {},
    `离 `,
    h('strong', { text: `${dirArrow(alert.direction)}${num(alert.level)}` }),
    ` 还差 ${Math.abs(distancePct).toFixed(2)}%`,
  );
}

function createRow(code) {
  const name = h('span', { class: 'name' });
  const codeEl = h('span', { class: 'code', text: code });
  const price = h('span', { class: 'price' });
  const chg = h('span', { class: 'chg' });
  const next = h('span', { class: 'next' });
  const ladderHost = h('span', { class: 'ladder-host' });
  const head = h(
    'button',
    {
      class: 'row-head',
      type: 'button',
      'aria-expanded': 'false',
      onclick: () => {
        if (state.expanded.has(code)) state.expanded.delete(code);
        else state.expanded.add(code);
        renderBoard();
      },
    },
    h('span', { class: 'who' }, name, codeEl),
    h('span', { class: 'quote' }, price, chg),
    ladderHost,
    next,
  );
  const detail = h('div', { class: 'detail', hidden: true });
  const el = h('article', { class: 'row', 'data-code': code }, head, detail);
  return { el, head, name, codeEl, price, chg, next, ladderHost, detail, signature: '' };
}

function updateRow(parts, row) {
  parts.name.textContent = row.name ?? row.code;
  parts.codeEl.hidden = row.name === null;
  const previous = state.lastPrices.get(row.code);
  parts.price.textContent = row.price === null ? '-' : num(row.price);
  if (row.price !== null && previous !== undefined && previous !== row.price) {
    parts.price.classList.remove('flash-up', 'flash-down');
    void parts.price.offsetWidth;
    parts.price.classList.add(row.price > previous ? 'flash-up' : 'flash-down');
  }
  if (row.price !== null) state.lastPrices.set(row.code, row.price);
  parts.chg.textContent = formatPct(row.changePct);
  parts.chg.className = `chg ${signClass(row.changePct)}`;
  parts.next.replaceChildren(nextText(row));

  const signature = ladderSignature(row);
  if (signature !== parts.signature || !parts.ladderHost.firstChild) {
    parts.ladderHost.replaceChildren(ladderFor(row));
    parts.signature = signature;
  } else {
    const scale = scaleFor(row.price, row.alerts.filter((a) => a.state !== 'expired' || a.enabled).map((a) => a.level));
    const needle = parts.ladderHost.querySelector('.needle');
    if (needle) {
      needle.hidden = row.price === null;
      if (row.price !== null) needle.style.left = `${positionPct(row.price, scale)}%`;
    }
  }

  const open = state.expanded.has(row.code);
  parts.head.setAttribute('aria-expanded', String(open));
  parts.detail.hidden = !open;
  if (open) parts.detail.replaceChildren(detailFor(row));
}

function stateChip(a) {
  if (!a.enabled) return h('span', { class: 'chip', text: '已停用' });
  return h('span', { class: `chip ${a.state ?? ''}`, text: STATE[a.state] ?? a.state ?? '-' });
}

const armedDeletes = new Map();
function confirmButton(label, onConfirm, key) {
  const btn = h('button', { class: 'btn small danger', type: 'button', text: label });
  btn.addEventListener('click', () => {
    if (armedDeletes.has(key)) {
      clearTimeout(armedDeletes.get(key));
      armedDeletes.delete(key);
      onConfirm();
      return;
    }
    btn.textContent = '再点一次确认';
    armedDeletes.set(
      key,
      setTimeout(() => {
        armedDeletes.delete(key);
        btn.textContent = label;
      }, 3000),
    );
  });
  return btn;
}

async function toggleAlert(alert, enabled) {
  try {
    await api('PATCH', `/alerts/${encodeURIComponent(alert.id)}`, { enabled });
    toast(enabled ? '已启用提醒' : '已停用提醒');
  } catch (error) {
    toast(error.message);
  }
  await refresh();
}

async function removeAlert(alert) {
  try {
    await api('DELETE', `/alerts/${encodeURIComponent(alert.id)}`);
    toast('已删除提醒');
  } catch (error) {
    toast(error.message);
  }
  await refresh();
}

function alertLine(a) {
  const toggle = h(
    'label',
    { class: 'switch', title: a.enabled ? '停用' : '启用' },
    h('input', {
      type: 'checkbox',
      checked: a.enabled,
      'aria-label': `启用 ${a.code} ${a.level}`,
      onchange: (event) => toggleAlert(a, event.target.checked),
    }),
    h('span'),
  );
  return h(
    'div',
    { class: 'alert-line' },
    h('span', { class: 'lvl', text: `${dirArrow(a.direction)} ${num(a.level)}` }),
    h('span', { class: 'a-rep', text: REPEAT[a.repeat] ?? a.repeat }),
    h('span', { class: 'a-state' }, stateChip(a)),
    h('span', { class: 'a-note muted', text: a.note ?? '' }),
    h('span', { class: 'a-toggle' }, toggle),
    h('span', { class: 'a-del' }, confirmButton('删除', () => removeAlert(a), `alert:${a.id}`)),
  );
}

function detailFor(row) {
  const inner = h('div', { class: 'detail-inner' });
  if (row.alerts.length === 0) {
    inner.append(h('p', { class: 'muted', text: '这只股票还没有提醒价位。' }));
  }
  for (const a of row.alerts) inner.append(alertLine(a));
  inner.append(
    h(
      'div',
      { class: 'detail-actions' },
      h('button', { class: 'btn small', type: 'button', text: '添加提醒', onclick: () => openAdd(row.code) }),
      confirmButton('移除这只股票', () => removeStock(row.code), `stock:${row.code}`),
    ),
  );
  return inner;
}

async function removeStock(code) {
  try {
    for (const a of state.alerts.filter((x) => x.code === code)) {
      await api('DELETE', `/alerts/${encodeURIComponent(a.id)}`);
    }
    await api('DELETE', `/watchlist/${encodeURIComponent(code)}`);
    toast(`已移除 ${code}`);
  } catch (error) {
    toast(error.message);
  }
  await refresh();
}

function emptyBoard() {
  return h(
    'div',
    { class: 'empty' },
    h('h2', { text: '还没有盯的股票' }),
    h('p', { text: '添加一个提醒价位，后台服务会在价格穿越时通知你。' }),
    h('button', { class: 'btn primary', type: 'button', text: '添加第一个提醒', onclick: () => openAdd() }),
    h('p', { style: 'margin-top:18px' }, '也可以在终端运行 ', h('code', { text: 'sa add 600519 --at 1500 --direction up' })),
  );
}

function renderBoard() {
  const panel = $('#panel-board');
  const rows = buildRows(state.watchlist, state.quotes, state.alerts);
  if (rows.length === 0) {
    rowParts.clear();
    panel.replaceChildren(emptyBoard());
    return;
  }
  if (panel.querySelector('.empty')) panel.replaceChildren();
  const wanted = new Set(rows.map((r) => r.code));
  for (const [code, parts] of rowParts) {
    if (!wanted.has(code)) {
      parts.el.remove();
      rowParts.delete(code);
    }
  }
  rows.forEach((row, index) => {
    let parts = rowParts.get(row.code);
    if (!parts) {
      parts = createRow(row.code);
      rowParts.set(row.code, parts);
    }
    updateRow(parts, row);
    if (panel.children[index] !== parts.el) panel.insertBefore(parts.el, panel.children[index] ?? null);
  });
}

/* ---------- alerts tab ---------- */

function renderAlerts() {
  const panel = $('#panel-alerts');
  if (state.alerts.length === 0) {
    panel.replaceChildren(
      h('div', { class: 'empty' }, h('h2', { text: '没有提醒' }), h('button', { class: 'btn primary', type: 'button', text: '添加提醒', onclick: () => openAdd() })),
    );
    return;
  }
  const rows = [...state.alerts]
    .sort((a, b) => a.code.localeCompare(b.code) || b.level - a.level)
    .map((a) =>
      h(
        'tr',
        {},
        h('td', { text: a.code }),
        h('td', { class: 'num', text: `${dirArrow(a.direction)} ${num(a.level)}` }),
        h('td', { text: REPEAT[a.repeat] ?? a.repeat }),
        h('td', {}, stateChip(a)),
        h('td', { class: 'muted', text: a.notifiers && a.notifiers.length ? a.notifiers.join('、') : '全部渠道' }),
        h('td', { class: 'muted', text: a.note ?? '' }),
        h(
          'td',
          {},
          h(
            'label',
            { class: 'switch' },
            h('input', { type: 'checkbox', checked: a.enabled, 'aria-label': `启用 ${a.code} ${a.level}`, onchange: (e) => toggleAlert(a, e.target.checked) }),
            h('span'),
          ),
        ),
        h('td', {}, confirmButton('删除', () => removeAlert(a), `alert:${a.id}`)),
      ),
    );
  panel.replaceChildren(
    h(
      'div',
      { class: 'scroll' },
      h(
        'table',
        { class: 'sheet' },
        h('thead', {}, h('tr', {}, ...['股票', '价位', '触发后', '状态', '通知渠道', '备注', '启用', ''].map((t) => h('th', { text: t })))),
        h('tbody', {}, rows),
      ),
    ),
  );
}

/* ---------- events tab ---------- */

function formatTime(iso) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleString('zh-CN', { hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function renderEvents() {
  const panel = $('#panel-events');
  if (state.events.length === 0) {
    panel.replaceChildren(h('div', { class: 'empty' }, h('h2', { text: '还没有事件' }), h('p', { text: '提醒触发、测试通知或行情出错时，会记录在这里。' })));
    return;
  }
  const rows = state.events.map((e) =>
    h(
      'tr',
      {},
      h('td', { class: 'muted', text: formatTime(e.ts) }),
      h('td', {}, h('span', { class: `chip ${e.kind === 'error' ? '' : e.kind}`, text: KIND[e.kind] ?? e.kind })),
      h('td', { text: e.code === 'system' ? '行情服务' : e.code }),
      h('td', { class: 'num', text: e.price === undefined ? '' : num(e.price) }),
      h('td', { text: e.level === undefined ? '' : `${dirArrow(e.direction)} ${num(e.level)}` }),
      h('td', { class: 'muted', text: e.message ?? '' }),
    ),
  );
  panel.replaceChildren(
    h(
      'div',
      { class: 'scroll' },
      h(
        'table',
        { class: 'sheet' },
        h('thead', {}, h('tr', {}, ...['时间', '类型', '股票', '现价', '提醒价位', '说明'].map((t) => h('th', { text: t })))),
        h('tbody', {}, rows),
      ),
    ),
  );
}

/* ---------- channels tab ---------- */

async function testChannel(id) {
  state.testResults[id] = { pending: true };
  renderChannels();
  try {
    const { results } = await api('POST', `/channels/${encodeURIComponent(id)}/test`);
    const failed = results.filter((r) => r.status !== 'sent');
    state.testResults[id] = failed.length
      ? { ok: false, text: failed.map((r) => r.error || '发送失败').join('；') }
      : { ok: true, text: '测试消息已发送' };
  } catch (error) {
    state.testResults[id] = { ok: false, text: error.message };
  }
  renderChannels();
  await loadEvents();
}

function renderChannels() {
  const panel = $('#panel-channels');
  if (state.channels.length === 0) {
    panel.replaceChildren(h('div', { class: 'empty' }, h('h2', { text: '没有可用渠道' })));
    return;
  }
  panel.replaceChildren(
    ...state.channels.map((c) => {
      const result = state.testResults[c.id];
      return h(
        'div',
        { class: 'channel' },
        h('span', { class: 'id', text: c.id }),
        h('span', {
          class: `result${result && result.ok === false ? ' bad' : ''}`,
          text: !result ? '' : result.pending ? '发送中…' : result.text,
        }),
        h('button', { class: 'btn small', type: 'button', text: '发送测试', disabled: result && result.pending, onclick: () => testChannel(c.id) }),
      );
    }),
  );
}

/* ---------- data loading ---------- */

async function loadEvents() {
  state.events = await api('GET', '/events?limit=60');
  if (state.tab === 'events') renderEvents();
}

async function refresh() {
  try {
    const [status, quotes, alerts, watchlist, channels] = await Promise.all([
      api('GET', '/status'),
      api('GET', '/quotes'),
      api('GET', '/alerts'),
      api('GET', '/watchlist'),
      api('GET', '/channels'),
    ]);
    Object.assign(state, { status, quotes, alerts, watchlist, channels });
    setBanner(false);
    if (state.tab === 'events') await loadEvents();
  } catch (error) {
    state.status = null;
    setBanner(true);
    renderVitals();
    return;
  }
  renderVitals();
  renderBoard();
  if (state.tab === 'alerts') renderAlerts();
  if (state.tab === 'channels') renderChannels();
}

/* ---------- tabs ---------- */

function selectTab(tab, focus) {
  state.tab = tab;
  for (const name of TABS) {
    const selected = name === tab;
    const button = $(`#tab-${name}`);
    button.setAttribute('aria-selected', String(selected));
    button.tabIndex = selected ? 0 : -1;
    $(`#panel-${name}`).hidden = !selected;
    if (selected && focus) button.focus();
  }
  if (tab === 'alerts') renderAlerts();
  if (tab === 'channels') renderChannels();
  if (tab === 'events') loadEvents().catch(() => {});
  history.replaceState(null, '', `#${tab}`);
}

for (const name of TABS) {
  $(`#tab-${name}`).addEventListener('click', () => selectTab(name));
}
$('.tabs').addEventListener('keydown', (event) => {
  const index = TABS.indexOf(state.tab);
  if (event.key === 'ArrowRight') selectTab(TABS[(index + 1) % TABS.length], true);
  if (event.key === 'ArrowLeft') selectTab(TABS[(index + TABS.length - 1) % TABS.length], true);
});

/* ---------- add dialog ---------- */

const dialog = $('#add-dialog');
const form = $('#add-form');

function openAdd(code) {
  form.reset();
  $('#add-error').hidden = true;
  if (code) form.elements.code.value = code.split('.')[0];
  const list = $('#add-channel-list');
  list.replaceChildren(
    ...state.channels.map((c) => h('label', {}, h('input', { type: 'checkbox', name: 'channel', value: c.id }), c.id)),
  );
  $('#add-channels').hidden = state.channels.length < 2;
  dialog.showModal();
  (code ? form.elements.level : form.elements.code).focus();
}

$('#open-add').addEventListener('click', () => openAdd());
$('#add-cancel').addEventListener('click', () => dialog.close());

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const data = new FormData(form);
  const level = Number(data.get('level'));
  const error = $('#add-error');
  const fail = (message) => {
    error.textContent = message;
    error.hidden = false;
  };
  if (!String(data.get('code')).trim()) return fail('请填写股票代码。');
  if (!Number.isFinite(level) || level <= 0) return fail('提醒价位必须是大于 0 的数字。');
  try {
    await api('POST', '/alerts', {
      code: String(data.get('code')).trim(),
      level,
      direction: data.get('direction'),
      repeat: data.get('repeat'),
      notifiers: data.getAll('channel'),
      ...(String(data.get('note')).trim() ? { note: String(data.get('note')).trim() } : {}),
    });
  } catch (e) {
    return fail(e.message);
  }
  dialog.close();
  toast('已添加提醒');
  await refresh();
});

/* ---------- start ---------- */

const initial = location.hash.slice(1);
selectTab(TABS.includes(initial) ? initial : 'board');
refresh();
setInterval(() => {
  if (!document.hidden && !dialog.open) refresh();
}, REFRESH_MS);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refresh();
});
