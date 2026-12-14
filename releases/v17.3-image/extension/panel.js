// EX메일 연결 · 확장프로그램 화면
// 로그인, 불러오기, 받은 메일 보기, 로디에 넣기를 모두 이 화면에서 합니다.
// 같은 화면을 두 가지로 띄웁니다: 로디 페이지 안의 서랍(iframe) / 도구 모음 아이콘으로 여는 별도 창.
// 이 화면은 확장프로그램의 것이라 로디 페이지의 스크립트가 내용이나 입력(비밀번호)을 볼 수 없습니다.
'use strict';
const C = globalThis.ExMailContext;
const $ = id => document.getElementById(id);
const embedded = window.top !== window;
const params = new URLSearchParams(location.search);
const DEFAULTS = { port: 8765, rodiOrigins: [], maxChars: 12000, defaultCount: 5, commands: C.DEFAULT_COMMANDS, syncEnabled: false };
const ERRORS = {
  APP_NOT_RUNNING: '이 PC에서 EX메일 앱이 꺼져 있습니다. EX메일 앱을 켜 주세요.',
  APP_TIMEOUT: 'EX메일 앱이 응답하지 않습니다.',
  NOT_FOUND: 'EX메일 앱이 예전 버전입니다. 앱을 이미지7 이상으로 다시 설치하세요.',
  APP_HTTP_404: 'EX메일 앱이 예전 버전입니다. 앱을 이미지7 이상으로 다시 설치하세요.',
  EXTENSION_NOT_ALLOWED: 'EX메일 앱이 이 확장프로그램을 허용하지 않습니다. 앱을 최신 버전으로 설치하세요.',
  ROLE_NOT_INTERNAL: '이 PC의 EX메일 앱이 내부 PC 역할이 아닙니다.',
  REQUEST_ALREADY_PENDING: '이미 메일을 불러오는 중입니다.',
  RECEIVE_FOLDER_NOT_CONFIRMED: 'EX메일 앱에서 수신 폴더를 먼저 설정하세요.',
  BACKGROUND_TRANSFER_NOT_CONFIGURED: 'EX메일 앱에서 자료교환 설정을 먼저 마치세요.',
  SETUP_IN_PROGRESS: 'EX메일 앱에서 설정이 진행 중입니다. 끝난 뒤 다시 시도하세요.',
  CREDENTIAL_INVALID: '아이디와 비밀번호를 입력하세요.',
  CREDENTIALS_REQUIRED: '아이디와 비밀번호를 입력하세요.',
  INPUT_NOT_FOUND: '로디 입력창을 찾지 못했습니다. 입력창을 한 번 클릭한 뒤 다시 누르세요.',
  RODI_TAB_NOT_FOUND: '로디 화면을 찾지 못했습니다. 로디 탭을 열어 두거나, 복사 버튼으로 복사해 붙여넣으세요.',
  WAIT_TIMEOUT: '기다리는 시간이 지났습니다. 잠시 뒤 다시 눌러 주세요.',
  EXTERNAL_KEY_NOT_READY: '외부 PC와 아직 연결되지 않았습니다. "새로 불러오기"를 먼저 눌러 주세요.',
  EXTENSION_RELOADED: '확장프로그램이 새로 설치됐습니다. 이 화면을 닫았다가 다시 열어 주세요.',
  ORIGIN_NOT_ALLOWED: '이 사이트에는 버튼을 달 수 없습니다. 사이트 접근을 허용했는지 확인하세요.',
};
const errorText = code => ERRORS[code] || ('오류: ' + code);
const SYNC_STATE = {
  disabled: '꺼짐', 'extension-away': '확장프로그램 연결을 기다리는 중', suspended: '멈춤(껐다가 다시 켜면 재개)', busy: '다른 요청 처리 중',
  'transfer-not-ready': '앱의 자료교환 설정이 필요함', waiting: '다음 확인을 기다리는 중', 'webmail-tab-missing': '로그인된 웹메일 탭이 필요함',
  'not-paired': '내부 PC에서 한 번 불러온 뒤 시작함', 'screen-locked': '화면이 잠겨 있어 기다리는 중', 'pc-in-use': 'PC 사용 중이라 기다리는 중', start: '시작하는 중',
};

const state = {
  settings: { ...DEFAULTS }, tabId: null, tabOrigin: '', app: null, appError: '',
  mails: [], listId: null, selected: new Set(), view: 'all', search: '',
  working: false, loginOpen: false, countTouched: false, shown: true,
};

