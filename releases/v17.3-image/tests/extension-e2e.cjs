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
window.sentWhileComposing = [];
for (const el of [document.getElementById('q'), document.getElementById('ce')]) {
  el.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); window.sent.push(el.value ?? el.innerText); }
    // 한글 조합을 확인하지 않고 보내는 채팅 화면 흉내
    if (event.keyCode === 229 && event.code === 'Enter') window.sentWhileComposing.push(el.value ?? el.innerText);
  });
  el.addEventListener('keyup', event => { if (event.key === 'Enter' && window.sendOnKeyup) window.sent.push('keyup'); });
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
  const server = http.createServer((req, res) => {
    const headers = { 'Content-Type': 'text/html; charset=utf-8' };
    // 프레임을 금지하는 사이트 흉내
    if (req.url.startsWith('/strict')) headers['Content-Security-Policy'] = "default-src 'self' 'unsafe-inline'; frame-src 'none'; child-src 'none'";
    res.writeHead(200, headers); res.end(RODI);
  });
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

    const extensionId = new URL(worker.url()).host;
    const setup = await worker.evaluate(async origin => {
      await chrome.storage.local.set({ rodiOrigins: [origin] });
      return syncRodiScripts();
    }, rodiOrigin);
    assert.deepStrictEqual(setup, [rodiOrigin + '/*']);
    const rodiPage = await context.newPage();
    await rodiPage.goto(rodiOrigin + '/');
    await rodiPage.waitForSelector('#exmail-rodi-host', { state: 'attached', timeout: 10000 });
    ok('rodi button injected only on the configured address');
    const waitPrompt = async (page, selector, marker) => {
      try {
        await page.waitForFunction(([sel, text]) => {
          const el = document.querySelector(sel);
          return (el.value !== undefined ? el.value : el.innerText).includes(text);
        }, [selector, marker], { timeout: 20000 });
      } catch (error) {
        // 실패 원인을 바로 볼 수 있게 입력창과 확장프로그램 화면의 안내 문구를 남깁니다.
        const input = await page.evaluate(sel => { const el = document.querySelector(sel); return el.value !== undefined ? el.value : el.innerText; }, selector);
        const notes = [];
        for (const frame of context.pages().flatMap(p => p.frames())) {
          if (frame.url().includes('/panel.html')) notes.push(await frame.evaluate(() => document.getElementById('status').textContent + ' | ' + document.getElementById('note').textContent).catch(() => '?'));
        }
        throw new Error(`prompt "${marker}" not inserted into ${selector}. input=${JSON.stringify(input.slice(0, 200))} sent=${JSON.stringify(await page.evaluate(() => window.sent))} panel=${JSON.stringify(notes)}`);
      }
    };

    // 로디 자체 명령과 겹치는 "/메일"은 건드리지 않고 그대로 로디로 보냅니다.
    await rodiPage.fill('#q', '/메일 오늘 온 메일 요약해줘');
    await rodiPage.press('#q', 'Enter');
    assert.deepStrictEqual(await rodiPage.evaluate(() => window.sent), ['/메일 오늘 온 메일 요약해줘']);
    await rodiPage.evaluate(() => { window.sent.length = 0; });
    ok('"/메일" is left to the host page (no collision with its own mail command)');

    await rodiPage.fill('#q', '/외부메일 오늘 온 메일 요약해줘');
    await rodiPage.press('#q', 'Enter');
    await waitPrompt(rodiPage, '#q', '[참고: 외부메일');
    const prompt = await rodiPage.inputValue('#q');
    assert.ok(prompt.startsWith('오늘 온 메일 요약해줘\n\n[참고: 외부메일 1건'), prompt);
    assert.ok(prompt.includes('제목: 오늘 예산 메일') && prompt.includes('첨부: 예산.xlsx') && prompt.includes('예산안 검토'));
    assert.ok(!prompt.includes('이전 메일') && !prompt.includes('어제 공지'));
    assert.deepStrictEqual(await rodiPage.evaluate(() => window.sent), []);
    ok('"/외부메일 오늘" fills today\'s mail into the textarea without sending');

    // 서랍 안의 화면은 확장프로그램의 것(다른 출처)이고, 받은 메일 목록을 보여 줍니다.
    const drawerFrame = rodiPage.frames().find(frame => frame.url().startsWith(`chrome-extension://${extensionId}/panel.html`));
    assert.ok(drawerFrame, 'panel frame inside the page');
    await drawerFrame.waitForFunction(() => document.querySelectorAll('#list .mail').length === 2);
    assert.strictEqual(await drawerFrame.evaluate(() => document.getElementById('role').textContent), '내부 PC');
    assert.strictEqual(await rodiPage.evaluate(() => document.querySelectorAll('iframe').length), 0);
    ok('panel runs as an extension frame the page cannot reach (closed shadow root, other origin)');

    await rodiPage.click('#ce');
    await rodiPage.keyboard.type('/ex 2건 회신 초안 써줘');
    await rodiPage.keyboard.press('Enter');
    await waitPrompt(rodiPage, '#ce', '[참고: 외부메일 2건');
    const edited = await rodiPage.evaluate(() => document.getElementById('ce').innerText);
    assert.ok(edited.startsWith('회신 초안 써줘'), edited);
    assert.deepStrictEqual(await rodiPage.evaluate(() => window.sent), []);
    ok('contenteditable editor gets 2 mails with the short command');

    // 한글 조합 중 Enter(keyCode 229): 조합을 무시하고 보내는 화면에서도 명령이 로디로 새지 않습니다.
    await rodiPage.fill('#q', '/외부메일 어제 온 메일 정리해줘');
    await rodiPage.evaluate(() => {
      const el = document.getElementById('q');
      el.focus();
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Process', code: 'Enter', keyCode: 229, isComposing: true, bubbles: true, cancelable: true }));
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true, cancelable: true }));
      el.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true, cancelable: true }));
    });
    await waitPrompt(rodiPage, '#q', '제목: 어제 공지');
    assert.deepStrictEqual(await rodiPage.evaluate(() => window.sent), []);
    assert.deepStrictEqual(await rodiPage.evaluate(() => window.sentWhileComposing), []);
    ok('Enter during Korean composition is intercepted too');

    await rodiPage.fill('#q', '그냥 질문');
    await rodiPage.press('#q', 'Enter');
    assert.deepStrictEqual(await rodiPage.evaluate(() => window.sent), ['그냥 질문']);
    ok('normal chat messages are not intercepted');
    await rodiPage.evaluate(() => { window.sent.length = 0; });

    // 프레임을 막는 사이트(CSP): 서랍이 안 뜨면 별도 창으로 열어 같은 일을 합니다.
    const strictPage = await context.newPage();
    await strictPage.goto(rodiOrigin + '/strict');
    await strictPage.waitForSelector('#exmail-rodi-host', { state: 'attached', timeout: 10000 });
    await strictPage.fill('#q', '/외부메일 오늘 온 메일 요약해줘');
    await strictPage.press('#q', 'Enter');
    await waitPrompt(strictPage, '#q', '[참고: 외부메일 1건');
    const viaWindow = context.pages().some(page => page.url().startsWith(`chrome-extension://${extensionId}/panel.html?`));
    console.log('strict CSP page - panel shown as ' + (viaWindow ? 'separate window (frame blocked)' : 'in-page frame (extension frames are exempt)'));
    assert.deepStrictEqual(await strictPage.evaluate(() => window.sent), []);
    ok('command works on a site whose policy forbids frames');
    await strictPage.close();
    for (const page of context.pages()) if (page.url().includes('/panel.html?')) await page.close();

    // ---------- 확장프로그램 화면(별도 창): 메일 보기, 골라 넣기, 불러오기, 로그인 ----------
    const rodiTabId = await worker.evaluate(async origin => (await chrome.tabs.query({ url: origin + '/*' }))[0].id, rodiOrigin);
    const panel = await context.newPage();
    await panel.setViewportSize({ width: 450, height: 760 });
    await panel.goto(`chrome-extension://${extensionId}/panel.html?tab=${rodiTabId}&origin=${encodeURIComponent(rodiOrigin)}`);
    await panel.waitForFunction(() => document.querySelectorAll('#list .mail').length === 2);
    assert.ok((await panel.textContent('#status')).includes('2건'));
    assert.strictEqual(await panel.isHidden('#register'), true);
    await panel.click('#list .mail >> nth=1');
    assert.ok((await panel.textContent('#list .mail.preview .p')).includes('어제 공지 본문'));
    ok('extension screen lists received mail and shows a mail body');
    await panel.check('#list .mail >> nth=1 >> input');
    await rodiPage.fill('#q', '이 메일에 답장 써줘');
    await panel.click('#insert');
    await waitPrompt(rodiPage, '#q', '제목: 어제 공지');
    assert.ok((await rodiPage.inputValue('#q')).startsWith('이 메일에 답장 써줘\n\n[참고: 외부메일 1건'));
    assert.ok((await panel.textContent('#note')).includes('1건'));
    ok('mail picked in the extension screen is put into the chat input, keeping the typed question');
    await panel.screenshot({ path: path.join(tmp, 'rodi-panel.png') });

    // 등록하지 않은 사이트에서 아이콘을 눌렀을 때: 한 번에 등록하도록 안내
    const other = await startRodi();
    const otherOrigin = `http://127.0.0.1:${other.address().port}`;
    const otherPage = await context.newPage();
    await otherPage.goto(otherOrigin + '/');
    await sleep(500);
    assert.strictEqual(await otherPage.$('#exmail-rodi-host'), null);
    const otherTabId = await worker.evaluate(async origin => (await chrome.tabs.query({ url: origin + '/*' }))[0].id, otherOrigin);
    const panel2 = await context.newPage();
    await panel2.goto(`chrome-extension://${extensionId}/panel.html?tab=${otherTabId}&origin=${encodeURIComponent(otherOrigin)}`);
    await panel2.waitForFunction(() => !document.getElementById('register').hidden);
    assert.strictEqual(await panel2.textContent('#register-origin'), otherOrigin);
    const registered = await panel2.evaluate(([origin, tabId]) => new Promise(resolve => chrome.runtime.sendMessage({ type: 'register-origin', origin, tabId }, resolve)), [otherOrigin, otherTabId]);
    assert.strictEqual(registered.ok, true, JSON.stringify(registered));
    await otherPage.waitForSelector('#exmail-rodi-host', { state: 'attached', timeout: 10000 });
    await panel2.waitForFunction(() => document.getElementById('register').hidden);
    ok('an unregistered site can be registered from the extension screen; button appears without reload');
    await panel2.close(); await otherPage.close(); other.close();

    // 서랍을 띄울 수 없는 경우의 대체 경로: 로디 화면이 요청하면 별도 창이 열려 명령을 처리합니다.
    await rodiPage.fill('#q', '');
    await rodiPage.click('#q');
    const windowOpened = context.waitForEvent('page', { timeout: 15000 });
    await worker.evaluate(async tabId => {
      await chrome.scripting.executeScript({ target: { tabId }, func: () => chrome.runtime.sendMessage({ type: 'open-window', command: '/외부메일 오늘 온 메일 요약해줘' }) });
    }, rodiTabId);
    const windowPage = await windowOpened;
    assert.ok(windowPage.url().startsWith(`chrome-extension://${extensionId}/panel.html?tab=${rodiTabId}`), windowPage.url());
    await waitPrompt(rodiPage, '#q', '제목: 오늘 예산 메일');
    ok('fallback: the extension screen opens as its own window and still fills the chat input');
    await windowPage.close();

    // 웹페이지에 넣은 스크립트는 메일 목록이나 로그인 요청을 직접 할 수 없습니다.
    const refused = await worker.evaluate(async tabId => {
      const [run] = await chrome.scripting.executeScript({ target: { tabId }, func: () => Promise.all(['rodi-mails', 'app-login', 'app-state'].map(type => new Promise(resolve => chrome.runtime.sendMessage({ type, userName: 'a', password: 'b' }, resolve)))) });
      return run.result;
    }, rodiTabId);
    assert.deepStrictEqual(refused.map(reply => reply && reply.error), ['SENDER_NOT_ALLOWED', 'SENDER_NOT_ALLOWED', 'SENDER_NOT_ALLOWED']);
    ok('scripts placed in the web page cannot ask for the mail list or send a login');

    await panel.fill('#count', '7');
    await panel.click('#refresh');
    await panel.waitForFunction(() => document.getElementById('status').classList.contains('busy') && document.getElementById('refresh').disabled);
    const outbox = path.join(bridge.stateDir, 'outbox');
    const readRequests = async () => {
      // 화면이 '진행 중'으로 바뀐 직후에는 앱이 아직 요청 파일을 쓰는 중일 수 있습니다.
      for (let i = 0; i < 100; i++) {
        const names = fs.existsSync(outbox) ? fs.readdirSync(outbox).filter(name => /^MailTransfer-Request-/.test(name)) : [];
        if (names.length) { await sleep(200); return names.map(name => JSON.parse(fs.readFileSync(path.join(outbox, name), 'utf8').replace(/^\uFEFF/, ''))); }
        await sleep(100);
      }
      return [];
    };
    let requests = await readRequests();
    assert.strictEqual(requests.length, 1);
    assert.strictEqual(requests[0].kind, 'mail-request');
    assert.strictEqual(requests[0].count, 7);
    assert.strictEqual(requests[0].sealedCredential, undefined);
    ok('"새로 불러오기" in the extension screen submits a collection request with the chosen count');
    await panel.close();
    await bridge.stop();
    fs.rmSync(path.join(internalRoot, 'stop'), { force: true });
    fs.rmSync(outbox, { recursive: true, force: true });

    bridge = await startBridge('Internal', internalRoot);
    const loginPanel = await context.newPage();
    await loginPanel.goto(`chrome-extension://${extensionId}/panel.html`);
    await loginPanel.waitForFunction(() => document.querySelectorAll('#list .mail').length === 2);
    assert.strictEqual(await loginPanel.isHidden('#login'), true);
    await loginPanel.click('#login-toggle');
    await loginPanel.fill('#user', '홍길동id');
    await loginPanel.fill('#pass', 'p@ss 한글!');
    await loginPanel.click('#login-go');
    await loginPanel.waitForFunction(() => document.getElementById('status').classList.contains('busy'));
    assert.strictEqual(await loginPanel.inputValue('#pass'), '');
    requests = await readRequests();
    assert.strictEqual(requests.length, 1);
    assert.strictEqual(requests[0].kind, 'mail-request');
    assert.ok(requests[0].sealedCredential && typeof requests[0].sealedCredential === 'object');
    const wire = JSON.stringify(requests[0]);
    assert.ok(!wire.includes('p@ss') && !wire.includes('홍길동id') && !wire.includes('\\ud64d'));
    const stored = await worker.evaluate(async () => JSON.stringify([await chrome.storage.local.get(null), await chrome.storage.session.get(null)]));
    assert.ok(!stored.includes('p@ss') && !stored.includes('홍길동'));
    ok('login typed in the extension screen leaves the PC only sealed, and is not stored');
    await loginPanel.close();
    fs.copyFileSync(path.join(tmp, 'rodi-panel.png'), path.join(ROOT, 'dist', '확장-로디패널-시험.png'));
  } finally {
    if (context) await context.close().catch(() => {});
    if (bridge) await bridge.stop().catch(() => {});
    webmail.close(); rodi.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  console.log(`PASS extension e2e: ${results.length} checks`);
})().catch(error => { console.error(error); process.exit(1); });
