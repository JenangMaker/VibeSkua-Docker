'use strict';
// VibeSkua Manager page. Everything goes through this server's /api/, which
// relays to VibeSkua's tab host API (Skua.App.Avalonia/TabHostWindow.Api.cs).
// Text from the game or the bot is only ever set as textContent.

const $ = sel => document.querySelector(sel);
const POLL_MS = 4000;

// A script's running time as h:mm:ss (days as "2d 3:04:05").
function fmtElapsed(ms) {
  const t = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(t / 86400), hh = Math.floor(t / 3600) % 24, mm = Math.floor(t / 60) % 60, ss = t % 60;
  const p = n => String(n).padStart(2, '0');
  return `${d ? `${d}d ` : ''}${hh}:${p(mm)}:${p(ss)}`;
}
function tickElapsed(el) {
  el.textContent = el.dataset.start ? fmtElapsed(Date.now() - Number(el.dataset.start)) : '-';
}
setInterval(() => document.querySelectorAll('dd[data-start]').forEach(tickElapsed), 1000);
const OPTIONS = [
  ['LagKiller', 'Lag Killer'], ['HidePlayers', 'Hide Players'], ['DisableFX', 'Disable FX'],
  ['SkipCutscenes', 'Skip Cutscenes'], ['InfiniteRange', 'Infinite Range'], ['Magnetise', 'Magnetise'],
  ['HeadlessMode', 'Headless Mode'], ['UseFunctionBasedSkills', 'Function-based Skills'], ['StreamerMode', 'Streamer Mode'],
];

// ---- helpers ------------------------------------------------------------------

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
}

class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

// Loaders for the requests a person starts (quiet: the 4 s poll's, which would
// keep them on): the bar along the top runs while any is out, after 150 ms so
// a quick one does not flash it, and the button that was clicked spins until
// its own are back. A click's handler asks before its first await, so the
// button is the one clicked in this same task.
let pending = 0, barTimer = null, clickedButton = null;
document.addEventListener('click', e => {
  clickedButton = e.target.closest?.('button') || null;
  setTimeout(() => { clickedButton = null; });
}, true);

function trackRequest() {
  // Not a button that opened a dialog: the dialog shows its own loader.
  const dialog = document.querySelector('dialog[open]');
  const btn = clickedButton?.isConnected && (!dialog || dialog.contains(clickedButton)) ? clickedButton : null;
  if (btn) {
    btn.dataset.busy = String((+btn.dataset.busy || 0) + 1);
    btn.classList.add('busy');
    btn.setAttribute('aria-busy', 'true');
  }
  if (pending++ === 0) barTimer = setTimeout(() => { $('#busy-bar').hidden = false; }, 150);
  return () => {
    if (btn) {
      const left = +btn.dataset.busy - 1;
      if (left > 0) btn.dataset.busy = String(left);
      else {
        delete btn.dataset.busy;
        btn.classList.remove('busy');
        btn.removeAttribute('aria-busy');
      }
    }
    if (--pending === 0) { clearTimeout(barTimer); $('#busy-bar').hidden = true; }
  };
}

async function api(method, path, body, { quiet = false } = {}) {
  const init = { method, headers: { 'X-Manager': '1' } };
  if (method !== 'GET') {
    init.headers['Content-Type'] = 'application/json';
    init.body = body === undefined ? '' : JSON.stringify(body);
  }
  const done = quiet ? null : trackRequest();
  try { return await request(path, init); } finally { done?.(); }
}

async function request(path, init) {
  const res = await fetch(path, init);
  let data = null;
  try { data = await res.json(); } catch { /* empty */ }
  if (res.status === 401 && path !== '/login') {
    // The session ended while the page was open (the manager restarted, an
    // update perhaps, or the login expired): reload rather than log in again
    // inside this copy, which may be an older version of the page.
    if (!$('#app-view').hidden) location.reload();
    else showLogin();
    throw new ApiError(401, 'Logged out');
  }
  if (!res.ok) throw new ApiError(res.status, data?.error || `${res.status} ${res.statusText}`);
  return data;
}

const q = encodeURIComponent;

function toast(message, bad = false) {
  const el = h('div', { class: `toast${bad ? ' bad' : ''}`, text: message });
  $('#toasts').append(el);
  setTimeout(() => el.remove(), bad ? 7000 : 3500);
}

// Runs an action, toasting how it went; returns its result (undefined on error).
async function act(label, fn) {
  try {
    const result = await fn();
    const err = result && typeof result === 'object' && !Array.isArray(result) && result.error;
    if (err) { toast(`${label}: ${err}`, true); return undefined; }
    toast(label);
    return result;
  } catch (e) {
    if (e.status !== 401) toast(`${label}: ${e.message}`, true);
    return undefined;
  }
}

