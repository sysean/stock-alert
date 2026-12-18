import {
  buildRows,
  deviationPct,
  filterRows,
  firedTodayByCode,
  formatLogFields,
  formatPct,
  positionPct,
  proximityOf,
  limitRange,
  quoteFreshness,
  referencePrice,
  reachabilityOf,
  scaleFor,
  sessionFraction,
  sortRows,
  sparkGeometry,
  splitByKind,
  summarize,
} from './model.js';

const REFRESH_MS = 3000;
const REPEAT = { once: '只提醒一次', rearm: '回落后再提醒', every: '每次穿越' };
const STATE = { armed: '待触发', fired: '已触发', disarmed: '等待回落', expired: '已用完' };
const KIND = { fired: '触发', skipped: '跳过', error: '错误', test: '测试' };
const TABS = ['stocks', 'indexes', 'alerts', 'events', 'channels', 'logs'];
const LEVEL = { error: '错误', warn: '警告', info: '信息' };

function load(key, fallback) {
  try {
    return localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}
function save(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // storage unavailable: preferences just won't persist
  }
}

const state = {
  tab: 'stocks',
  status: null,
  overview: null,
  quotes: [],
  alerts: [],
  watchlist: [],
  events: [],
  channels: [],
  expanded: new Set(),
  testResults: {},
  boards: [],
  boardsLoaded: false,
  intraday: {},
  lastPrices: new Map(),
  lastOk: null,
  // Each board keeps its own ordering: level proximity for stocks, ranking by change for indices.
  sorts: {
    stocks: load('sa.sort.stocks', 'proximity'),
    indexes: load('sa.sort.indexes', 'change'),
  },
  query: '',
  eventKind: 'all',
  logs: [],
  logLevel: 'all',
  logsError: null,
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
const clock = (d) => d.toLocaleTimeString('zh-CN', { hour12: false });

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

const REACH = {
  reachable: { text: '今日可触达', cls: 'ok' },
  unreachable: { text: '今日无法触达', cls: 'out' },
};

function reachNote(row) {
  const l = row.limits;
  return l ? `今日涨停价 ${l.up}，跌停价 ${l.down}（按昨收或最近收盘价 ±${l.pct}% 估算）` : '';
}

function reachTag(alertOrRow, row) {
  const info = REACH[alertOrRow.reach];
  if (!info) return null;
  return h('small', { class: `reach ${info.cls}`, title: row ? reachNote(row) : '', text: info.text });
}

const limitRangeOf = (base) => limitRange(referencePrice(base, new Date()), base.code, base.name);

const marketOpen = () => Boolean(state.status && state.status.marketOpen);

/* ---------- status bar & alarm rail ---------- */

function renderStatusBar() {
  const s = state.status;
  $('#lamp').className = `lamp ${s ? 'ok' : 'bad'}`;
  $('#v-daemon').textContent = s ? '后台服务运行中' : '后台服务未连接';
  $('#v-market').textContent = s ? (s.marketOpen ? '交易时段' : '休市，暂停取行情') : '';
  const interval = $('#interval');
  interval.disabled = !s;
  if (s && interval.value !== String(s.pollIntervalSec)) {
    if (![...interval.options].some((o) => o.value === String(s.pollIntervalSec))) {
      // A value set outside the dropdown (config file or CLI) still has to be shown truthfully.
      const extra = h('option', { value: String(s.pollIntervalSec), text: `${s.pollIntervalSec} 秒` });
      const after = [...interval.options].find((o) => Number(o.value) > s.pollIntervalSec);
      interval.insertBefore(extra, after ?? null);
    }
    interval.value = String(s.pollIntervalSec);
  }
  const refresh = $('#v-refresh');
  if (!state.lastOk) {
    refresh.textContent = '';
    return;
  }
  const lag = Date.now() - state.lastOk.getTime();
  refresh.textContent = lag > REFRESH_MS * 3 ? `数据已 ${Math.round(lag / 1000)} 秒未更新` : `刷新于 ${clock(state.lastOk)}`;
  refresh.className = `vital${lag > REFRESH_MS * 3 ? ' warn' : ''}`;
}

function renderRail(rows) {
  const summary = summarize(rows, state.events, new Date());
  $('#near-count').textContent = String(summary.nearCount);
  $('#mod-near').dataset.state = summary.nearCount > 0 ? 'warning' : 'idle';

  $('#fired-count').textContent = String(summary.todayFires.length);
  $('#mod-fired').dataset.state = summary.todayFires.length > 0 ? 'critical' : 'idle';
  const latest = summary.todayFires[0];
  if (latest) {
    const name = state.quotes.find((q) => q.code === latest.code)?.name ?? latest.code;
    $('#fired-note').textContent = `最近：${name} ${latest.direction ? dirArrow(latest.direction) : ''}${latest.level ?? ''}`;
  } else {
    $('#fired-note').textContent = '暂无';
  }

  const stale = rows.filter((r) => r.quoteTs && quoteFreshness(r.quoteTs, new Date(), marketOpen()).stale).length;
  const feed = $('#feed-state');
  const mod = $('#mod-feed');
  if (summary.recentErrors.length > 0) {
    feed.textContent = `出错 ${summary.recentErrors.length} 次`;
    mod.dataset.state = 'critical';
    $('#feed-note').textContent = summary.recentErrors[0].message ?? '';
  } else if (stale > 0) {
    feed.textContent = `${stale} 只滞后`;
    mod.dataset.state = 'warning';
    $('#feed-note').textContent = '交易时段内行情超过 3 分钟未更新';
  } else {
    feed.textContent = '正常';
    mod.dataset.state = 'normal';
    $('#feed-note').textContent = state.status && !state.status.marketOpen ? '休市，显示最近收盘价' : '';
  }
}

function setBanner(offline) {
  const banner = $('#banner');
  banner.hidden = !offline;
  if (offline) {
    banner.replaceChildren('连不上后台服务。在终端运行 ', h('code', { text: 'stockalert daemon start' }), ' 后，这里会自动恢复。');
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
  const nearestLevel = row.nearest ? row.nearest.alert.level : null;
  const nearNearest = proximityOf(row) === 'near';
  for (const a of shown) {
    const dead = !a.enabled || a.state === 'expired';
    const isNearest = !dead && a.level === nearestLevel;
    const cls = ['tick', a.direction, dead ? 'dead' : '', !dead && a.reach === 'unreachable' ? 'out' : '', isNearest ? 'nearest' : '', isNearest && nearNearest ? 'near' : '']
      .filter(Boolean)
      .join(' ');
    wrap.append(
      h('span', { class: cls, style: `left:${positionPct(a.level, scale)}%` }, h('span', { class: 'lab', text: `${dirArrow(a.direction)}${num(a.level)}` })),
    );
  }
  const needle = h('span', { class: 'needle', 'aria-hidden': 'true' });
  if (row.price === null) needle.hidden = true;
  else needle.style.left = `${positionPct(row.price, scale)}%`;
  wrap.append(needle);
  return wrap;
}

function ladderSignature(row) {
  return JSON.stringify([row.alerts.map((a) => [a.level, a.direction, a.enabled, a.state, a.reach]), row.nearest && row.nearest.alert.level, proximityOf(row)]);
}

// Static markup, no user data: a push-pin outline that fills in when pinned.
const PIN_SVG =
  '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false"><path d="M9.6 1.6l4.8 4.8-1.6.6-2.3 2.3.3 3-1 1-2.7-2.7-3.9 3.9-.7-.7 3.9-3.9L3.7 7.2l1-1 3 .3 2.3-2.3z"/></svg>';

async function togglePin(code, pinned) {
  await mutate(async () => {
    if (!state.watchlist.some((w) => w.code === code)) {
      await api('POST', '/watchlist', { code });
    }
    await api('PATCH', `/watchlist/${encodeURIComponent(code)}`, { pinned });
  }, pinned ? `已置顶 ${code}` : `已取消置顶 ${code}`);
}

function createRow(code) {
  const name = h('span', { class: 'name' });
  const codeEl = h('span', { class: 'code', text: code });
  const today = h('span', { class: 'today', hidden: true });
  const price = h('span', { class: 'price' });
  const fresh = h('span', { class: 'fresh' });
  const chg = h('span', { class: 'chg' });
  const spark = h('span', { class: 'spark-cell' });
  const ladderHost = h('span', { class: 'ladder-host' });
  const lvl = h('span', { class: 'lvl-cell' });
  const dev = h('span', { class: 'dev-cell' });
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
    h('span', { class: 'pin-gutter', 'aria-hidden': 'true' }),
    h('span', { class: 'who' }, name, h('span', {}, codeEl, today)),
    h('span', { class: 'px' }, price, fresh),
    chg,
    spark,
    ladderHost,
    lvl,
    dev,
  );
  const detail = h('div', { class: 'detail', hidden: true });
  const pin = h('button', { class: 'pin', type: 'button', 'aria-pressed': 'false', title: '置顶' });
  pin.innerHTML = PIN_SVG;
  const el = h('article', { class: 'row', 'data-code': code }, pin, head, detail);
  return { el, pin, head, name, codeEl, today, price, fresh, chg, spark, ladderHost, lvl, dev, detail, signature: '', sparkKey: '' };
}

/** Intraday preview: a smoothed line over the compressed session axis, previous close dashed. */
function renderSpark(parts, row) {
  const series = state.intraday[row.code];
  const geometry = series
    ? sparkGeometry(series.points, series.prevClose ?? row.prevClose, 132, 30)
    : null;
  const key = geometry === null
    ? 'empty'
    : `${series.points.length}:${geometry.line.length}:${series.points.at(-1).price}`;
  if (key === parts.sparkKey) return;
  parts.sparkKey = key;
  if (geometry === null) {
    parts.spark.innerHTML =
      '<svg class="spark flat" width="132" height="30" viewBox="0 0 132 30" aria-hidden="true">' +
      '<line class="placeholder" x1="3" y1="15" x2="129" y2="15" stroke-dasharray="2 3"/></svg>';
    return;
  }
  const baseline =
    geometry.baselineY === null
      ? ''
      : `<line class="base" x1="3" x2="129" y1="${geometry.baselineY.toFixed(1)}" y2="${geometry.baselineY.toFixed(1)}" stroke-dasharray="2 3"/>`;
  parts.spark.innerHTML =
    `<svg class="spark ${signClass(row.changePct)}" width="132" height="30" viewBox="0 0 132 30" aria-hidden="true">` +
    `<path class="area" d="${geometry.area}" fill="currentColor" opacity=".14"/>` +
    baseline +
    `<path class="line" d="${geometry.line}" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" stroke-linecap="round"/>` +
    `<circle class="dot" cx="${geometry.lastX.toFixed(1)}" cy="${geometry.lastY.toFixed(1)}" r="2.1" fill="currentColor"/>` +
    '</svg>';
}

function updateRow(parts, row, firedCounts) {
  parts.name.textContent = row.name ?? row.code;
  parts.codeEl.hidden = row.name === null;
  const previous = state.lastPrices.get(row.code);
  parts.price.textContent = row.price === null ? '-' : num(row.price);
  if (row.price !== null && previous !== undefined && previous !== row.price) {
    parts.price.classList.remove('tint-up', 'tint-down');
    void parts.price.offsetWidth;
    parts.price.classList.add(row.price > previous ? 'tint-up' : 'tint-down');
  }
  if (row.price !== null) state.lastPrices.set(row.code, row.price);
  const fresh = quoteFreshness(row.quoteTs, new Date(), marketOpen());
  parts.fresh.textContent = fresh.label;
  parts.fresh.className = `fresh${fresh.stale ? ' stale' : ''}`;
  parts.chg.textContent = formatPct(row.changePct);
  parts.chg.className = `chg ${signClass(row.changePct)}`;
  renderSpark(parts, row);

  parts.el.dataset.pinned = row.pinned ? '1' : '0';
  parts.pin.setAttribute('aria-pressed', String(row.pinned));
  parts.pin.title = row.pinned ? '取消置顶' : '置顶';
  parts.pin.setAttribute('aria-label', `${row.pinned ? '取消置顶' : '置顶'} ${row.name ?? row.code}`);
  parts.pin.onclick = () => togglePin(row.code, !row.pinned);
  const prox = proximityOf(row);
  parts.el.dataset.prox = prox;
  const firedCount = firedCounts[row.code] ?? 0;
  parts.today.hidden = firedCount === 0;
  parts.today.textContent = firedCount === 0 ? '' : `今日触发 ${firedCount} 次`;

  if (row.nearest) {
    const a = row.nearest.alert;
    const info = REACH[a.reach];
    parts.lvl.replaceChildren(
      `${dirArrow(a.direction)}${num(a.level)}`,
      info
        ? h('span', { class: `sub ${info.cls}`, title: reachNote(row), text: info.text })
        : h('span', { class: 'sub', text: REPEAT[a.repeat] ?? '' }),
    );
    const d = row.nearest.distancePct;
    parts.dev.replaceChildren(
      h('span', { class: prox === 'near' ? 'near' : '', text: `${d > 0 ? '+' : ''}${d.toFixed(2)}%` }),
      h('span', { class: 'sub', text: prox === 'near' ? '接近触发' : '距价位' }),
    );
  } else {
    parts.lvl.replaceChildren(h('span', { class: 'muted', text: '-' }));
    parts.dev.replaceChildren(h('span', { class: 'muted', text: row.price === null ? '等待行情' : '-' }));
  }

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
  parts.el.dataset.open = open ? '1' : '0';
  parts.detail.hidden = !open;
  if (open) parts.detail.replaceChildren(detailFor(row));
}

function stateChip(a) {
  if (!a.enabled) return h('span', { class: 'chip', text: '已停用' });
  return h('span', { class: `chip ${a.state ?? ''}`, text: STATE[a.state] ?? a.state ?? '-' });
}

let editingNote = false;

/** A note you can click to edit: Enter or clicking away saves, Esc cancels, an empty note removes it. */
function noteCell(alert) {
  const wrap = h('span', { class: 'note' });
  const show = () => {
    editingNote = false;
    wrap.replaceChildren(
      h('button', { type: 'button', class: `note-btn${alert.note ? '' : ' blank'}`, title: '点击修改备注', onclick: edit, text: alert.note || '添加备注' }),
    );
  };
  const edit = () => {
    editingNote = true;
    const input = h('input', { class: 'note-input', value: alert.note ?? '', maxlength: '200', 'aria-label': '备注' });
    let done = false;
    const save = async () => {
      if (done) return;
      done = true;
      const value = input.value.trim();
      if (value === (alert.note ?? '')) {
        show();
        return;
      }
      editingNote = false;
      await mutate(() => api('PATCH', `/alerts/${encodeURIComponent(alert.id)}`, { note: value }), value ? '已保存备注' : '已清除备注');
    };
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        save();
      } else if (event.key === 'Escape') {
        event.stopPropagation();
        done = true;
        show();
      }
    });
    input.addEventListener('blur', save);
    wrap.replaceChildren(input);
    input.focus();
    input.select();
  };
  show();
  return wrap;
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

