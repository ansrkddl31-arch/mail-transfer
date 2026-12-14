// EX메일 연결 · 서비스 워커
// - 외부 PC: EX메일 앱(127.0.0.1)에 수집 작업이 있는지 묻고, 사용자의 웹메일 탭에서 실행해 결과를 돌려줍니다.
// - 내부 PC: 확장프로그램 화면(panel.html)의 요청을 EX메일 앱에 전달합니다(상태, 메일 목록, 불러오기, 로그인).
importScripts('page-probe.generated.js');

const VERSION = chrome.runtime.getManifest().version;
const DEFAULTS = { port: 8765, rodiOrigins: [], maxChars: 12000, defaultCount: 5, commands: ['/외부메일', '/ex'], syncEnabled: false, syncInterval: 30, syncIdle: 3, syncCount: 20 };
// 앱이 한 번에 받는 결과 크기 한도(32MB)보다 조금 작게 잡습니다.
const RESULT_LIMIT = 32 * 1024 * 1024 - 4096;
const PAGE_OPERATIONS = {
  status: exmailPageStatus,
  keepAlive: exmailPageKeepAlive,
  openInbox: exmailPageOpenInbox,
  read: exmailPageRead,
};

async function getSettings() {
  const saved = await chrome.storage.local.get(Object.keys(DEFAULTS));
  return { ...DEFAULTS, ...saved };
}