const fmtMb = mb => mb == null ? '-' : mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`;
const fmtCpu = c => c == null ? '-' : `${Math.round(c)}%`;
const fmtNum = n => n == null ? '-' : Number(n).toLocaleString();
const scriptName = p => p ? String(p).split(/[\\/]/).pop().replace(/\.cs$/i, '') : '';

function fmtUptime(seconds) {
  if (seconds == null) return '-';
  const d = Math.floor(seconds / 86400), hr = Math.floor(seconds % 86400 / 3600), m = Math.floor(seconds % 3600 / 60);
  return d ? `${d}d ${hr}h` : hr ? `${hr}h ${m}m` : `${m}m`;
}

// ---- streamer mode --------------------------------------------------------------
// As Skua's Streamer Mode does in the game: account and character names and
// room numbers are hidden on this page, so it can be shown on screen. A
// setting of this browser only; it also offers to turn on the game's own.

let streamer = false;
try { streamer = localStorage.getItem('vsm-streamer') === '1'; } catch { /* private window */ }

// Every name this page knows (accounts, characters), longest first so a
// name inside another is not half-replaced.
function knownNames() {
  const names = new Set();
  for (const t of state.tabs) { if (t.account) names.add(t.account); if (t.title && !/^Skua \d+$/.test(t.title)) names.add(t.title); }
  for (const s of Object.values(state.statuses)) if (s?.game?.player) names.add(s.game.player);
  for (const a of state.accounts?.accounts || []) if (a.user) names.add(a.user);
  return [...names].filter(n => n.length >= 2).sort((a, b) => b.length - a.length);
}

// Text with the known names (and the manager's own login) masked.
function anonText(text) {
  if (!streamer || !text) return text;
  let out = String(text);
  for (const name of knownNames()) out = out.split(name).join('[hidden]');
  const who = $('#who').dataset.user;
  if (who) out = out.split(who).join('[hidden]');
  // Room numbers: "yulgar-9721", "room 9721".
  return out.replace(/\b([a-z][\w]*)-\d{3,}\b/gi, '$1-****').replace(/\b(room\s*#?\s*)\d{3,}\b/gi, '$1****');
}

// Masks a text field's value as dots, like a password field, but without
// the browser offering to save it: CSS where the browser has it (Chrome,
// Edge, Safari), else a password field. Unmask with masked = false.
const CSS_MASK = typeof CSS !== 'undefined' && CSS.supports('-webkit-text-security', 'disc');

function setMasked(input, masked) {
  if (CSS_MASK) {
    input.classList.toggle('masked', masked);
  } else {
    if (!input.dataset.type) input.dataset.type = input.type;
    input.type = masked ? 'password' : input.dataset.type;
  }
}

// A map name without its room number ("yulgar-9721" -> "yulgar").
const anonMap = map => (streamer && map ? String(map).replace(/-\d+$/, '') : map);

function setStreamer(on, fromUser) {
  streamer = on;
  document.body.classList.toggle('streamer', on);
  $('#streamer').checked = on;
  try { localStorage.setItem('vsm-streamer', on ? '1' : '0'); } catch { /* private window */ }
  $('#who').textContent = on ? '' : $('#who').dataset.user || '';
  if (fromUser && on && confirm("Also turn on the game's own Streamer Mode in every tab (names, guild and room number in the game)?"))
    armyAll('Streamer Mode on', '/api/army/option?name=StreamerMode&value=true', true);
  for (const win of logWindows.values()) {
    if (win.closed) continue;
    win.gen++;
    win.since = 0;
    win.pre.textContent = '';
    win.loading.hidden = false;
    pollLog(win);
  }
  render();
}

$('#streamer').addEventListener('change', e => setStreamer(e.target.checked, true));

// ---- login ----------------------------------------------------------------------

let polling = null;

function showLogin() {
  stopPolling();
  $('#app-view').hidden = true;
  $('#login-view').hidden = false;
  $('#login-form [name=user]').focus();
}

async function showApp(session) {
  $('#login-view').hidden = true;
  $('#app-view').hidden = false;
  $('#who').dataset.user = session.user;
  setStreamer(streamer, false);
  startPolling();
}

$('#login-form').addEventListener('submit', async e => {
  e.preventDefault();
  const form = e.target;
  const button = form.querySelector('button');
  button.disabled = true;
  $('#login-error').textContent = '';
  try {
    await api('POST', '/login', { user: form.user.value, password: form.password.value });
    form.password.value = '';
    showApp(await api('GET', '/api/session'));
  } catch (err) {
    $('#login-error').textContent = err.message;
  } finally {
    button.disabled = false;
  }
});

$('#logout').addEventListener('click', async () => {
  try { await api('POST', '/logout'); } catch { /* logged out anyway */ }
  showLogin();
});

// ---- views ----------------------------------------------------------------------

let view = 'bots';
for (const btn of document.querySelectorAll('.view-tab')) {
  btn.addEventListener('click', () => {
    view = btn.dataset.view;
    for (const b of document.querySelectorAll('.view-tab')) {
      b.classList.toggle('active', b === btn);
      b.setAttribute('aria-selected', String(b === btn));
    }
    for (const s of document.querySelectorAll('.view')) s.hidden = s.id !== `view-${view}`;
    refresh();
  });
}

// ---- polling --------------------------------------------------------------------

let state = { host: null, tabs: [], statuses: {}, resources: null, accounts: null, grid: false };
let refreshing = false;
let loaded = false;   // the first refresh is done (the placeholders are gone)

function startPolling() {
  stopPolling();
  refresh();
  polling = setInterval(() => { if (document.visibilityState === 'visible') refresh(); }, POLL_MS);
}

function stopPolling() {
  if (polling) clearInterval(polling);
  polling = null;
}

document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && polling) refresh(); });

async function refresh() {
  if (refreshing) return;
  refreshing = true;
  // The first load shows the bar; the poll after it does not.
  const opts = { quiet: loaded };
  try {
    const [host, tabs, resources] = await Promise.all([
      api('GET', '/api/status', undefined, opts), api('GET', '/api/tabs', undefined, opts), api('GET', '/api/resources', undefined, opts),
    ]);
    state.host = host;
    state.tabs = tabs;
    state.resources = resources;
    setConnected(true, host);
    // Each card updates when its own tab answers: a tab whose game is busy
    // answers in seconds and would hold up every card. It keeps its last
    // status meanwhile, and is not asked again until it answers.
    if (view === 'bots') {
      for (const n of Object.keys(state.statuses)) if (!tabs.some(t => t.running && t.tab === +n)) delete state.statuses[n];
      for (const t of tabs) if (t.running) fetchStatus(t.tab, opts);
    }
    if (view === 'accounts' || state.accounts === null) state.accounts = await api('GET', '/api/accounts', undefined, opts);
    if (view === 'scripts') state.library = await api('GET', '/api/scripts/library', undefined, opts).catch(e => ({ error: e.message }));
    if (queueTab !== null) pollQueue();
    loaded = true;
    render();
  } catch (e) {
    if (e.status !== 401) setConnected(false, null, e.message);
  } finally {
    refreshing = false;
  }
}

const statusInFlight = new Set();

async function fetchStatus(n, opts) {
  if (statusInFlight.has(n)) return;
  statusInFlight.add(n);
  try {
    state.statuses[n] = await api('GET', `/api/tabs/${n}/api/status?detail=1`, undefined, opts).catch(() => null);
  } finally {
    statusInFlight.delete(n);
  }
  if (view === 'bots' && state.tabs.some(t => t.running && t.tab === n)) { render(); checkDialogs(); }
}

function setConnected(ok, host, error) {
  $('#conn-dot').className = `dot ${ok ? 'ok' : 'bad'}`;
  $('#conn-text').textContent = ok
    ? `VibeSkua ${host.version || ''} | up ${fmtUptime(host.uptimeSeconds)} | ${host.tabs} tab${host.tabs === 1 ? '' : 's'}`
    : `Not connected: ${error}`;
}

function render() {
  renderSummary();
  if (view === 'bots') renderCards();
  if (view === 'scripts') renderScripts();
  if (view === 'accounts') renderAccounts();
  if (view === 'resources') renderResources();
}

function renderSummary() {
  const r = state.resources;
  const el = $('#res-summary');
  el.replaceChildren();
  if (!r) return;
  const mem = r.memory || {};
  el.append(
    h('span', {}, 'CPU ', h('b', { text: fmtCpu(r.total?.cpu) }), ` of ${r.cpus * 100}%`),
    h('span', {}, 'Memory ', h('b', { text: fmtMb(mem.containerMb ?? r.total?.memoryMb) })),
    h('span', {}, 'Load ', h('b', { text: (r.load || []).map(v => v.toFixed(2)).join(' ') || '-' })),
  );
}

// ---- bot cards ------------------------------------------------------------------

const cards = new Map();   // tab number -> card
// Tabs ticked on their card: the whole Army bar acts on these only (on
// every tab when none is). Kept while the page is open.
const picked = new Set();

// The ticked tabs that are running, in order.
const pickedRunning = () => state.tabs.filter(t => t.running && picked.has(t.tab)).map(t => t.tab);
// "tab 2" / "tabs 2, 4", for titles and questions.
const tabList = tabs => `tab${tabs.length === 1 ? '' : 's'} ${tabs.join(', ')}`;

// Each Army button's two labels: for every tab ("Start all", "Jump..."),
// and for the ticked ones ("Start (2 selected)", "Jump (2 selected)...").
const ARMY_BUTTONS = ['load-all', 'restart-all', 'jump-all', 'options-all'].map(id => document.getElementById(id))
  .concat([...document.querySelectorAll('[data-army]')]);
for (const b of ARMY_BUTTONS) {
  b.dataset.labelAll = b.textContent;
  b.dataset.labelSome = b.textContent.replace(/ all$/, '').replace(/\.\.\.$/, '');
  b.dataset.dots = b.textContent.endsWith('...') ? '...' : '';
}

// With tabs ticked the bar says so once, in place of its "Army" label (a chip
// with its own clear button), and the buttons drop their "all".
function updatePickUi() {
  const n = picked.size;
  for (const b of ARMY_BUTTONS) b.textContent = n ? `${b.dataset.labelSome}${b.dataset.dots}` : b.dataset.labelAll;
  $('#army-label').hidden = n > 0;
  $('#pick-info').hidden = n === 0;
  $('.army').classList.toggle('picking', n > 0);
  $('#pick-count').textContent = `${tabList([...picked].sort((a, b) => a - b)).replace(/^t/, 'T')} selected`;
}

// ---- Execute (phones) -------------------------------------------------------------
// The panel closes once an action is picked, on a click outside, and on Escape.

function setExecOpen(open) {
  $('#army-actions').classList.toggle('open', open);
  $('#army-exec').setAttribute('aria-expanded', String(open));
}

$('#army-exec').addEventListener('click', () => setExecOpen(!$('#army-actions').classList.contains('open')));
$('#army-actions').addEventListener('click', e => { if (e.target.closest('button')) setExecOpen(false); });
document.addEventListener('click', e => {
  if ($('#army-actions').classList.contains('open') && !e.target.closest('#army-actions, #army-exec')) setExecOpen(false);
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && $('#army-actions').classList.contains('open')) { setExecOpen(false); $('#army-exec').focus(); }
});

$('#pick-clear').addEventListener('click', () => {
  picked.clear();
  for (const card of cards.values()) { card.r.pick.checked = false; card.el.classList.remove('picked'); }
  updatePickUi();
});

function renderCards() {
  const container = $('#cards');
  const seen = new Set();
  // The host marks the tab on the desktop as selected, and none while its
  // Grid View shows them all: running tabs with none selected is Grid View.
  state.grid = state.tabs.some(t => t.running) && !state.tabs.some(t => t.selected);
  $('#grid-toggle').textContent = state.grid ? 'Grid View: on' : 'Grid View';
  $('#grid-toggle').setAttribute('aria-pressed', String(state.grid));
  for (const tab of state.tabs) {
    seen.add(tab.tab);
    let card = cards.get(tab.tab);
    if (!card) {
      card = makeCard(tab.tab);
      cards.set(tab.tab, card);
    }
    updateCard(card, tab, state.statuses[tab.tab]);
  }
  for (const [n, card] of cards) if (!seen.has(n)) { card.el.remove(); cards.delete(n); picked.delete(n); }
  updatePickUi();
  // In tab order.
  const ordered = [...cards.entries()].sort((a, b) => a[0] - b[0]).map(([, c]) => c.el);
  if (ordered.some((el, i) => container.children[i] !== el)) container.replaceChildren(...ordered);
  // Until the first refresh is in, "Loading the tabs..." rather than "No tabs."
  $('#cards-loading').hidden = loaded;
  $('#no-tabs').hidden = !loaded || state.tabs.length > 0;
}

function makeCard(n) {
  const r = {};
  const field = (key, label) => [h('dt', { text: label }), r[key] = h('dd')];
  const stat = (key, label) => h('div', {}, r[key] = h('b', { text: '0' }), h('span', { text: label }));
  // A bar is a progress bar to assistive tech (setBar keeps its value).
  const bar = (cls, label) => {
    const fill = h('i'); const text = h('span');
    r[`${cls}Fill`] = fill; r[`${cls}Text`] = text;
    return r[`${cls}Bar`] = h('div', { class: `bar ${cls}`, role: 'progressbar', 'aria-label': label, 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': '0' }, fill, text);
  };
  r.pick = h('input', { type: 'checkbox', class: 'card-pick', title: 'Select: Load script (army bar) goes to the selected tabs only', 'aria-label': `Select tab ${n}` });
  const el = h('article', { class: 'card' },
    r.top = h('div', { class: 'card-top', title: 'Click to select or unselect this tab' },
    h('div', { class: 'card-head' },
      r.pick,
      h('span', { class: 'card-num', text: `Tab ${n}` }),
      r.name = h('span', { class: 'card-name' })),
    // Its state, and Shown on the tab the VibeSkua desktop shows (the Show
    // button puts a tab there): under the name, which keeps the whole row.
    h('div', { class: 'card-tags' },
      r.pill = h('span', { class: 'pill' }),
      r.shown = h('span', { class: 'shown-badge', text: 'Shown', title: 'This tab is the one shown on the VibeSkua desktop', hidden: true }),
      r.dialogBadge = h('button', { type: 'button', class: 'dialog-badge', hidden: true, onclick: () => openMsgbox(n) }, 'Waiting for you')),
    h('dl', { class: 'kv' }, field('map', 'Map'), field('room', 'Room'), field('level', 'Level'), field('gold', 'Gold'), field('coins', 'AC'), field('bag', 'Inventory'), field('bank', 'Bank'), field('script', 'Script'), field('elapsed', 'Running'))),
    h('div', { class: 'bars' }, bar('hp', 'HP'), bar('mp', 'MP')),
    r.fight = h('div', { class: 'fight' },
      h('div', { class: 'fight-head' }, h('span', { class: 'muted', text: 'Target' }), r.targetName = h('b'), r.targetPct = h('span', { class: 'muted' })),
      bar('target', 'Target HP'),
      r.cellMons = h('div', { class: 'cell-mons' })),
    // Closed by default like the sections below; it shows the first quest's
    // progress while closed.
    r.quest = h('details', { class: 'equip', hidden: true },
      h('summary', {}, r.questTitle = h('span'), r.questPeek = h('span', { class: 'muted equip-peek' })),
      r.questList = h('div', { class: 'quests' })),
    // Closed by default (the card stays short); open or closed, it stays so.
    r.equip = h('details', { class: 'equip', hidden: true },
      r.equipSummary = h('summary'),
      r.equipList = h('ul', { class: 'equip-list' })),
    // Battle stats and reputation (GET /character): read when either is
    // opened, not polled.
    r.char = h('details', { class: 'equip char', hidden: true },
      h('summary', {}, h('span', { text: 'Character' }), r.charPeek = h('span', { class: 'muted equip-peek' })),
      r.charBody = h('div', { class: 'char-body' })),
    r.rep = h('details', { class: 'equip char', hidden: true },
      h('summary', {}, h('span', { text: 'Reputation' }), r.repPeek = h('span', { class: 'muted equip-peek' })),
      r.repBody = h('div', { class: 'char-body' })),
    h('div', { class: 'stats' }, stat('kills', 'Kills'), stat('drops', 'Drops'), stat('quests', 'Quests'), stat('deaths', 'Deaths'), stat('relogins', 'Relogins')),
    r.usage = h('div', { class: 'usage' }),
    h('div', { class: 'actions' },
      r.startStop = h('button', { class: 'small primary', onclick: () => startStop(n) }),
      h('button', { class: 'small', onclick: () => openScriptDialog([n]) }, 'Load...'),
      r.queueBtn = h('button', { class: 'small', title: 'Scripts this tab plays one after another', onclick: () => openQueue(n) }, 'Queue...'),
      r.optionsBtn = h('button', { class: 'small', title: "The loaded script's options", onclick: () => openScriptOptions(n) }, 'Script options...'),
      h('button', { class: 'small', title: "This tab's Skua options (Lag Killer, Hide Players, Headless Mode...)", onclick: () => openSkuaOptions(n) }, 'Skua options...'),
      r.cboBtn = h('button', { class: 'small', title: "This account's CoreBots options (Options > CoreBots in Skua): classes for solo, farm, dodge and boss, delays, rooms...", onclick: () => openCoreBotsOptions(n) }, 'CoreBots options...'),
      r.loginBtn = h('button', { class: 'small', onclick: () => logInOut(n) }),
      h('button', { class: 'small', onclick: () => openLog(n) }, 'Log'),
      h('button', { class: 'small', title: "This character drawn here, to try items from its inventory and bank on before equipping them", onclick: () => openPreview(n) }, 'Preview'),
      h('button', { class: 'small', title: 'Show this tab on the VibeSkua desktop', onclick: () => act(`Tab ${n} shown`, () => api('POST', `/api/tabs/${n}/select`)) }, 'Show'),
      h('button', { class: 'small', title: "Restart this tab's Skua (a running script stops; the game logs back in if it was restarted too)", onclick: () => restartTab(n, false) }, 'Restart'),
      h('button', { class: 'small', title: 'Restart Skua and reload the game page (logs in again)', onclick: () => restartTab(n, true) }, 'Reload game'),
      h('button', { class: 'small danger', onclick: () => closeTab(n) }, 'Close')));
  for (const d of [r.char, r.rep]) d.addEventListener('toggle', () => { if (d.open) loadCharacter(n, r, true); });
  // A click on the card's top part (name, tags, map, gold...) ticks it too, so
  // several tabs are quick to select; buttons, links and selected text keep
  // their own meaning.
  r.top.addEventListener('click', e => {
    if (e.target.closest('button, a, input, select, textarea, summary, label')) return;
    if (String(window.getSelection?.() || '').trim()) return;
    r.pick.checked = !r.pick.checked;
    r.pick.dispatchEvent(new Event('change'));
  });
  r.pick.addEventListener('change', () => {
    if (r.pick.checked) picked.add(n); else picked.delete(n);
    el.classList.toggle('picked', r.pick.checked);
    updatePickUi();
  });
  return { el, r, running: false };
}

// The badge of a tab on its way into the game, from /status's login (LoginState
// in Skua.Linux): the stage and how long it has been there, a relogin countdown,
// or why the last login gave up. The hover text says who logs the tab in.
function loginPill(l) {
  const ago = n => (n < 60 ? `${n} s` : `${Math.floor(n / 60)} min`);
  const title = [
    l.by ? `Logging in: ${l.by}` : '',
    l.error ? `Last login failed ${ago(l.errorAgo || 0)} ago: ${l.error}` : '',
  ].filter(Boolean).join('. ');
  const idle = !l.by && (l.stage === 'login screen' || l.stage === 'game loading');
  if (idle && l.reloginIn != null) return [`Logged out, relogin in ${l.reloginIn} s`, 'warn', title];
  if (idle && l.error && l.stage === 'login screen') return [`Login failed: ${l.error}`, 'bad', title];
  if (idle && l.stage === 'login screen') return ['Logged out', 'warn', title];
  if (idle) return [`Game loading (${ago(l.seconds)})`, 'warn', title];
  return [`Logging in: ${l.stage} (${ago(l.seconds)})`, 'warn', title];
}

function updateCard(card, tab, status) {
  const { r } = card;
  const game = status?.game;
  const script = status?.script;
  const stats = status?.stats;
  card.el.classList.toggle('selected', tab.selected);
  // Shown: the tab on the desktop; In grid: every running tab, in Grid View.
  r.shown.hidden = !(tab.selected || (state.grid && tab.running));
  r.shown.textContent = state.grid ? 'In grid' : 'Shown';
  r.shown.title = state.grid ? "The desktop's Grid View shows every tab, this one included" : 'This tab is the one shown on the VibeSkua desktop';
  r.name.textContent = streamer ? `Player ${tab.tab}` : (game?.loggedIn && game.player) || tab.account || tab.title;

  let pill = ['Not running', 'bad'];
  // undefined: no answer yet (the page just opened); null: the call failed.
  if (tab.running && status === undefined) pill = ['Loading...', 'warn'];
  else if (tab.running && !status) pill = ['Starting', 'warn'];
  else if (status && !status.bridgeConnected) pill = ['Game not connected', 'warn'];
  else if (status?.login && tab.account) pill = loginPill(status.login);
  else if (game && !game.loggedIn) pill = [tab.account ? 'Logged out' : 'No account', 'warn'];
  else if (game?.loggedIn) pill = script?.running ? ['Running script', 'ok'] : ['Logged in', 'ok'];
  if (status?.throttle?.headless) pill[0] += ' (headless)';
  r.pill.textContent = pill[0];
  r.pill.className = `pill ${pill[1]}`;
  r.pill.title = pill[2] || '';
  // A message box open in the tab (a script's report or question): the badge opens it here.
  const dialogs = status?.dialogs || [];
  r.dialogBadge.hidden = !dialogs.length;
  r.dialogBadge.textContent = dialogs.length > 1 ? `Waiting for you (${dialogs.length})` : 'Waiting for you';
  r.dialogBadge.title = dialogs.length ? `A message box is open in this tab: ${dialogs[0].title}` : '';

  const loggedIn = !!game?.loggedIn;
  // Players in the room (game.players), this tab's own included.
  const players = loggedIn && game.players ? ` - ${game.players} player${game.players === 1 ? '' : 's'}` : '';
  r.map.textContent = loggedIn ? `${anonMap(game.map) || '-'}${game.cell ? ` (${game.cell})` : ''}${players}` : '-';
  // The room (game.room: VibeSkua 1.3.0+); hidden on stream, as in the logs.
  r.room.textContent = !loggedIn || !game.room ? '-' : streamer ? 'hidden' : game.room;
  r.level.textContent = loggedIn ? `${game.level ?? '-'}${game.className ? ` - ${game.className}` : ''}` : '-';
  r.gold.textContent = loggedIn ? fmtNum(game.gold) : '-';
  // AC (game.coins: VibeSkua 2.2.0+).
  r.coins.textContent = loggedIn && game.coins != null ? fmtNum(game.coins) : '-';
  // Inventory space (game.bag: VibeSkua after 1.3.0): marked when 5 or fewer
  // slots are left (drops and quest items need room) and when it is full.
  const bag = loggedIn && game.bag?.slots ? game.bag : null;
  // Misc items (most "Item" and "Quest Item" entries, game.bag.misc) have
  // their own pool since the Game4000 client; each pool is marked on its own.
  const free = bag ? bag.slots - bag.used : null;
  const misc = bag?.misc?.slots ? bag.misc : null;
  const miscFree = misc ? misc.slots - misc.used : null;
  const left = n => (n <= 0 ? 'full' : `${n} free`);
  const mark = n => (n <= 0 ? 'bag-full' : n <= 5 ? 'bag-low' : '');
  if (!bag) r.bag.textContent = '-';
  else if (!misc) r.bag.replaceChildren(h('span', { class: mark(free), text: `${bag.used}/${bag.slots} (${left(free)})` }));
  else r.bag.replaceChildren(
    h('span', { class: mark(free), text: `bag ${bag.used}/${bag.slots}` }), ', ',
    h('span', { class: mark(miscFree), text: `misc ${misc.used}/${misc.slots}` }));
  r.bag.title = !bag ? '' : misc
    ? `Bag: ${left(free)}. Misc items (most "Item" and "Quest Item" entries, counted apart from the bag): ${left(miscFree)}.`
    : `${free > 0 ? free : 0} inventory slot${free === 1 ? '' : 's'} free`;
  // Bank space (game.bank): marked like the inventory. AC items take no slot.
  const bank = loggedIn && game.bank?.slots ? game.bank : null;
  const bankFree = bank ? bank.slots - bank.used : null;
  if (!bank) r.bank.textContent = '-';
  else r.bank.replaceChildren(h('span', { class: mark(bankFree), text: `${bank.used}/${bank.slots} (${left(bankFree)})` }));
  r.bank.title = bank ? 'Bank slots used; AC items take none' : '';
  r.script.textContent = script?.loaded ? `${scriptName(script.loaded)}${script.running ? ' (running)' : ' (loaded)'}` : 'none';
  r.script.title = script?.loaded || '';
  // How long the running script has run (script.startedAt: VibeSkua 2.2.0+),
  // ticked every second by tickElapsed between polls.
  const started = script?.running && script.startedAt ? Date.parse(script.startedAt) : NaN;
  if (Number.isNaN(started)) delete r.elapsed.dataset.start;
  else r.elapsed.dataset.start = String(started);
  r.elapsed.title = Number.isNaN(started) ? '' : `Started ${new Date(started).toLocaleString()}`;
  tickElapsed(r.elapsed);
  // Its queue (VibeSkua with script queues): where it is, and whether it plays.
  const qs = tab.queue;
  r.queueBtn.textContent = !qs ? 'Queue...' : qs.finished ? `Queue (${qs.count}, finished)...`
    : `Queue ${qs.position}/${qs.count}${qs.playing ? '' : ' (paused)'}...`;

  const pct = (a, b) => b ? Math.max(0, Math.min(100, a / b * 100)) : 0;
  setBar(r, 'hp', loggedIn ? pct(game.hp, game.maxHp) : 0, loggedIn ? `HP ${fmtNum(game.hp)} / ${fmtNum(game.maxHp)}` : 'HP');
  setBar(r, 'mp', loggedIn ? pct(game.mp, game.maxMp) : 0, loggedIn ? `MP ${fmtNum(game.mp)} / ${fmtNum(game.maxMp)}` : 'MP');

  updateFight(r, loggedIn ? status?.combat : null);
  updateQuests(r, loggedIn ? status?.quests : null);
  updateEquipment(r, loggedIn ? status?.equipment : null);
  r.char.hidden = r.rep.hidden = !loggedIn;
  if (!loggedIn) { r.char.open = r.rep.open = false; r.charData = null; }
  else if (r.char.open || r.rep.open) loadCharacter(tab.tab, r, false);

  r.kills.textContent = fmtNum(stats?.kills ?? 0);
  r.drops.textContent = fmtNum(stats?.drops ?? 0);
  r.quests.textContent = fmtNum(stats?.questsCompleted ?? 0);
  r.deaths.textContent = fmtNum(stats?.deaths ?? 0);
  r.relogins.textContent = fmtNum(stats?.relogins ?? 0);

  r.usage.replaceChildren(
    h('span', { text: `Skua ${fmtCpu(tab.skua?.cpu)} / ${fmtMb(tab.skua?.memoryMb)}` }),
    h('span', { text: `Game ${fmtCpu(tab.page?.cpu)} / ${fmtMb(tab.page?.memoryMb)}` }),
    h('span', { text: `Restarts ${tab.restarts}` }),
  );

  // Log in or Log out, whichever applies; not until the tab's Skua answers.
  card.loggedIn = loggedIn;
  r.loginBtn.textContent = loggedIn ? 'Log out' : 'Log in';
  r.loginBtn.title = loggedIn ? 'Log this account out (a running script stops)' : "Log this tab's account in";
  r.loginBtn.disabled = !status;

  card.running = !!script?.running;
  r.startStop.textContent = card.running ? 'Stop' : 'Start';
  r.startStop.disabled = !status || (!card.running && !script?.loaded);
  r.startStop.title = !card.running && !script?.loaded ? 'Load a script first' : '';
  r.optionsBtn.disabled = !status || !script?.loaded;
  r.cboBtn.disabled = !loggedIn;
}

// A card's bar: its fill, its text, and the value a screen reader reads.
function setBar(r, cls, pct, text) {
  r[`${cls}Fill`].style.width = `${pct}%`;
  r[`${cls}Text`].textContent = text;
  r[`${cls}Bar`].setAttribute('aria-valuenow', String(Math.round(pct)));
  if (text) r[`${cls}Bar`].setAttribute('aria-valuetext', text);
  else r[`${cls}Bar`].removeAttribute('aria-valuetext');
}

// The target with its HP, and the cell's monsters: alive ones first, the
// target's kind marked, dead ones (state 0) dimmed.
function updateFight(r, combat) {
  const target = combat?.target;
  const mons = combat?.monsters || [];
  r.fight.hidden = !target && !mons.length;
  if (r.fight.hidden) return;
  const pct = target?.maxHp ? Math.max(0, Math.min(100, target.hp / target.maxHp * 100)) : 0;
  r.targetName.textContent = target ? target.name : 'none';
  r.targetPct.textContent = target ? `${pct.toFixed(pct < 10 ? 1 : 0)}%` : '';
  setBar(r, 'target', pct, target ? `${fmtNum(target.hp)} / ${fmtNum(target.maxHp)}` : '');

  // Group same-named monsters: "Binky", "Treeant x3 (2 alive)".
  const groups = new Map();
  for (const m of mons) {
    const g = groups.get(m.name) || { name: m.name, total: 0, alive: 0 };
    g.total++;
    if (m.state !== 0 && m.hp > 0) g.alive++;
    groups.set(m.name, g);
  }
  r.cellMons.replaceChildren(...[...groups.values()]
    .sort((a, b) => b.alive - a.alive || a.name.localeCompare(b.name))
    .map(g => h('span', {
      class: `mon${g.alive ? '' : ' dead'}${target && g.name === target.name ? ' targeted' : ''}`,
      text: g.total > 1 ? `${g.name} x${g.total}${g.alive !== g.total ? ` (${g.alive} alive)` : ''}` : g.name,
    })));
}

// Quests in progress: each with its requirements as have/need, finished ones
// dimmed. "ready": everything collected; "auto": the script turns it in.
const MAX_QUESTS = 3;

function updateQuests(r, quests) {
  r.quest.hidden = !quests?.length;
  if (r.quest.hidden) return;
  const shown = quests.slice(0, MAX_QUESTS).map(q => {
    const done = q.requirements.filter(x => x.have >= x.need).length;
    return h('div', { class: 'quest' },
      h('div', { class: 'quest-head' },
        h('b', { text: q.name, title: `Quest ${q.id}` }),
        q.ready ? h('span', { class: 'tag ok', text: 'ready' }) : null,
        q.registered ? h('span', { class: 'tag', text: 'auto', title: 'The script turns it in when ready' }) : null,
        h('span', { class: 'muted', text: `${done}/${q.requirements.length}` })),
      h('ul', { class: 'reqs' }, q.requirements.map(x => h('li', { class: x.have >= x.need ? 'done' : null },
        h('span', { class: 'req-name', text: x.name || `Item ${x.id}`, title: x.temp ? 'Temporary item' : null }),
        h('span', { class: 'req-count', text: `${fmtNum(x.have)}/${fmtNum(x.need)}` })))));
  });
  const more = quests.length - MAX_QUESTS;
  r.questTitle.textContent = quests.length === 1 ? 'Quest' : `Quests (${quests.length})`;
  const first = quests[0];
  const firstDone = first.requirements.filter(x => x.have >= x.need).length;
  r.questPeek.textContent = `${first.name} ${first.ready ? '(ready)' : `${firstDone}/${first.requirements.length}`}`;
  r.questList.replaceChildren(
    ...shown,
    ...(more > 0 ? [h('div', { class: 'muted small', text: `+${more} more` })] : []));
}

// What the character wears (status.equipment: VibeSkua 1.3.0+): slot,
// item and its enhancement, and the special one (proc) if any, colored as in
// the Inventory and Bank tabs, with the item's boosts (VibeSkua 2.2+). Rebuilt only
// when it changes.
function updateEquipment(r, items) {
  r.equip.hidden = !items?.length;
  if (r.equip.hidden) return;
  const key = JSON.stringify(items);
  if (r.equip.dataset.key === key) return;
  r.equip.dataset.key = key;
  const weapon = items.find(i => i.slot === 'Weapon');
  r.equipSummary.replaceChildren(
    h('span', { text: 'Equipment' }),
    weapon ? h('span', { class: 'muted equip-peek', text: weapon.name }) : '');
  r.equipList.replaceChildren(...items.map(i => h('li', {},
    h('span', { class: 'equip-slot muted', text: i.slot }),
    h('span', { class: 'equip-name', text: i.name, title: i.name }),
    h('span', { class: 'equip-tags' }, enhancementChips(i)))));
}

// The Character and Reputation sections (GET /character: VibeSkua 2.2.0+):
// the battle stats with gear, and every faction's rank. One read for both,
// when either is opened, then every 30 s while one stays open.
const CHAR_MS = 30000;
async function loadCharacter(n, r, opened) {
  // Opening it again reads it again unless that was just now.
  if (r.charLoading || (r.charAt && Date.now() - r.charAt < (opened ? 5000 : CHAR_MS))) return;
  r.charLoading = true;
  if (!r.charData) for (const b of [r.charBody, r.repBody]) b.replaceChildren(h('div', { class: 'muted small', text: 'Loading...' }));
  try {
    const d = await api('GET', `/api/tabs/${n}/api/character`);
    if (d?.error) throw new Error(d.error);
    r.charData = d;
    renderCharacter(r, d);
  } catch (e) {
    r.charData = null;
    const old = e.status === 404;
    const text = old ? 'Needs a newer VibeSkua image (2.2.0+).' : `Could not read: ${e.message}`;
    for (const b of [r.charBody, r.repBody]) b.replaceChildren(h('div', { class: 'muted small', text }));
  } finally {
    r.charAt = Date.now();
    r.charLoading = false;
  }
}

// Game-panel style: the stat table as the game's Stats panel shows it (Core,
// Combat, Modifier), and the boosts with their time left. The modifiers are
// multipliers (1 is none): a resistance is 1 - incoming, a boost outgoing - 1;
// healing intake and mana consumption are shown as they are (100% is normal).
// The boosts of what is worn (GET /character gear: each equipped item's
// sMeta): damage to all, to a monster race, gold, reputation, XP, class
// points; one line each, with the item it comes from.
const GEAR_BOOSTS = { dmgAll: 'Damage (all)', gold: 'Gold', rep: 'Reputation', xp: 'XP', cp: 'Class points' };
function gearBoosts(gear, pct, group) {
  if (!Array.isArray(gear)) return [];
  // Damage to all, then to races (by name), then gold, reputation, XP, class points.
  const keys = Object.keys(GEAR_BOOSTS);
  const order = b => b.boost === 'dmgAll' ? 0 : keys.includes(b.boost) ? 1 + keys.indexOf(b.boost) : 0.5;
  const rows = [...gear].sort((a, b) => order(a) - order(b) || a.boost.localeCompare(b.boost))
    .flatMap(b => {
      const label = GEAR_BOOSTS[b.boost] || `${b.boost} damage`;
      return [h('span', { class: 'muted', text: label }), h('b', { text: `+${pct(b.value - 1)}`, title: `${label}: x${b.value}` }),
        h('span', { class: 'muted gear-item', text: b.item, title: b.item })];
    });
  return group('Equipment Boosts', rows.length ? h('div', { class: 'gear-boosts' }, ...rows) : h('div', { class: 'muted small', text: 'None from what is worn' }));
}

function renderCharacter(r, d) {
  const s = d.stats;
  r.charPeek.textContent = d.className ? `${d.className}${d.classRank ? ` (rank ${d.classRank})` : ''}` : '';
  const num = v => v == null ? '-' : fmtNum(Math.round(v));
  const pct = v => v == null || !isFinite(v) ? '-' : `${(v * 100).toFixed(2)}%`;
  const has = k => s && typeof s[k] === 'number';
  const cell = (label, value, title) => h('div', { title: title || label }, h('span', { class: 'muted', text: label }), h('b', { text: value }));
  const group = (title, ...rows) => [h('div', { class: 'char-head', text: title }), ...rows];
  const mins = m => m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`;
  const b = d.boosts || {};
  const boost = (label, m) => h('span', { class: `boost${m > 0 ? ' on' : ''}`, title: m > 0 ? `${label} boost: ${mins(m)} left` : `No ${label.toLowerCase()} boost` },
    `${label} ${m > 0 ? mins(m) : 'off'}`);
  const boosts = h('div', { class: 'boosts' }, boost('XP', b.xp || 0), boost('Gold', b.gold || 0), boost('Rep', b.rep || 0), boost('Class', b.classPoints || 0));
  if (!s) { r.charBody.replaceChildren(...gearBoosts(d.gear, pct, group), ...group('Boost Items', boosts), h('div', { class: 'muted small', text: 'Stats not loaded yet' })); }
  else {
    const core = h('div', { class: 'char-stats' },
      cell('STR', num(s.STR), 'Strength'), cell('INT', num(s.INT), 'Intellect'), cell('DEX', num(s.DEX), 'Dexterity'),
      cell('END', num(s.END), 'Endurance'), cell('WIS', num(s.WIS), 'Wisdom'), cell('LCK', num(s.LCK), 'Luck'));
    const combat = h('div', { class: 'char-stats one' },
      cell('Attack Power', num(s.ap)), cell('Spell Power', num(s.sp)),
      cell('Hit Chance', pct(s.thi)), cell('Cooldown Reduction', pct(s.tha), 'Haste'),
      cell('Critical Chance', pct(s.tcr)), cell('Critical Multiplier', pct(s.scm)),
      cell('Evasion Chance', pct(s.tdo)), cell('Max Health', num(d.maxHp)));
    const mod = (label, inKey, outKey, inLabel, intake) => {
      const vin = has(inKey) ? (intake ? s[inKey] : 1 - s[inKey]) : null;
      const vout = has(outKey) ? s[outKey] - 1 : null;
      return [h('span', { class: 'muted', text: label }),
        h('b', { text: pct(vin), title: `${label} ${inLabel} (game value ${s[inKey] ?? '-'})` }),
        h('b', { text: pct(vout), title: `${label} Boost (game value ${s[outKey] ?? '-'})` })];
    };
    const mods = h('div', { class: 'char-mods' },
      h('span'), h('span', { class: 'muted', text: 'Resist' }), h('span', { class: 'muted', text: 'Boost' }),
      ...mod('Damage', 'cai', 'cao', 'Resistance'), ...mod('Physical', 'cpi', 'cpo', 'Resistance'),
      ...mod('Magical', 'cmi', 'cmo', 'Resistance'), ...mod('Healing (intake)', 'chi', 'cho', 'Intake', true),
      ...mod('DoT', 'cdi', 'cdo', 'Resistance'),
      h('span', { class: 'muted', text: 'Mana Consumption' }), h('b', { text: pct(s.cmc), title: `Mana Consumption (game value ${s.cmc ?? '-'})` }), h('span'));
    r.charBody.replaceChildren(...gearBoosts(d.gear, pct, group), ...group('Boost Items', boosts), ...group('Core Stats', core), ...group('Combat Stats', combat), ...group('Modifier Stats', mods));
  }
  const factions = d.factions || [];
  const maxed = factions.filter(f => f.rank >= 10).length;
  const rep = factions.length ? h('ul', { class: 'rep-list' }, ...factions.map(f => {
    const max = f.rank >= 10 || !f.repToRank;
    const p = max ? 100 : Math.max(0, Math.min(100, f.rep / f.repToRank * 100));
    // Set through the style object: the page's CSP refuses style attributes.
    const fill = h('i');
    fill.style.width = `${p}%`;
    return h('li', { title: `${f.name}: rank ${f.rank}, ${fmtNum(f.totalRep)} reputation in all${max ? '' : `, ${fmtNum(f.repToRank - f.rep)} to rank ${f.rank + 1}`}` },
      h('span', { class: 'rep-name', text: f.name }),
      h('span', { class: `rep-rank${max ? ' max' : ''}`, text: `${f.rank}` }),
      h('span', { class: 'rep-bar' }, fill),
      h('span', { class: 'muted rep-num', text: max ? 'max' : `${fmtNum(f.rep)}/${fmtNum(f.repToRank)}` }));
  })) : h('div', { class: 'muted small', text: 'No factions yet' });
  r.repPeek.textContent = factions.length ? `${factions.length} faction${factions.length === 1 ? '' : 's'}, ${maxed} at rank 10` : '';
  r.repBody.replaceChildren(rep);
}

async function startStop(n) {
  const card = cards.get(n);
  if (card.running) await act(`Tab ${n}: script stopped`, () => api('POST', `/api/tabs/${n}/api/script/stop`));
  else await act(`Tab ${n}: script started`, () => api('POST', `/api/tabs/${n}/api/script/start`));
  refresh();
}

// One tab's Log in / Log out, as the Army bar's do for every tab.
async function logInOut(n) {
  const card = cards.get(n);
  if (card.loggedIn) {
    if (!confirm(`Log out tab ${n}? A running script stops.`)) return;
    await act(`Tab ${n}: logged out`, () => api('POST', `/api/tabs/${n}/api/army/logout`));
  } else {
    await act(`Tab ${n}: logging in`, () => api('POST', `/api/tabs/${n}/api/army/login`));
  }
  refresh();
}

async function restartTab(n, game) {
  const what = game ? 'restart its Skua and reload its game (it logs in again)' : "restart its Skua (a running script stops)";
  if (!confirm(`Tab ${n}: ${what}?`)) return;
  await act(`Tab ${n} restarting`, () => api('POST', `/api/tabs/${n}/restart${game ? '?game=1' : ''}`));
  refresh();
}

async function closeTab(n) {
  if (!confirm(`Close tab ${n}? Its Skua and game stop.`)) return;
  await act(`Tab ${n} closed`, () => api('POST', `/api/tabs/${n}/close`));
  refresh();
}

// ---- army -----------------------------------------------------------------------

for (const btn of document.querySelectorAll('[data-army]')) {
  btn.addEventListener('click', async () => {
    if (btn.dataset.confirm) {
      const targets = picked.size ? pickedRunning() : null;
      const question = targets ? btn.dataset.confirm.replace('every account', tabList(targets)) : btn.dataset.confirm;
      if (!confirm(question)) return;
    }
    btn.disabled = true;
    try { await armyAll(btn.dataset.labelSome, `/api/army/${btn.dataset.army}`); }
    finally { btn.disabled = false; refresh(); }
  });
}

// An Army command (path: /api/army/...): for every tab in one call, or, with
// cards ticked, for each ticked running tab through its own API (every:
// always every tab). One toast, listing the tabs that failed.
async function armyAll(label, path, every = false) {
  try {
    let results;
    if (picked.size && !every) {
      const targets = pickedRunning();
      if (!targets.length) { toast(`${label}: none of the selected tabs is running`, true); return; }
      const sub = path.slice('/api'.length);   // /army/...
      results = Object.fromEntries(await Promise.all(targets.map(n =>
        api('POST', `/api/tabs/${n}/api${sub}`).then(r => [n, r ?? {}], e => [n, { error: e.message }]))));
    } else {
      results = await api('POST', path);
    }
    const failed = Object.entries(results || {}).filter(([, r]) => !r || r.error);
    if (failed.length) toast(`${label}: failed in tab ${failed.map(([t, r]) => `${t} (${r?.error || 'no answer'})`).join(', ')}`, true);
    else toast(`${label}: done in ${Object.keys(results || {}).length} tab(s)`);
  } catch (e) {
    if (e.status !== 401) toast(`${label}: ${e.message}`, true);
  }
}