function ask(message) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(message, reply => {
      if (chrome.runtime.lastError) return reject(new Error('EXTENSION_RELOADED'));
      if (!reply || !reply.ok) return reject(new Error((reply && reply.error) || 'NO_REPLY'));
      resolve(reply.data);
    });
  });
}
function tell(tabId, message) {
  return new Promise(resolve => {
    try { chrome.tabs.sendMessage(tabId, message, reply => { void chrome.runtime.lastError; resolve(reply || null); }); }
    catch (_) { resolve(null); }
  });
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function note(text, isError) {
  const el = $('note');
  el.hidden = !text;
  el.textContent = text || '';
  el.className = 'note' + (isError ? ' error' : '');
}

async function loadSettings() {
  const saved = await chrome.storage.local.get(Object.keys(DEFAULTS));
  state.settings = { ...DEFAULTS, ...saved };
  state.settings.commands = C.normalizeCommands(state.settings.commands);
}

// ---------- 화면 그리기 ----------
function viewFilters() {
  if (state.view === 'today') return { dayOffset: 0 };
  if (state.view === 'yesterday') return { dayOffset: 1 };
  if (state.view === 'week') return { days: 7 };
  return null;
}
function visibleMails() {
  const filters = viewFilters();
  const now = new Date();
  let list = filters ? state.mails.filter(mail => C.matchMail(mail, filters, now)) : state.mails;
  const term = state.search.trim().toLowerCase();
  if (term) list = list.filter(mail => [mail.subject, mail.from, mail.body].join('\n').toLowerCase().includes(term));
  return list;
}
const selectedMails = () => state.mails.filter(mail => state.selected.has(mail.id));

function renderList() {
  const list = $('list');
  const open = new Set([...list.querySelectorAll('.mail.preview')].map(row => row.dataset.id));
  list.replaceChildren();
  const mails = visibleMails();
  if (!mails.length) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = state.mails.length ? '조건에 맞는 메일이 없습니다.' : '받은 메일이 없습니다.\n"새로 불러오기"를 누르세요.';
    list.append(empty);
  }
  for (const mail of mails) {
    const row = document.createElement('div');
    row.className = 'mail' + (open.has(mail.id) ? ' preview' : '');
    row.dataset.id = mail.id;
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = state.selected.has(mail.id);
    box.addEventListener('click', event => {
      event.stopPropagation();
      if (box.checked) state.selected.add(mail.id); else state.selected.delete(mail.id);
      $('selected').textContent = `선택 ${state.selected.size}건`;
    });
    const text = document.createElement('div');
    text.style.minWidth = '0';
    text.style.flex = '1';
    const subject = document.createElement('div');
    subject.className = 's';
    subject.textContent = mail.subject || '(제목 없음)';
    const meta = document.createElement('div');
    meta.className = 'm';
    meta.textContent = [mail.from, mail.date, mail.attachments && mail.attachments.length ? '첨부 ' + mail.attachments.length : ''].filter(Boolean).join(' · ');
    const preview = document.createElement('div');
    preview.className = 'p';
    preview.textContent = (mail.summary ? '[AI 요약] ' + mail.summary + '\n\n' : '') + (String(mail.body || '').trim() || '(본문 없음)') + (mail.bodyTruncated ? '\n…(이하 생략)' : '');
    preview.addEventListener('click', event => event.stopPropagation());
    text.append(subject, meta, preview);
    row.append(box, text);
    row.addEventListener('click', () => row.classList.toggle('preview'));
    list.append(row);
  }
  $('selected').textContent = `선택 ${state.selected.size}건`;
  for (const chip of document.querySelectorAll('.chip')) chip.setAttribute('aria-pressed', String(chip.dataset.view === state.view));
}

