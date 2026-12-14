// EX메일 연결 · 설정 화면
const DEFAULTS = { port: 8765, rodiOrigins: [], maxChars: 12000, defaultCount: 5, commands: ['/외부메일', '/ex'], syncEnabled: false, syncInterval: 30, syncIdle: 3, syncCount: 20 };
const $ = id => document.getElementById(id);
const ROLE = { Internal: '내부 PC', External: '외부 PC' };
const ERRORS = {
  APP_NOT_RUNNING: 'EX메일 앱이 실행 중이 아닙니다.',
  APP_TIMEOUT: '응답이 없습니다.',
  EXTENSION_NOT_ALLOWED: '앱이 이 확장프로그램을 허용하지 않습니다(앱 업데이트 필요).',
  APP_HTTP_404: '앱이 확장 연결을 지원하지 않는 버전입니다(앱 업데이트 필요).',
};

const SYNC_STATE = {
  disabled: '꺼짐',
  'extension-away': '확장프로그램 연결을 기다리는 중',
  suspended: '멈춤 — 전송 실패가 반복됐거나 F4로 중지했습니다. 껐다가 다시 켜면 재개합니다.',
  busy: '다른 요청을 처리하는 중',
  'transfer-not-ready': '자료교환 전송 준비가 안 됨(앱 확인 필요)',
  waiting: '다음 확인을 기다리는 중',
  'webmail-tab-missing': '로그인된 메일 화면 탭이 필요합니다',
  'not-paired': '내부 PC에서 메일을 한 번 불러온 뒤부터 시작합니다',
  'screen-locked': '화면이 잠겨 있어 보내지 않음',
  'pc-in-use': 'PC 사용 중 — 쉬는 동안 보냅니다',
  start: '지금 시작합니다',
  error: '상태를 확인하지 못했습니다',
};
const SYNC_RESULT = {
  success: n => `새 메일 ${n}건을 내부로 보냄`,
  SYNC_NOTHING_NEW: () => '새 메일 없음(보내지 않음)',
  SYNC_POSTPONED_PC_IN_USE: () => 'PC 사용 중이라 미룸',
  SYNC_POSTPONED_REQUEST_WAITING: () => '내부 PC 요청을 먼저 처리함',
  SYNC_WEBMAIL_NOT_READY: () => '로그인된 메일 화면 탭을 찾지 못함',
  USER_ABORTED: () => 'F4로 중지함',
  OPERATION_STEP_TIMEOUT: () => '응답이 없어 중지함(다음 차례에 다시 확인)',
};

function mark(el, ok, text) { el.textContent = text; el.className = ok ? 'ok' : 'bad'; }