async function mutate(action, success) {
  try {
    await action();
    toast(success);
  } catch (error) {
    toast(error.message);
  }
  await refresh();
}

const toggleAlert = (alert, enabled) =>
  mutate(() => api('PATCH', `/alerts/${encodeURIComponent(alert.id)}`, { enabled }), enabled ? '已启用提醒' : '已停用提醒');
const removeAlert = (alert) => mutate(() => api('DELETE', `/alerts/${encodeURIComponent(alert.id)}`), '已删除提醒');

function switchFor(alert) {
  return h(
    'label',
    { class: 'switch', title: alert.enabled ? '停用' : '启用' },
    h('input', { type: 'checkbox', checked: alert.enabled, 'aria-label': `启用 ${alert.code} ${alert.level}`, onchange: (e) => toggleAlert(alert, e.target.checked) }),
    h('span'),
  );
}

function alertLine(a, price, row) {
  const dev = deviationPct(price, a.level);
  return h(
    'div',
    { class: 'alert-line' },
    h('span', { class: 'lvl' }, `${dirArrow(a.direction)} ${num(a.level)}`, a.enabled && a.state !== 'expired' ? reachTag(a, row) : null),
    h('span', { class: 'dev', text: dev === null ? '-' : `${dev > 0 ? '+' : ''}${dev.toFixed(2)}%` }),
    h('span', { class: 'a-rep', text: REPEAT[a.repeat] ?? a.repeat }),
    h('span', { class: 'a-state' }, stateChip(a)),
    h('span', { class: 'a-note' }, noteCell(a)),
    h('span', { class: 'a-toggle' }, switchFor(a)),
    h('span', { class: 'a-del' }, confirmButton('删除', () => removeAlert(a), `alert:${a.id}`)),
  );
}

