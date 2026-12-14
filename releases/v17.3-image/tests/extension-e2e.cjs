// 확장프로그램 통합 시험: 실제 Chromium + 실제 확장프로그램 + 실제 Start-Bridge HTTP 처리기(pwsh).
// 웹메일(mail.ex.co.kr)과 로디는 이 시험이 띄우는 흉내 페이지입니다. 자료교환 전송·Windows 화면은 실행하지 않습니다.
// 실행: PWSH=/path/to/pwsh node tests/extension-e2e.cjs   (Playwright·Chromium·openssl 필요)
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const https = require('https');
const { spawn, execFileSync } = require('child_process');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '..');
const PROGRAM = path.join(ROOT, 'program');
const EXTENSION = path.join(ROOT, 'extension');
const PWSH = process.env.PWSH || 'pwsh';
process.env.POWERSHELL_TELEMETRY_OPTOUT = '1';
const APP_PORT = 8765; // 확장프로그램 기본값
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'exmail-ext-e2e-'));

function mime(id, subject, from, date, body) {
  const b64 = text => '=?UTF-8?B?' + Buffer.from(text).toString('base64') + '?=';
  return [`From: ${b64(from)} <sender${id}@ex.co.kr>`, 'To: me@ex.co.kr', `Subject: ${b64(subject)}`, `Date: ${date}`,
    `Message-ID: <${id}@ex.co.kr>`, 'MIME-Version: 1.0', 'Content-Type: text/plain; charset=UTF-8', '', body, ''].join('\r\n');
}
const escapeHtml = text => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const MAILS = {
  '10000003': mime('10000003', '예산 회의 안내', '김과장', 'Mon, 14 Dec 2026 09:00:00 +0900', '내일 10시 예산 회의가 있습니다.'),
  '10000002': mime('10000002', '출장 보고', '이대리', 'Sun, 13 Dec 2026 15:00:00 +0900', '출장 결과를 보고드립니다.'),
  '10000001': mime('10000001', '공지', '총무팀', 'Sat, 12 Dec 2026 08:00:00 +0900', '사내 공지입니다.'),
};

// 받은메일함은 최신 메일이 위(숫자 키는 Object.keys가 오름차순으로 돌려주므로 순서를 따로 둠).
const ORDER = ['10000003', '10000002', '10000001'];
// 수집 시간 측정용으로 예전 메일 9건을 더 둡니다(모두 12건).
for (let n = 9; n >= 1; n--) {
  const id = String(9000000 + n);
  MAILS[id] = mime(id, '지난 메일 ' + n, '발신자' + n, 'Fri, 11 Dec 2026 08:00:00 +0900', '지난 메일 본문 ' + n);
  ORDER.push(id);
}
const MAINFRAME = `<!doctype html><html><head><meta charset="utf-8"><title>메일</title></head><body>
<a href="/logout">로그아웃</a> <button>메일쓰기</button>
<div class="x-tree-node-el"><a class="x-tree-node-anchor" href="#"><span>받은메일함</span></a></div>
<div class="x-grid3" id="grid" style="display:none">
  <div class="x-grid3-hd-subject">제목</div><div class="x-grid3-td-timeMillis sort-desc">받은 날짜</div>
  ${ORDER.map(id => `<table class="x-grid3-row-table"><tr><td class="x-grid3-td-subject"><a href="#" onclick="readMail('${id}');return false">${id}</a></td></tr></table>`).join('\n')}
</div>
<script>
document.querySelector('.x-tree-node-anchor').addEventListener('click', event => {
  event.preventDefault();
  event.currentTarget.closest('.x-tree-node-el').classList.add('x-tree-selected');
  document.getElementById('grid').style.display = 'block';
});
</script></body></html>`;

const RODI = `<!doctype html><html><head><meta charset="utf-8"><title>로디</title></head><body>
<h1>로디</h1>
<textarea id="q" style="width:600px;height:120px"></textarea>
<div id="ce" contenteditable="true" style="width:600px;height:80px;border:1px solid #999"></div>
<script>
window.sent = [];
for (const el of [document.getElementById('q'), document.getElementById('ce')]) {
  el.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); window.sent.push(el.value ?? el.innerText); }
  });
}
</script></body></html>`;