// Restart Skua in the selected tabs (every running tab when none is), as
// each card's Restart does for its own.
$('#restart-all').addEventListener('click', async () => {
  const running = state.tabs.filter(t => t.running).map(t => t.tab);
  const targets = picked.size ? running.filter(n => picked.has(n)) : running;
  if (!targets.length) { toast(picked.size ? 'None of the selected tabs is running' : 'No running tab to restart', true); return; }
  const which = targets.length === running.length && !picked.size ? 'every tab' : `tab${targets.length === 1 ? '' : 's'} ${targets.join(', ')}`;
  if (!confirm(`Restart Skua in ${which}? Running scripts stop.`)) return;
  const btn = $('#restart-all');
  btn.disabled = true;
  try {
    const results = await Promise.all(targets.map(n =>
      api('POST', `/api/tabs/${n}/restart`).then(r => [n, r?.error], e => [n, e.message])));
    const failed = results.filter(([, err]) => err);
    if (failed.length) toast(`Restart: failed in ${failed.map(([n, err]) => `tab ${n} (${err})`).join(', ')}`, true);
    else toast(`Restarting ${targets.length} tab(s)`);
  } finally {
    btn.disabled = false;
    refresh();
  }
});

$('#open-tab').addEventListener('click', async () => {
  await act('Tab opened', () => api('POST', '/api/tabs'));
  refresh();
});

$('#grid-toggle').addEventListener('click', async () => {
  state.grid = !state.grid;
  await act(state.grid ? 'Grid View on' : 'Grid View off', () => api('POST', `/api/grid?on=${state.grid ? 1 : 0}`));
  refresh();
});

$('#load-all').addEventListener('click', () => {
  const running = state.tabs.filter(t => t.running).map(t => t.tab);
  if (!picked.size) { openScriptDialog(running); return; }
  const targets = running.filter(n => picked.has(n));
  if (!targets.length) { toast('None of the selected tabs is running', true); return; }
  openScriptDialog(targets);
});

$('#jump-all').addEventListener('click', () => {
  const dlg = $('#dlg-jump');
  const targets = picked.size ? pickedRunning() : null;
  if (targets && !targets.length) { toast('None of the selected tabs is running', true); return; }
  dlg.querySelector('h2').textContent = targets ? `Jump ${tabList(targets)}` : 'Jump every account';
  dlg.querySelector('form').reset();
  dlg.returnValue = '';   // Escape keeps the last one
  openDialog(dlg);
});

$('#dlg-jump').addEventListener('close', () => {
  const dlg = $('#dlg-jump');
  if (dlg.returnValue !== 'go') return;
  const f = dlg.querySelector('form');
  const map = f.map.value.trim(), cell = f.cell.value.trim(), player = f.player.value.trim();
  if (player) armyAll(`Jump to ${player}`, `/api/army/goto?player=${q(player)}`);
  else if (map || cell) armyAll(`Jump to ${map || cell}`, `/api/army/jump?map=${q(map)}&cell=${q(cell)}`);
});

// Skua's options (Army Control's Misc Options). For every tab: On / Off
// buttons, as the tabs may differ. For one tab: a checkbox each, showing its
// current value; an older VibeSkua that cannot tell gets the buttons too.
function onOffRows(label, send) {
  return OPTIONS.map(([name, text]) => h('div', { class: 'opt' },
    h('span', { text }),
    h('button', { type: 'button', class: 'small', onclick: () => send(name, true, `${label}${text} on`) }, 'On'),
    h('button', { type: 'button', class: 'small', onclick: () => send(name, false, `${label}${text} off`) }, 'Off')));
}

$('#options-all').addEventListener('click', () => {
  const targets = picked.size ? pickedRunning() : null;
  if (targets && !targets.length) { toast('None of the selected tabs is running', true); return; }
  $('#options-title').textContent = targets ? `Skua options for ${tabList(targets)}` : 'Skua options for every tab';
  $('#options-info').textContent = '';
  $('#options-list').replaceChildren(...onOffRows('', (name, on, label) => armyAll(label, `/api/army/option?name=${name}&value=${on}`)));
  openDialog($('#dlg-options'));
});

let skuaOptionsTab = null;

function setTabOption(n, name, on, label) {
  return act(label, () => api('POST', `/api/tabs/${n}/api/army/option?name=${name}&value=${on}`));
}

async function openSkuaOptions(n) {
  skuaOptionsTab = n;
  $('#options-title').textContent = `Skua options, tab ${n}`;
  $('#options-info').textContent = 'Reading...';
  $('#options-info').classList.add('loading');
  $('#options-list').replaceChildren();
  openDialog($('#dlg-options'));
  let values = null;
  try {
    values = await api('GET', `/api/tabs/${n}/api/army/options`);
  } catch (e) {
    if (e.status === 401) return;
  }
  if (skuaOptionsTab !== n) return;
  $('#options-info').classList.remove('loading');
  if (!values || values.error || typeof values.LagKiller !== 'boolean') {
    $('#options-info').textContent = 'This VibeSkua cannot tell the current values (update its image); set each one on or off.';
    $('#options-list').replaceChildren(...onOffRows(`Tab ${n}: `, (name, on, label) => setTabOption(n, name, on, label)));
    return;
  }
  $('#options-info').textContent = 'Each change applies right away.';
  $('#options-list').replaceChildren(...OPTIONS.map(([name, text]) => {
    const box = h('input', { type: 'checkbox', id: `skopt-${name}` });
    box.checked = values[name];
    box.addEventListener('change', async () => {
      box.disabled = true;
      const ok = await setTabOption(n, name, box.checked, `Tab ${n}: ${text} ${box.checked ? 'on' : 'off'}`);
      if (ok === undefined) box.checked = !box.checked;
      box.disabled = false;
    });
    return h('div', { class: 'opt' }, h('label', { for: box.id, text }), box);
  }));
}

$('#dlg-options').addEventListener('close', () => { skuaOptionsTab = null; });

// ---- script dialog --------------------------------------------------------------

let scriptTargets = [];
let searchTimer = null;

// forQueue: picks a script for that tab's queue (Add to queue) rather than
// loading it.
function openScriptDialog(tabs, forQueue = false) {
  if (!tabs.length) { toast('No running tab to load a script in', true); return; }
  scriptTargets = tabs;
  $('#script-title').textContent = forQueue ? `Add a script to tab ${tabs[0]}'s queue`
    : tabs.length === 1 ? `Load script in tab ${tabs[0]}`
    : tabs.length <= 6 ? `Load script in tabs ${tabs.join(', ')}` : `Load script in ${tabs.length} tabs`;
  $('#script-load').hidden = forQueue;
  $('#script-start').hidden = forQueue;
  $('#script-queue').hidden = !forQueue;
  $('#script-search').value = '';
  $('#script-category').value = 'All';
  $('#script-path').value = '';
  $('#script-list').replaceChildren();
  $('#dlg-script').returnValue = '';
  openDialog($('#dlg-script'));
  setScriptMode(scriptMode);
}

// ---- script dialog: browse ------------------------------------------------------
// The Scripts folder on disk, folder by folder, as a file picker shows it:
// folders first, then scripts; paths are what loading takes. The folder
// last looked at is kept while the page is open.

let scriptMode = 'search', browseDir = '', browseSeq = 0;

// The Search / Browse tabs only (data-smode): the CoreBots window's tabs share
// the smode-tab look, and selecting them too made a click there set the mode
// to undefined, so the next Load script showed neither view and dropped its
// search results ("Searching..." for good).
function setScriptMode(mode) {
  scriptMode = mode === 'browse' ? 'browse' : 'search';
  mode = scriptMode;
  for (const b of document.querySelectorAll('.smode-tab[data-smode]')) {
    b.classList.toggle('active', b.dataset.smode === mode);
    b.setAttribute('aria-selected', String(b.dataset.smode === mode));
  }
  $('.search-row').hidden = mode !== 'search';
  $('#script-crumbs').hidden = mode !== 'browse';
  if (mode === 'browse') browseScripts(browseDir);
  else { searchScripts(); $('#script-search').focus(); }
}

for (const b of document.querySelectorAll('.smode-tab[data-smode]'))
  b.addEventListener('click', () => setScriptMode(b.dataset.smode));

// A list entry that works from the keyboard too: Tab reaches it, Enter or
// Space does what a click does.
function activatable(li, onActivate) {
  li.tabIndex = 0;
  li.setAttribute('role', 'button');
  li.addEventListener('click', onActivate);
  li.addEventListener('keydown', e => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onActivate(); }
  });
  return li;
}

function scriptItem(list, s, label, description) {
  const li = h('li', { title: s.path },
    h('div', { text: label }),
    h('small', { text: description || 'No description provided.' }),
    h('small', { class: 'path', text: s.path }));
  activatable(li, () => {
    for (const x of list.children) x.classList.toggle('active', x === li);
    $('#script-path').value = s.path;
  });
  li.addEventListener('dblclick', () => { $('#script-path').value = s.path; $('#dlg-script').close('load'); });
  return li;
}

function renderCrumbs(dir) {
  const parts = dir ? dir.split('/') : [];
  const crumb = (text, path, last) => h('button', { type: 'button', disabled: last, onclick: () => browseScripts(path) }, text);
  const items = [crumb('Scripts', '', parts.length === 0)];
  parts.forEach((part, i) => {
    items.push(h('span', { class: 'sep', text: '/' }));
    items.push(crumb(part, parts.slice(0, i + 1).join('/'), i === parts.length - 1));
  });
  $('#script-crumbs').replaceChildren(...items);
}

async function browseScripts(dir) {
  const list = $('#script-list');
  const seq = ++browseSeq;
  renderCrumbs(dir);
  list.replaceChildren(h('li', { class: 'none loading', text: 'Reading the folder...' }));
  let reply;
  try {
    reply = await api('GET', `/api/tabs/${scriptTargets[0]}/api/scripts/browse?dir=${q(dir)}`);
  } catch (e) {
    if (e.status === 401 || seq !== browseSeq || scriptMode !== 'browse') return;
    list.replaceChildren(h('li', { class: 'none', text: e.status === 404 || /not found/i.test(e.message)
      ? 'This VibeSkua cannot list its folders yet: update its image. Search still works.'
      : e.message }));
    return;
  }
  if (seq !== browseSeq || scriptMode !== 'browse') return;
  if (reply?.error) {
    if (dir) { browseDir = ''; browseScripts(''); return; }   // the folder went away
    list.replaceChildren(h('li', { class: 'none', text: reply.error }));
    return;
  }
  browseDir = reply.dir;
  renderCrumbs(reply.dir);
  const items = [];
  if (reply.dir) {
    const parent = reply.dir.split('/').slice(0, -1).join('/');
    const up = h('li', { class: 'up', title: 'Up one folder' }, h('div', { text: '..' }), h('small', { text: 'Up one folder' }));
    items.push(activatable(up, () => browseScripts(parent)));
  }
  for (const f of reply.folders) {
    const li = h('li', { class: 'folder', title: f.path },
      h('div', { text: f.name }),
      h('small', { text: `${f.scripts} script${f.scripts === 1 ? '' : 's'}` }));
    items.push(activatable(li, () => browseScripts(f.path)));
  }
  for (const s of reply.files)
    items.push(scriptItem(list, s, s.name || s.file.replace(/.cs$/i, ''), s.description));
  if (!reply.folders.length && !reply.files.length) items.push(h('li', { class: 'none', text: 'This folder has no scripts.' }));
  list.replaceChildren(...items);
  list.scrollTop = 0;
}

$('#script-search').addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(searchScripts, 250);
});

$('#script-category').addEventListener('change', () => { clearTimeout(searchTimer); searchScripts(); });

const SCRIPTS_SHOWN = 60;
let searchSeq = 0;

// As the Search Scripts window: by name, without the unnamed Core*.cs
// libraries (the index's "null"), in the chosen category. VibeSkua does
// that itself; doing it here as well keeps an older VibeSkua's reply right.
async function searchScripts() {
  const term = $('#script-search').value.trim();
  const category = $('#script-category').value;
  const list = $('#script-list');
  const seq = ++searchSeq;
  // The old results stay, dimmed, while a new search runs; an empty list says so.
  list.setAttribute('aria-busy', 'true');
  if (!list.querySelector('li:not(.none)')) list.replaceChildren(h('li', { class: 'none loading', text: 'Searching...' }));
  try {
    const params = `limit=500${term ? `&q=${q(term)}` : ''}${category !== 'All' ? `&category=${q(category)}` : ''}`;
    const reply = await api('GET', `/api/tabs/${scriptTargets[0]}/api/scripts?${params}`);
    if (seq !== searchSeq || scriptMode !== 'search') return;   // a newer search, or the Browse view
    const known = v => (v && v !== 'null' ? v : '');
    const inCategory = s => category === 'All'
      || (category === 'Local'
        ? (s.tags || []).includes('Local')
        : s.path.split('/').some(part => part.toLowerCase().startsWith(category.toLowerCase())));
    const scripts = reply.filter(s => known(s.name) && inCategory(s))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    if (!scripts.length) { list.replaceChildren(h('li', { class: 'none', text: 'No scripts found.' })); return; }
    const items = scripts.slice(0, SCRIPTS_SHOWN).map(s => scriptItem(list, s, s.name, known(s.description)));
    if (scripts.length > SCRIPTS_SHOWN)
      items.push(h('li', { class: 'none', text: `${scripts.length - SCRIPTS_SHOWN} more: type more of the name, or pick a category.` }));
    list.replaceChildren(...items);
  } catch (e) {
    if (e.status !== 401 && seq === searchSeq && scriptMode === 'search') list.replaceChildren(h('li', { class: 'none', text: e.message }));
  } finally {
    if (seq === searchSeq) list.removeAttribute('aria-busy');
  }
}

$('#dlg-script').addEventListener('close', async () => {
  const action = $('#dlg-script').returnValue;
  const path = $('#script-path').value.trim();
  if (action === 'queue' && path) {
    const n = scriptTargets[0];
    const qv = await act(`Added ${scriptName(path)} to tab ${n}'s queue`, () => api('POST', `/api/tabs/${n}/queue/add?path=${q(path)}`));
    if (qv && queueTab === n) renderQueue(qv);
    refresh();
    return;
  }
  if (!(action === 'load' || action === 'start') || !path) return;
  const verb = action === 'start' ? 'start' : 'load';
  const label = `${action === 'start' ? 'Started' : 'Loaded'} ${scriptName(path)}`;
  const results = await Promise.all(scriptTargets.map(n =>
    api('POST', `/api/tabs/${n}/api/script/${verb}?path=${q(path)}`).then(r => [n, r?.error], e => [n, e.message])));
  const failed = results.filter(([, err]) => err);
  if (failed.length) toast(`${label}: failed in ${failed.map(([n, err]) => `tab ${n} (${err})`).join(', ')}`, true);
  else toast(`${label} in ${results.length} tab(s)`);
  refresh();
});

// Keeps the script in the path field among the Scripts page's favourites.
$('#script-fav').addEventListener('click', () => {
  const path = $('#script-path').value.trim();
  if (!path) { toast('Pick a script first', true); return; }
  setFavorite(path, true);
});

// ---- CoreBots options dialog ----------------------------------------------------
// Options > CoreBots for one account (GET/POST /cbo: VibeSkua 1.3.0+):
// Loadout (a class, its mode and optionally its equipment, for solo, farm,
// dodge and boss fights), Options and Other, as Skua's window has them. Saved
// to the account's CBO_Storage file; scripts read it when they start.

const CBO_ROLES = [['Solo', 1], ['Farm', 2], ['Dodge', 3], ['Boss', 4]];
const CBO_SLOTS = [['Helm', 'helm'], ['Armor', 'armor'], ['Cape', 'cape'], ['Weapon', 'weapon'], ['Pet', 'pet'], ['GroundItem', 'groundItem']];
let cboTab = null, cboData = null, cboControls = new Map(), cboPane = 'Loadout';

// Auto-assign: for each role, the account's class that fits best, scored on
// what the scripts already know: a skill setup for the role in Skua's
// Advanced Skills (Farm for farming, Solo or Atk for solo...: 3 points, 2 for
// the second-best mode), and the community's role lists (Tools/CheckArmyRoles.cs
// in the Skua scripts: 3 points, 1 for support classes at bosses). Rank 10
// breaks ties. Nothing is saved until Save.
const CBO_DPS = ['Dragon of Time', 'Glacial Berserker', 'Guardian', 'Legion DoomKnight', 'Legion Revenant', 'LightCaster', 'Lycan', 'Psionic MindBreaker', 'Void HighLord'];
const CBO_FARMERS = ['Abyssal Angel', 'ArchMage', 'Blaze Binder', 'Daimon', 'Dragon of Time', 'Eternal Inversionist', 'Firelord Summoner', 'Legion Revenant', 'Dark Master of Moglins', 'Master of Moglins', 'NCM', 'Scarlet Sorceress', 'ShadowScythe General', 'Shaman'];
const CBO_SUPPORT = ['ArchFiend', 'ArchPaladin', 'Frostval Barbarian', 'Infinity Titan', 'Dark Legendary Hero', 'Legendary Hero', 'Legion Revenant', 'LightCaster', 'Lord of Order', 'NorthLands Monk', 'Quantum Chronomancer', 'Continuum Chronomancer', 'StoneCrusher'];
const CBO_AUTO = {
  Solo: { modes: ['Solo', 'Atk'], lists: [[CBO_DPS, 'a DPS class', 3]] },
  Farm: { modes: ['Farm'], lists: [[CBO_FARMERS, 'a farming class', 3]] },
  Dodge: { modes: ['Dodge', 'Def'], lists: [] },
  Boss: { modes: ['Ultra', 'Solo', 'Atk'], lists: [[CBO_DPS, 'a DPS class', 3], [CBO_SUPPORT, 'a support class', 1]] },
};
const CBO_RANK10 = 302500;

function cboAutoPick(role, d) {
  const rule = CBO_AUTO[role];
  const same = (a, b) => a.toLowerCase() === b.toLowerCase();
  let best = null;
  for (const cls of d.choices.classes) {
    const modes = d.choices.modes[cls] || ['Base'];
    const why = [];
    let score = 0;
    const at = rule.modes.findIndex(m => modes.includes(m));
    const mode = at >= 0 ? rule.modes[at] : modes.includes('Base') ? 'Base' : modes[0];
    if (at >= 0) { score += at === 0 ? 3 : 2; why.push(`${/^[AEIOU]/.test(mode) ? 'an' : 'a'} ${mode} skill setup`); }
    for (const [list, text, points] of rule.lists)
      if (list.some(c => same(c, cls))) { score += points; why.push(text); }
    const rank10 = (d.choices.classPoints?.[cls] ?? 0) >= CBO_RANK10;
    if (rank10) why.push('rank 10');
    if (score > 0 && (!best || score > best.score || (score === best.score && rank10 && !best.rank10)))
      best = { cls, mode, score, rank10, why };
  }
  return best;
}

async function openCoreBotsOptions(n) {
  cboTab = n;
  cboData = null;
  cboControls = new Map();
  $('#cbo-title').textContent = `CoreBots options, tab ${n}`;
  $('#cbo-info').textContent = 'Reading...';
  $('#cbo-info').classList.add('loading');
  cboBank = null;
  cboInv = null;
  cboBankPane = h('div', { class: 'cbo-pane', 'data-pane': 'Bank' });
  cboInvPane = h('div', { class: 'cbo-pane', 'data-pane': 'Inventory' });
  $('#cbo-body').replaceChildren(cboInvPane, cboBankPane);
  $('#cbo-error').textContent = '';
  $('#cbo-save').disabled = true;
  openDialog($('#dlg-cbo'));
  showCboPane(cboPane);
  try {
    const data = await api('GET', `/api/tabs/${n}/api/cbo`);
    if (cboTab !== n) return;
    if (data.error) { $('#cbo-info').textContent = ''; $('#cbo-error').textContent = data.error; return; }
    cboData = data;
    renderCoreBotsOptions();
  } catch (e) {
    if (e.status === 401 || cboTab !== n) return;
    $('#cbo-info').textContent = '';
    $('#cbo-error').textContent = e.status === 404 ? 'This VibeSkua cannot edit CoreBots options yet: update its image.' : e.message;
  } finally {
    if (cboTab === n) $('#cbo-info').classList.remove('loading');
  }
}

function renderCoreBotsOptions() {
  const d = cboData;
  $('#cbo-info').textContent = `${streamer ? 'This account' : d.user}: ${d.exists ? 'saved' : 'not saved yet, defaults shown'}. Scripts read these when they start.`;
  $('#cbo-save').disabled = false;
  const value = (key, def = '') => d.values[key] ?? def;
  // "Battle Oracle Hood (Wizard)": the item's enhancement beside its name
  // (choices.enhancements: VibeSkua 1.3.0+). The value stays the name.
  const withEnh = name => (d.choices.enhancements?.[name] ? `${name} (${d.choices.enhancements[name]})` : name);

  // A select of the given [value, text] choices; a saved value the account no
  // longer lists is kept, marked.
  const select = (key, choices, saved, label) => {
    const el = h('select', { id: `cbo-${key}`, 'aria-label': label });
    const list = [...choices];
    if (saved && !list.some(c => c[0] === saved)) list.push([saved, `${saved} (not in inventory)`]);
    for (const [v, text] of list) el.append(h('option', { value: v, text }));
    el.value = saved ?? '';
    cboControls.set(key, () => el.value);
    return el;
  };
  const check = (key, def, label) => {
    const el = h('input', { type: 'checkbox', id: `cbo-${key}` });
    el.checked = String(value(key, def)).toLowerCase() === 'true';
    cboControls.set(key, () => (el.checked ? 'True' : 'False'));
    return h('label', { class: 'check' }, el, ` ${label}`);
  };

  const roleUi = {};
  const roles = CBO_ROLES.map(([role, n]) => {
    const current = d.currentClass ? `Current class (${d.currentClass})` : 'Current class';
    const classSel = select(`${role}ClassSelect`, [['', '(none)'], [d.currentClassOption, current], ...d.choices.classes.map(c => [c, withEnh(c)])],
      value(`${role}ClassSelect`), `${role} class`);
    // The modes Skua's Advanced Skills have for the chosen class (Base if none).
    const modeSel = h('select', { id: `cbo-${role}ModeSelect`, 'aria-label': `${role} class mode` });
    const fillModes = want => {
      const cls = classSel.value === d.currentClassOption ? d.currentClass : classSel.value;
      const modes = d.choices.modes[cls] || ['Base'];
      const list = want && !modes.includes(want) ? [...modes, want] : modes;
      modeSel.replaceChildren(...list.map(m => h('option', { value: m, text: m })));
      modeSel.value = want && list.includes(want) ? want : modes[0];
    };
    fillModes(value(`${role}ModeSelect`, 'Base'));
    const why = h('p', { class: 'muted small cbo-why', hidden: true });
    classSel.addEventListener('change', () => { fillModes(null); why.hidden = true; });
    cboControls.set(`${role}ModeSelect`, () => modeSel.value);
    roleUi[role] = { classSel, fillModes, why };

    const equip = h('div', { class: 'cbo-equip' }, CBO_SLOTS.map(([slot, list]) => h('label', { class: 'cbo-slot' },
      h('span', { class: 'muted', text: slot === 'GroundItem' ? 'Ground' : slot }),
      select(`${slot}${n}Select`, [['', '(none)'], ...d.choices[list].map(c => [c, withEnh(c)])], value(`${slot}${n}Select`), `${role} ${slot}`))));
    const equipCheck = check(`${role}EquipCheck`, 'False', 'Specify equipment');
    const box = equipCheck.querySelector('input');
    equip.hidden = !box.checked;
    box.addEventListener('change', () => { equip.hidden = !box.checked; });
    return h('section', { class: 'cbo-role' },
      h('h3', { text: `${role} class` }),
      h('div', { class: 'cbo-pair' }, classSel, modeSel),
      why,
      equipCheck,
      equip);
  });
  const autoNote = h('span', { class: 'muted small', text: "Fills each role's class and mode from your classes; check them, then Save." });
  const autoBtn = h('button', { type: 'button', class: 'small', title: 'Picks by Skua skill setups for the role and the community role lists (rank 10 breaks ties)' }, 'Auto-assign');
  autoBtn.addEventListener('click', () => {
    const changed = [];
    for (const [role] of CBO_ROLES) {
      const pick = cboAutoPick(role, d);
      const ui = roleUi[role];
      if (!pick) {
        ui.why.textContent = 'Auto: none of your classes fits; left as it was.';
        ui.why.hidden = false;
        continue;
      }
      ui.classSel.value = pick.cls;
      ui.fillModes(pick.mode);
      ui.why.textContent = `Auto: ${pick.why.join(', ')}.`;
      ui.why.hidden = false;
      changed.push(`${role} ${pick.cls}`);
    }
    autoNote.textContent = changed.length ? `${changed.join(', ')}. Not saved yet.` : 'None of your classes fits a role.';
  });
  const loadout = h('div', { class: 'cbo-pane', 'data-pane': 'Loadout' },
    h('div', { class: 'cbo-auto' }, autoBtn, autoNote),
    h('div', { class: 'cbo-roles' }, roles));

  // Options and Other: Skua's own option list (label, key, type, default).
  const optionPane = tab => {
    const groups = new Map();
    for (const o of d.options.filter(o => o.tab === tab)) {
      if (!groups.has(o.group)) groups.set(o.group, []);
      groups.get(o.group).push(o);
    }
    return h('div', { class: 'cbo-pane', 'data-pane': tab }, [...groups].map(([group, opts]) => h('section', { class: 'sopt-group' },
      group !== tab ? h('h3', { text: group }) : null,
      opts.map(o => {
        const id = `cbo-${o.key}`;
        const saved = value(o.key, o.default ?? '');
        let control;
        if (o.type === 'bool') {
          control = h('input', { id, type: 'checkbox' });
          control.checked = String(saved).toLowerCase() === 'true';
          cboControls.set(o.key, () => (control.checked ? 'True' : 'False'));
        } else {
          control = h('input', { id, type: o.type === 'int' ? 'number' : 'text', value: saved, spellcheck: 'false', autocomplete: 'off' });
          cboControls.set(o.key, () => control.value.trim());
        }
        return h('div', { class: 'sopt' },
          h('div', { class: 'sopt-text' },
            h('label', { for: id, text: o.label }),
            o.description ? h('small', { class: 'muted', text: o.description }) : null),
          control);
      }))));
  };

  $('#cbo-body').replaceChildren(loadout, optionPane('Options'), optionPane('Other'), cboInvPane, cboBankPane);
  showCboPane(cboPane);
}