function detailFor(row) {
  const inner = h('div', { class: 'detail-inner' });
  if (row.alerts.length === 0) {
    inner.append(h('p', { class: 'muted', text: '这只股票还没有提醒价位。' }));
  }
  for (const a of row.alerts) inner.append(alertLine(a, row.price, row));
  inner.append(
    h(
      'div',
      { class: 'detail-actions' },
      h('button', {
        class: 'btn small',
        type: 'button',
        text: '添加提醒',
        onclick: () => openAdd(row.code, row.kind === 'index' ? 'index' : 'stock'),
      }),
      confirmButton('移除这只股票', () => removeStock(row.code), `stock:${row.code}`),
    ),
  );
  return inner;
}

const removeStock = (code) =>
  mutate(async () => {
    for (const a of state.alerts.filter((x) => x.code === code)) {
      await api('DELETE', `/alerts/${encodeURIComponent(a.id)}`);
    }
    await api('DELETE', `/watchlist/${encodeURIComponent(code)}`);
  }, `已移除 ${code}`);

function emptyBoard(kind = 'stocks') {
  if (kind === 'indexes') {
    return h(
      'div',
      { class: 'empty' },
      h('h2', { text: '还没有盯的指数' }),
      h('p', { text: '给上证、深证、创业板等指数设一个价位，穿越时后台会通知你。' }),
      h('button', { class: 'btn primary', type: 'button', text: '添加指数提醒', onclick: () => openAdd(undefined, 'index') }),
      h('p', { style: 'margin-top:16px' }, '指数和个股分开，互不影响。'),
    );
  }
  return h(
    'div',
    { class: 'empty' },
    h('h2', { text: '还没有盯的股票' }),
    h('p', { text: '添加一个提醒价位，后台服务会在价格穿越时通知你。个股和 ETF 都可以。' }),
    h('button', { class: 'btn primary', type: 'button', text: '添加第一个提醒', onclick: () => openAdd() }),
    h('p', { style: 'margin-top:16px' }, '也可以在终端运行 ', h('code', { text: 'stockalert add 600519 --at 1500 --direction up' })),
  );
}