function startWebmail(certDir) {
  const server = https.createServer({
    key: fs.readFileSync(path.join(certDir, 'key.pem')), cert: fs.readFileSync(path.join(certDir, 'cert.pem')),
  }, (req, res) => {
    const url = new URL(req.url, 'https://mail.ex.co.kr');
    if (url.pathname === '/mail/mainframe') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(MAINFRAME); }
    const m = url.pathname.match(/^\/mail\/manage\/viewMime\/(\d+)$/);
    if (m && MAILS[m[1]]) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(`<html><body><pre>${escapeHtml(MAILS[m[1]])}</pre></body></html>`);
    }
    res.writeHead(404); res.end('not found');
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}
function startRodi() {
  const server = http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(RODI); });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}

async function startBridge(role, stateRoot) {
  fs.mkdirSync(stateRoot, { recursive: true });
  const child = spawn(PWSH, ['-NoProfile', '-File', path.join(__dirname, 'serve-extension.ps1'), '-ProgramPath', PROGRAM,
    '-StateRoot', stateRoot, '-Port', String(APP_PORT), '-Role', role], { stdio: ['ignore', 'pipe', 'pipe'] });
  let errors = '';
  child.stderr.on('data', chunk => { errors += chunk; });
  const stateDir = await new Promise((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(new Error('bridge start timeout ' + errors)), 60000);
    child.stdout.on('data', chunk => {
      out += chunk;
      const m = out.match(/READY (.+)\n/);
      if (m) { clearTimeout(timer); resolve(m[1].trim()); }
    });
    child.on('exit', code => reject(new Error('bridge exited ' + code + ' ' + errors)));
  });
  return { child, stateDir, stop: async () => {
    if (child.exitCode !== null) return;
    fs.writeFileSync(path.join(stateRoot, 'stop'), 'x');
    const exited = new Promise(r => child.once('exit', r));
    const timer = setTimeout(() => child.kill('SIGKILL'), 10000);
    await exited; clearTimeout(timer);
  } };
}

function runWorker(stateDir, count = 3) {
  return new Promise((resolve, reject) => {
    const child = spawn(PWSH, ['-NoProfile', '-File', path.join(__dirname, 'extension-worker.ps1'), '-ProgramPath', PROGRAM, '-StateDirectory', stateDir, '-Count', String(count)]);
    let out = '', err = '';
    child.stdout.on('data', c => { out += c; });
    child.stderr.on('data', c => { err += c; });
    child.on('exit', code => {
      if (code !== 0) return reject(new Error('worker failed ' + code + ' ' + err + out));
      try { resolve(JSON.parse(out.trim().split('\n').pop())); } catch (e) { reject(new Error('worker output ' + out + err)); }
    });
  });
}

async function appRequest(pathname, headers) {
  const response = await fetch(`http://127.0.0.1:${APP_PORT}${pathname}`, { headers });
  return { status: response.status, body: await response.text() };
}