function showCboPane(pane) {
  cboPane = pane;
  for (const b of document.querySelectorAll('.cbo-tab')) {
    b.classList.toggle('active', b.dataset.cbo === pane);
    b.setAttribute('aria-selected', String(b.dataset.cbo === pane));
  }
  for (const p of document.querySelectorAll('#cbo-body .cbo-pane')) p.hidden = p.dataset.pane !== pane;
  // The Inventory and Bank tabs act at once; Save is for the other three.
  $('#cbo-save').hidden = pane === 'Bank' || pane === 'Inventory';
  if (pane === 'Bank' && !cboBank && cboTab !== null) loadBank(false);
  if (pane === 'Inventory' && !cboInv && cboTab !== null) loadInventory();
}

// ---- Item chips shared by the Inventory and Bank tabs ------------------------------
// The game's weapon types (Sword, Polearm...) filter as one "Weapon"; the type
// stays as a tag. Enhancements get a color per kind (enh-*), forge specials and
// weapon procs their own; boosts come from the item's sMeta (VibeSkua 1.3.1+).
const WEAPON_TYPES = new Set(['Sword', 'Axe', 'Dagger', 'Gun', 'HandGun', 'Rifle', 'Bow', 'Mace', 'Gauntlet', 'Polearm', 'Staff', 'Wand', 'Whip']);
const FORGE_ENH = new Set(['Forge', 'Absolution', 'Avarice', 'Vainglory', 'Penitence', 'Lament', 'Vim', 'Examen', 'Pneuma', 'Anima', 'Hearty', 'Depths']);
const itemGroup = item => (WEAPON_TYPES.has(item.category) ? 'Weapon' : item.category);
const groupOptions = items => [...new Set(items.map(itemGroup).filter(Boolean))].sort();
const BOOST_NAMES = { dmgAll: 'all damage', gold: 'gold', xp: 'XP', rep: 'reputation', cp: 'class points' };
function enhancementChips(item) {
  const chips = [];
  if (item.enhancement) {
    const kind = FORGE_ENH.has(item.enhancement) ? 'forge' : item.enhancement.toLowerCase();
    chips.push(h('span', { class: `tag enh enh-${kind}`, text: item.enhancement,
      title: `${FORGE_ENH.has(item.enhancement) ? 'Forge enhancement' : 'Enhancement'}${item.level ? `, level ${item.level}` : ''}` }));
  }
  if (item.proc) chips.push(h('span', { class: 'tag enh enh-proc', text: item.proc, title: 'Weapon special (proc)' }));
  for (const b of item.boosts || []) {
    const pct = Math.round((b.value - 1) * 1000) / 10;
    if (!pct) continue;
    const what = BOOST_NAMES[b.name] || b.name;
    chips.push(h('span', { class: 'tag boost', text: `${pct > 0 ? '+' : ''}${pct}% ${what}`,
      title: b.name === 'dmgAll' ? 'Damage boost against everything' : `Boost: ${b.name} x${b.value}` }));
  }
  return chips;
}

// ---- Inventory tab (GET /inventory, POST /inventory/equip: VibeSkua after 1.3.0) ---
// What the character wears, by slot, then the rest of the inventory; Equip and
// Unequip as the game allows them (VibeSkua says why not: the class and the
// weapon are only replaced, an unenhanced weapon or a member item cannot be
// worn...). Refused in combat and while the tab's script runs.
const INV_SLOTS = ['Class', 'Weapon', 'Armor', 'Helm', 'Cape', 'Pet', 'Necklace', 'Ground', 'Item'];
let cboInv = null, cboInvPane = null, cboInvBusy = false;
const invFilter = { text: '', category: '', wearable: true };

async function loadInventory() {
  const n = cboTab;
  if (cboInvBusy || n === null) return;
  cboInvBusy = true;
  cboInvPane.replaceChildren(h('p', { class: 'muted loading', text: 'Reading the inventory...' }));
  try {
    const data = await api('GET', `/api/tabs/${n}/api/inventory`);
    if (cboTab !== n) return;
    if (data.error) { cboInvPane.replaceChildren(h('p', { class: 'error', text: data.error })); return; }
    cboInv = data;
    renderInventory();
  } catch (e) {
    if (e.status === 401 || cboTab !== n) return;
    cboInvPane.replaceChildren(h('p', { class: 'error', text: e.status === 404 ? 'This VibeSkua cannot show the inventory yet: update its image.' : e.message }));
  } finally {
    cboInvBusy = false;
  }
}

function renderInventory() {
  const d = cboInv;
  const categories = groupOptions(d.items);
  if (invFilter.category && !categories.includes(invFilter.category)) invFilter.category = '';
  const search = h('input', { type: 'search', placeholder: 'Search items', 'aria-label': 'Search items', value: invFilter.text, spellcheck: 'false', autocomplete: 'off' });
  const category = h('select', { 'aria-label': 'Category' },
    h('option', { value: '', text: 'All categories' }), categories.map(c => h('option', { value: c, text: c })));
  category.value = invFilter.category;
  const wearableBox = h('input', { type: 'checkbox' });
  wearableBox.checked = invFilter.wearable;
  const reload = h('button', { type: 'button', class: 'small', title: 'Read the inventory again' }, 'Reload');
  reload.addEventListener('click', () => { cboInv = null; loadInventory(); });

  const order = item => { const at = INV_SLOTS.indexOf(item.slot); return at < 0 ? INV_SLOTS.length : at; };
  const shows = item => {
    if (invFilter.text && !item.name.toLowerCase().includes(invFilter.text.toLowerCase())) return false;
    if (invFilter.category && itemGroup(item) !== invFilter.category) return false;
    return !invFilter.wearable || item.slot !== null;
  };
  const row = item => {
    const tags = [
      item.slot ? h('span', { class: 'tag', text: item.slot }) : null,
      item.category && item.category !== item.slot ? h('span', { class: 'tag', text: item.category }) : null,
      item.ac ? h('span', { class: 'tag', text: 'AC' }) : null,
      item.member ? h('span', { class: 'tag', text: 'Member' }) : null,
      item.cosmetic ? h('span', { class: 'tag inv-cosmetic', text: 'Cosmetic', title: 'Worn for its look over the item equipped in this slot' }) : null,
      ...enhancementChips(item),
    ];
    let button = null;
    if (item.equipped || item.canEquip || item.why) {
      const equip = !item.equipped;
      const allowed = equip ? item.canEquip : item.canUnequip;
      const blocked = !allowed ? (item.why || 'Not possible') : d.inCombat ? 'Not in combat' : '';
      button = h('button', { type: 'button', class: 'small', disabled: Boolean(blocked), title: blocked || `${equip ? 'Equip' : 'Unequip'} ${item.name}` },
        equip ? 'Equip' : 'Unequip');
      button.addEventListener('click', () => equipInventoryItem(item, equip));
    }
    // AQW's cosmetics: an armor, helm, cape or weapon worn for its look only
    // (VibeSkua's canWear / canUnwear; older images send neither).
    let wear = null;
    if (item.canWear || item.canUnwear || (item.wearWhy && !item.equipped)) {
      const on = !item.cosmetic;
      const allowed = on ? item.canWear : item.canUnwear;
      const blocked = !allowed ? (item.wearWhy || 'Not possible') : d.inCombat ? 'Not in combat' : '';
      wear = h('button', {
        type: 'button', class: 'small', disabled: Boolean(blocked),
        title: blocked || (on
          ? `Wear ${item.name} for its look over what is equipped in its slot (the equipped item keeps its stats)`
          : `Stop wearing ${item.name} as a cosmetic: the equipped item shows again`),
      }, on ? 'Wear as cosmetic' : 'Remove cosmetic');
      wear.addEventListener('click', () => wearInventoryItem(item, on));
    }
    return h('li', { class: 'bank-item' },
      h('div', { class: 'bank-text' },
        h('span', { class: 'bank-name', text: item.maxStack > 1 ? `${item.name} x${item.quantity}` : item.name, title: item.name }),
        h('span', { class: 'bank-tags' }, tags),
        !item.equipped && !item.canEquip && item.why ? h('span', { class: 'muted small', text: item.why }) : null),
      wear || button ? h('span', { class: 'inv-buttons' }, wear, button) : null);
  };
  const lists = () => {
    const worn = d.items.filter(i => i.equipped || i.cosmetic)
      .sort((a, b) => order(a) - order(b) || Number(Boolean(a.cosmetic)) - Number(Boolean(b.cosmetic)));
    const rest = d.items.filter(i => !i.equipped && !i.cosmetic && shows(i)).sort((a, b) => order(a) - order(b) || a.name.localeCompare(b.name));
    return h('div', { class: 'bank-cols' },
      h('section', { class: 'bank-col' },
        h('h3', { text: 'Equipped and cosmetics' }),
        worn.length ? h('ul', { class: 'bank-list' }, worn.map(row)) : h('p', { class: 'muted small', text: 'Nothing equipped.' })),
      h('section', { class: 'bank-col' },
        h('h3', {}, 'Other items ', h('span', {
          class: 'muted',
          text: d.misc ? `${d.used}/${d.slots} bag, ${d.misc.used}/${d.misc.slots} misc` : `${d.used}/${d.slots} slots`,
          title: d.misc ? 'The game counts misc items (most "Item" and "Quest Item" entries) apart from the bag; classes count in neither' : '',
        })),
        rest.length ? h('ul', { class: 'bank-list' }, rest.map(row)) : h('p', { class: 'muted small', text: 'Nothing matches the filters.' })));
  };
  const relist = () => cboInvPane.querySelector('.bank-cols').replaceWith(lists());
  search.addEventListener('input', () => { invFilter.text = search.value.trim(); relist(); });
  category.addEventListener('change', () => { invFilter.category = category.value; relist(); });
  wearableBox.addEventListener('change', () => { invFilter.wearable = wearableBox.checked; relist(); });

  cboInvPane.replaceChildren(
    h('div', { class: 'bank-head' }, search, category, h('label', { class: 'check inv-wearable' }, wearableBox, ' Equippable only'), reload),
    h('p', { class: 'muted small', text: `Level ${d.level}${d.member ? ', member' : ''}. Changes apply at once, through the logged-in tab; not in combat or while its script runs.${d.inCombat ? ' In combat now.' : ''}` }),
    lists());
}

async function equipInventoryItem(item, equip) {
  const n = cboTab;
  if (n === null) return;
  $('#cbo-error').textContent = '';
  try {
    const result = await api('POST', `/api/tabs/${n}/api/inventory/equip`, { id: item.id, equip });
    if (cboTab !== n) return;
    if (result.error) { $('#cbo-error').textContent = result.error; return; }
    toast(`Tab ${n}: ${result.message}`, !result.done);
    cboBank = null; // its equipped marks are stale now
    if (result.state) { cboInv = result.state; renderInventory(); }
  } catch (e) {
    if (e.status !== 401 && cboTab === n) $('#cbo-error').textContent = e.message;
  }
}

async function wearInventoryItem(item, wear) {
  const n = cboTab;
  if (n === null) return;
  $('#cbo-error').textContent = '';
  try {
    const result = await api('POST', `/api/tabs/${n}/api/inventory/wear`, { id: item.id, wear });
    if (cboTab !== n) return;
    if (result.error) { $('#cbo-error').textContent = result.error; return; }
    toast(`Tab ${n}: ${result.message}`, !result.done);
    if (result.state) { cboInv = result.state; renderInventory(); }
    // An open Preview of this tab draws the new look.
    const win = previewWindows.get(n);
    if (win && !win.closed) loadPreview(win);
  } catch (e) {
    if (cboTab !== n || e.status === 401) return;
    $('#cbo-error').textContent = e.status === 404 ? 'Needs a newer VibeSkua image (with POST /inventory/wear).' : e.message;
  }
}

// ---- Bank tab (GET /bank, POST /bank/move: VibeSkua after 1.3.0) ------------------
// A multi-select box: the picked values show as chips with an x, typing filters
// the menu, Enter or a click adds the highlighted value, Backspace in an empty
// box removes the last chip, Esc closes. The menu is a popover, so it shows on
// top of the dialog instead of being clipped by (or scrolling) the dialog body.
function multiSelect({ options, values, placeholder = 'All', label = '', onChange }) {
  const picked = values.filter(v => options.includes(v));
  let active = 0;
  const input = h('input', { type: 'text', class: 'ms-input', 'aria-label': label, autocomplete: 'off', spellcheck: 'false', role: 'combobox', 'aria-expanded': 'false', 'aria-autocomplete': 'list' });
  const chips = h('span', { class: 'ms-chips' });
  const clear = h('button', { type: 'button', class: 'ms-icon ms-clear', title: 'Clear', 'aria-label': `Clear ${label}` });
  const arrow = h('button', { type: 'button', class: 'ms-icon ms-arrow', tabindex: '-1', 'aria-label': `Show ${label}` });
  const menu = h('ul', { class: 'ms-menu', role: 'listbox', popover: 'manual' });
  const box = h('div', { class: 'ms' }, chips, input, h('span', { class: 'ms-tools' }, clear, h('span', { class: 'ms-sep' }), arrow));
  const isOpen = () => box.classList.contains('open');
  const shown = () => options.filter(o => !picked.includes(o) && o.toLowerCase().includes(input.value.trim().toLowerCase()));
  const changed = () => { drawChips(); if (isOpen()) drawMenu(); onChange([...picked]); };
  const add = v => { if (v && !picked.includes(v)) { picked.push(v); input.value = ''; changed(); } };
  const remove = v => { const i = picked.indexOf(v); if (i >= 0) { picked.splice(i, 1); changed(); } };
  function drawChips() {
    chips.replaceChildren(...picked.map(v => {
      const x = h('button', { type: 'button', class: 'ms-x', tabindex: '-1', 'aria-label': `Remove ${v}` });
      x.addEventListener('mousedown', e => { e.preventDefault(); e.stopPropagation(); remove(v); });
      return h('span', { class: 'ms-chip' }, h('span', { text: v }), x);
    }));
    input.placeholder = picked.length ? '' : placeholder;
    clear.hidden = !picked.length;
    box.classList.toggle('has-value', picked.length > 0);
  }
  function place() {
    const r = box.getBoundingClientRect();
    const below = innerHeight - r.bottom - 8, above = r.top - 8;
    const up = below < 180 && above > below;
    menu.style.left = `${Math.round(r.left)}px`;
    menu.style.width = `${Math.round(Math.max(r.width, 180))}px`;
    menu.style.maxHeight = `${Math.round(Math.min(320, up ? above : below))}px`;
    menu.style.top = up ? '' : `${Math.round(r.bottom + 4)}px`;
    menu.style.bottom = up ? `${Math.round(innerHeight - r.top + 4)}px` : '';
  }
  function drawMenu() {
    const list = shown();
    active = Math.min(active, Math.max(0, list.length - 1));
    menu.replaceChildren(...(list.length ? list.map((o, i) => {
      const li = h('li', { role: 'option', class: i === active ? 'active' : '', text: o, 'aria-selected': 'false' });
      li.addEventListener('mousedown', e => { e.preventDefault(); add(o); });
      li.addEventListener('mousemove', () => { if (active !== i) { active = i; for (const [k, el] of [...menu.children].entries()) el.classList.toggle('active', k === i); } });
      return li;
    }) : [h('li', { class: 'ms-none', text: picked.length === options.length ? 'All picked' : 'No match' })]));
    place();
  }
  const onOutside = e => { if (!box.contains(e.target) && !menu.contains(e.target)) close(); };
  const onScroll = e => { if (!menu.contains(e.target)) place(); };
  function open() {
    if (isOpen()) return;
    if (!box.isConnected) return;
    box.classList.add('open'); input.setAttribute('aria-expanded', 'true');
    // The menu sits next to the box in the DOM (keyboard and screen readers),
    // shown in the top layer where popovers are supported.
    box.after(menu);
    try { menu.showPopover(); } catch { menu.classList.add('ms-fixed'); }
    active = 0; drawMenu();
    document.addEventListener('mousedown', onOutside, true);
    addEventListener('scroll', onScroll, true); addEventListener('resize', place);
  }
  function close() {
    if (!isOpen()) return;
    box.classList.remove('open'); input.setAttribute('aria-expanded', 'false');
    try { menu.hidePopover(); } catch { }
    menu.remove();
    document.removeEventListener('mousedown', onOutside, true);
    removeEventListener('scroll', onScroll, true); removeEventListener('resize', place);
  }
  box.addEventListener('mousedown', e => {
    if (e.target === clear) return;
    if (e.target !== input) e.preventDefault();
    input.focus();
    if (e.target === arrow && isOpen()) close(); else open();
  });
  clear.addEventListener('click', () => { picked.length = 0; input.value = ''; changed(); input.focus(); });
  input.addEventListener('input', () => { active = 0; open(); drawMenu(); });
  input.addEventListener('blur', () => close());
  input.addEventListener('keydown', e => {
    const list = shown();
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!isOpen()) { open(); return; }
      if (!list.length) return;
      active = (active + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length;
      drawMenu();
      menu.children[active]?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter') {
      if (isOpen() && list[active]) { e.preventDefault(); add(list[active]); }
    } else if (e.key === 'Escape') {
      // Esc closes the menu first; a second Esc reaches the dialog.
      if (isOpen()) { e.preventDefault(); e.stopPropagation(); close(); }
    } else if (e.key === 'Backspace' && !input.value && picked.length) {
      remove(picked[picked.length - 1]);
    } else if (e.key === 'Tab') close();
  });
  drawChips();
  return box;
}

// The account's bank and inventory side by side. The AC and category filters
// apply to both; each side has its own search, its own scrolling list and its
// own selection. An item moves with its button, or several at once: tick
// them (shift-click ticks a range) and press Move. VibeSkua moves one item a
// request, so a group is sent one after another and stops at the first
// refusal. The bank is read when the tab opens (VibeSkua loads it from the
// game the first time) and on Reload.
// VibeSkua refuses a move while a script runs, for an equipped item, or into
// a full side.
let cboBank = null, cboBankPane = null, cboBankBusy = false, cboBankMoving = false;
const bankFilter = { kind: 'all', categories: [], text: { bank: '', inventory: '' } };
// Ticked item ids per side, and the last row clicked (for shift ranges)
const bankSel = { bank: new Set(), inventory: new Set() };
const bankAnchor = { bank: null, inventory: null };

async function loadBank(reload) {
  const n = cboTab;
  if (cboBankBusy || cboBankMoving || n === null) return;
  cboBankBusy = true;
  cboBankPane.replaceChildren(h('p', { class: 'muted loading', text: reload ? 'Reloading the bank...' : 'Loading the bank from the game...' }));
  try {
    const data = await api('GET', `/api/tabs/${n}/api/bank`);
    if (cboTab !== n) return;
    if (data.error) { cboBankPane.replaceChildren(h('p', { class: 'error', text: data.error })); return; }
    cboBank = data;
    renderBank();
  } catch (e) {
    if (e.status === 401 || cboTab !== n) return;
    cboBankPane.replaceChildren(h('p', { class: 'error', text: e.status === 404 ? 'This VibeSkua cannot show the bank yet: update its image.' : e.message }));
  } finally {
    cboBankBusy = false;
  }
}