function boardColumns() {
  return h(
    'div',
    { class: 'cols', 'aria-hidden': 'true' },
    ...['', '名称', '现价', '涨跌', '分时', '价位标尺', '最近价位', '偏差'].map((t) => h('span', { text: t })),
  );
}

function renderBoard() {
  const all = buildRows(state.watchlist, state.quotes, state.alerts);
  const firedCounts = firedTodayByCode(state.events, new Date());
  renderRail(all);
  const { stocks, indexes } = splitByKind(all);
  renderBoardPanel('stocks', stocks, firedCounts);
  renderBoardPanel('indexes', indexes, firedCounts);
}

function renderBoardPanel(kind, all, firedCounts) {
  const panel = $(`#panel-${kind}`);
  if (all.length === 0) {
    for (const [code, parts] of rowParts) {
      if (parts.el.parentElement === panel) {
        parts.el.remove();
        rowParts.delete(code);
      }
    }
    panel.replaceChildren(emptyBoard(kind));
    return;
  }
  const rows = sortRows(filterRows(all, state.query), state.sorts[kind] ?? 'proximity');
  let cols = panel.querySelector('.cols');
  if (!cols) {
    panel.replaceChildren();
    cols = boardColumns();
    panel.append(cols);
  }
  const wanted = new Set(rows.map((r) => r.code));
  for (const [code, parts] of rowParts) {
    if (!wanted.has(code) && parts.el.parentElement === panel) {
      parts.el.remove();
      rowParts.delete(code);
    }
  }
  panel.querySelector('.no-match')?.remove();
  rows.forEach((row, index) => {
    let parts = rowParts.get(row.code);
    if (!parts) {
      parts = createRow(row.code);
      rowParts.set(row.code, parts);
    }
    updateRow(parts, row, firedCounts);
    const anchor = panel.children[index + 1] ?? null;
    if (anchor !== parts.el) panel.insertBefore(parts.el, anchor);
  });
  if (rows.length === 0) {
    panel.append(h('p', { class: 'muted no-match', style: 'padding:24px 0', text: `没有匹配“${state.query}”的标的。` }));
  }
}

/* ---------- market strip ---------- */

function renderOverview() {
  const host = $('#mkt-indexes');
  const data = state.overview;
  if (!data) {
    host.replaceChildren();
    return;
  }
  host.replaceChildren(
    ...data.indices.map((entry) =>
      h(
        'span',
        { class: 'mkt-idx', title: entry.code },
        h('span', { class: 'n', text: entry.short ?? entry.name }),
        h('span', { class: 'p', text: entry.price === null ? '—' : num(entry.price) }),
        h('span', { class: `c ${signClass(entry.changePct)}`, text: formatPct(entry.changePct) }),
      ),
    ),
  );

  const b = data.breadth;
  const put = (id, value) => {
    $(`#${id}`).textContent = b === null ? '—' : String(value);
  };
  put('b-up', b && b.up);
  put('b-down', b && b.down);
  put('b-flat', b && b.flat);
  put('b-limit-up', b && b.limitUp);
  put('b-limit-down', b && b.limitDown);
  const note = $('#mkt-note');
  if (b === null) {
    note.textContent = '涨跌家数暂不可用';
  } else {
    const at = new Date(b.ts);
    note.textContent = `${b.total}只 · ${Number.isNaN(at.getTime()) ? '—' : at.toLocaleTimeString('zh-CN', { hour12: false })}`;
  }
}