function render() {
  const app = state.app;
  const status = $('status');
  const role = app && app.role;
  $('role').textContent = role === 'Internal' ? '내부 PC' : role === 'External' ? '외부 PC' : '';
  $('internal').hidden = role !== 'Internal';
  $('external').hidden = role !== 'External';

  // 앱이 꺼져 있거나 처음 설정이 안 된 경우: 무엇을 해야 하는지만 보여 줍니다.
  let setup = '';
  if (!app) setup = errorText(state.appError || 'APP_NOT_RUNNING');
  else if (!role) setup = 'EX메일 앱에서 이 PC의 역할(내부 PC / 외부 PC)을 먼저 골라 주세요.';
  else if (app.setupActive) setup = 'EX메일 앱에서 처음 설정이 진행 중입니다. 설정을 마치면 여기서 바로 쓸 수 있습니다.';
  else if (role === 'Internal' && !app.configured) setup = 'EX메일 앱에서 자료교환 수신 폴더를 먼저 설정해 주세요.';
  else if (!app.transferReady) setup = 'EX메일 앱의 자료교환 설정을 확인해 주세요. 앱을 다시 설치하면 해결되는 경우가 많습니다.';
  $('setup').hidden = !setup;
  $('setup-text').textContent = setup;
  $('open-app').hidden = !app;

  const busy = !!(app && app.busy);
  status.className = 'status' + (busy || state.working ? ' busy' : '');
  status.replaceChildren();
  if (!app) status.textContent = 'EX메일 앱과 연결되지 않았습니다.';
  else {
    status.append(document.createTextNode(app.status || (role ? '' : '역할이 정해지지 않았습니다.')));
    if (role === 'Internal') {
      const sub = document.createElement('div');
      sub.className = 'sub';
      sub.textContent = app.updatedAt ? `마지막 수신 ${app.updatedAt} · ${app.count}건` + (app.failedCount ? ` · 가져오지 못한 메일 ${app.failedCount}건` : '') : '아직 받은 메일이 없습니다.';
      status.append(sub);
    }
  }

  // 별도 창으로 열었고, 보던 사이트가 아직 등록되지 않았으면 한 번에 등록합니다.
  const origin = state.tabOrigin;
  const own = [`http://127.0.0.1:${state.settings.port}`, `http://localhost:${state.settings.port}`, 'https://mail.ex.co.kr'];
  const canRegister = !embedded && role === 'Internal' && /^https?:\/\//.test(origin) && !own.includes(origin) && !state.settings.rodiOrigins.includes(origin);
  $('register').hidden = !canRegister;
  $('register-origin').textContent = origin;

  if (role === 'Internal') {
    if (app.loginNeeded) state.loginOpen = true;
    $('login').hidden = !state.loginOpen;
    $('login-toggle').textContent = state.loginOpen ? '로그인 닫기' : '로그인';
    const locked = busy || state.working || !!setup;
    $('refresh').disabled = locked;
    $('login-go').disabled = locked;
    if (!state.countTouched && document.activeElement !== $('count')) $('count').value = app.lastCount || 20;
    $('insert').textContent = embedded ? '입력창에 넣기' : '로디 입력창에 넣기';
    $('hint').textContent = `로디 채팅창에 "${state.settings.commands[0]} 오늘 온 메일 요약해줘" 처럼 입력하고 Enter를 누르면 메일을 골라 입력창에 넣습니다. "${state.settings.commands[0]} 새로"는 외부에서 새로 가져옵니다. 넣은 뒤 내용을 확인하고 직접 보내세요.`;
  }
  if (role === 'External') {
    $('ext-tab').textContent = app.mailTab ? '로그인된 메일 화면 탭이 열려 있습니다.' : '로그인된 메일 화면 탭이 없습니다. 이 브라우저에서 웹메일에 로그인해 두세요.';
    $('sync-enabled').checked = state.settings.syncEnabled === true;
    const sync = app.sync || {};
    const waiting = sync.decision === 'waiting' && sync.nextAt ? ` (${sync.nextAt} 이후)` : '';
    $('ext-sync').textContent = '상태: ' + (SYNC_STATE[sync.decision] || sync.decision || '-') + waiting;
    $('ext-last').textContent = app.lastResult ? `${app.lastAt || ''} ${app.lastResult}` : '아직 없습니다.';
  }
}

// ---------- 앱과 주고받기 ----------
async function loadMails() {
  const data = await ask({ type: 'rodi-mails' });
  state.mails = Array.isArray(data.mails) ? data.mails : [];
  state.listId = data.listId || null;
  const ids = new Set(state.mails.map(mail => mail.id));
  for (const id of [...state.selected]) if (!ids.has(id)) state.selected.delete(id);
  renderList();
}
let ticking = null;
function tick() {
  if (ticking) return ticking;
  ticking = (async () => {
    try {
      state.app = await ask({ type: 'app-state' });
      state.appError = '';
      if (state.app.role === 'Internal' && state.app.listId !== state.listId) await loadMails();
    } catch (error) {
      state.app = null;
      state.appError = error.message;
    } finally {
      ticking = null;
      render();
    }
  })();
  return ticking;
}