function renderBank() {
  const d = cboBank;
  const all = [...d.bank.items, ...d.inventory.items];
  const categories = groupOptions(all);
  bankFilter.categories = bankFilter.categories.filter(c => categories.includes(c));
  // A ticked item that moved or went away is no longer ticked.
  for (const side of ['bank', 'inventory']) {
    const ids = new Set(d[side].items.filter(i => !i.equipped).map(i => i.id));
    for (const id of bankSel[side]) if (!ids.has(id)) bankSel[side].delete(id);
  }
  // Keep each list where it was scrolled to across a redraw (after a move).
  const scrolled = {};
  for (const el of cboBankPane.querySelectorAll('.bank-scroll')) scrolled[el.dataset.side] = el.scrollTop;

  const kind = h('select', { 'aria-label': 'AC or not' },
    [['all', 'AC and non-AC'], ['ac', 'AC only'], ['nonac', 'Non-AC only']].map(([v, text]) => h('option', { value: v, text })));
  kind.value = bankFilter.kind;
  const category = multiSelect({ options: categories, values: bankFilter.categories, placeholder: 'All categories', label: 'Categories',
    onChange: v => { bankFilter.categories = v; relistBoth(); } });
  const reload = h('button', { type: 'button', class: 'small', title: 'Read the bank from the game again' }, 'Reload');
  reload.addEventListener('click', () => loadBank(true));

  const shows = (item, side) => {
    const text = bankFilter.text[side].toLowerCase();
    if (text && !item.name.toLowerCase().includes(text)) return false;
    if (bankFilter.kind === 'ac' && !item.ac) return false;
    if (bankFilter.kind === 'nonac' && item.ac) return false;
    return !bankFilter.categories.length || bankFilter.categories.includes(itemGroup(item));
  };
  // Why these items cannot all go to that side now ('' when there is room).
  // The bank needs a slot for each non-AC item. The inventory has pools (see
  // VibeSkua's BankApi): bag items need a bag slot, misc items (most "Item"
  // and "Quest Item" entries) a misc slot, classes and house items nothing.
  const room = (to, items) => {
    const plural = n => `${n} free slot${n === 1 ? '' : 's'}`;
    if (to === 'bank') {
      const free = Math.max(0, d.bank.slots - d.bank.used);
      if (items.filter(i => !i.ac).length <= free) return '';
      return free ? `The bank has ${plural(free)} for non-AC items` : 'The bank is full (AC items still fit)';
    }
    const inv = d.inventory;
    const bagFree = Math.max(0, inv.slots - inv.used);
    if (items.filter(i => (i.pool || 'bag') === 'bag').length > bagFree) return bagFree ? `The inventory bag has ${plural(bagFree)}` : 'The inventory bag is full';
    if (inv.misc) {
      const miscFree = Math.max(0, inv.misc.slots - inv.misc.used);
      if (items.filter(i => i.pool === 'misc').length > miscFree) return miscFree ? `The inventory has ${plural(miscFree)} for misc items` : 'The inventory misc items are full';
    }
    return '';
  };

  const column = (title, from, to, note) => {
    const sel = bankSel[from];
    const search = h('input', { type: 'search', placeholder: `Search the ${from}`, 'aria-label': `Search the ${from}`, value: bankFilter.text[from], spellcheck: 'false', autocomplete: 'off' });
    const all = h('input', { type: 'checkbox', 'aria-label': `Tick every shown ${from} item` });
    const move = h('button', { type: 'button', class: 'small primary' });
    const clear = h('button', { type: 'button', class: 'small', title: 'Untick all' }, 'Clear');
    const count = h('span', { class: 'muted small bank-count' });
    const scroll = h('div', { class: 'bank-scroll', 'data-side': from });
    let shown = [];

    // The tick-all box, the count and the Move button follow the selection.
    const sync = () => {
      const movable = shown.filter(i => !i.equipped);
      const ticked = movable.filter(i => sel.has(i.id)).length;
      all.checked = movable.length > 0 && ticked === movable.length;
      all.indeterminate = ticked > 0 && ticked < movable.length;
      all.disabled = movable.length === 0 || cboBankMoving;
      const picked = d[from].items.filter(i => sel.has(i.id));
      const hidden = picked.length - ticked;
      count.textContent = `${shown.length} shown` + (picked.length ? `, ${picked.length} ticked${hidden ? ` (${hidden} hidden by filters)` : ''}` : '');
      const blocked = picked.length ? room(to, picked) : '';
      move.textContent = `Move ${picked.length || ''} to ${to}`.replace('  ', ' ');
      move.disabled = !picked.length || Boolean(blocked) || cboBankMoving;
      move.title = blocked || (picked.length ? `Move the ${picked.length} ticked item${picked.length === 1 ? '' : 's'} to the ${to}` : 'Tick items first');
      clear.disabled = !picked.length || cboBankMoving;
    };

    const row = (item, index) => {
      const tags = [
        item.category ? h('span', { class: 'tag', text: item.category }) : null,
        item.ac ? h('span', { class: 'tag', text: 'AC' }) : null,
        item.member ? h('span', { class: 'tag', text: 'Member' }) : null,
        ...enhancementChips(item),
        item.equipped ? h('span', { class: 'tag bank-worn', text: 'Equipped' }) : null,
      ];
      let box = null, button = null;
      if (item.equipped) {
        box = h('span', { class: 'bank-box' });
      } else {
        box = h('input', { type: 'checkbox', class: 'bank-box', 'aria-label': `Tick ${item.name}`, disabled: cboBankMoving });
        box.checked = sel.has(item.id);
        box.addEventListener('click', e => {
          // Shift-click sets every shown row from the last clicked one to this one alike.
          const anchor = bankAnchor[from];
          if (e.shiftKey && anchor !== null && anchor < shown.length) {
            const [a, b] = anchor < index ? [anchor, index] : [index, anchor];
            for (const i of shown.slice(a, b + 1)) if (!i.equipped) box.checked ? sel.add(i.id) : sel.delete(i.id);
            for (const el of scroll.querySelectorAll('input.bank-box')) el.checked = sel.has(shown[Number(el.dataset.idx)].id);
          } else {
            box.checked ? sel.add(item.id) : sel.delete(item.id);
          }
          bankAnchor[from] = index;
          sync();
        });
        box.dataset.idx = index;
        const blocked = room(to, [item]);
        button = h('button', { type: 'button', class: 'small', disabled: Boolean(blocked) || cboBankMoving, title: blocked || `Move ${item.name} to the ${to}` },
          to === 'bank' ? 'To bank' : 'To inventory');
        button.addEventListener('click', () => moveBankItems([item], to));
      }
      return h('li', { class: 'bank-item' + (sel.has(item.id) ? ' ticked' : '') },
        box,
        h('div', { class: 'bank-text' },
          h('span', { class: 'bank-name', text: item.maxStack > 1 ? `${item.name} x${item.quantity}` : item.name, title: item.name }),
          h('span', { class: 'bank-tags' }, tags)),
        button);
    };

    // Redraws this side's list only, so its search box keeps focus.
    const relist = () => {
      shown = d[from].items.filter(i => shows(i, from)).sort((a, b) => a.name.localeCompare(b.name));
      bankAnchor[from] = null;
      scroll.replaceChildren(shown.length
        ? h('ul', { class: 'bank-list' }, shown.map(row))
        : h('p', { class: 'muted small', text: d[from].items.length ? 'Nothing matches the filters.' : 'Empty.' }));
      sync();
    };
    // A ticked row is marked (after the box's own handler, which may tick a range).
    scroll.addEventListener('click', () => {
      for (const el of scroll.querySelectorAll('input.bank-box')) el.closest('.bank-item').classList.toggle('ticked', el.checked);
    });

    search.addEventListener('input', () => { bankFilter.text[from] = search.value.trim(); relist(); });
    all.addEventListener('change', () => {
      for (const i of shown) if (!i.equipped) all.checked ? sel.add(i.id) : sel.delete(i.id);
      relist();
    });
    clear.addEventListener('click', () => { sel.clear(); relist(); });
    move.addEventListener('click', () => moveBankItems(d[from].items.filter(i => sel.has(i.id)), to));
    column.relists.push(relist);
    relist();

    return h('section', { class: 'bank-col' },
      h('h3', {}, `${title} `, h('span', {
        class: 'muted',
        text: (d[from].misc ? `${d[from].used}/${d[from].slots} bag, ${d[from].misc.used}/${d[from].misc.slots} misc` : `${d[from].used}/${d[from].slots} slots`) + note,
        title: d[from].misc ? 'The game counts misc items (most "Item" and "Quest Item" entries) apart from the bag; classes count in neither' : '',
      })),
      search,
      h('div', { class: 'bank-bulk' }, h('label', { class: 'check' }, all, count), clear, move),
      scroll);
  };
  column.relists = [];

  const cols = h('div', { class: 'bank-cols' },
    column('Bank', 'bank', 'inventory', ', AC items take none'),
    column('Inventory', 'inventory', 'bank', ''));
  function relistBoth() { for (const f of column.relists) f(); }
  kind.addEventListener('change', () => { bankFilter.kind = kind.value; relistBoth(); });

  cboBankPane.replaceChildren(
    h('div', { class: 'bank-head' }, kind, category, reload),
    h('p', { class: 'muted small', text: 'Moves apply at once, through the logged-in tab. Stop its script first; equipped items stay where they are. Tick several items (shift-click for a range) to move them together.' }),
    cols);
  for (const el of cboBankPane.querySelectorAll('.bank-scroll')) el.scrollTop = scrolled[el.dataset.side] || 0;
}

// Moves the items one by one (VibeSkua takes one a request) and stops at the
// first refusal or error. The lists redraw after each move, with progress.
async function moveBankItems(items, to) {
  const n = cboTab;
  if (n === null || cboBankMoving || !items.length) return;
  $('#cbo-error').textContent = '';
  cboBankMoving = true;
  let moved = 0, failed = '';
  try {
    for (const [k, item] of items.entries()) {
      if (items.length > 1) $('#cbo-error').textContent = '';
      const status = cboBankPane.querySelector('.bank-progress') || cboBankPane.insertBefore(h('p', { class: 'muted small bank-progress' }), cboBankPane.querySelector('.bank-cols'));
      status.textContent = items.length > 1 ? `Moving ${k + 1} of ${items.length} to the ${to}: ${item.name}...` : `Moving ${item.name} to the ${to}...`;
      let result;
      try {
        result = await api('POST', `/api/tabs/${n}/api/bank/move`, { id: item.id, to });
      } catch (e) {
        if (e.status !== 401 && cboTab === n) failed = e.message;
        break;
      }
      if (cboTab !== n) return;
      if (result.error) { failed = result.error; break; }
      if (result.state) cboBank = result.state;
      if (!result.moved) { failed = result.message; break; }
      moved++;
      bankSel[to === 'bank' ? 'inventory' : 'bank'].delete(item.id);
      renderBank();
    }
  } finally {
    cboBankMoving = false;
  }
  if (cboTab !== n) return;
  cboInv = null; // the inventory tab reads again when opened
  renderBank();
  if (failed) $('#cbo-error').textContent = items.length > 1 ? `Stopped after ${moved} of ${items.length}: ${failed}` : failed;
  if (moved) toast(`Tab ${n}: ${moved === 1 && items.length === 1 ? `${items[0].name} moved to the ${to}` : `${moved} item${moved === 1 ? '' : 's'} moved to the ${to}`}`);
}

for (const b of document.querySelectorAll('.cbo-tab')) b.addEventListener('click', () => showCboPane(b.dataset.cbo));

$('#cbo-form').addEventListener('submit', async e => {
  e.preventDefault();
  if (!cboData || cboTab === null) return;
  const values = Object.fromEntries([...cboControls].map(([key, get]) => [key, get()]));
  // As Skua's window asks before saving public rooms.
  if (values.PrivateRooms === 'False' && String(cboData.values.PrivateRooms ?? 'True').toLowerCase() !== 'false'
    && !confirm('We highly recommend staying in private rooms while botting. Use public rooms at your own risk?')) return;
  const tab = cboTab;
  const button = $('#cbo-save');
  button.disabled = true;
  $('#cbo-error').textContent = '';
  try {
    const result = await api('POST', `/api/tabs/${tab}/api/cbo`, { values });
    if (result.error) { $('#cbo-error').textContent = result.error; return; }
    toast(`Tab ${tab}: CoreBots options saved (used from the next script start)`);
    $('#dlg-cbo').close('saved');
  } catch (err) {
    if (err.status !== 401) $('#cbo-error').textContent = err.message;
  } finally {
    button.disabled = !cboData;
  }
});

$('#dlg-cbo').addEventListener('close', () => { cboTab = null; });

// ---- script options dialog ------------------------------------------------------
// The loaded script's options, as the Script Loader's Options button shows
// them: grouped (Options, then CoreBots' and other groups), each by its type.

let soptsTab = null, soptsData = null, soptsControls = [];
// A queue entry whose options the dialog edits ({tab, index, path, name});
// null: the tab's loaded script.
let soptsEntry = null;

async function openScriptOptions(n) {
  soptsTab = n;
  soptsEntry = null;
  soptsData = null;
  soptsControls = [];
  soptsRevealed = false;
  $('#sopts-reveal').hidden = true;
  $('#sopts-title').textContent = `Script options, tab ${n}`;
  $('#sopts-info').textContent = 'Compiling the script to read its options...';
  $('#sopts-info').classList.add('loading');
  $('#sopts-body').replaceChildren();
  $('#sopts-error').textContent = '';
  $('.sopts-skip').hidden = true;
  $('#sopts-skip-note').textContent = '';
  $('.sopts-all').hidden = $('#sopts-all-note').hidden = true;
  $('#sopts-all').checked = false;
  $('#sopts-save').disabled = $('#sopts-defaults').disabled = $('#sopts-queue').disabled = true;
  openDialog($('#dlg-sopts'));
  try {
    const data = await api('GET', `/api/tabs/${n}/api/script/options`);
    if (soptsTab !== n) return;
    if (data.error) { $('#sopts-info').textContent = ''; $('#sopts-error').textContent = data.error; return; }
    soptsData = data;
    renderScriptOptions(data);
  } catch (e) {
    if (e.status !== 401) { $('#sopts-info').textContent = ''; $('#sopts-error').textContent = e.message; }
  } finally {
    if (soptsTab === n) $('#sopts-info').classList.remove('loading');
  }
}

function renderScriptOptions(data) {
  const file = data.file.split(/[\\/]/).pop();
  // Options per account (VibeSkua's AccountOptions): an account reads its own
  // when it saved some, else the shared ones (the ones saved last).
  const who = data.account ? (streamer ? 'this account' : data.account) : null;
  const where = data.account === undefined ? `saved in options/${file}`
    : !data.account ? 'the shared options (no account is logged in)'
    : data.own ? `${who}'s own options` : `the shared options (${who} has none of its own yet)`;
  $('#sopts-info').textContent = `${scriptName(data.script)}: ${where}` +
    (data.editable ? '' : '. The script is running: stop it to change its options.');
  $('.sopts-all').hidden = $('#sopts-all-note').hidden = data.account === undefined || !data.editable;
  // Older VibeSkua versions: no per-account options, so no queue options either.
  $('#sopts-queue').disabled = data.account === undefined || !data.storage || !data.options.length;
  // Older VibeSkua versions do not report it: no checkbox then.
  if (data.skipWindow !== undefined) {
    $('.sopts-skip').hidden = false;
    $('#sopts-skip').checked = data.skipWindow || data.skipAll;
    $('#sopts-skip').disabled = data.skipAll;
    $('#sopts-skip-note').textContent = data.skipAll
      ? 'Skipped for every script (SKUA_SKIP_SCRIPT_OPTIONS).'
      : 'The script then runs with the options saved here, without asking. Applies right away.';
  }
  if (!data.options.length) {
    $('#sopts-body').replaceChildren(h('p', { class: 'muted', text: 'This script has no options.' }));
    return;
  }
  const groups = new Map();
  for (const o of data.options) {
    if (!groups.has(o.group)) groups.set(o.group, []);
    groups.get(o.group).push(o);
  }
  soptsControls = [];
  const sections = [...groups].map(([group, options]) => h('section', { class: 'sopt-group' },
    h('h3', { text: group }),
    options.map(o => {
      const control = optionControl(o, !data.editable);
      soptsControls.push({ option: o, control });
      return h('div', { class: 'sopt' },
        h('div', { class: 'sopt-text' },
          h('label', { for: control.id, text: o.displayName }),
          o.description && o.description !== o.displayName ? h('small', { class: 'muted', text: o.description }) : null),
        control);
    })));
  $('#sopts-body').replaceChildren(...sections);
  $('#sopts-save').disabled = $('#sopts-defaults').disabled = !data.editable;
  updateReveal();
}

// ---- a queue entry's options: the same dialog, saved into the entry --------------
// VibeSkua reads the script's options in a process of its own (GET
// /tabs/N/queue/options), so the tab may be running another script meanwhile.
// The values shown are the entry's own options when it has some, else the
// tab account's saved ones; Save makes them the entry's own, written for the
// account just before the entry starts.

async function openEntryOptions(k) {
  const n = queueTab, it = queueData?.items[k];
  if (n === null || !it) return;
  soptsTab = n;
  soptsEntry = { tab: n, index: k, path: it.path, name: it.name };
  soptsData = null;
  soptsControls = [];
  soptsRevealed = false;
  $('#sopts-reveal').hidden = true;
  $('#sopts-title').textContent = `${it.name}: options in tab ${n}'s queue`;
  $('#sopts-info').textContent = 'Compiling the script to read its options (a few seconds)...';
  $('#sopts-info').classList.add('loading');
  $('#sopts-body').replaceChildren();
  $('#sopts-error').textContent = '';
  $('.sopts-skip').hidden = true;
  $('#sopts-skip-note').textContent = '';
  $('.sopts-all').hidden = $('#sopts-all-note').hidden = true;
  $('#sopts-queue').hidden = true;
  $('#sopts-save').disabled = $('#sopts-defaults').disabled = true;
  $('#sopts-save').textContent = 'Save for this entry';
  openDialog($('#dlg-sopts'));
  try {
    const data = await api('GET', `/api/tabs/${n}/queue/options?index=${k}`);
    if (soptsEntry?.index !== k || soptsTab !== n) return;
    if (data.error) { $('#sopts-info').textContent = ''; $('#sopts-error').textContent = data.error; return; }
    // Its own values over the saved ones.
    const own = it.options?.storage === data.storage ? it.options.values : null;
    if (own) for (const o of data.options) {
      const v = own.find(x => (x.category || 'Options') === o.category && x.name === o.name);
      if (v) o.value = v.value;
    }
    soptsData = data;
    renderScriptOptions(data);
    $('.sopts-skip').hidden = true;
    $('#sopts-skip-note').textContent = '';
    $('.sopts-all').hidden = $('#sopts-all-note').hidden = true;
    const who = data.account ? (streamer ? 'the account' : data.account) : 'the shared options';
    $('#sopts-info').textContent = own
      ? `Entry ${k + 1}: its own options, written for tab ${n}'s account just before it starts.`
      : `Entry ${k + 1}: showing ${data.account ? `${who}'s ${data.own ? 'own' : 'shared'} saved options` : who}. Save makes them this entry's own, written for tab ${n}'s account just before it starts.`;
    if (!data.options.length) $('#sopts-save').disabled = true;
  } catch (e) {
    if (e.status === 401 || soptsEntry?.index !== k) return;
    $('#sopts-info').textContent = '';
    $('#sopts-error').textContent = e.status === 404 && !/not in the Scripts/i.test(e.message)
      ? 'This VibeSkua cannot read the options of a queued script yet: update its image.' : e.message;
  } finally {
    if (soptsEntry?.index === k) $('#sopts-info').classList.remove('loading');
  }
}

let soptId = 0;

function optionControl(o, readOnly) {
  const id = `sopt-${++soptId}`;
  let el;
  if (o.type === 'bool') {
    el = h('input', { id, type: 'checkbox' });
    el.checked = /^true$/i.test(o.value);
  } else if (o.type === 'enum') {
    el = h('select', { id }, o.values.map(v => h('option', { value: v, text: v })));
    el.value = o.values.find(v => v.toLowerCase() === String(o.value).toLowerCase()) ?? o.values[0];
  } else if (maskOption(o)) {
    // Masked: a text field (numbers too, which VibeSkua checks on Save),
    // dots until Reveal values.
    el = h('input', { id, type: 'text', autocomplete: 'off', spellcheck: 'false', inputmode: o.type === 'text' ? null : 'decimal' });
    el.value = o.value;
    el.dataset.masked = '1';
    setMasked(el, true);
  } else {
    el = h('input', { id, type: o.type === 'text' ? 'text' : 'number', step: o.type === 'int' ? '1' : 'any' });
    el.value = o.value;
  }
  el.disabled = readOnly;
  return el;
}

// Options holding a player's or account's name are masked like passwords
// (UltrasLW's "Player 1" ... "Player 4", say): by their label, or because
// the value is one of this instance's account or character names. In
// streamer mode every text and number option is (the room number too).
const NAME_OPTION = /player|account|user|character/i;

function maskOption(o) {
  if (!['text', 'int', 'number'].includes(o.type)) return false;
  if (streamer) return true;
  if (o.type !== 'text') return false;
  const value = String(o.value || '').toLowerCase();
  return NAME_OPTION.test(`${o.name} ${o.displayName}`)
    || (value.length > 0 && knownNames().some(n => n.toLowerCase() === value));
}

let soptsRevealed = false;

function updateReveal() {
  const masked = soptsControls.filter(c => c.control.dataset.masked);
  $('#sopts-reveal').hidden = masked.length === 0;
  $('#sopts-reveal').textContent = soptsRevealed ? 'Hide values' : 'Reveal values';
  for (const { control } of masked) setMasked(control, !soptsRevealed);
}

$('#sopts-reveal').addEventListener('click', () => {
  soptsRevealed = !soptsRevealed;
  updateReveal();
});

const controlValue = ({ option, control }) =>
  option.type === 'bool' ? (control.checked ? 'True' : 'False') : control.value;

$('#sopts-defaults').addEventListener('click', () => {
  for (const { option, control } of soptsControls) {
    if (option.type === 'bool') control.checked = /^true$/i.test(option.default);
    else control.value = option.default;
  }
});

const soptsValues = () => soptsControls.map(c => ({ category: c.option.category, name: c.option.name, value: controlValue(c) }));

// The loaded script into this tab's queue, with the options shown (also a
// running script's, read-only): VibeSkua writes them for the account just
// before the entry starts, so one queue can run a script twice, set differently.
$('#sopts-queue').addEventListener('click', async () => {
  const n = soptsTab, data = soptsData;
  if (n === null || !data) return;
  const button = $('#sopts-queue');
  button.disabled = true;
  $('#sopts-error').textContent = '';
  try {
    const qv = await api('POST', `/api/tabs/${n}/queue/add?path=${encodeURIComponent(data.script)}`,
      { options: { storage: data.storage, values: soptsValues() } });
    toast(`Added ${scriptName(data.script)} to tab ${n}'s queue, with these options`);
    if (queueTab === n) renderQueue(qv);
  } catch (err) {
    if (err.status !== 401) $('#sopts-error').textContent = err.message;
  } finally {
    button.disabled = false;
  }
});

$('#sopts-form').addEventListener('submit', async e => {
  e.preventDefault();
  if (!soptsData?.editable || soptsTab === null) return;
  if (soptsEntry) {
    const { index, path, name } = soptsEntry, options = { storage: soptsData.storage, values: soptsValues() };
    if (queueData?.items[index]?.path !== path) { $('#sopts-error').textContent = 'The queue changed meanwhile: open the options again.'; return; }
    await editQueue(list => { list[index].options = options; });
    toast(`${name}: options saved for this queue entry`);
    $('#dlg-sopts').close('saved');
    return;
  }
  const values = soptsValues();
  const all = !$('.sopts-all').hidden && $('#sopts-all').checked;
  const button = $('#sopts-save');
  button.disabled = true;
  $('#sopts-error').textContent = '';
  try {
    const result = await api('POST', `/api/tabs/${soptsTab}/api/script/options`, all ? { values, allAccounts: true } : { values });
    if (result.error) { $('#sopts-error').textContent = result.error; return; }
    toast(all ? `Tab ${soptsTab}: script options saved for all accounts` : `Tab ${soptsTab}: script options saved`);
    $('#dlg-sopts').close('saved');
  } catch (err) {
    if (err.status !== 401) $('#sopts-error').textContent = err.message;
  } finally {
    button.disabled = !soptsData?.editable;
  }
});

$('#sopts-skip').addEventListener('change', async e => {
  const box = e.target, tab = soptsTab, skip = box.checked;
  if (tab === null) return;
  box.disabled = true;
  try {
    const result = await api('POST', `/api/tabs/${tab}/api/script/options`, { skipWindow: skip });
    if (result.error) throw new Error(result.error);
    toast(skip ? `Tab ${tab}: the options window will not open at start` : `Tab ${tab}: the options window opens at start again`);
  } catch (err) {
    box.checked = !skip;
    if (err.status !== 401) $('#sopts-error').textContent = err.message;
  } finally {
    box.disabled = false;
  }
});

$('#dlg-sopts').addEventListener('close', () => {
  soptsTab = null;
  soptsEntry = null;
  $('#sopts-queue').hidden = false;
  $('#sopts-save').textContent = 'Save';
});

// ---- Preview ---------------------------------------------------------------------
//
// A tab's character drawn on this page with AQW's own viewer (characterB.swf,
// the one account.aq.com's character page runs) in Ruffle. This manager
// serves both: Ruffle from public/ruffle (put there by the Dockerfile) and the
// game's art through /game/gamefiles/ (server.js). The look comes from GET
// /look (VibeSkua with the Preview); items from GET /inventory and, when asked,
// GET /bank. Trying an item on changes the drawing only; Equip asks the game.

const PREVIEW_SLOTS = [['ar', 'Class'], ['co', 'Armor'], ['he', 'Helm'], ['ba', 'Cape'], ['Weapon', 'Weapon'], ['pe', 'Pet'], ['mi', 'Ground']];
const LOOK_SLOTS = { class: 'ar', armor: 'co', helm: 'he', cape: 'ba', weapon: 'Weapon', pet: 'pe', misc: 'mi' };
// The slots AQW's cosmetics cover (/look's equipped and cosmetics), with the
// viewer's names for them (strCust<Name>File and so on).
const COSMETIC_SLOTS = { armor: 'co', helm: 'he', cape: 'ba', weapon: 'Weapon' };
const COSMETIC_VIEWER = { co: 'Armor', he: 'Helm', ba: 'Cape', Weapon: 'Weapon' };
const PREVIEW_SWF = '/game/gamefiles/etc/chardetail/characterB.swf?v=2';
// The viewer builds its art URLs from its own (http://<host>/game/gamefiles/,
// without the port): sent back to this server.
const PREVIEW_REWRITE = [[new RegExp('^https?://[^/]+/game/gamefiles/'), `${location.origin}/game/gamefiles/`]];

let rufflePromise = null;
function loadRuffle() {
  if (window.RufflePlayer?.newest) return Promise.resolve();
  return rufflePromise ||= new Promise((resolve, reject) => {
    // polyfills off: Ruffle leaves the rest of the page alone.
    window.RufflePlayer = window.RufflePlayer || {};
    window.RufflePlayer.config = { publicPath: '/ruffle/', polyfills: false, logLevel: 'error' };
    const s = h('script', { src: '/ruffle/ruffle.js' });
    s.addEventListener('load', () => window.RufflePlayer?.newest ? resolve() : reject(new Error('Ruffle did not start')));
    s.addEventListener('error', () => { rufflePromise = null; s.remove(); reject(new Error('Ruffle is not in this manager image (public/ruffle): update the manager')); });
    document.head.append(s);
  });
}

const previewWindows = new Map();   // tab -> the open preview window