/* ---------- alerts tab ---------- */

function renderAlerts() {
  const panel = $('#panel-alerts');
  if (state.alerts.length === 0) {
    panel.replaceChildren(h('div', { class: 'empty' }, h('h2', { text: '没有提醒' }), h('button', { class: 'btn primary', type: 'button', text: '添加提醒', onclick: () => openAdd() })));
    return;
  }
  const rows = [...state.alerts]
    .sort((a, b) => a.code.localeCompare(b.code) || b.level - a.level)
    .map((a) => {
      const quote = state.quotes.find((q) => q.code === a.code);
      const dev = deviationPct(quote ? quote.price : null, a.level);
      const reach = a.enabled && a.state !== 'expired' && quote
        ? reachabilityOf(a.level, { quoteTs: quote.ts, prevClose: quote.prevClose, price: quote.price }, new Date())
        : null;
      return h(
        'tr',
        {},
        h('td', {}, h('strong', { text: quote?.name ?? a.code }), quote?.name ? h('span', { class: 'muted', text: ` ${a.code}` }) : null),
        h('td', { class: 'num', text: `${dirArrow(a.direction)} ${num(a.level)}` }),
        h('td', { class: 'num', text: dev === null ? '-' : `${dev > 0 ? '+' : ''}${dev.toFixed(2)}%` }),
        h('td', {}, reach && REACH[reach] ? h('small', { class: `reach ${REACH[reach].cls}`, text: REACH[reach].text }) : h('span', { class: 'muted', text: '-' })),
        h('td', { text: REPEAT[a.repeat] ?? a.repeat }),
        h('td', {}, stateChip(a)),
        h('td', { class: 'muted', text: a.notifiers && a.notifiers.length ? a.notifiers.join('、') : '全部渠道' }),
        h('td', {}, noteCell(a)),
        h('td', {}, switchFor(a)),
        h('td', {}, confirmButton('删除', () => removeAlert(a), `alert:${a.id}`)),
      );
    });
  panel.replaceChildren(
    h(
      'div',
      { class: 'scroll' },
      h('table', { class: 'sheet' }, h('thead', {}, h('tr', {}, ...['股票', '提醒价位', '偏差', '今日', '触发后', '状态', '通知渠道', '备注', '启用', ''].map((t) => h('th', { text: t })))), h('tbody', {}, rows)),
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
  const events = state.events.filter((e) => state.eventKind === 'all' || e.kind === state.eventKind);
  if (events.length === 0) {
    panel.replaceChildren(h('div', { class: 'empty' }, h('h2', { text: state.events.length === 0 ? '还没有事件' : '没有这一类事件' }), h('p', { text: '提醒触发、测试通知或行情出错时，会记录在这里。' })));
    return;
  }
  const rows = events.map((e) => {
    const name = state.quotes.find((q) => q.code === e.code)?.name;
    return h(
      'tr',
      {},
      h('td', { class: 'muted', text: formatTime(e.ts) }),
      h('td', {}, h('span', { class: `chip ${e.kind === 'fired' ? 'fired' : e.kind === 'error' ? 'error' : ''}`, text: KIND[e.kind] ?? e.kind })),
      h('td', { text: e.code === 'system' ? '行情服务' : name ? `${name} ${e.code}` : e.code }),
      h('td', { class: 'num', text: e.price === undefined ? '' : num(e.price) }),
      h('td', { text: e.level === undefined ? '' : `${dirArrow(e.direction)} ${num(e.level)}` }),
      h('td', { class: 'muted', text: e.message ?? '' }),
    );
  });
  panel.replaceChildren(
    h('div', { class: 'scroll' }, h('table', { class: 'sheet' }, h('thead', {}, h('tr', {}, ...['时间', '类型', '股票', '现价', '提醒价位', '说明'].map((t) => h('th', { text: t })))), h('tbody', {}, rows))),
  );
}

/* ---------- channels tab ---------- */

async function testChannel(id) {
  state.testResults[id] = { pending: true };
  renderChannels();
  try {
    const { results } = await api('POST', `/channels/${encodeURIComponent(id)}/test`);
    const failed = results.filter((r) => r.status !== 'sent');
    state.testResults[id] = failed.length ? { ok: false, text: failed.map((r) => r.error || '发送失败').join('；') } : { ok: true, text: '测试消息已发送' };
  } catch (error) {
    state.testResults[id] = { ok: false, text: error.message };
  }
  renderChannels();
  await refresh();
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
        h('span', { class: `result${result && result.ok === false ? ' bad' : result && result.ok ? ' ok' : ''}`, text: !result ? '' : result.pending ? '发送中…' : result.text }),
        h('button', { class: 'btn small', type: 'button', text: '发送测试', disabled: result && result.pending, onclick: () => testChannel(c.id) }),
      );
    }),
  );
}

/* ---------- logs tab ---------- */

async function loadLogs() {
  try {
    const query = state.logLevel === 'all' ? '' : `&level=${state.logLevel}`;
    state.logs = await api('GET', `/logs?limit=200${query}`);
    state.logsError = null;
  } catch (error) {
    state.logsError = error.message;
  }
  if (state.tab === 'logs') renderLogs();
}