// 외부 PC와 자료교환으로 한 번 오가는 동안 기다립니다.
async function waitIdle() {
  const deadline = Date.now() + 15 * 60 * 1000;
  await sleep(700);
  while (Date.now() < deadline) {
    await tick();
    if (!state.app) throw new Error(state.appError || 'APP_NOT_RUNNING');
    if (!state.app.busy) return state.app;
    await sleep(1500);
  }
  throw new Error('WAIT_TIMEOUT');
}
function requestedCount() {
  const n = Math.round(Number($('count').value));
  return n >= 1 && n <= 1000 ? n : undefined;
}
async function work(job) {
  if (state.working) { note(errorText('REQUEST_ALREADY_PENDING'), true); return false; }
  state.working = true;
  note('');
  render();
  try { return await job(); }
  catch (error) { note(errorText(error.message), true); return false; }
  finally { state.working = false; render(); }
}
// 결과: 로그인이 필요하면 로그인 칸을 열고 false. 외부에서 새 결과를 받지 못했으면(전송 실패 등) 앱이 알려 준
// 이유를 보여 주고 false. 새 결과를 받았으면 true.
async function finishRequest(before) {
  const app = await waitIdle();
  if (app.loginNeeded) {
    state.loginOpen = true;
    note(app.loginError || '외부 웹메일 로그인이 필요합니다. 아래에 아이디와 비밀번호를 입력하거나, 외부 PC의 Edge에서 웹메일에 로그인한 뒤 다시 불러오세요.', true);
    return false;
  }
  state.loginOpen = false;
  if (String(app.resultId || '') === before) {
    note('새로 가져오지 못했습니다. ' + (app.status || ''), true);
    return false;
  }
  return true;
}
const resultId = () => String((state.app && state.app.resultId) || '');
const refresh = () => work(async () => {
  const before = resultId();
  await ask({ type: 'rodi-refresh', count: requestedCount() });
  return finishRequest(before);
});
const login = () => work(async () => {
  const userName = $('user').value.trim();
  let password = $('pass').value;
  if (!userName || !password) throw new Error('CREDENTIAL_INVALID');
  $('pass').value = '';
  const count = requestedCount();
  const before = resultId();
  try {
    try { await ask({ type: 'app-login', userName, password, count }); }
    catch (error) {
      if (error.message !== 'EXTERNAL_KEY_NOT_READY') throw error;
      // 처음 연결: 먼저 연결하고 불러와 봅니다. 외부가 이미 로그인돼 있으면 그대로 끝나고,
      // 로그인이 필요하다고 나오면 방금 입력한 정보로 이어서 로그인합니다.
      await ask({ type: 'rodi-refresh', count });
      const app = await waitIdle();
      if (!app.loginNeeded) {
        state.loginOpen = false;
        if (String(app.resultId || '') !== before) return true;
        note('외부 PC와 연결하지 못했습니다. ' + (app.status || ''), true);
        return false;
      }
      if (!app.keyReady) throw new Error('EXTERNAL_KEY_NOT_READY');
      await ask({ type: 'app-login', userName, password, count });
    }
  } finally { password = ''; }
  return finishRequest(before);
});

// ---------- 로디에 넣기 ----------
async function targetTab() {
  if (state.tabId && (await tell(state.tabId, { type: 'exmail-ping' }))) return state.tabId;
  if (embedded) return null;
  const patterns = state.settings.rodiOrigins.map(origin => origin + '/*');
  if (!patterns.length) return null;
  let tabs = [];
  try { tabs = await chrome.tabs.query({ url: patterns }); } catch (_) {}
  tabs.sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
  for (const tab of tabs) if (await tell(tab.id, { type: 'exmail-ping' })) return tab.id;
  return null;
}
async function insert(question, close) {
  const mails = selectedMails();
  if (!mails.length) { note('넣을 메일을 선택하세요.', true); return false; }
  const tabId = await targetTab();
  if (!tabId) { note(errorText('RODI_TAB_NOT_FOUND'), true); return false; }
  const reply = await tell(tabId, { type: 'exmail-insert', mails, question: question || '', maxChars: state.settings.maxChars, close: !!close });
  if (!reply || !reply.ok) { note(errorText((reply && reply.error) || 'RODI_TAB_NOT_FOUND'), true); return false; }
  note(`메일 ${reply.count}건을 로디 입력창에 넣었습니다. 내용을 확인하고 직접 보내세요.`);
  if (!embedded) {
    try { const tab = await chrome.tabs.update(tabId, { active: true }); await chrome.windows.update(tab.windowId, { focused: true }); } catch (_) {}
  }
  return true;
}
async function runCommand(text) {
  const command = C.parseMailCommand(text, state.settings.commands);
  if (!command) return;
  note('메일을 확인하는 중…');
  await tick();
  if (!state.app) { note(errorText(state.appError), true); return; }
  if (state.app.role !== 'Internal') { note(errorText('ROLE_NOT_INTERNAL'), true); return; }
  if (command.filters.refresh && !(await refresh())) return;
  const picked = C.filterMails(state.mails, command.filters, new Date(), state.settings.defaultCount);
  if (!picked.length) {
    note(`조건에 맞는 메일이 없습니다. 목록에서 직접 고르거나 "${state.settings.commands[0]} 새로"로 새로 받아 오세요.`, true);
    return;
  }
  state.selected = new Set(picked.map(mail => mail.id));
  renderList();
  await insert(command.question, true);
}