function openPreview(n) {
  const existing = previewWindows.get(n);
  if (existing?.dlg.open) { raiseDialog(existing.dlg); return; }
  if (existing) previewWindows.delete(n);

  const win = { n, look: null, base: {}, cur: {}, cosm: {}, items: [], bankLoaded: false, player: null, closed: false, drawTimer: null };
  win.status = h('p', { class: 'muted small', role: 'status', text: 'Reading the look...' });
  win.stage = h('div', { class: 'preview-stage' });
  win.slots = h('ul', { class: 'preview-slots' });
  win.helm = h('input', { type: 'checkbox' });
  win.cape = h('input', { type: 'checkbox' });
  win.pet = h('input', { type: 'checkbox' });
  win.cosmetics = h('input', { type: 'checkbox', checked: true });
  win.cosmeticsLabel = h('label', { class: 'check', title: "Give the viewer the cosmetics worn over the real gear: it starts with them, and its Cosmetics button switches to the real gear and back. Off: the real gear only.", hidden: true }, win.cosmetics, ' Cosmetics');
  for (const c of [win.helm, win.cape, win.pet, win.cosmetics]) c.addEventListener('change', () => drawPreviewSoon(win));
  // Slots to show (none picked: all), as in the bank's category filter.
  win.slotPick = [];
  const slotKey = Object.fromEntries(PREVIEW_SLOTS.map(([k, label]) => [label, k]));
  win.filter = multiSelect({ options: PREVIEW_SLOTS.map(([, label]) => label), values: [], placeholder: 'All slots', label: 'Slots',
    onChange: v => { win.slotPick = v.map(label => slotKey[label]); renderPreviewItems(win); } });
  win.search = h('input', { type: 'search', placeholder: 'Search items', 'aria-label': 'Search items' });
  win.list = h('ul', { class: 'preview-items' });
  win.search.addEventListener('input', () => renderPreviewItems(win));
  // The item list as rows (each time the preview opens) or as a grid of pictures.
  win.view = 'list';
  const viewBtn = (mode, label, title) => {
    const b = h('button', { type: 'button', class: 'small seg', 'aria-pressed': String(win.view === mode), title }, label);
    b.addEventListener('click', () => {
      win.view = mode;
      for (const x of b.parentElement.children) x.setAttribute('aria-pressed', String(x === b));
      renderPreviewItems(win);
    });
    return b;
  };
  win.viewSwitch = h('span', { class: 'seg-group', role: 'group', 'aria-label': 'Item view' },
    viewBtn('list', 'List', 'Items as rows'),
    viewBtn('thumbs', 'Pictures', 'Items as pictures: each is drawn once in this browser with the game\'s viewer, then kept by the manager'));
  win.bankBtn = h('button', { type: 'button', class: 'small', title: "Add the bank's items to the list (reading the bank opens the game's bank window once if it was not read yet)", onclick: () => loadPreviewBank(win) }, 'Add bank items');
  win.equipBtn = h('button', { type: 'button', class: 'small primary', title: 'Equip the inventory items tried on (the game refuses while a script runs or in combat)', onclick: () => equipPreview(win) }, 'Equip tried items');
  win.wearBtn = h('button', { type: 'button', class: 'small', title: 'Wear the armor, helm, cape and weapon tried on as cosmetics: their look over what stays equipped (inventory items; not while a script runs or in combat)', onclick: () => wearPreview(win) }, 'Wear tried as cosmetics');
  const reset = h('button', { type: 'button', class: 'small', title: 'Back to what the character wears now', onclick: () => { win.cur = { ...win.base }; renderPreviewSlots(win); drawPreviewSoon(win); } }, 'Reset');
  const reload = h('button', { type: 'button', class: 'small', title: 'Read the look and inventory again', onclick: () => loadPreview(win) }, 'Reload');
  const close = h('button', { type: 'button', class: 'ghost' }, 'Close');
  win.dlg = h('dialog', { class: 'preview-dialog' },
    h('div', { class: 'dlg wide' },
      h('div', { class: 'log-head' },
        h('h2', { text: `Tab ${n} preview` }),
        h('label', { class: 'check', title: 'Show the helm' }, win.helm, ' Helm'),
        h('label', { class: 'check', title: 'Show the cape' }, win.cape, ' Cape'),
        h('label', { class: 'check', title: 'Show the pet' }, win.pet, ' Pet'),
        win.cosmeticsLabel,
        h('div', { class: 'spacer' }),
        reset, reload, close),
      win.status,
      h('div', { class: 'preview-body' },
        // Left: the drawing, and under it what each slot holds.
        h('div', { class: 'preview-main' },
          win.stage,
          win.slots,
          h('div', { class: 'preview-actions' }, win.equipBtn, win.wearBtn)),
        // Right: the items to try on.
        h('div', { class: 'preview-side' },
          h('div', { class: 'preview-tools' }, win.filter, win.search, win.viewSwitch, win.bankBtn),
          win.list))));
  close.addEventListener('click', () => win.dlg.close());
  win.dlg.addEventListener('close', () => {
    win.closed = true;
    clearTimeout(win.drawTimer);
    win.thumbObserver?.disconnect();
    thumbDrawer.forget(win);
    try { win.player?.remove(); } catch { /* gone */ }
    if (previewWindows.get(n) === win) previewWindows.delete(n);
    win.dlg.remove();
  });
  previewWindows.set(n, win);
  document.body.append(win.dlg);
  makeDraggable(win.dlg);
  openDialog(win.dlg);
  loadPreview(win);
}

// Each slot's art: what the drawing uses, and where it came from.
const previewArt = (art, name, id, source) => art ? { file: art.file, link: art.link, type: art.type, name: name || '', id: id || 0, source } : null;

async function loadPreview(win) {
  win.status.hidden = false;
  win.status.textContent = 'Reading the look...';
  try {
    const [look, inv] = await Promise.all([
      api('GET', `/api/tabs/${win.n}/api/look`),
      api('GET', `/api/tabs/${win.n}/api/inventory`),
    ]);
    if (win.closed) return;
    if (look?.error) throw new Error(look.error);
    win.look = look;
    win.base = {};
    for (const [slot, key] of Object.entries(LOOK_SLOTS)) {
      const s = look.slots?.[slot];
      win.base[key] = s ? previewArt(s, s.name || `(${slot})`, s.id, 'worn') : null;
    }
    // AQW's cosmetics: an item worn for its look over the one really equipped
    // (VibeSkua's /look says which; slots has the drawn art, the cosmetic's).
    // The base is the real gear; the cosmetics go to the viewer apart.
    win.cosm = {};
    if (look.equipped) {
      for (const [slot, key] of Object.entries(COSMETIC_SLOTS)) {
        const e = look.equipped[slot], c = look.cosmetics?.[slot];
        win.base[key] = e ? previewArt(e, e.name, e.id, 'worn') : null;
        win.cosm[key] = c ? previewArt(c, c.name, c.id, 'cosmetic') : null;
      }
    }
    win.cosmeticsLabel.hidden = !Object.values(win.cosm).some(Boolean);
    win.cur = { ...win.base };
    const ia1 = Number(look.ia1) || 0;
    win.cape.checked = !(ia1 & 1);
    win.helm.checked = !(ia1 & 2);
    win.pet.checked = !(ia1 & 4);
    const old = win.items.filter(i => i.source === 'bank');
    win.items = [...(inv?.items || []).filter(i => i.art).map(i => ({ ...i, source: 'inventory' })), ...old];
    renderPreviewSlots(win);
    renderPreviewItems(win);
    win.status.textContent = 'Loading the viewer...';
    await drawPreview(win);
  } catch (e) {
    if (win.closed) return;
    win.status.hidden = false;
    win.status.textContent = e.status === 404 ? 'Needs a newer VibeSkua image (with GET /look).' : `Could not read: ${e.message}`;
  }
}

async function loadPreviewBank(win) {
  try {
    const d = await api('GET', `/api/tabs/${win.n}/api/bank`);
    if (d?.error) throw new Error(d.error);
    if (win.closed) return;
    win.items = [...win.items.filter(i => i.source !== 'bank'), ...(d.bank?.items || []).filter(i => i.art).map(i => ({ ...i, source: 'bank' }))];
    win.bankLoaded = true;
    win.bankBtn.textContent = 'Read bank again';
    renderPreviewItems(win);
  } catch (e) {
    if (e.status !== 401) toast(`Bank: ${e.message}`, true);
  }
}

function previewChanged(win, key) {
  const a = win.cur[key], b = win.base[key];
  return (a?.file || '') !== (b?.file || '') || (a?.id || 0) !== (b?.id || 0);
}

function renderPreviewSlots(win) {
  win.slots.replaceChildren(...PREVIEW_SLOTS.map(([key, label]) => {
    const cur = win.cur[key];
    const changed = previewChanged(win, key);
    // An armor taken off by a class tried on (the game draws the armor over it).
    const byClass = key === 'co' && !cur && changed;
    return h('li', { class: changed ? 'changed' : '' },
      h('span', { class: 'muted', text: label }),
      h('span', { class: 'preview-name', text: byClass ? 'None (shows the class)' : cur?.name || 'None', title: cur?.name || '' }),
      changed ? h('span', { class: 'preview-tag', text: byClass ? 'hidden' : cur?.source === 'bank' ? 'from bank' : 'trying' }) : null,
      changed ? h('button', { type: 'button', class: 'small ghost', title: 'Back to what is worn', onclick: () => { win.cur[key] = win.base[key]; renderPreviewSlots(win); drawPreviewSoon(win); } }, 'Undo') : null,
      win.cosm[key] ? h('span', { class: 'preview-cosm', text: `Cosmetic: ${win.cosm[key].name}${changed ? ' (not shown while trying)' : ''}`, title: 'Worn for its look over the real item' }) : null);
  }));
  const tried = PREVIEW_SLOTS.filter(([key]) => previewChanged(win, key) && win.cur[key]?.source === 'inventory');
  win.equipBtn.disabled = tried.length === 0;
  win.wearBtn.disabled = previewWearable(win).length === 0;
}

function renderPreviewItems(win) {
  const slots = win.slotPick;
  const words = win.search.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const order = Object.fromEntries(PREVIEW_SLOTS.map(([k], i) => [k, i]));
  const shown = win.items
    .filter(i => (!slots.length || slots.includes(i.art.group)) && words.every(w => i.name.toLowerCase().includes(w)))
    .sort((a, b) => order[a.art.group] - order[b.art.group] || a.name.localeCompare(b.name));
  const label = Object.fromEntries(PREVIEW_SLOTS);
  const max = 300;
  const thumbs = win.view === 'thumbs';
  win.list.classList.toggle('thumbs', thumbs);
  win.thumbObserver?.disconnect();
  win.thumbObserver = thumbs ? thumbObserver(win) : null;
  win.list.replaceChildren(...[
    ...shown.slice(0, max).map(i => {
      const worn = win.base[i.art.group]?.id === i.id;
      const trying = win.cur[i.art.group]?.id === i.id && !worn;
      if (thumbs) {
        const tile = h('li', {},
          h('button', { type: 'button', class: `preview-tile${trying ? ' on' : ''}${worn ? ' worn' : ''}`, title: `Try ${i.name} on (${label[i.art.group]}${i.source === 'bank' ? ', bank' : ''}${i.member ? ', member' : ''})`, onclick: () => tryOnPreview(win, i) },
            h('span', { class: 'thumb' },
              h('img', { class: 'thumb-icon', alt: '', src: SLOT_ICONS[i.art.group] || SLOT_ICONS.co })),
            h('span', { class: 'tile-name', text: i.name }),
            h('span', { class: 'tile-tags' },
              worn ? h('span', { class: 'preview-tag', text: 'worn' }) : null,
              win.cosm[i.art.group]?.id === i.id ? h('span', { class: 'preview-tag', text: 'cosmetic' }) : null,
              i.source === 'bank' ? h('span', { class: 'preview-tag', text: 'bank' }) : null)));
        tile.thumbItem = i;
        win.thumbObserver.observe(tile);
        return tile;
      }
      return h('li', {},
        h('button', { type: 'button', class: `preview-item${trying ? ' on' : ''}`, title: `Try ${i.name} on`, onclick: () => tryOnPreview(win, i) },
          h('span', { class: 'muted preview-slot', text: label[i.art.group] }),
          h('span', { class: 'preview-name', text: i.name }),
          worn ? h('span', { class: 'preview-tag', text: 'worn' }) : null,
          win.cosm[i.art.group]?.id === i.id ? h('span', { class: 'preview-tag', text: 'cosmetic' }) : null,
          i.source === 'bank' ? h('span', { class: 'preview-tag', text: 'bank' }) : null,
          i.member ? h('span', { class: 'preview-tag', text: 'member' }) : null));
    }),
    shown.length > max ? h('li', { class: 'muted small', text: `${shown.length - max} more: narrow the search` }) : null,
    shown.length === 0 ? h('li', { class: 'muted small', text: win.items.length ? 'No item matches' : 'No wearable items read yet' }) : null,
  ].filter(Boolean));
}

function tryOnPreview(win, item) {
  const key = item.art.group;
  win.cur[key] = previewArt(item.art, item.name, item.id, item.source);
  // The game draws the armor over the class: trying a class on shows it.
  if (key === 'ar') win.cur.co = null;
  renderPreviewSlots(win);
  renderPreviewItems(win);
  drawPreviewSoon(win);
}

function drawPreviewSoon(win) {
  clearTimeout(win.drawTimer);
  win.drawTimer = setTimeout(() => drawPreview(win).catch(e => { win.status.hidden = false; win.status.textContent = e.message; }), 250);
}

function previewFlashvars(win) {
  const L = win.look, c = win.cur, col = L.colors || {};
  const body = c.co || c.ar;
  let ia1 = Number(L.ia1) || 0;
  const bit = (on, b) => { ia1 = on ? ia1 & ~b : ia1 | b; };
  bit(win.cape.checked, 1); bit(win.helm.checked, 2); bit(win.pet.checked, 4);
  const fv = {
    strName: anonText(L.name || `Tab ${win.n}`), intLevel: L.level, strGender: L.gender || 'M',
    strHairFile: L.hair?.file || '', strHairName: L.hair?.name || '',
    intColorSkin: col.skin, intColorHair: col.hair, intColorEye: col.eye, intColorBase: col.base, intColorTrim: col.trim, intColorAccessory: col.accessory,
    strClassName: c.ar?.name || '', strClassFile: body?.file || '', strClassLink: body?.link || '', strArmorName: body?.name || '',
    strWeaponFile: c.Weapon?.file || 'none', strWeaponLink: c.Weapon?.link || 'none', strWeaponType: c.Weapon?.type || '', strWeaponName: c.Weapon?.name || '',
    strCapeFile: c.ba?.file || 'none', strCapeLink: c.ba?.link || 'none', strCapeName: c.ba?.name || '',
    strHelmFile: c.he?.file || 'none', strHelmLink: c.he?.link || 'none', strHelmName: c.he?.name || '',
    strPetFile: c.pe?.file || 'none', strPetLink: c.pe?.link || 'none', strPetName: c.pe?.name || '',
    strFaction: '', ia1, bgindex: 0,
  };
  // The viewer loads a ground item whenever its file is given.
  if (c.mi) Object.assign(fv, { strMiscFile: c.mi.file, strMiscLink: c.mi.link, strMiscName: c.mi.name });
  // The cosmetics, as account.aq.com's character page passes them: the viewer
  // starts with them and its Cosmetics button switches to the real gear. Not
  // for a slot with an item tried on, so the tried item shows.
  if (win.cosmetics.checked) {
    for (const [key, name] of Object.entries(COSMETIC_VIEWER)) {
      const x = win.cosm[key];
      if (!x || previewChanged(win, key)) continue;
      Object.assign(fv, { [`strCust${name}Name`]: x.name, [`strCust${name}File`]: x.file, [`strCust${name}Link`]: x.link || '' });
      if (key === 'Weapon') fv.strCustWeaponType = x.type || '';
    }
  }
  return new URLSearchParams(Object.entries(fv).map(([k, v]) => [k, String(v ?? '')])).toString();
}

async function drawPreview(win) {
  if (!win.look || win.closed) return;
  await loadRuffle();
  if (win.closed) return;
  if (!win.player) {
    win.player = window.RufflePlayer.newest().createPlayer();
    win.player.classList.add('preview-player');
    win.stage.append(win.player);
  }
  // A new load per change: the viewer reads its parameters once. Its art
  // comes from the browser's cache after the first time.
  await win.player.ruffle().load({
    url: PREVIEW_SWF,
    parameters: previewFlashvars(win),
    // The viewer registers ExternalInterface callbacks at its start and
    // stops there without them.
    allowScriptAccess: true,
    autoplay: 'on', unmuteOverlay: 'hidden', splashScreen: false, contextMenu: 'off',
    backgroundColor: '#000000', letterbox: 'on', urlRewriteRules: PREVIEW_REWRITE,
  });
  if (!win.closed) win.status.hidden = true;
}

async function equipPreview(win) {
  const tried = PREVIEW_SLOTS.map(([key]) => key).filter(key => previewChanged(win, key) && win.cur[key]?.source === 'inventory');
  if (!tried.length) return;
  const bank = PREVIEW_SLOTS.map(([key]) => key).filter(key => previewChanged(win, key) && win.cur[key]?.source === 'bank');
  let done = 0;
  for (const key of tried) {
    const item = win.cur[key];
    let r;
    try { r = await api('POST', `/api/tabs/${win.n}/api/inventory/equip`, { id: item.id, equip: true }); }
    catch (e) { if (e.status !== 401) toast(`${item.name}: ${e.message}`, true); break; }
    if (r?.error) { toast(`${item.name}: ${r.error}`, true); break; }
    toast(r.message, !r.done);
    if (!r.done) break;
    done++;
  }
  if (bank.length) toast(`${bank.map(k => win.cur[k].name).join(', ')}: in the bank; move ${bank.length > 1 ? 'them' : 'it'} to the inventory to equip`, true);
  if (done && !win.closed) loadPreview(win);
}

// The tried inventory items AQW lets be worn as cosmetics (armor, helm, cape, weapon).
const previewWearable = win => Object.values(COSMETIC_SLOTS)
  .filter(key => previewChanged(win, key) && win.cur[key]?.source === 'inventory' && win.cur[key].id);

// Wears the tried items as cosmetics (POST /inventory/wear), one by one: the
// game takes one every 1.5 s, which VibeSkua waits out.
async function wearPreview(win) {
  const keys = previewWearable(win);
  if (!keys.length) return;
  win.wearBtn.disabled = true;
  let done = 0;
  for (const key of keys) {
    const item = win.cur[key];
    let r;
    try { r = await api('POST', `/api/tabs/${win.n}/api/inventory/wear`, { id: item.id, wear: true }); }
    catch (e) {
      if (e.status !== 401) toast(e.status === 404 ? 'Needs a newer VibeSkua image (with POST /inventory/wear)' : `${item.name}: ${e.message}`, true);
      break;
    }
    if (r?.error) { toast(`${item.name}: ${r.error}`, true); break; }
    toast(r.message, !r.done);
    if (!r.done) break;
    done++;
  }
  // The Inventory tab's copy is stale now: read again when shown.
  if (done && cboTab === win.n) cboInv = null;
  if (!win.closed) { if (done) loadPreview(win); else renderPreviewSlots(win); }
}

// ---- Item thumbnails (the Preview's Pictures view) ---------------------------------
//
// The game has no picture per item, so each one is drawn here, once: a hidden
// copy of the viewer draws the tab's character twice, without the item and
// with it, and the pixels that differ are the item. Armor and classes are
// compared with an empty scene instead (the whole character is the item).
// The PNG goes to the manager (PUT /api/manager/thumbs/<name>, GET
// /thumbs/<name>.png), so it is drawn once for every browser. Until then the
// tile shows its slot's icon. Only tiles in view are drawn, newest first.

const svgIcon = body => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#7d8a99" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round">${body}</svg>`)}`;
const SLOT_ICONS = {
  ar: svgIcon('<path d="M12 3l2.6 6 6.4.3-5 4.1 1.8 6.6-5.8-3.6-5.8 3.6 1.8-6.6-5-4.1 6.4-.3z"/>'),
  co: svgIcon('<path d="M8 3L4 6l1.5 4 1.5-.5V21h10V9.5l1.5.5L20 6l-4-3q-4 3-8 0z"/>'),
  he: svgIcon('<path d="M4 16q0-11 8-11t8 11v3h-5v-5H9v5H4z"/>'),
  ba: svgIcon('<path d="M8 3h8l4 18q-8-3-16 0z"/><path d="M8 3q4 3 8 0"/>'),
  Weapon: svgIcon('<path d="M20 4l-9.5 9.5M20 4h-3l-9 9M20 4v3l-9 9"/><path d="M6.5 12.5l5 5M8.5 15.5L4 20"/>'),
  pe: svgIcon('<circle cx="7" cy="9" r="1.8"/><circle cx="11" cy="6" r="1.8"/><circle cx="15" cy="6.5" r="1.8"/><circle cx="18" cy="10" r="1.8"/><path d="M12 11c-4 0-6 6-4 8s6 2 8 0-0-8-4-8z"/>'),
  mi: svgIcon('<ellipse cx="12" cy="16" rx="9" ry="3.5"/><path d="M7 15.5q5-4 10 0"/>'),
};

// A picture's name: 40 hex digits from the art (not crypto: subtle crypto
// needs https). Armor, class and helm art differs by gender. The version
// changes when pictures are drawn differently (v2: no colour and sword
// mix-ups), so older ones are drawn again.
function thumbName(art, gender) {
  const text = `v2|${art.group}|${art.file}|${art.link || ''}|${['co', 'ar', 'he'].includes(art.group) ? gender : ''}`;
  let out = '';
  for (const seed of [0x811c9dc5, 0x01000193, 0x9e3779b9, 0x85ebca6b, 0xc2b2ae35]) {
    let x = seed >>> 0;
    for (let i = 0; i < text.length; i++) x = Math.imul(x ^ text.charCodeAt(i), 0x01000193) >>> 0;
    x = Math.imul(x ^ (x >>> 15), 0x2c1b3c6d) >>> 0;
    out += (x ^ (x >>> 13)).toString(16).padStart(8, '0');
  }
  return out;
}

// Watches a window's tiles: a tile in view gets its picture, from the manager
// or drawn.
function thumbObserver(win) {
  return new IntersectionObserver(entries => {
    for (const e of entries) {
      const tile = e.target;
      tile.thumbVisible = e.isIntersecting;
      if (e.isIntersecting && !tile.thumbAsked && win.look) { tile.thumbAsked = true; thumbDrawer.show(win, tile); }
    }
  }, { root: win.list, rootMargin: '120px' });
}