function renderLogs() {
  const panel = $('#panel-logs');
  if (state.logsError) {
    panel.replaceChildren(h('div', { class: 'empty' }, h('h2', { text: '读取日志失败' }), h('p', { text: state.logsError })));
    return;
  }
  if (state.logs.length === 0) {
    panel.replaceChildren(
      h('div', { class: 'empty' }, h('h2', { text: state.logLevel === 'all' ? '还没有日志' : `没有${LEVEL[state.logLevel]}级别的日志` }), h('p', { text: '后台服务运行时的启动、轮询失败、配置变更等都会记在这里。' })),
    );
    return;
  }
  const rows = state.logs.map((entry) =>
    h(
      'tr',
      { 'data-level': entry.level },
      h('td', { class: 'muted', text: formatTime(entry.ts) }),
      h('td', {}, h('span', { class: `chip ${entry.level === 'error' ? 'err' : entry.level === 'warn' ? 'error' : ''}`, text: LEVEL[entry.level] ?? entry.level })),
      h('td', { class: 'msg', text: entry.msg }),
      h('td', { class: 'fields', text: formatLogFields(entry) }),
    ),
  );
  panel.replaceChildren(
    h('div', { class: 'scroll' }, h('table', { class: 'sheet logsheet' }, h('thead', {}, h('tr', {}, ...['时间', '级别', '内容', '详情'].map((t) => h('th', { text: t })))), h('tbody', {}, rows))),
  );
}

function setLogLevel(level) {
  state.logLevel = level;
  for (const button of document.querySelectorAll('#logs-tools [data-level]')) {
    button.setAttribute('aria-pressed', String(button.dataset.level === level));
  }
  loadLogs();
}

for (const button of document.querySelectorAll('#logs-tools [data-level]')) {
  button.addEventListener('click', () => setLogLevel(button.dataset.level));
}

/* ---------- data loading ---------- */

let refreshing = null;
function refresh() {
  refreshing ??= doRefresh().finally(() => {
    refreshing = null;
  });
  return refreshing;
}

async function doRefresh() {
  // Re-rendering would throw away a note that is being typed.
  if (editingNote) return;
  try {
    const [status, overview, quotes, alerts, watchlist, channels, events] = await Promise.all([
      api('GET', '/status'),
      // The header strip must never take the board down with it.
      api('GET', '/overview').catch(() => null),
      api('GET', '/quotes'),
      api('GET', '/alerts'),
      api('GET', '/watchlist'),
      api('GET', '/channels'),
      api('GET', '/events?limit=60'),
    ]);
    Object.assign(state, { status, overview, quotes, alerts, watchlist, channels, events, lastOk: new Date() });
    const watched = [...new Set([...watchlist.map((w) => w.code), ...alerts.map((a) => a.code)])];
    if (watched.length > 0) {
      try {
        state.intraday = await api('GET', `/intraday?codes=${encodeURIComponent(watched.join(','))}`);
      } catch {
        // A missing sparkline is cosmetic; the board keeps working without it.
      }
    }
    setBanner(false);
  } catch {
    state.status = null;
    setBanner(true);
    renderStatusBar();
    return;
  }
  renderStatusBar();
  renderOverview();
  renderBoard();
  if (state.tab === 'alerts') renderAlerts();
  if (state.tab === 'events') renderEvents();
  if (state.tab === 'channels') renderChannels();
  if (state.tab === 'logs') await loadLogs();
}

/* ---------- tabs & toolbar ---------- */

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
  $('#board-tools').hidden = tab !== 'stocks' && tab !== 'indexes';
  if (tab === 'stocks' || tab === 'indexes') syncSortSelect();
  $('#events-tools').hidden = tab !== 'events';
  $('#logs-tools').hidden = tab !== 'logs';
  if (tab === 'alerts') renderAlerts();
  if (tab === 'channels') renderChannels();
  if (tab === 'events') renderEvents();
  if (tab === 'logs') loadLogs();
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

$('#mod-feed').addEventListener('click', () => {
  selectTab('logs');
  setLogLevel(summarize(buildRows(state.watchlist, state.quotes, state.alerts), state.events, new Date()).recentErrors.length > 0 ? 'error' : 'all');
});

$('#interval').addEventListener('change', async (event) => {
  const seconds = Number(event.target.value);
  try {
    await api('PATCH', '/settings', { pollIntervalSec: seconds });
    toast(`已改为每 ${seconds} 秒检查一次`);
  } catch (error) {
    toast(error.message);
  }
  await refresh();
});

function syncSortSelect() {
  const current = state.sorts[state.tab] ?? 'proximity';
  $('#sort').value = current;
}

$('#sort').addEventListener('change', (event) => {
  if (state.tab !== 'stocks' && state.tab !== 'indexes') return;
  state.sorts[state.tab] = event.target.value;
  save(`sa.sort.${state.tab}`, state.sorts[state.tab]);
  renderBoard();
});
$('#search').addEventListener('input', (event) => {
  state.query = event.target.value;
  renderBoard();
});
for (const button of document.querySelectorAll('#events-tools [data-kind]')) {
  button.addEventListener('click', () => {
    state.eventKind = button.dataset.kind;
    for (const other of document.querySelectorAll('#events-tools [data-kind]')) {
      other.setAttribute('aria-pressed', String(other === button));
    }
    renderEvents();
  });
}

/* ---------- add dialog ---------- */

const dialog = $('#add-dialog');
const form = $('#add-form');
let lookup = { code: '', token: 0, result: null };
let lookupTimer;