// ---------- 시작 ----------
async function init() {
  await loadSettings();
  if (embedded) {
    // 설정에 등록한 로디 주소 안에서만 그립니다(다른 사이트가 이 화면을 끼워 넣는 것을 막음).
    const parent = location.ancestorOrigins && location.ancestorOrigins[0];
    if (!parent || !state.settings.rodiOrigins.includes(parent)) { document.body.replaceChildren(); return; }
    const tab = await chrome.tabs.getCurrent();
    state.tabId = tab ? tab.id : null;
    state.tabOrigin = parent;
    $('close').hidden = false;
  } else {
    state.tabId = Number(params.get('tab')) || null;
    state.tabOrigin = params.get('origin') || '';
  }

  $('settings').addEventListener('click', () => chrome.runtime.openOptionsPage());
  $('close').addEventListener('click', () => state.tabId && tell(state.tabId, { type: 'exmail-close' }));
  $('open-app').addEventListener('click', () => chrome.tabs.create({ url: `http://127.0.0.1:${Number(state.settings.port)}/` }));
  $('open-webmail').addEventListener('click', () => chrome.tabs.create({ url: 'https://mail.ex.co.kr/' }));
  $('refresh').addEventListener('click', refresh);
  $('count').addEventListener('input', () => { state.countTouched = true; });
  $('login-toggle').addEventListener('click', () => { state.loginOpen = !state.loginOpen; render(); if (state.loginOpen) $('user').focus(); });
  $('login').addEventListener('submit', event => { event.preventDefault(); login(); });
  $('search').addEventListener('input', event => { state.search = event.target.value; renderList(); });
  for (const chip of document.querySelectorAll('.chip')) chip.addEventListener('click', () => { state.view = chip.dataset.view; renderList(); });
  $('insert').addEventListener('click', () => insert('', false));
  $('copy').addEventListener('click', async () => {
    const mails = selectedMails();
    if (!mails.length) { note('복사할 메일을 선택하세요.', true); return; }
    try { await navigator.clipboard.writeText(C.buildPrompt(C.DEFAULT_QUESTION, mails, { maxChars: state.settings.maxChars })); note(`메일 ${mails.length}건을 복사했습니다. 입력창에 붙여넣으세요.`); }
    catch (_) { note('클립보드에 복사하지 못했습니다.', true); }
  });
  $('sync-enabled').addEventListener('change', async event => {
    await chrome.storage.local.set({ syncEnabled: event.target.checked });
    state.settings.syncEnabled = event.target.checked;
  });
  $('register-go').addEventListener('click', async () => {
    const origin = state.tabOrigin;
    try {
      const granted = await chrome.permissions.request({ origins: [origin + '/*'] });
      if (!granted) { note('사이트 접근을 허용해야 버튼을 달 수 있습니다.', true); return; }
      await ask({ type: 'register-origin', origin, tabId: state.tabId });
      await loadSettings();
      note('버튼을 달았습니다. 그 화면 오른쪽 아래의 "✉ 외부메일"을 누르거나, 여기서 메일을 골라 넣으세요.');
      render();
    } catch (error) { note(errorText(error.message), true); }
  });
  chrome.storage.onChanged.addListener((changes, area) => { if (area === 'local') loadSettings().then(render); });
  chrome.runtime.onMessage.addListener((message, sender) => {
    if (!message || message.type !== 'exmail-panel' || sender.id !== chrome.runtime.id) return false;
    if (embedded) {
      if (message.to !== 'embedded' || !sender.tab || sender.tab.id !== state.tabId) return false;
      if (typeof message.shown === 'boolean') {
        const opened = message.shown && !state.shown;
        state.shown = message.shown;
        if (opened && !state.working) tick();
      }
    } else {
      if (message.to !== 'window' || sender.tab) return false;
      if (message.tabId) { state.tabId = message.tabId; state.tabOrigin = message.origin || ''; render(); }
    }
    if (message.command) runCommand(String(message.command));
    return false;
  });

  renderList();
  await tick();
  setInterval(() => { if (!document.hidden && state.shown && !state.working) tick(); }, 3000);
  if (embedded && state.tabId) tell(state.tabId, { type: 'exmail-panel-ready' });
  const first = params.get('cmd');
  if (!embedded && first) runCommand(first);
}
init().catch(error => { $('status').textContent = '화면을 준비하지 못했습니다: ' + (error && error.message || error); });