const thumbDrawer = (() => {
  const OUT = 112;             // the stored picture
  const WORKERS = 4;           // hidden viewers drawing at once (each mostly waits on its viewer)
  const known = new Map();     // name -> url to show
  const failed = new Set();    // names the viewer drew nothing for (this page load)
  const waiting = new Map();   // name -> tiles waiting for it
  const scenes = new Map();    // body key -> promise of the reference scenes (scenesFor)
  const players = [];          // idle hidden viewers
  let queue = [];              // jobs, newest last
  let running = 0;

  const sleep = ms => new Promise(r => setTimeout(r, ms));
  // After the browser has drawn `n` more frames (none while the tab is hidden:
  // the drawing then waits).
  const frames = n => new Promise(r => { const f = () => (--n > 0 ? requestAnimationFrame(f) : r()); requestAnimationFrame(f); });
  const put = (tile, url) => {
    const box = tile.querySelector('.thumb');
    if (!box || box.querySelector('.thumb-pic')) return;
    box.append(h('img', { class: 'thumb-pic', alt: '', src: url }));
  };

  function show(win, tile) {
    const item = tile.thumbItem;
    const gender = win.look.gender || 'M';
    const name = thumbName(item.art, gender);
    if (known.has(name)) { put(tile, known.get(name)); return; }
    if (failed.has(name)) return;
    if (waiting.has(name)) { waiting.get(name).push(tile); return; }
    waiting.set(name, [tile]);
    // Drawn before (by any browser)? Else draw it here.
    const probe = new Image();
    probe.onload = () => done(name, `/thumbs/${name}.png`);
    probe.onerror = () => { queue.push({ win, item, name }); pump(); };
    probe.src = `/thumbs/${name}.png`;
  }

  function done(name, url) {
    if (url) known.set(name, url); else failed.add(name);
    for (const t of waiting.get(name) || []) if (url && t.isConnected) put(t, url);
    waiting.delete(name);
  }

  // A job still worth drawing: one of its tiles is in view.
  const wanted = job => !job.win.closed && (waiting.get(job.name) || []).some(t => t.isConnected && t.thumbVisible);

  // The job whose tile is highest in its list's view (then any near the view),
  // or null; jobs out of view go back to their tiles, asked again when
  // scrolled to.
  function next() {
    let best = -1, bestTop = Infinity;
    for (let i = 0; i < queue.length; i++) {
      if (!wanted(queue[i])) continue;
      const box = queue[i].win.list.getBoundingClientRect();
      for (const t of waiting.get(queue[i].name)) {
        const r = t.getBoundingClientRect();
        const top = r.bottom > box.top && r.top < box.bottom ? r.top : r.top + 1e6;
        if (top < bestTop) { bestTop = top; best = i; }
      }
    }
    if (best >= 0) return queue.splice(best, 1)[0];
    for (const job of queue) {
      for (const t of waiting.get(job.name) || []) t.thumbAsked = false;
      waiting.delete(job.name);
    }
    queue = [];
    return null;
  }

  function pump() {
    while (running < WORKERS && queue.length) {
      running++;
      work().finally(() => {
        running--;
        // All done: the viewers go (each is a Ruffle with its own memory).
        if (!running && !queue.length) { for (const p of players.splice(0)) p.remove(); scenes.clear(); }
      });
    }
  }

  async function work() {
    const player = players.pop() || await newPlayer();
    try {
      for (let job = next(); job; job = next()) {
        const t0 = performance.now();
        let url = null;
        try { url = await draw(player, job); } catch (e) { console.warn(`[thumbs] ${job.item.name}: ${e.message}`); }
        console.debug(`[thumbs] ${job.item.name}: ${Math.round(performance.now() - t0)} ms${url ? '' : ', nothing drawn'}`);
        done(job.name, url);
      }
    } finally { players.push(player); }
  }

  // Ruffle makes its WebGL context itself; for the hidden viewers it is asked
  // to keep the last frame, which then reads back between frames (the shown
  // Preview is left as it is).
  let patched = false;
  function keepFrames() {
    if (patched) return;
    patched = true;
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, attrs) {
      if (/^(webgl2?|experimental-webgl)$/.test(type) && this.getRootNode()?.host?.classList?.contains('thumb-player')) {
        attrs = { ...(attrs || {}), preserveDrawingBuffer: true };
      }
      return getContext.call(this, type, attrs);
    };
  }

  async function newPlayer() {
    keepFrames();
    await loadRuffle();
    const p = window.RufflePlayer.newest().createPlayer();
    p.className = 'thumb-player';
    p.setAttribute('aria-hidden', 'true');
    document.body.append(p);
    return p;
  }

  // The look the pictures are drawn on: the tab's body, hair and colours, no
  // names (the viewer writes them on its scene, which would differ).
  function flashvars(win, cur, ownSword = false, hair = true) {
    const look = { ...win.look, name: ' ', level: 1, ia1: 0 };
    const all = { checked: true };
    const fake = { n: win.n, look, cur, cosm: {}, cape: all, helm: all, pet: all, cosmetics: { checked: false } };
    const fv = new URLSearchParams(previewFlashvars(fake));
    for (const k of [...fv.keys()]) if (/^str\w*Name$/.test(k) && k !== 'strHairName') fv.set(k, '');
    // No weapon: the viewer would hold its own sword. Given a file without the
    // named art, it puts that file's empty main timeline in the hand instead;
    // the hair file is one it loads anyway. Until that file is in, the sword
    // shows (see swordGone).
    if (!cur.Weapon && !ownSword && win.look.hair?.file) {
      fv.set('strWeaponFile', win.look.hair.file);
      fv.set('strWeaponLink', 'NoWeaponHere');
      fv.set('strWeaponType', '');
    }
    // The hair's colour is not reliable (see scenesFor), and it comes in on
    // its own: pictures of single items are cut from a character without it
    // (the head's own stand-in hair stays). The name points at no art in the file.
    if (!hair) fv.set('strHairName', 'NoHairHere');
    return fv.toString();
  }

  // The viewer's picture now, at `scale` (the checks while it loads use half
  // size: a quarter of the pixels to copy and compare). Its WebGL canvas keeps
  // its last frame (preserveDrawingBuffer, see below), so it reads back at
  // any time; a frame mostly black is from before the viewer drew.
  function grab(player, scale = 0.5) {
    const c = player.shadowRoot?.querySelector('canvas');
    if (!c || !c.width) return null;
    const t = document.createElement('canvas');
    t.width = Math.round(c.width * scale); t.height = Math.round(c.height * scale);
    const x = t.getContext('2d', { willReadFrequently: true });
    x.drawImage(c, 0, 0, t.width, t.height);
    const shot = x.getImageData(0, 0, t.width, t.height);
    return drawn(shot) ? shot : null;
  }

  const differ = (a, b, i) => Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 48;
  // Differing pixels, every 4th one.
  function countDiff(a, b) {
    if (a.width !== b.width || a.height !== b.height) return Infinity;
    let n = 0;
    for (let i = 0; i < a.data.length; i += 16) if (differ(a.data, b.data, i)) n++;
    return n;
  }
  // The viewer's own sword is not in `shot` any more (the weapon given, or the
  // empty hand, is in): few of the sword's pixels still look like the sword.
  function swordGone(shot, s) {
    if (s.swordAt.length < 10) return true;
    let same = 0;
    for (const i of s.swordAt) if (!differ(shot.data, s.sword.shot.data, i)) same++;
    return same / s.swordAt.length < 0.5;
  }
  // The viewer's scene is bright; a frame mostly black is one from before it drew.
  function drawn(shot) {
    let dark = 0, n = 0;
    for (let i = 0; i < shot.data.length; i += 64, n++) if (shot.data[i] + shot.data[i + 1] + shot.data[i + 2] < 40) dark++;
    return dark < n / 2;
  }

  // Loads a look and waits until `ready(shot)` holds and the drawing has
  // stopped changing. The viewer loads its files one after another and stands
  // still in between, so "still" alone is not the end: `ready` says the
  // expected parts are in.
  async function render(player, fv, ready, still = 1) {
    await player.ruffle().load({
      url: PREVIEW_SWF, parameters: fv, allowScriptAccess: true,
      autoplay: 'on', unmuteOverlay: 'hidden', splashScreen: false, contextMenu: 'off',
      backgroundColor: '#000000', letterbox: 'on', urlRewriteRules: PREVIEW_REWRITE,
    });
    // Still: next to no pixel changed since the last read. An animated item
    // (a glowing class, a pet) never stands still: taken 15 reads after it is
    // in. Each read waits for the viewer to have drawn new frames, not only
    // for time to pass: in a busy page or a background tab the browser draws
    // a frame a second or less, and reads by time alone would see the same
    // frame and call it still. Up to 150 reads (15 s at full speed).
    // Returns the half-size check copy and the full-size picture.
    let last = null, readyFor = 0, stillFor = 0;
    for (let read = 0; read < 150; read++) {
      await Promise.all([sleep(100), frames(1)]);
      const shot = grab(player);
      if (!shot || !ready(shot)) { last = null; readyFor = 0; stillFor = 0; continue; }
      readyFor++;
      if (last && countDiff(shot, last) <= shot.width * shot.height / 4 / 500) stillFor++; else stillFor = 0;
      if (stillFor >= still || readyFor > 15) {
        const full = grab(player, 1);
        return full && { shot, full };
      }
      last = shot;
    }
    return null;
  }

  // The scenes to compare with, per body: empty, the body with the viewer's
  // own sword, and the body alone (empty hand). swordAt: where the sword is.
  //
  // A body part colours itself (skin, eyes, the armor's base and trim) from a
  // frame script. In Ruffle that script sometimes runs before the part is on
  // the stage, mostly while the page is busy or its tab is in the background,
  // and the part then keeps its uncoloured art. Loads close in time come out
  // alike. So the body-alone scene is drawn again now and then (refresh), and
  // every look of it seen is kept (alones): a pixel of an item differs from
  // all of them.
  function scenesFor(player, win) {
    const body = win.base.ar || win.base.co;
    const key = `${win.look.gender}|${body?.file}|${body?.link}|${win.look.hair?.file}|${JSON.stringify(win.look.colors || {})}`;
    if (!scenes.has(key)) {
      const job = (async () => {
        // The empty scene: read again a moment later, in case its background
        // was still coming in.
        const first = await render(player, flashvars(win, {}), () => true);
        if (!first) throw new Error('the viewer drew no scene');
        await Promise.all([sleep(300), frames(2)]);
        const empty = { shot: grab(player) || first.shot, full: grab(player, 1) || first.full };
        // These wait longer to be sure: the empty hand comes after the armor
        // (until then the sword is there).
        const sword = await render(player, flashvars(win, { ar: body }, true, false), shot => countDiff(shot, empty.shot) > 50, 4);
        if (!sword) throw new Error('the viewer drew no character');
        // The sword: where the sword scene has something and the empty scene
        // does not. Gone from the body-alone scene once most of it is background.
        const swordAt = [];
        for (let i = 0; i < sword.shot.data.length; i += 16) if (differ(sword.shot.data, empty.shot.data, i)) swordAt.push(i);
        const bare = shot => {
          let n = 0;
          for (const i of swordAt) if (!differ(shot.data, empty.shot.data, i)) n++;
          return n;
        };
        const aloneFv = flashvars(win, { ar: body }, false, false);
        const aloneReady = shot => countDiff(shot, empty.shot) > 50 && bare(shot) > 100;
        const alone = await render(player, aloneFv, aloneReady, 4);
        if (!alone) throw new Error('the viewer drew no character');
        const s = {
          body, empty, sword, alone, alones: [alone], refreshedAt: Date.now(),
          // Keep only the sword's pixels: background in the body-alone scene.
          swordAt: swordAt.filter(i => !differ(alone.shot.data, empty.shot.data, i)),
          async refresh(p) {
            s.refreshedAt = Date.now();
            const again = await render(p, aloneFv, aloneReady, 2);
            if (again && s.alones.length < 4 && s.alones.every(a => countDiff(again.shot, a.shot) > 5)) s.alones.push(again);
          },
        };
        return s;
      })();
      job.catch(() => scenes.delete(key));
      scenes.set(key, job);
    }
    return scenes.get(key);
  }

  async function draw(player, job) {
    const { win, item } = job;
    const s = await scenesFor(player, win);
    const art = previewArt(item.art, '', item.id, 'thumb');
    const g = item.art.group;
    // Armor, class and cape: the whole character (a cape is mostly behind it),
    // with its hair. Other items: cut from the body alone, without hair (the
    // hair is coloured the same unreliable way, see scenesFor).
    const whole = g === 'co' || g === 'ar' || g === 'ba';
    if (!whole && Date.now() - s.refreshedAt > 3000) await s.refresh(player);
    const cur = g === 'ar' ? { ar: art } : { ar: s.body, [g]: art };
    // Ready: a character is drawn, the viewer's sword is gone (the weapon
    // comes after the armor), and it differs from the body alone.
    const ready = shot => countDiff(shot, s.empty.shot) > 50 && countDiff(shot, s.alone.shot) > 5 && swordGone(shot, s);
    const got = await render(player, flashvars(win, cur, false, whole), ready, 2);
    if (!got) return null;
    return cut(got.full, whole ? [] : s.alones.map(a => a.full), s.empty.full, job.name);
  }

  // The pixels that differ from the bare scene and from every reference,
  // cropped and scaled into an OUT x OUT PNG with a transparent background;
  // stored on the manager.
  function cut(shot, refs, empty, name) {
    const { width: w, height: hgt, data } = shot;
    const mask = new Uint8Array(w * hgt);
    for (let k = 0; k < w * hgt; k++) if (differ(data, empty.data, k * 4) && refs.every(r => differ(data, r.data, k * 4))) mask[k] = 1;
    // The body's edges come out a little differently with an item on (smoothed
    // otherwise, or a fraction of a pixel off), which leaves outlines of it up
    // to 2 pixels wide in the mask. Only pixels with nearly all neighbours set
    // count (core); the rest of the mask is kept within 2 pixels of the core.
    let keep = new Uint8Array(w * hgt), n = 0;
    for (let y = 1; y < hgt - 1; y++) for (let x = 1; x < w - 1; x++) {
      const k = y * w + x;
      if (!mask[k]) continue;
      const near = mask[k - w - 1] + mask[k - w] + mask[k - w + 1] + mask[k - 1] + mask[k + 1] + mask[k + w - 1] + mask[k + w] + mask[k + w + 1];
      if (near >= 7) { keep[k] = 1; n++; }
    }
    if (n < 40) return null;
    for (let pass = 0; pass < 2; pass++) {
      const grown = keep.slice();
      for (let k = w; k < w * hgt - w; k++) if (!keep[k] && mask[k] && (keep[k - 1] || keep[k + 1] || keep[k - w] || keep[k + w])) grown[k] = 1;
      keep = grown;
    }
    // Some items make the viewer place the whole character a little
    // differently, and traces of the body stay in pieces around the item. The
    // item is one large piece (or a few): pieces under 15% of the largest go.
    const piece = new Int32Array(w * hgt), sizes = [0], stack = [];
    for (let k0 = 0; k0 < w * hgt; k0++) {
      if (!keep[k0] || piece[k0]) continue;
      const id = sizes.length;
      let size = 0;
      piece[k0] = id; stack.push(k0);
      while (stack.length) {
        const k = stack.pop(); size++;
        const x = k % w;
        for (const j of [x > 0 ? k - 1 : -1, x < w - 1 ? k + 1 : -1, k - w, k + w]) {
          if (j >= 0 && j < w * hgt && keep[j] && !piece[j]) { piece[j] = id; stack.push(j); }
        }
      }
      sizes.push(size);
    }
    const big = sizes.reduce((m, v) => Math.max(m, v), 0) * 0.15;
    for (let k = 0; k < w * hgt; k++) if (keep[k] && sizes[piece[k]] < big) keep[k] = 0;
    let x0 = w, y0 = hgt, x1 = -1, y1 = -1;
    for (let y = 0; y < hgt; y++) for (let x = 0; x < w; x++) {
      if (!keep[y * w + x]) continue;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
    const cw = x1 - x0 + 1, ch = y1 - y0 + 1;
    const src = new ImageData(cw, ch);
    for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) {
      const k = (y + y0) * w + x + x0, o = (y * cw + x) * 4;
      if (!keep[k]) continue;
      src.data.set(data.subarray(k * 4, k * 4 + 3), o);
      src.data[o + 3] = 255;
    }
    const a = document.createElement('canvas');
    a.width = cw; a.height = ch;
    a.getContext('2d').putImageData(src, 0, 0);
    const pad = 4, scale = Math.min((OUT - 2 * pad) / cw, (OUT - 2 * pad) / ch, 2);
    const b = document.createElement('canvas');
    b.width = OUT; b.height = OUT;
    const bx = b.getContext('2d');
    bx.imageSmoothingQuality = 'high';
    bx.drawImage(a, (OUT - cw * scale) / 2, (OUT - ch * scale) / 2, cw * scale, ch * scale);
    const url = b.toDataURL('image/png');
    // Stored in the background: the tile shows it at once.
    b.toBlob(blob => {
      if (blob) fetch(`/api/manager/thumbs/${name}`, { method: 'PUT', headers: { 'X-Manager': '1', 'Content-Type': 'image/png' }, body: blob }).catch(() => { /* drawn again next time */ });
    }, 'image/png');
    return url;
  }

  return {
    show,
    forget(win) {
      for (const j of queue) if (j.win === win) waiting.delete(j.name);
      queue = queue.filter(j => j.win !== win);
    },
  };
})();

// ---- log dialogs -----------------------------------------------------------------

const logWindows = new Map();   // tab -> the open log window

function openLog(n) {
  const existing = logWindows.get(n);
  if (existing?.dlg.open) {
    raiseDialog(existing.dlg);
    existing.type.focus();
    return;
  }
  if (existing) logWindows.delete(n);

  const type = h('select', { 'aria-label': 'Log' },
    h('option', { value: 'script', text: 'Script' }),
    h('option', { value: 'debug', text: 'Debug' }),
    h('option', { value: 'flash', text: 'Flash' }));
  const follow = h('input', { type: 'checkbox', checked: true });
  const loading = h('p', { class: 'loading muted small', role: 'status', text: 'Reading the log...' });
  const pre = h('pre', { class: 'log' });
  const close = h('button', { type: 'button', class: 'ghost' }, 'Close');
  const dlg = h('dialog', { class: 'log-dialog' },
    h('div', { class: 'dlg wide' },
      h('div', { class: 'log-head' },
        h('h2', { text: `Tab ${n} log` }),
        type,
        h('label', { class: 'check' }, follow, ' Follow'),
        h('div', { class: 'spacer' }),
        close),
      loading,
      pre));

  const win = {
    dlg, tab: n, type, follow, loading, pre,
    since: 0, gen: 0, timer: null, polling: false, closed: false,
  };

  const reset = () => {
    win.gen++;
    win.since = 0;
    pre.textContent = '';
    loading.hidden = false;
    pollLog(win);
  };
  type.addEventListener('change', reset);
  close.addEventListener('click', () => dlg.close());
  dlg.addEventListener('close', () => {
    win.closed = true;
    clearInterval(win.timer);
    if (logWindows.get(n) === win) logWindows.delete(n);
    dlg.remove();
  });

  logWindows.set(n, win);
  document.body.append(dlg);
  makeDraggable(dlg);
  openDialog(dlg);
  pollLog(win);
  win.timer = setInterval(() => pollLog(win), 2000);
}

// Every 2 s for each log window. Only the first read shows the loader.
async function pollLog(win) {
  if (win.closed || win.polling || !win.dlg.open) return;
  const gen = win.gen;
  win.polling = true;
  const first = !win.loading.hidden;
  try {
    const log = await api('GET', `/api/tabs/${win.tab}/api/log?type=${win.type.value}&since=${win.since}`, undefined, { quiet: !first });
    if (win.closed || gen !== win.gen || !win.dlg.open) return;
    win.loading.hidden = true;
    if (log.total < win.since) { win.pre.textContent = ''; win.since = 0; return; }   // cleared
    if (log.lines.length) {
      win.pre.append(anonText(log.lines.join('\n')) + '\n');
      win.since = log.total;
      if (win.follow.checked) win.pre.scrollTop = win.pre.scrollHeight;
    }
  } catch { /* try again next time */ }
  finally {
    win.polling = false;
  }
}
// ---- message boxes ------------------------------------------------------------------
// A message box open in a tab (a script's Bot.ShowMessageBox, or Skua's own),
// from its /status (dialogs: VibeSkua with answerable message boxes). Each one
// gets its own window, so boxes from several tabs can wait side by side. Later
// closes that window and leaves the box open in VibeSkua; the card's badge
// opens it again. Answering here or on the desktop, whichever is first,
// closes it in both.

const seenDialogs = new Set();             // "tab:id" of the ones already shown
const msgWindows = new Map();              // "tab:id" -> { dlg, d }

function pendingDialogs() {
  return Object.entries(state.statuses)
    .flatMap(([n, s]) => (s?.dialogs || []).map(d => ({ ...d, tab: +n })))
    .filter(d => state.tabs.some(t => t.running && t.tab === d.tab))
    .sort((a, b) => new Date(a.at) - new Date(b.at));
}

function checkDialogs() {
  const all = pendingDialogs();
  const keys = new Set(all.map(d => `${d.tab}:${d.id}`));
  for (const [key, win] of [...msgWindows]) {
    if (keys.has(key)) continue;
    // A failed status read is not an answer: keep the window until the tab
    // answers again. A stopped tab has no status left and does close it.
    const running = state.tabs.some(t => t.running && t.tab === win.d.tab);
    if (running && !state.statuses[win.d.tab]) continue;
    win.dlg.close('gone');
    toast(`Tab ${win.d.tab}: "${win.d.title}" was answered in VibeSkua`);
  }
  if (document.visibilityState !== 'visible') return;
  let takeFocus = !document.querySelector('dialog[open]');
  for (const d of all) {
    if (seenDialogs.has(`${d.tab}:${d.id}`)) continue;
    showMsgbox(d, takeFocus);
    takeFocus = false;
  }
}

function openMsgbox(n) {
  const d = pendingDialogs().find(x => x.tab === n);
  if (!d) { toast(`Tab ${n}: no message box is open any more`); return; }
  const key = `${d.tab}:${d.id}`;
  const win = msgWindows.get(key);
  if (win) {
    raiseDialog(win.dlg);
    win.dlg.querySelector('.msgbox-buttons button')?.focus();
    return;
  }
  showMsgbox(d);
}

function selectText(el) {
  const range = document.createRange();
  range.selectNodeContents(el);
  const sel = getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
}

async function copyMsgboxText(textEl) {
  const text = textEl.textContent;
  try {
    // The clipboard API needs https or localhost; on the LAN over http, select and copy.
    if (navigator.clipboard && window.isSecureContext) await navigator.clipboard.writeText(text);
    else {
      selectText(textEl);
      if (!document.execCommand('copy')) throw new Error('copy refused');
    }
    toast('Copied');
  } catch {
    selectText(textEl);
    toast('Could not copy: the text is selected, press Ctrl+C', true);
  }
}

function showMsgbox(d, takeFocus = true) {
  const key = `${d.tab}:${d.id}`;
  const existing = msgWindows.get(key);
  if (existing) { raiseDialog(existing.dlg); return existing.dlg; }
  seenDialogs.add(key);

  const text = h('pre', { class: 'msgbox-text', tabindex: '0', text: anonText(d.message || '') });
  const note = h('p', { class: 'queue-note', role: 'status' });
  const buttons = h('span', { class: 'msgbox-buttons' });
  const copy = h('button', { type: 'button', class: 'ghost', onclick: () => copyMsgboxText(text) }, 'Copy text');
  const later = h('button', { type: 'button', class: 'ghost', title: 'Close this window; the message stays open in VibeSkua' }, 'Later');
  const dlg = h('dialog', { 'data-keep-open': true, class: 'msgbox-dialog' },
    h('form', { method: 'dialog', class: 'dlg wide' },
      h('h2', { text: d.title || 'Message' }),
      h('p', { class: 'muted small', text: `Tab ${d.tab}${tabLabel(d.tab)}, ${fmtAgo(d.at)}. It waits for an answer.` }),
      text,
      note,
      h('div', { class: 'dlg-actions' }, copy, later, buttons)));

  later.addEventListener('click', () => dlg.close('later'));
  buttons.replaceChildren(...d.buttons.map((b, i) =>
    h('button', { type: 'button', class: i === 0 ? 'primary' : '', onclick: () => answerMsgbox(d, i, dlg, note) }, b)));
  dlg.addEventListener('close', () => {
    if (msgWindows.get(key)?.dlg === dlg) msgWindows.delete(key);
    dlg.remove();
  });

  document.body.append(dlg);
  msgWindows.set(key, { dlg, d });
  makeDraggable(dlg);
  openDialog(dlg, takeFocus);
  if (takeFocus) buttons.querySelector('button')?.focus();
  return dlg;
}

async function answerMsgbox(d, i, dlg, note) {
  const button = d.buttons[i];
  const answers = [...dlg.querySelectorAll('.msgbox-buttons button')];
  answers.forEach(b => { b.disabled = true; });
  note.textContent = '';
  try {
    const r = await api('POST', `/api/tabs/${d.tab}/api/dialog/answer?id=${d.id}&button=${i}`);
    if (r?.error) { note.textContent = r.error; answers.forEach(b => { b.disabled = false; }); return; }
  } catch (e) {
    if (e.status !== 401) note.textContent = e.message;
    answers.forEach(b => { b.disabled = false; });
    return;
  }
  toast(`Tab ${d.tab}: answered "${button}"`);
  // Gone from the tab's last status too, so a later poll cannot bring it back.
  const s = state.statuses[d.tab];
  if (s?.dialogs) s.dialogs = s.dialogs.filter(x => x.id !== d.id);
  dlg.close('answered');
  fetchStatus(d.tab);
}
// ---- script queue dialog ----------------------------------------------------------
// One tab's queue (GET/PUT /tabs/N/queue, POST .../add|play|pause|skip|clear:
// TabHostWindow.Queue.cs). VibeSkua plays it, with this page closed too; the
// dialog only edits it and shows where it is. Every change sends the whole
// list (PUT), so two people editing at once see the last one's.

let queueTab = null, queueData = null;

async function openQueue(n) {
  queueTab = n;
  queueData = null;
  $('#queue-title').textContent = `Tab ${n} queue`;
  $('#queue-note').textContent = '';
  $('#queue-list').replaceChildren(h('li', { class: 'none loading', text: 'Reading the queue...' }));
  openDialog($('#dlg-queue'));
  try {
    renderQueue(await api('GET', `/api/tabs/${n}/queue`));
  } catch (e) {
    if (e.status === 401 || queueTab !== n) return;
    $('#queue-list').replaceChildren(h('li', { class: 'none', text: e.status === 404 && /no tab/i.test(e.message) ? e.message
      : e.status === 404 ? 'This VibeSkua has no script queues yet: update its image.' : e.message }));
  }
}

// With each poll while open: what VibeSkua did meanwhile (a script ended, the
// next started). Not while a minutes field is being typed in.
async function pollQueue() {
  const n = queueTab;
  if (n === null || $('#queue-list').contains(document.activeElement) && document.activeElement.tagName === 'INPUT') return;
  try {
    const qv = await api('GET', `/api/tabs/${n}/queue`, undefined, { quiet: true });
    if (queueTab === n) renderQueue(qv);
  } catch { /* next poll */ }
}