function setPreview(el, kind, ...kids) {
  el.className = `preview${kind ? ` ${kind}` : ''}`;
  el.replaceChildren(...kids);
}

function currentKind() {
  return form.elements.kind.value === 'index' ? 'index' : 'stock';
}

function selectedIndex() {
  const code = form.elements.index.value;
  const list = state.overview?.indices ?? [];
  return list.find((entry) => entry.code === code) ?? null;
}

/** What the dialog is about right now: the looked-up stock/ETF, or the chosen index. */
function addTarget() {
  if (currentKind() === 'index') {
    const entry = selectedIndex();
    if (entry) {
      const cached = state.quotes.find((q) => q.code === entry.code);
      return {
        code: entry.code,
        name: entry.name,
        kind: 'index',
        price: typeof entry.price === 'number' ? entry.price : cached?.price ?? null,
        prevClose: entry.prevClose ?? cached?.prevClose ?? null,
        ts: entry.ts ?? cached?.ts ?? null,
      };
    }
    if (indexLookup !== null && indexLookup.code === form.elements.index.value) {
      return {
        code: indexLookup.code,
        name: indexLookup.name,
        kind: 'index',
        price: indexLookup.price ?? null,
        prevClose: indexLookup.prevClose ?? null,
        ts: indexLookup.ts ?? null,
      };
    }
    return null;
  }
  return lookup.result;
}

function renderLevelHint() {
  const el = $('#add-level-hint');
  const level = Number(form.elements.level.value);
  const found = addTarget();
  const price = found && found.price;
  if (!Number.isFinite(level) || level <= 0 || typeof price !== 'number') {
    setPreview(el, '');
    return;
  }
  const dev = deviationPct(price, level);
  const direction = form.elements.direction.value;
  const wrongSide = (direction === 'up' && level <= price) || (direction === 'down' && level >= price);
  const where = `${level > price ? '高于' : '低于'}现价 ${Math.abs(dev).toFixed(2)}%`;
  if (found.kind === 'index') {
    setPreview(el, 'ok', `该价位${where}。指数没有涨跌停限制，穿越即触发。`);
    return;
  }
  const base = {
    code: found.code ?? form.elements.code.value.trim(),
    name: found.name ?? null,
    quoteTs: found.ts ?? null,
    prevClose: found.prevClose ?? null,
    price,
  };
  const reach = reachabilityOf(level, base, new Date());
  const range = limitRangeOf(base);
  const tag = REACH[reach]
    ? h('small', { class: `reach ${REACH[reach].cls}`, text: REACH[reach].text })
    : null;
  const limitText = range ? `（今日估算范围 ${range.down} – ${range.up}，±${range.pct}%）` : '';
  if (reach === 'unreachable') {
    setPreview(el, 'warn', `该价位${where}，超出今日涨跌停范围${limitText}，今天无法触达，会排在盯盘列表后面。`, tag);
  } else if (wrongSide) {
    setPreview(el, 'warn', `该价位${where}，${direction === 'up' ? '向上' : '向下'}穿越要等价格先${direction === 'up' ? '回落' : '反弹'}再越过它才会触发。`, tag);
  } else {
    setPreview(el, 'ok', `该价位${where}。`, tag);
  }
}

async function runLookup() {
  const raw = form.elements.code.value.trim();
  const preview = $('#add-preview');
  if (raw === '') {
    lookup = { code: '', token: lookup.token + 1, result: null };
    setPreview(preview, '');
    renderLevelHint();
    return;
  }
  if (!/^\d{6}(\.(SH|SZ|BJ))?$/i.test(raw)) {
    setPreview(preview, '', '输入 6 位代码，例如 600519');
    return;
  }
  const token = lookup.token + 1;
  lookup = { code: raw, token, result: null };
  setPreview(preview, '', '查询中…');
  try {
    const found = await api('GET', `/symbols/${encodeURIComponent(raw)}`);
    if (lookup.token !== token) return;
    lookup.result = found;
    const closed = typeof found.price === 'number' ? `，最近价 ${found.price}` : '';
    const kindLabel = found.kind === 'etf' ? ' ETF' : '';
    setPreview(preview, 'ok', h('strong', { text: found.name }), ` ${found.code}${kindLabel}${closed}`);
  } catch (error) {
    if (lookup.token !== token) return;
    setPreview(preview, 'bad', error.status === 404 ? '没有找到这只标的，请检查代码。' : error.message);
  }
  renderLevelHint();
}

let indexLookup = null;
let indexToken = 0;

async function ensureBoards() {
  if (state.boardsLoaded) return;
  try {
    state.boards = await api('GET', '/boards');
  } catch {
    state.boards = [];
  }
  state.boardsLoaded = true;
}

function matchingOptions() {
  const query = ($('#add-index-filter').value ?? '').trim().toLowerCase();
  const hit = (option) =>
    query === '' ||
    option.name.toLowerCase().includes(query) ||
    option.code.toLowerCase().includes(query);
  const indices = (state.overview?.indices ?? []).map((entry) => ({
    code: entry.code,
    name: entry.name,
    kind: 'index',
  }));
  const boards = state.boards.map((board) => ({ code: board.code, name: board.name, kind: 'board' }));
  return { indices: indices.filter(hit), boards: boards.filter(hit) };
}