// 앱은 본문이 ASCII인 JSON만 받습니다(한글은 \uXXXX로 보냄).
function asciiJson(value) {
  return JSON.stringify(value).replace(/[\u007f-\uffff]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
}

async function callApp(path, { method = 'GET', body, text, timeout = 10000 } = {}) {
  const { port } = await getSettings();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  const headers = { 'X-EXMail-Extension': '1' };
  if (body !== undefined || text !== undefined) headers['Content-Type'] = 'application/json';
  try {
    const response = await fetch(`http://127.0.0.1:${Number(port)}${path}`, {
      method, headers, body: text !== undefined ? text : (body === undefined ? undefined : asciiJson(body)),
      signal: controller.signal, cache: 'no-store', credentials: 'omit',
    });
    let data = null;
    try { data = await response.json(); } catch (_) {}
    if (!response.ok) throw new Error((data && data.error) || 'APP_HTTP_' + response.status);
    return data;
  } catch (error) {
    if (error.name === 'AbortError') throw new Error('APP_TIMEOUT');
    if (error instanceof TypeError) throw new Error('APP_NOT_RUNNING');
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

// 같은 내용은 다시 쓰지 않습니다(수집 중에는 0.3초마다 호출됩니다).
let lastStatusPatch = '';
async function setStatus(patch) {
  const key = JSON.stringify(patch);
  if (key === lastStatusPatch) return;
  lastStatusPatch = key;
  const { status } = await chrome.storage.session.get('status');
  await chrome.storage.session.set({ status: { ...(status || {}), ...patch, at: Date.now() } });
}

// ---------- 외부 PC: 웹메일 프로브 ----------
function isMainframe(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && u.hostname === 'mail.ex.co.kr' && /^\/mail\/mainframe\/?$/.test(u.pathname);
  } catch (_) { return false; }
}

async function findMailTab() {
  const tabs = await chrome.tabs.query({ url: 'https://mail.ex.co.kr/*' });
  const main = tabs.filter(tab => isMainframe(tab.url));
  return { present: tabs.length > 0, tab: main.find(tab => tab.active) || main[0] || null };
}

async function runJob(job, tab) {
  let result;
  try {
    const page = PAGE_OPERATIONS[job.op];
    if (!page) throw new Error('PROBE_OPERATION_INVALID');
    if (!tab) throw new Error('EXTENSION_MAIL_TAB_NOT_FOUND');
    const args = job.op === 'read' ? [Number(job.args && job.args.count), (job.args && job.args.options) || {}] : [];
    const [injection] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, world: 'MAIN', func: page, args });
    if (!injection) throw new Error('EXTENSION_SCRIPT_FAILED');
    if (injection.error) throw new Error('EXTENSION_SCRIPT_FAILED');
    result = { jobId: job.jobId, ok: true, value: injection.result === undefined ? null : injection.result };
  } catch (error) {
    const code = /^[A-Z][A-Z0-9_]+$/.test(String(error && error.message)) ? error.message : 'EXTENSION_SCRIPT_FAILED';
    result = { jobId: job.jobId, ok: false, code };
  }
  // 너무 큰 결과는 보내지 않고 바로 실패로 알립니다. 앱이 한 건씩 다시 요청합니다.
  let text = asciiJson(result);
  if (text.length > RESULT_LIMIT) {
    result = { jobId: job.jobId, ok: false, code: 'PROBE_RESULT_TOO_LARGE' };
    text = asciiJson(result);
  }
  await callApp('/api/ext/probe/result', { method: 'POST', text, timeout: 60000 });
  await setStatus({ lastJob: { op: job.op, ok: result.ok, code: result.code || '' } });
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const HOT_MS = 8000;        // 작업 직후 이 시간 동안은 다음 작업을 바로 가져갑니다.
const HOT_INTERVAL_MS = 300;
const HOT_LIMIT_MS = 300000; // 한 번 깨어나 계속 묻는 최대 시간. 지나면 평소 주기(2초)로 돌아갑니다.
let polling = null;
let lastPoll = 0;
async function pollProbe() {
  if (polling) return polling;
  if (Date.now() - lastPoll < 1000) return;
  lastPoll = Date.now();
  polling = (async () => {
    try {
      // 수집은 '목록 → 본문 묶음 → 다음 묶음' 순서의 작업으로 이어집니다. 앱이 다음 작업을 만들 때까지
      // 다음 깨움(2초)을 기다리지 않도록, 수집 중(fast)이거나 작업 직후에는 0.3초 간격으로 묻습니다.
      const started = Date.now();
      let hotUntil = 0;
      while (Date.now() - started < HOT_LIMIT_MS) {
        const settings = await getSettings();
        const mail = await findMailTab();
        const reply = await callApp('/api/ext/probe/poll', {
          method: 'POST',
          body: {
            version: VERSION,
            mailTab: { present: mail.present, mainframe: !!mail.tab },
            sync: {
              enabled: settings.syncEnabled === true, intervalMinutes: Number(settings.syncInterval),
              idleMinutes: Number(settings.syncIdle), count: Number(settings.syncCount),
            },
          },
        });
        await setStatus({ appOk: true, appError: '', role: reply.role || null, mailTab: !!mail.tab, mailPage: mail.present, sync: reply.sync || null });
        if (reply.job) {
          await runJob(reply.job, mail.tab);
          hotUntil = Date.now() + HOT_MS;
          continue;
        }
        if (!(reply.fast === true || Date.now() < hotUntil)) break;
        await sleep(HOT_INTERVAL_MS);
      }
    } catch (error) {
      await setStatus({ appOk: false, appError: String(error && error.message || error) });
    } finally {
      polling = null;
      lastPoll = Date.now();
    }
  })();
  return polling;
}

// ---------- 확장프로그램 화면(panel.html)의 요청 ----------
// 메일 내용과 로그인 정보가 오가므로 확장프로그램 자신의 화면에서 온 요청만 받습니다(웹페이지에 넣은 스크립트는 제외).
async function handlePanelMessage(message) {
  const count = Number(message.count) > 0 ? Number(message.count) : undefined;
  if (message.type === 'app-state') return { ok: true, data: await callApp('/api/ext/state') };
  if (message.type === 'rodi-mails') return { ok: true, data: await callApp('/api/ext/mails', { timeout: 20000 }) };
  if (message.type === 'rodi-refresh') return { ok: true, data: await callApp('/api/ext/refresh', { method: 'POST', body: count ? { count } : {} }) };
  if (message.type === 'app-login') {
    // 로그인 정보는 저장하거나 기록하지 않고 이 PC의 앱(127.0.0.1)에만 넘깁니다.
    const body = { userName: String(message.userName || ''), password: String(message.password || '') };
    if (count) body.count = count;
    return { ok: true, data: await callApp('/api/ext/login', { method: 'POST', body }) };
  }
  if (message.type === 'register-origin') {
    const origin = httpOrigin(message.origin);
    if (!origin || !(await chrome.permissions.contains({ origins: [origin + '/*'] }))) throw new Error('ORIGIN_NOT_ALLOWED');
    const { rodiOrigins } = await getSettings();
    if (!rodiOrigins.includes(origin)) await chrome.storage.local.set({ rodiOrigins: [...rodiOrigins, origin] });
    const matches = await syncRodiScripts();
    // 이미 열려 있는 그 탭에는 새로고침 없이 바로 넣습니다.
    if (Number(message.tabId)) {
      try { await chrome.scripting.executeScript({ target: { tabId: Number(message.tabId) }, files: ['mail-context.js', 'rodi.js'] }); } catch (_) {}
    }
    return { ok: true, data: { matches } };
  }
  throw new Error('MESSAGE_INVALID');
}

function httpOrigin(url) {
  try { const u = new URL(url); return /^https?:$/.test(u.protocol) ? u.origin : ''; } catch (_) { return ''; }
}

// 확장프로그램 화면을 별도 창으로 엽니다(이미 열려 있으면 앞으로 가져옵니다).
async function openPanelWindow({ tabId, origin, command }) {
  const { panelWindow } = await chrome.storage.session.get('panelWindow');
  if (panelWindow) {
    try {
      await chrome.windows.update(panelWindow, { focused: true });
      chrome.runtime.sendMessage({ type: 'exmail-panel', to: 'window', tabId: tabId || null, origin: origin || '', command: command || '' }).catch(() => {});
      return;
    } catch (_) {}
  }
  const query = new URLSearchParams();
  if (tabId) query.set('tab', String(tabId));
  if (origin) query.set('origin', origin);
  if (command) query.set('cmd', command);
  const created = await chrome.windows.create({ url: chrome.runtime.getURL('panel.html') + '?' + query.toString(), type: 'popup', width: 450, height: 760 });
  await chrome.storage.session.set({ panelWindow: created.id });
}

// 로디 주소는 설정 화면에서 사용자가 직접 넣고 권한을 허용한 곳에서만 패널을 띄웁니다.
async function syncRodiScripts() {
  const { rodiOrigins } = await getSettings();
  const matches = [];
  for (const origin of rodiOrigins || []) {
    const pattern = origin.replace(/\/+$/, '') + '/*';
    try { if (await chrome.permissions.contains({ origins: [pattern] })) matches.push(pattern); } catch (_) {}
  }
  try { await chrome.scripting.unregisterContentScripts({ ids: ['rodi'] }); } catch (_) {}
  if (matches.length) {
    await chrome.scripting.registerContentScripts([{
      id: 'rodi', matches, js: ['mail-context.js', 'rodi.js'], runAt: 'document_idle', persistAcrossSessions: true,
    }]);
  }
  await setStatus({ rodiMatches: matches });
  return matches;
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message.type !== 'string') return false;
  if (message.type === 'mail-tick') {
    pollProbe();
    return false;
  }
  if (message.type === 'sync-rodi') {
    syncRodiScripts().then(matches => sendResponse({ ok: true, matches }), error => sendResponse({ ok: false, error: error.message }));
    return true;
  }
  if (message.type === 'check-app') {
    callApp('/api/ext/hello').then(data => sendResponse({ ok: true, data }), error => sendResponse({ ok: false, error: error.message }));
    return true;
  }
  if (message.type === 'open-window') {
    // 로디 화면의 버튼·명령이 서랍을 띄우지 못했을 때(사이트 정책) 별도 창으로 엽니다.
    if (!sender.tab) return false;
    openPanelWindow({ tabId: sender.tab.id, origin: httpOrigin(sender.tab.url || sender.url), command: String(message.command || '').slice(0, 2000) })
      .then(() => sendResponse({ ok: true }), error => sendResponse({ ok: false, error: String(error && error.message || error) }));
    return true;
  }
  if (['app-state', 'app-login', 'rodi-mails', 'rodi-refresh', 'register-origin'].includes(message.type)) {
    if (sender.id !== chrome.runtime.id || !String(sender.url || '').startsWith(chrome.runtime.getURL(''))) {
      sendResponse({ ok: false, error: 'SENDER_NOT_ALLOWED' });
      return false;
    }
    handlePanelMessage(message).then(sendResponse, error => sendResponse({ ok: false, error: String(error && error.message || error) }));
    return true;
  }
  return false;
});

function setup() {
  chrome.alarms.create('probe', { periodInMinutes: 0.5 });
  syncRodiScripts().catch(() => {});
}
chrome.runtime.onInstalled.addListener(setup);
chrome.runtime.onStartup.addListener(setup);
chrome.alarms.onAlarm.addListener(alarm => { if (alarm.name === 'probe') pollProbe(); });
chrome.permissions.onAdded.addListener(() => syncRodiScripts().catch(() => {}));
chrome.permissions.onRemoved.addListener(() => syncRodiScripts().catch(() => {}));
// 도구 모음 아이콘: EX메일 화면을 엽니다. 보던 탭을 넘겨 그 사이트에 바로 버튼을 달 수 있게 합니다.
chrome.action.onClicked.addListener(tab => {
  openPanelWindow({ tabId: tab && tab.id, origin: httpOrigin(tab && tab.url) }).catch(() => chrome.runtime.openOptionsPage());
});