(async () => {
  const results = [];
  const ok = name => { results.push(name); console.log('ok -', name); };
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=mail.ex.co.kr',
    '-keyout', path.join(tmp, 'key.pem'), '-out', path.join(tmp, 'cert.pem')], { stdio: 'ignore' });
  const webmail = await startWebmail(tmp);
  const rodi = await startRodi();
  const rodiOrigin = `http://127.0.0.1:${rodi.address().port}`;
  let context, bridge;
  try {
    // ---------- 외부 PC ----------
    bridge = await startBridge('External', path.join(tmp, 'external'));
    context = await chromium.launchPersistentContext(path.join(tmp, 'profile'), {
      channel: 'chromium', headless: true, ignoreHTTPSErrors: true,
      args: [`--disable-extensions-except=${EXTENSION}`, `--load-extension=${EXTENSION}`,
        `--host-resolver-rules=MAP mail.ex.co.kr:443 127.0.0.1:${webmail.address().port}`, '--ignore-certificate-errors', '--no-proxy-server'],
    });
    let [worker] = context.serviceWorkers();
    if (!worker) worker = await context.waitForEvent('serviceworker');
    assert.strictEqual(new URL(worker.url()).host, 'kalnndifkmdlmjgjbfahbhoaecjogjhk');
    ok('extension loaded with pinned id');

    const mailPage = await context.newPage();
    await mailPage.goto('https://mail.ex.co.kr/mail/mainframe', { timeout: 20000 });
    const heartbeat = path.join(bridge.stateDir, 'extension-probe', 'heartbeat.json');
    for (let i = 0; i < 100 && !fs.existsSync(heartbeat); i++) await sleep(100);
    const beat = JSON.parse(fs.readFileSync(heartbeat, 'utf8').replace(/^﻿/, ''));
    assert.strictEqual(beat.mailTab.mainframe, true);
    ok('webmail tab heartbeat reaches app');

    const result = await runWorker(bridge.stateDir);
    assert.strictEqual(result.status, 'success', JSON.stringify(result.error || result).slice(0, 500));
    assert.deepStrictEqual(result.mails.map(m => m.subject), ['예산 회의 안내', '출장 보고', '공지']);
    assert.ok(result.mails[0].from.startsWith('김과장'));
    assert.ok(result.mails[0].body.includes('예산 회의가 있습니다'));
    assert.deepStrictEqual(result.mails.map(m => m.sourceUid), ['10000003', '10000002', '10000001']);
    ok('real collector reads 3 mails through the extension tab (no Edge debugging)');
    assert.ok(await mailPage.evaluate(() => document.querySelector('.x-tree-node-el').classList.contains('x-tree-selected')));
    ok('received inbox opened in the user tab');

    // 12건 수집 시간(모의 웹메일, 작업 프로세스 시작 시간 제외). 확장프로그램이 다음 작업을 기다리는 시간이 대부분입니다.
    const timed = await runWorker(bridge.stateDir, 12);
    assert.strictEqual(timed.status, 'success', JSON.stringify(timed.error || timed).slice(0, 500));
    assert.strictEqual(timed.mails.length, 12);
    console.log(`timing - 12 mails through the extension tab: ${timed.elapsedMs} ms`);
    if (process.env.EXMAIL_E2E_TIMING_ONLY) return;
    assert.ok(timed.elapsedMs < 8000, 'collection of 12 mails took ' + timed.elapsedMs + ' ms');
    ok('12 mails collected without waiting for the next wake-up between batches');

    // 설정 화면에서 자동 동기화를 켜면 앱까지 전달되고, 앱의 판단이 설정 화면에 표시됩니다.
    const optionsPage = await context.newPage();
    await optionsPage.goto(`chrome-extension://${new URL(worker.url()).host}/options.html`);
    await optionsPage.waitForFunction(() => document.getElementById('sync-interval').value === '30');
    assert.strictEqual(await optionsPage.isChecked('#sync-enabled'), false);
    ok('auto sync is off by default');
    await optionsPage.check('#sync-enabled');
    await optionsPage.fill('#sync-interval', '10');
    await optionsPage.fill('#sync-idle', '2');
    await optionsPage.fill('#sync-count', '15');
    await optionsPage.click('#save');
    await optionsPage.waitForFunction(() => document.getElementById('saved').textContent.includes('저장했습니다'));
    let synced = null;
    for (let i = 0; i < 100; i++) {
      synced = await worker.evaluate(async () => (await chrome.storage.session.get('status')).status.sync);
      if (synced && synced.enabled && synced.decision === 'not-paired') break;
      await sleep(200);
    }
    assert.ok(synced && synced.enabled && synced.decision === 'not-paired', JSON.stringify(synced));
    await optionsPage.click('#check');
    await optionsPage.waitForFunction(() => document.getElementById('sync-state').textContent.includes('불러온 뒤'));
    ok('sync setting reaches the app; app waits until the internal PC has asked once');
    await optionsPage.close();

    await mailPage.close();
    await sleep(500);
    const noTab = await worker.evaluate(async () => {
      const { tab } = await findMailTab();
      return tab === null;
    });
    assert.ok(noTab);
    ok('closed tab is reported as missing');
    await bridge.stop();

    // ---------- 내부 PC ----------
    const internalRoot = path.join(tmp, 'internal');
    const today = new Date();
    const yesterday = new Date(today.getTime() - 86400000);
    const fmt = d => d.toUTCString().replace('GMT', '+0000');
    fs.mkdirSync(path.join(internalRoot, 'Internal'), { recursive: true });
    fs.writeFileSync(path.join(internalRoot, 'Internal', 'last-mail-result.json'), JSON.stringify({
      mails: [
        { id: 'a', subject: '오늘 예산 메일', from: '김과장 <k@ex.co.kr>', to: '나', date: fmt(today), body: '예산안 검토 부탁드립니다.\n\n-----Original Message-----\n이전 메일', attachments: [{ name: '예산.xlsx' }] },
        { id: 'b', subject: '어제 공지', from: '총무팀', date: fmt(yesterday), body: '어제 공지 본문', attachments: [] },
      ], failedMails: [],
    }));
    bridge = await startBridge('Internal', internalRoot);

    // 웹페이지·다른 출처는 확장 전용 주소에 접근할 수 없음
    assert.strictEqual((await appRequest('/api/ext/mails', {})).status, 403);
    assert.strictEqual((await appRequest('/api/ext/mails', { 'X-EXMail-Extension': '1', Origin: 'https://evil.example' })).status, 403);
    assert.strictEqual((await appRequest('/api/ext/mails', { 'X-EXMail-Extension': '1', Origin: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop' })).status, 403);
    ok('app rejects requests without the extension header or from other origins');

    const setup = await worker.evaluate(async origin => {
      await chrome.storage.local.set({ rodiOrigins: [origin] });
      return syncRodiScripts();
    }, rodiOrigin);
    assert.deepStrictEqual(setup, [rodiOrigin + '/*']);
    const rodiPage = await context.newPage();
    await rodiPage.goto(rodiOrigin + '/');
    await rodiPage.waitForSelector('#exmail-rodi-host', { state: 'attached', timeout: 10000 });
    ok('rodi panel injected only on the configured address');

    await rodiPage.fill('#q', '/메일 오늘 온 메일 요약해줘');
    await rodiPage.press('#q', 'Enter');
    await rodiPage.waitForFunction(() => document.getElementById('q').value.includes('[참고: 외부메일'), null, { timeout: 15000 });
    const prompt = await rodiPage.inputValue('#q');
    assert.ok(prompt.startsWith('오늘 온 메일 요약해줘\n\n[참고: 외부메일 1건'), prompt);
    assert.ok(prompt.includes('제목: 오늘 예산 메일') && prompt.includes('첨부: 예산.xlsx') && prompt.includes('예산안 검토'));
    assert.ok(!prompt.includes('이전 메일') && !prompt.includes('어제 공지'));
    assert.deepStrictEqual(await rodiPage.evaluate(() => window.sent), []);
    ok('"/메일 오늘" fills today\'s mail into the textarea without sending');
    await rodiPage.screenshot({ path: path.join(tmp, 'rodi-panel.png') });

    await rodiPage.click('#ce');
    await rodiPage.keyboard.type('/메일 2건 회신 초안 써줘');
    await rodiPage.keyboard.press('Enter');
    await rodiPage.waitForFunction(() => document.getElementById('ce').innerText.includes('[참고: 외부메일 2건'), null, { timeout: 15000 });
    const edited = await rodiPage.evaluate(() => document.getElementById('ce').innerText);
    assert.ok(edited.startsWith('회신 초안 써줘'), edited);
    assert.deepStrictEqual(await rodiPage.evaluate(() => window.sent), []);
    ok('contenteditable editor gets 2 mails');

    await rodiPage.fill('#q', '그냥 질문');
    await rodiPage.press('#q', 'Enter');
    assert.deepStrictEqual(await rodiPage.evaluate(() => window.sent), ['그냥 질문']);
    ok('normal chat messages are not intercepted');

    const refresh = await worker.evaluate(() => handleRodiMessage({ type: 'rodi-refresh' }));
    assert.strictEqual(refresh.ok, true);
    const busy = await worker.evaluate(() => handleRodiMessage({ type: 'rodi-mails' }));
    assert.strictEqual(busy.data.busy, true);
    ok('refresh submits a collection request to the internal app');
    fs.copyFileSync(path.join(tmp, 'rodi-panel.png'), path.join(ROOT, 'dist', '확장-로디패널-시험.png'));
  } finally {
    if (context) await context.close().catch(() => {});
    if (bridge) await bridge.stop().catch(() => {});
    webmail.close(); rodi.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  console.log(`PASS extension e2e: ${results.length} checks`);
})().catch(error => { console.error(error); process.exit(1); });