/** One picker for exchange indices and concept boards, grouped by kind and filtered by the search box. */
function renderIndexOptions() {
  const select = $('#add-index-select');
  const chosen = select.value;
  const { indices, boards } = matchingOptions();
  const groups = [];
  if (indices.length > 0) {
    groups.push(h('optgroup', { label: '交易所指数' }, ...indices.map((option) => (
      h('option', { value: option.code, text: `${option.name} ${option.code}` })
    ))));
  }
  if (boards.length > 0) {
    groups.push(h('optgroup', { label: '概念板块' }, ...boards.map((option) => (
      h('option', { value: option.code, text: `${option.name} ${option.code}` })
    ))));
  }
  select.replaceChildren(...groups);
  if (chosen !== '' && [...select.options].some((option) => option.value === chosen)) {
    select.value = chosen;
  }
}

async function loadIndexTarget() {
  const code = form.elements.index.value;
  indexLookup = null;
  const token = (indexToken += 1);
  if (/^BK\d{4}$/i.test(code)) {
    setPreview($('#add-index-preview'), '', '查询中…');
    try {
      const found = await api('GET', `/symbols/${encodeURIComponent(code)}`);
      if (indexToken !== token) return;
      indexLookup = found;
    } catch (error) {
      if (indexToken !== token) return;
      setPreview($('#add-index-preview'), 'bad', error.message);
      renderLevelHint();
      return;
    }
  }
  renderIndexPreview();
  renderLevelHint();
}

function renderIndexPreview() {
  const el = $('#add-index-preview');
  const found = addTarget();
  if (!found) {
    setPreview(el, '');
    return;
  }
  const price = typeof found.price === 'number' ? `，最近 ${found.price}` : '';
  setPreview(el, 'ok', h('strong', { text: found.name }), ` ${found.code}${price}`);
}

async function setAddKind(kind) {
  const radio = form.querySelector(`input[name="kind"][value="${kind}"]`);
  if (radio) radio.checked = true;
  $('#add-code-field').hidden = kind === 'index';
  $('#add-index-field').hidden = kind !== 'index';
  form.elements.code.required = kind !== 'index';
  if (kind === 'index') {
    await ensureBoards();
    renderIndexOptions();
    await loadIndexTarget();
    return;
  }
  renderLevelHint();
}

function openAdd(code, kind = 'stock') {
  form.reset();
  lookup = { code: '', token: lookup.token + 1, result: null };
  setPreview($('#add-preview'), '');
  setPreview($('#add-index-preview'), '');
  setPreview($('#add-level-hint'), '');
  $('#add-error').hidden = true;
  $('#add-channel-list').replaceChildren(
    ...state.channels.map((c) => h('label', {}, h('input', { type: 'checkbox', name: 'channel', value: c.id }), c.id)),
  );
  $('#add-channels').hidden = state.channels.length < 2;
  dialog.showModal();
  if (kind === 'index') {
    void (async () => {
      await setAddKind('index');
      if (code) {
        const select = $('#add-index-select');
        if ([...select.options].some((option) => option.value === code)) {
          select.value = code;
          await loadIndexTarget();
        }
      }
      form.elements.level.focus();
    })();
    return;
  }
  void setAddKind('stock');
  if (code) {
    form.elements.code.value = code.split('.')[0];
    runLookup();
    form.elements.level.focus();
  } else {
    form.elements.code.focus();
  }
}

form.elements.code.addEventListener('input', () => {
  clearTimeout(lookupTimer);
  lookupTimer = setTimeout(runLookup, 300);
});
form.elements.level.addEventListener('input', renderLevelHint);
for (const radio of form.querySelectorAll('input[name="direction"]')) {
  radio.addEventListener('change', renderLevelHint);
}
for (const radio of form.querySelectorAll('input[name="kind"]')) {
  radio.addEventListener('change', () => {
    setAddKind(radio.value);
    if (radio.value === 'stock') form.elements.code.focus();
  });
}
$('#add-index-select').addEventListener('change', () => {
  void loadIndexTarget();
});
$('#add-index-filter').addEventListener('input', () => {
  renderIndexOptions();
  void loadIndexTarget();
});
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
  const indexMode = data.get('kind') === 'index';
  const code = indexMode ? String(data.get('index') ?? '').trim() : String(data.get('code')).trim();
  if (!code) return fail(indexMode ? '请选择指数。' : '请填写股票代码。');
  if (!Number.isFinite(level) || level <= 0) return fail('提醒价位必须是大于 0 的数字。');
  try {
    await api('POST', '/alerts', {
      code,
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

/* ---------- keyboard ---------- */

document.addEventListener('keydown', (event) => {
  if (event.metaKey || event.ctrlKey || event.altKey || dialog.open) return;
  const target = event.target;
  const typing = target instanceof HTMLElement && (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA');
  if (typing) {
    if (event.key === 'Escape' && target.id === 'search') {
      target.value = '';
      state.query = '';
      renderBoard();
      target.blur();
    }
    return;
  }
  if (event.key === 'n' || event.key === 'N') {
    event.preventDefault();
    openAdd();
  } else if (event.key === '/') {
    event.preventDefault();
    selectTab('board');
    $('#search').focus();
  } else if (event.key === 'r' || event.key === 'R') {
    refresh();
  } else if (['1', '2', '3', '4', '5', '6'].includes(event.key)) {
    selectTab(TABS[Number(event.key) - 1]);
  }
});

/* ---------- start ---------- */

syncSortSelect();
const initial = location.hash.slice(1);
// Older links used #board for what is now the stock board.
selectTab(TABS.includes(initial) ? initial : initial === 'board' ? 'stocks' : 'stocks');
refresh();
setInterval(() => {
  if (!document.hidden && !dialog.open) refresh();
}, REFRESH_MS);
setInterval(renderStatusBar, 1000);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refresh();
});