function renderQueue(qv) {
  if (!qv || qv.tab !== queueTab) return;
  queueData = qv;
  const items = qv.items || [];
  const ago = qv.noteAt ? ` (${fmtAgo(qv.noteAt)})` : '';
  $('#queue-note').textContent = qv.note ? `${qv.note}${ago}` : items.length ? '' : 'Empty: add the scripts this tab should play, in order.';
  $('#queue-loop').checked = !!qv.loop;
  $('#queue-play').disabled = !items.length || qv.playing;
  $('#queue-pause').disabled = !qv.playing;
  $('#queue-skip').disabled = !items.length;
  $('#queue-clear').disabled = !items.length;
  $('#queue-play').textContent = qv.playing ? 'Playing' : 'Play';
  const list = $('#queue-list');
  if (!items.length) { list.replaceChildren(); return; }
  list.replaceChildren(...items.map((it, k) => {
    const now = it.current && qv.startedAt != null;
    const minutes = h('input', {
      type: 'number', min: '0', step: '5', inputmode: 'numeric', value: String(it.minutes || 0),
      'aria-label': `${it.name}: minutes to run (0: until it ends)`, title: 'Minutes to run it for; 0: until it ends by itself',
    });
    minutes.addEventListener('change', () => editQueue(list => { list[k].minutes = Math.max(0, parseInt(minutes.value, 10) || 0); }));
    const move = (to, label, text) => h('button', {
      type: 'button', class: 'small ghost', 'aria-label': `${label} ${it.name}`, title: label,
      disabled: to < 0 || to >= items.length, onclick: () => editQueue(list => { list.splice(to, 0, list.splice(k, 1)[0]); }),
    }, text);
    return h('li', { class: `queue-item${it.current ? ' current' : ''}`, title: it.path },
      h('div', { class: 'queue-main' },
        h('b', { text: it.name }),
        it.current ? h('span', { class: `pill ${now && qv.playing ? 'ok' : ''}`, text: now ? `now${qv.runningMinutes != null ? `, ${qv.runningMinutes} min` : ''}` : 'next' }) : null,
        it.options ? h('span', { class: 'pill', title: `Its own options (${it.options.values.length}), written for this tab's account before it starts`, text: 'own options' }) : null,
        h('small', { class: 'path', text: it.path })),
      h('label', { class: 'queue-min' }, minutes, h('span', { text: 'min' })),
      h('div', { class: 'queue-actions' },
        move(k - 1, 'Move up', 'Up'), move(k + 1, 'Move down', 'Down'),
        h('button', { type: 'button', class: 'small', title: it.options ? 'Change its own options' : "Give it options of its own (written for this tab's account just before it starts)", 'aria-label': `Options of ${it.name}`, onclick: () => openEntryOptions(k) }, 'Options...'),
        it.options ? h('button', { type: 'button', class: 'small ghost', title: 'Forget its own options: it runs with the saved ones', 'aria-label': `Forget the options of ${it.name}`, onclick: () => editQueue(list => { list[k].options = null; }) }, 'Use saved options') : null,
        h('button', { type: 'button', class: 'small', title: 'Play the queue from this script (a running one is stopped)', onclick: () => queueAction('play', `?index=${k}`, `Playing tab ${queueTab}'s queue from ${it.name}`) }, 'Play from here'),
        h('button', { type: 'button', class: 'small ghost danger', 'aria-label': `Remove ${it.name}`, onclick: () => editQueue(list => { list.splice(k, 1); }) }, 'Remove')));
  }));
}

// Changes a copy of the entries and sends them all.
async function editQueue(change) {
  const n = queueTab;
  if (n === null || !queueData) return;
  const list = queueData.items.map(i => ({ path: i.path, minutes: i.minutes, options: i.options || null }));
  change(list);
  try {
    const qv = await api('PUT', `/api/tabs/${n}/queue`, { items: list, loop: $('#queue-loop').checked });
    if (queueTab === n) renderQueue(qv);
    refresh();
  } catch (e) {
    if (e.status !== 401) toast(`Tab ${n} queue: ${e.message}`, true);
  }
}

async function queueAction(action, query, label) {
  const n = queueTab;
  if (n === null) return;
  const qv = await act(label, () => api('POST', `/api/tabs/${n}/queue/${action}${query || ''}`));
  if (qv && queueTab === n) renderQueue(qv);
  refresh();
}

$('#queue-add').addEventListener('click', () => { if (queueTab !== null) openScriptDialog([queueTab], true); });
$('#queue-loop').addEventListener('change', () => editQueue(() => {}));
$('#queue-play').addEventListener('click', () => queueAction('play', '', `Tab ${queueTab}: queue playing`));
$('#queue-pause').addEventListener('click', () => queueAction('pause', '', `Tab ${queueTab}: queue paused (the running script goes on)`));
$('#queue-skip').addEventListener('click', () => {
  if (queueData?.playing && !confirm(`Tab ${queueTab}: stop the running script and start the next one?`)) return;
  queueAction('skip', '', `Tab ${queueTab}: skipped`);
});
$('#queue-clear').addEventListener('click', () => {
  if (!confirm(`Empty tab ${queueTab}'s queue? A running script goes on.`)) return;
  queueAction('clear', '', `Tab ${queueTab}: queue cleared`);
});
$('#dlg-queue').addEventListener('close', () => { queueTab = null; queueData = null; refresh(); });

function fmtAgo(at) {
  const s = Math.max(0, (Date.now() - new Date(at).getTime()) / 1000);
  return s < 60 ? 'just now' : s < 3600 ? `${Math.floor(s / 60)} min ago` : s < 86400 ? `${Math.floor(s / 3600)} h ago` : `${Math.floor(s / 86400)} d ago`;
}

// ---- scripts page ------------------------------------------------------------------
// Every tab's queue, the favourite scripts and the ones tabs ran lately
// (GET /scripts/library, POST /scripts/favorite), and the script repositories'
// update (through a running tab's Skua: they share one Scripts folder).

async function setFavorite(path, on) {
  const lib = await act(on ? `${scriptName(path)} added to favourites` : `${scriptName(path)} removed from favourites`,
    () => api('POST', `/api/scripts/favorite?path=${q(path)}&on=${on ? 1 : 0}`));
  if (lib) { state.library = lib; if (view === 'scripts') renderScripts(); }
}

const runningTabs = () => state.tabs.filter(t => t.running).map(t => t.tab);

function renderScripts() {
  const running = runningTabs();
  // The tab the library's Start and Queue buttons go to; kept while it runs.
  const sel = $('#lib-tab');
  const keep = sel.value;
  sel.replaceChildren(...running.map(n => h('option', { value: String(n), text: `Tab ${n}${tabLabel(n)}` })));
  if (running.includes(+keep)) sel.value = keep;
  sel.disabled = !running.length;

  $('#queues-body').replaceChildren(...(running.length ? running.map(n => {
    const t = state.tabs.find(x => x.tab === n);
    const qs = t.queue;
    return h('tr', {},
      h('td', { text: String(n) }),
      h('td', { class: 'hide-phone', text: tabLabel(n).replace(/^: /, '') || '-' }),
      h('td', { text: !qs ? 'empty' : qs.finished ? `${qs.count} script${qs.count === 1 ? '' : 's'}` : `${qs.position} of ${qs.count}` }),
      h('td', { class: 'hide-phone', text: qs && !qs.finished ? qs.current || '-' : '-' }),
      h('td', {}, !qs ? h('span', { class: 'muted', text: '-' })
        : h('span', { class: `pill ${qs.finished ? '' : qs.playing ? 'ok' : 'warn'}`, text: qs.finished ? 'finished' : qs.playing ? 'playing' : 'paused' })),
      h('td', { class: 'actions-cell' }, h('button', { class: 'small', onclick: () => openQueue(n) }, qs ? 'Edit...' : 'Make a queue...')));
  }) : [h('tr', {}, h('td', { colspan: '6', class: 'muted', text: 'No tab is running.' }))]));

  const lib = state.library;
  const status = $('#lib-status');
  if (!lib || lib.error) {
    status.textContent = !lib ? 'Reading the script library...'
      : /not found|404/i.test(lib.error) ? 'This VibeSkua has no script library yet: update its image.' : lib.error;
    $('#fav-list').replaceChildren();
    $('#recent-list').replaceChildren();
    return;
  }
  status.textContent = `${lib.favorites.length} favourite${lib.favorites.length === 1 ? '' : 's'}; favourites start in the tab picked here, recently run scripts in the tab that ran them.`;
  const favs = new Set(lib.favorites.map(f => f.path));
  // tab: the tab a recently run script ran in, which its buttons go to;
  // none (favourites): the tab picked in Start in.
  const row = (s, detail, tab) => {
    const where = tab ? `tab ${tab}` : 'the picked tab';
    const off = s.exists === false || (tab ? !running.includes(tab) : !running.length);
    const why = tab && !running.includes(tab) ? ` (tab ${tab} is not running)` : '';
    return h('li', { class: 'lib-item', title: s.path },
      h('div', { class: 'lib-main' }, h('b', { text: s.name }), detail ? h('small', { class: 'muted', text: detail }) : null, h('small', { class: 'path', text: s.path })),
      h('div', { class: 'lib-actions' },
        h('button', { class: 'small primary', disabled: off, title: `Load and start it in ${where}${why}`, onclick: () => libStart(s, tab) }, 'Start'),
        h('button', { class: 'small', disabled: off, title: `Add it to the end of ${where}'s queue${why}`, onclick: () => libQueue(s, tab) }, 'Add to queue'),
        h('button', { class: 'small ghost', 'aria-pressed': String(favs.has(s.path)), onclick: () => setFavorite(s.path, !favs.has(s.path)) }, favs.has(s.path) ? 'Unfavourite' : 'Favourite')));
  };
  $('#fav-list').replaceChildren(...(lib.favorites.length
    ? lib.favorites.map(f => row(f, f.exists === false ? 'Not in the Scripts folder any more' : ''))
    : [h('li', { class: 'none', text: 'No favourites yet: use Favourite below, or Add to favourites in the Load script window.' })]));
  $('#recent-list').replaceChildren(...(lib.recent.length
    ? lib.recent.map(r => row(r, `Tab ${r.tab}, ${fmtAgo(r.at)}`, +r.tab || null))
    : [h('li', { class: 'none', text: 'Scripts the tabs run show here.' })]));
}

// ": name" for a tab, as its card shows it (hidden on stream).
function tabLabel(n) {
  if (streamer) return '';
  const t = state.tabs.find(x => x.tab === n);
  const name = state.statuses[n]?.game?.player || t?.account;
  return name ? `: ${name}` : '';
}

const libTab = () => +$('#lib-tab').value || null;

async function libStart(s, tab) {
  const n = tab || libTab();
  if (!n) return;
  await act(`Tab ${n}: started ${s.name}`, () => api('POST', `/api/tabs/${n}/api/script/start?path=${q(s.path)}`));
  refresh();
}

async function libQueue(s, tab) {
  const n = tab || libTab();
  if (!n) return;
  await act(`Added ${s.name} to tab ${n}'s queue`, () => api('POST', `/api/tabs/${n}/queue/add?path=${q(s.path)}`));
  refresh();
}

// Updating replaces the scripts that changed in the repositories, local
// changes to them included (a patched CoreBots.cs, say); resetting downloads
// every one again.
async function libSync(reset) {
  const n = runningTabs()[0];
  if (!n) { toast('No running tab to update the scripts from', true); return; }
  if (!confirm(reset
    ? 'Download every script again? Every local change to a repository script is lost, and running scripts may fail until they restart.'
    : 'Download the scripts that changed in the script repositories? A script you changed yourself (a patched CoreBots.cs, say) is replaced if the repository changed it too.')) return;
  await act(reset ? 'Scripts downloaded again' : 'Scripts updated', () => api('POST', `/api/tabs/${n}/api/scripts/${reset ? 'reset' : 'update'}`));
}

$('#lib-update').addEventListener('click', () => libSync(false));
$('#lib-reset').addEventListener('click', () => libSync(true));

// ---- accounts -------------------------------------------------------------------

function renderAccounts() {
  const data = state.accounts;
  if (!data) return;
  $('#accounts-file').textContent = data.file;
  const body = $('#accounts-body');
  if (!data.accounts.length) {
    body.replaceChildren(h('tr', {}, h('td', { colspan: '8', class: 'muted', text: 'No accounts yet.' })));
    return;
  }
  body.replaceChildren(...data.accounts.map(a => h('tr', {},
    h('td', { text: String(a.tab) }),
    h('td', { text: streamer ? `Account ${a.tab}` : a.user || '' }),
    h('td', {}, h('span', { class: 'pill', text: a.source === 'env' ? 'environment' : 'added here' })),
    h('td', { text: a.server || 'default' }),
    h('td', { text: a.script ? scriptName(a.script) : '-', title: a.script || undefined }),
    h('td', { text: a.autoStart == null ? '-' : a.autoStart ? 'yes' : 'no' }),
    h('td', {}, h('span', {
      class: `pill ${a.loggedIn ? 'ok' : a.open ? 'warn' : ''}`,
      text: a.loggedIn ? 'logged in' : a.open ? 'open, logged out' : 'no tab',
    })),
    h('td', { class: 'actions-cell' },
      // A closed tab opens again with its number, and logs its account in.
      a.open ? null : h('button', { class: 'small primary', title: `Open tab ${a.tab}; it logs this account in`, onclick: () => openAccountTab(a) }, 'Open tab'),
      ...(a.editable ? [
        h('button', { class: 'small', onclick: () => openAccountDialog(a) }, 'Edit'),
        h('button', { class: 'small danger', onclick: () => deleteAccount(a) }, 'Remove'),
      ] : [h('span', { class: 'muted small', text: 'set in the environment' })])))));
}

async function openAccountTab(a) {
  await act(`Tab ${a.tab} opened`, () => api('POST', `/api/tabs?tab=${a.tab}`));
  state.accounts = null;
  refresh();
}

let editing = null;

function openAccountDialog(account) {
  editing = account || null;
  const f = $('#account-form');
  f.reset();
  $('#account-error').textContent = '';
  $('#account-title').textContent = account ? `Edit tab ${account.tab}'s account` : 'Add account';
  f.tab.value = account ? account.tab : nextFreeTab();
  f.tab.readOnly = !!account;
  f.user.value = account?.user || '';
  setMasked(f.user, streamer);   // typed as dots on stream
  f.server.value = account?.server || '';
  f.script.value = account?.script || '';
  f.autoStart.checked = !!account?.autoStart;
  // Skua options for a new account only: turned on once, at its first login.
  $('#account-options').hidden = !!account;
  $('#account-options-list').replaceChildren(...(account ? [] : OPTIONS.map(([name, text]) =>
    h('label', { class: 'check' }, h('input', { type: 'checkbox', 'data-option': name }), text))));
  f.pass.required = !account;
  $('#pass-hint').textContent = account ? 'Leave empty to keep the saved password.' : 'Stored on the VibeSkua server; never shown again.';
  openDialog($('#dlg-account'));
  (account ? f.user : f.tab).focus();
}

function nextFreeTab() {
  const used = new Set([...(state.accounts?.accounts || []).map(a => a.tab), ...state.tabs.map(t => t.tab)]);
  for (let n = 1; n <= 50; n++) if (!used.has(n)) return n;
  return '';
}

$('#add-account').addEventListener('click', () => openAccountDialog(null));

// Submitted by Save or Enter, after the browser checked the required fields.
$('#account-form').addEventListener('submit', async e => {
  e.preventDefault();
  const f = $('#account-form');
  const n = Number(f.tab.value);
  const body = {
    user: f.user.value.trim(),
    pass: f.pass.value || undefined,
    server: f.server.value.trim() || undefined,
    script: f.script.value.trim() || undefined,
    autoStart: f.autoStart.checked,
  };
  if (!editing && state.tabs.some(t => t.tab === n) &&
      !confirm(`Tab ${n} is open. Saving restarts it and logs this account in. Continue?`)) return;
  // A changed login restarts an open tab (see PUT /accounts in the tab host API).
  const loginChanged = editing && (f.pass.value || body.user !== editing.user || (body.server || null) !== (editing.server || null));
  if (loginChanged && editing.open && !confirm(`Saving restarts tab ${n} so it logs in again. Continue?`)) return;
  const options = editing ? [] : [...document.querySelectorAll('#account-options-list input:checked')].map(b => b.dataset.option);
  const button = $('#account-save');
  button.disabled = true;
  try {
    const result = await api('PUT', `/api/accounts/${n}`, body);
    f.pass.value = '';
    $('#dlg-account').close('saved');
    toast(`Tab ${n}: ${result.applied}`);
    // This page's server waits for the login, so closing the page is fine.
    if (options.length) {
      const names = options.map(o => OPTIONS.find(([k]) => k === o)?.[1] || o).join(', ');
      act(`Tab ${n}: ${names} will be turned on once it logs in`,
        () => api('POST', '/api/manager/initial-options', { tab: n, options }));
    }
    state.accounts = null;
    refresh();
  } catch (err) {
    // Shown next to Save and focused, so it is seen and read out.
    $('#account-error').textContent = err.message;
    $('#account-error').focus();
  } finally {
    button.disabled = false;
  }
});

async function deleteAccount(a) {
  if (!confirm(`Remove ${streamer ? 'the account' : a.user} of tab ${a.tab}? Its tab closes.`)) return;
  await act(`Tab ${a.tab}: account removed`, () => api('DELETE', `/api/accounts/${a.tab}`));
  state.accounts = null;
  refresh();
}

// ---- resources ------------------------------------------------------------------

const KIND_LABELS = { skua: 'Skua (the bots)', pages: 'Game pages', gpu: 'Electron GPU process', electron: 'Electron (rest)', desktop: 'Desktop and other' };

// Widths set through the style object: the page's CSP refuses style attributes.
function meterFill(fraction) {
  const i = h('i');
  i.style.width = `${Math.min(100, fraction * 100).toFixed(1)}%`;
  return i;
}

function renderResources() {
  const r = state.resources;
  if (!r) return;
  const mem = r.memory || {};
  const statCard = (label, value, fraction) => h('div', { class: 'stat' },
    h('span', { text: label }), h('b', { text: value }),
    fraction == null ? null : h('div', {
      class: 'meter', role: 'progressbar', 'aria-label': label, 'aria-valuemin': '0', 'aria-valuemax': '100',
      'aria-valuenow': String(Math.round(Math.min(1, fraction) * 100)), 'aria-valuetext': value,
    }, meterFill(fraction)));
  const memLimit = mem.containerLimitMb ?? mem.hostTotalMb;
  $('#res-cards').replaceChildren(
    statCard(`CPU (${r.cpus} cores)`, fmtCpu(r.total?.cpu), (r.total?.cpu || 0) / (r.cpus * 100)),
    statCard(mem.containerLimitMb ? 'Memory (container limit)' : 'Memory (container)', `${fmtMb(mem.containerMb)}${memLimit ? ` / ${fmtMb(memLimit)}` : ''}`,
      memLimit && mem.containerMb ? mem.containerMb / memLimit : null),
    statCard('Host memory free', fmtMb(mem.hostAvailableMb), null),
    statCard('Load (1, 5, 15 min)', (r.load || []).map(v => v.toFixed(2)).join('  ') || '-', null),
  );
  const kinds = Object.entries(r.kinds || {}).sort((a, b) => b[1].cpu - a[1].cpu);
  $('#kinds-body').replaceChildren(...kinds.map(([k, v]) => h('tr', {},
    h('td', { text: KIND_LABELS[k] || k }), h('td', { text: String(v.processes) }),
    h('td', { text: fmtCpu(v.cpu) }), h('td', { text: fmtMb(v.memoryMb) }))));
  $('#top-body').replaceChildren(...(r.top || []).map(p => h('tr', {},
    h('td', { text: String(p.pid) }), h('td', { text: p.name }), h('td', { text: KIND_LABELS[p.kind] || p.kind }),
    h('td', { text: fmtCpu(p.cpu) }), h('td', { text: fmtMb(p.memoryMb) }))));
}

// ---- dialogs ----------------------------------------------------------------------

for (const btn of document.querySelectorAll('[data-close]')) {
  btn.addEventListener('click', () => btn.closest('dialog').close('cancel'));
}

// Dialogs are non-modal windows: more than one can be open, and each can be
// used while another is open. The window pressed last sits on top. Escape
// closes the top one.
let dialogZ = 1000;

function raiseDialog(dlg) {
  dlg.style.zIndex = String(++dialogZ);
}

function placeDialog(dlg) {
  const p = dlg._drag || (dlg._drag = { x: 0, y: 0 });
  dlg.style.translate = p.x || p.y ? `${p.x}px ${p.y}px` : '';
}

function openDialog(dlg, takeFocus = true) {
  if (dlg.open) { raiseDialog(dlg); return; }
  const previous = takeFocus ? null : document.activeElement;
  const open = document.querySelectorAll('dialog[open]').length;
  const step = 52, slots = 6;
  const offset = (open % slots) * step;
  dlg._drag = { x: offset, y: offset };
  placeDialog(dlg);
  raiseDialog(dlg);
  dlg.show();
  // A wide window has less room to cascade on a small screen. Keep it inside.
  const r = dlg.getBoundingClientRect();
  const maxX = Math.max(0, (innerWidth - r.width) / 2 - 8);
  const maxY = Math.max(0, (innerHeight - r.height) / 2 - 8);
  dlg._drag.x = Math.min(offset, maxX);
  dlg._drag.y = Math.min(offset, maxY);
  placeDialog(dlg);
  if (takeFocus) {
    if (!dlg.contains(document.activeElement)) {
      dlg.querySelector('input:not([type="hidden"]):not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled]), [href]')?.focus();
    }
  } else if (previous?.isConnected) {
    // show() moves focus into the new window; a box that appeared by itself
    // must not pull the user out of the field they were typing in.
    previous.focus({ preventScroll: true });
    const owner = previous.closest('dialog');
    if (owner?.open) raiseDialog(owner);
  }
}

function makeDraggable(dlg) {
  dlg.addEventListener('pointerdown', () => raiseDialog(dlg), true);
  dlg.addEventListener('focusin', () => raiseDialog(dlg));
  const handle = dlg.querySelector('.log-head') || dlg.querySelector('h2');
  if (!handle) return;
  handle.classList.add('drag-handle');
  let drag = null;
  const place = () => placeDialog(dlg);
  handle.addEventListener('pointerdown', e => {
    if (e.button !== 0 || e.target.closest('button, input, select, textarea, a, label')) return;
    const p = dlg._drag || (dlg._drag = { x: 0, y: 0 });
    drag = { x: e.clientX - p.x, y: e.clientY - p.y, id: e.pointerId };
    handle.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  handle.addEventListener('pointermove', e => {
    if (!drag || e.pointerId !== drag.id) return;
    const p = dlg._drag;
    let nx = e.clientX - drag.x, ny = e.clientY - drag.y;
    // Keep 40 px of the title inside the window, whichever way it went.
    const r = handle.getBoundingClientRect(), keep = 40;
    const left = r.left + (nx - p.x), top = r.top + (ny - p.y);
    if (left > innerWidth - keep) nx -= left - (innerWidth - keep);
    if (left + r.width < keep) nx += keep - (left + r.width);
    if (top < 0) ny -= top;
    if (top > innerHeight - keep) ny -= top - (innerHeight - keep);
    p.x = nx; p.y = ny; place();
  });
  const end = e => { if (drag && e.pointerId === drag.id) drag = null; };
  handle.addEventListener('pointerup', end);
  handle.addEventListener('pointercancel', end);
  dlg.addEventListener('close', () => {
    if (dlg.open) return;   // reopened before the close event arrived
    dlg._drag = { x: 0, y: 0 };
    drag = null;
    place();
  });
}

for (const dlg of document.querySelectorAll('dialog')) makeDraggable(dlg);

document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  const open = [...document.querySelectorAll('dialog[open]')];
  if (!open.length) return;
  open.sort((a, b) => (+a.style.zIndex || 0) - (+b.style.zIndex || 0));
  open[open.length - 1].close('cancel');
  e.preventDefault();
});
// Enter in the search box searches now rather than submitting the dialog.
$('#script-search').addEventListener('keydown', e => {
  if (e.key === 'Enter') { e.preventDefault(); clearTimeout(searchTimer); searchScripts(); }
});

// ---- start ----------------------------------------------------------------------

(async () => {
  try { showApp(await api('GET', '/api/session')); } catch { showLogin(); }
})();
