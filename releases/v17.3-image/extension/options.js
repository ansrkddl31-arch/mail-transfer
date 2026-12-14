// EX메일 연결 · 설정 화면
const DEFAULTS = { port: 8765, rodiOrigins: [], maxChars: 12000, defaultCount: 5 };
const $ = id => document.getElementById(id);
const ROLE = { Internal: '내부 PC', External: '외부 PC' };
const ERRORS = {
  APP_NOT_RUNNING: 'EX메일 앱이 실행 중이 아닙니다.',
  APP_TIMEOUT: '응답이 없습니다.',
  EXTENSION_NOT_ALLOWED: '앱이 이 확장프로그램을 허용하지 않습니다(앱 업데이트 필요).',
  APP_HTTP_404: '앱이 확장 연결을 지원하지 않는 버전입니다(앱 업데이트 필요).',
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
  $('max-chars').value = s.maxChars;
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
    await chrome.storage.local.set({ port, rodiOrigins: origins, defaultCount, maxChars });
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