function normalizeOrigin(line) {
  const text = line.trim();
  if (!text) return null;
  const url = new URL(/^https?:\/\//i.test(text) ? text : 'https://' + text);
  if (!/^https?:$/.test(url.protocol)) throw new Error('주소는 http 또는 https여야 합니다: ' + text);
  return url.origin;
}

async function load() {
  const s = { ...DEFAULTS, ...(await chrome.storage.local.get(Object.keys(DEFAULTS))) };
  $('port').value = s.port;
  $('rodi-origins').value = (s.rodiOrigins || []).join('\n');
  $('default-count').value = s.defaultCount;
  $('commands').value = (Array.isArray(s.commands) && s.commands.length ? s.commands : DEFAULTS.commands).join(', ');
  $('max-chars').value = s.maxChars;
  $('sync-enabled').checked = s.syncEnabled === true;
  $('sync-interval').value = s.syncInterval;
  $('sync-idle').value = s.syncIdle;
  $('sync-count').value = s.syncCount;
}

async function refreshStatus() {
  const reply = await chrome.runtime.sendMessage({ type: 'check-app' });
  if (reply && reply.ok) {
    mark($('app'), true, '연결됨');
    $('role').textContent = ROLE[reply.data.role] || '역할 미설정 (앱에서 내부/외부를 선택하세요)';
  } else {
    mark($('app'), false, ERRORS[reply && reply.error] || ('연결 안 됨: ' + (reply && reply.error)));
    $('role').textContent = '-';
  }
  const { status } = await chrome.storage.session.get('status');
  const st = status || {};
  $('mail').textContent = st.mailTab ? '열린 메일 화면 탭 있음' : (st.mailPage ? '웹메일 탭이 메일 화면이 아님(로그인 필요?)' : '열린 웹메일 탭 없음');
  $('rodi').textContent = (st.rodiMatches && st.rodiMatches.length) ? st.rodiMatches.join(', ') : '설정된 로디 주소 없음';
  $('job').textContent = st.lastJob ? `${st.lastJob.op} · ${st.lastJob.ok ? '성공' : '실패 ' + st.lastJob.code}` : '-';
  const sync = st.role === 'External' ? st.sync : null;
  if (!sync) {
    $('sync-state').textContent = st.role === 'Internal' ? '이 PC는 내부 PC입니다(외부 PC에서 설정).' : '메일 화면 탭이 열리면 표시됩니다.';
    $('sync-last').textContent = '-';
  } else {
    const waiting = sync.decision === 'waiting' && sync.nextAt ? ` (${sync.nextAt} 이후)` : '';
    $('sync-state').textContent = (SYNC_STATE[sync.decision] || sync.decision) + waiting;
    const text = sync.lastCode ? (SYNC_RESULT[sync.lastCode] ? SYNC_RESULT[sync.lastCode](sync.lastCount) : '실패 ' + sync.lastCode) : '';
    $('sync-last').textContent = text ? `${sync.lastAt} · ${text}` : '아직 없음';
  }
}

async function save() {
  $('saved').textContent = '';
  try {
    const origins = [...new Set($('rodi-origins').value.split(/\n+/).map(normalizeOrigin).filter(Boolean))];
    const port = Number($('port').value);
    if (!(port >= 1024 && port <= 65535)) throw new Error('포트는 1024~65535 사이여야 합니다.');
    const defaultCount = Math.min(20, Math.max(1, Number($('default-count').value) || DEFAULTS.defaultCount));
    const maxChars = Math.min(200000, Math.max(2000, Number($('max-chars').value) || DEFAULTS.maxChars));
    if (origins.length) {
      const granted = await chrome.permissions.request({ origins: origins.map(origin => origin + '/*') });
      if (!granted) throw new Error('로디 주소 접근 권한을 허용해야 패널을 띄울 수 있습니다.');
    }
    const commands = [...new Set($('commands').value.split(/[,\n]+/).map(word => word.trim()).filter(Boolean))];
    if (commands.some(word => word.length < 2 || word.length > 20 || /\s/.test(word))) throw new Error('명령어는 띄어쓰기 없이 2~20자로 적어 주세요.');
    if (commands.length > 5) throw new Error('명령어는 5개까지 쓸 수 있습니다.');
    const clamp = (id, low, high, fallback) => { const n = Math.round(Number($(id).value)); return n >= low && n <= high ? n : fallback; };
    const syncEnabled = $('sync-enabled').checked;
    const syncInterval = clamp('sync-interval', 5, 720, DEFAULTS.syncInterval);
    const syncIdle = clamp('sync-idle', 1, 120, DEFAULTS.syncIdle);
    const syncCount = clamp('sync-count', 1, 100, DEFAULTS.syncCount);
    await chrome.storage.local.set({ port, rodiOrigins: origins, defaultCount, maxChars, commands: commands.length ? commands : DEFAULTS.commands, syncEnabled, syncInterval, syncIdle, syncCount });
    const reply = await chrome.runtime.sendMessage({ type: 'sync-rodi' });
    if (!reply || !reply.ok) throw new Error('로디 패널 등록 실패: ' + (reply && reply.error));
    $('saved').textContent = '저장했습니다. 로디 화면을 새로고침하세요.';
    await load();
    await refreshStatus();
  } catch (error) {
    $('saved').textContent = error.message;
  }
}

$('save').addEventListener('click', save);
$('check').addEventListener('click', refreshStatus);
load().then(refreshStatus);
