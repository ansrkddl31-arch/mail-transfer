// EX메일 연결 · 로디 화면에 넣는 부분 (내부 PC)
// 이 파일이 하는 일은 세 가지뿐입니다.
//   1. 오른쪽 아래 "✉ 외부메일" 버튼과, 확장프로그램 화면(panel.html)을 담는 서랍.
//   2. 채팅창의 "/외부메일 ..." 명령을 로디가 보내기 전에 가로채 확장프로그램 화면에 넘기기.
//   3. 확장프로그램 화면이 고른 메일을 로디 입력창에 글로 넣기(보내기는 사용자가 직접).
// 메일 목록·로그인·불러오기는 로디 페이지가 들여다볼 수 없는 확장프로그램 화면 안에서 합니다.
(() => {
  'use strict';
  if (window.top !== window || window.__exmailRodiLoaded) return;
  window.__exmailRodiLoaded = true;
  const C = globalThis.ExMailContext;
  let commands = C.DEFAULT_COMMANDS.slice();
  // 확장프로그램을 새로 설치·새로고침하면 이전에 넣어 둔 이 스크립트는 연결이 끊깁니다.
  // 끊긴 쪽은 아무것도 가로채지 않고, 새로 들어온 쪽이 이전 버튼을 치웁니다.
  const alive = () => { try { return !!(chrome.runtime && chrome.runtime.id); } catch (_) { return false; } };
  const stale = document.getElementById('exmail-rodi-host');
  if (stale) stale.remove();

  function send(message) {
    return new Promise(resolve => {
      try {
        chrome.runtime.sendMessage(message, reply => { void chrome.runtime.lastError; resolve(reply || null); });
      } catch (_) { resolve(null); }
    });
  }
  try {
    chrome.storage.local.get(['commands'], saved => { void chrome.runtime.lastError; commands = C.normalizeCommands(saved && saved.commands); updateLabel(); });
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes.commands) { commands = C.normalizeCommands(changes.commands.newValue); updateLabel(); }
    });
  } catch (_) {}

  // ---------- 로디 입력창 ----------
  function isEditable(el) {
    return !!el && (el instanceof HTMLTextAreaElement ||
      (el instanceof HTMLInputElement && /^(text|search|)$/i.test(el.type)) || el.isContentEditable);
  }
  function editableRoot(el) {
    if (!el || !el.isContentEditable) return el;
    let node = el;
    while (node.parentElement && node.parentElement.isContentEditable) node = node.parentElement;
    return node;
  }
  function visible(el) {
    const r = el.getBoundingClientRect();
    const c = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && c.visibility !== 'hidden' && c.display !== 'none';
  }
  let lastEditable = null;
  function guessInput() {
    if (lastEditable && lastEditable.isConnected && visible(lastEditable)) return lastEditable;
    const candidates = [...document.querySelectorAll('textarea,[contenteditable="true"],[contenteditable=""],input[type="text"]')]
      .filter(el => !host.contains(el) && visible(el) && !el.disabled && !el.readOnly)
      .map(el => ({ el: editableRoot(el), area: el.getBoundingClientRect().width * el.getBoundingClientRect().height }))
      .sort((a, b) => (b.el instanceof HTMLTextAreaElement || b.el.isContentEditable) - (a.el instanceof HTMLTextAreaElement || a.el.isContentEditable) || b.area - a.area);
    return candidates.length ? candidates[0].el : null;
  }
  function readInput(el) { return el.isContentEditable ? el.innerText : el.value; }
  function writeInput(el, text) {
    el.focus();
    if (el.isContentEditable) {
      const range = document.createRange();
      range.selectNodeContents(el);
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      // 편집기(React, ProseMirror 등)가 알아채도록 실제 입력처럼 넣습니다.
      if (!document.execCommand('insertText', false, text)) {
        el.textContent = text;
        el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
      }
    } else {
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, text);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      el.setSelectionRange(text.length, text.length);
    }
  }
  // 입력창에 이미 있는 글에서 질문만 떼어 냅니다(앞서 넣은 메일과 명령어는 뺌).
  function questionFrom(text) {
    const value = String(text || '');
    const cut = value.indexOf('\n\n[참고: 외부메일');
    const question = (cut >= 0 ? value.slice(0, cut) : value).trim();
    const parsed = C.parseMailCommand(question, commands);
    return parsed ? parsed.question : question;
  }

  // ---------- 버튼과 서랍 ----------
  const host = document.createElement('div');
  host.id = 'exmail-rodi-host';
  host.style.cssText = 'all:initial;position:fixed;z-index:2147483646;';
  const shadow = host.attachShadow({ mode: 'closed' });
  shadow.innerHTML = `
<style>
  :host{all:initial}
  *{box-sizing:border-box;font-family:'Malgun Gothic','맑은 고딕',system-ui,sans-serif}
  .launch{position:fixed;right:20px;bottom:96px;border:0;border-radius:22px;padding:10px 16px;background:#0b5cad;color:#fff;font-size:14px;font-weight:600;box-shadow:0 4px 14px rgba(0,0,0,.25);cursor:pointer}
  .launch:hover{background:#094b8c}
  .drawer{position:fixed;top:12px;right:12px;bottom:12px;width:430px;max-width:calc(100vw - 24px);background:#fff;border:1px solid #cfd6e2;border-radius:12px;box-shadow:0 10px 32px rgba(0,0,0,.22);display:none;overflow:hidden}
  .drawer.open{display:block}
  .drawer iframe{width:100%;height:100%;border:0;display:block}
  .toast{position:fixed;right:20px;bottom:150px;max-width:360px;background:#1d2433;color:#fff;border-radius:10px;padding:10px 14px;font-size:13px;line-height:1.5;box-shadow:0 6px 20px rgba(0,0,0,.3);display:none;white-space:pre-wrap}
  .toast.show{display:block}
  .toast.error{background:#b42318}
</style>
<button class="launch" type="button">✉ 외부메일</button>
<div class="drawer" role="dialog" aria-label="외부메일"></div>
<div class="toast" role="status"></div>`;
  const $ = selector => shadow.querySelector(selector);
  const drawer = $('.drawer');
  function updateLabel() { $('.launch').title = `채팅창에 "${commands[0]} 오늘 온 메일 요약해줘" 처럼 입력해도 됩니다.`; }
  updateLabel();

  let toastTimer = 0;
  function toast(text, isError) {
    const el = $('.toast');
    el.textContent = text;
    el.className = 'toast show' + (isError ? ' error' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.className = 'toast'; }, isError ? 9000 : 5000);
  }

  // 확장프로그램 화면은 로디 페이지 안의 서랍(iframe)으로 띄웁니다. 사이트 정책이 막으면 별도 창으로 엽니다.
  let frame = null, frameReady = false, frameBlocked = false, readyWaiters = [];
  function waitReady(ms) {
    if (frameReady) return Promise.resolve(true);
    return new Promise(resolve => {
      const done = value => { clearTimeout(timer); readyWaiters = readyWaiters.filter(f => f !== done); resolve(value); };
      const timer = setTimeout(() => done(false), ms);
      readyWaiters.push(done);
    });
  }
  async function openPanel(command) {
    if (!alive()) {
      toast('확장프로그램이 새로 설치됐습니다. 이 페이지를 새로고침(F5)해 주세요.', true);
      return;
    }
    if (!frameBlocked) {
      if (!frame) {
        frame = document.createElement('iframe');
        frame.title = '외부메일';
        frame.src = chrome.runtime.getURL('panel.html');
        drawer.append(frame);
      }
      drawer.classList.add('open');
      if (await waitReady(3000)) {
        send({ type: 'exmail-panel', to: 'embedded', shown: true, command: command || '' });
        return;
      }
      frameBlocked = true;
      drawer.classList.remove('open');
      frame.remove();
      frame = null;
    }
    const reply = await send({ type: 'open-window', command: command || '' });
    if (!reply || !reply.ok) toast('EX메일 화면을 열지 못했습니다. 브라우저 도구 모음의 EX메일 아이콘을 눌러 주세요.', true);
  }
  function closePanel() {
    if (!drawer.classList.contains('open')) return;
    drawer.classList.remove('open');
    // 닫혀 있는 동안에는 화면이 앱 상태를 묻지 않게 합니다.
    if (alive()) send({ type: 'exmail-panel', to: 'embedded', shown: false });
  }

  function insertMails(message) {
    const input = guessInput();
    const mails = Array.isArray(message.mails) ? message.mails : [];
    if (!input) return { ok: false, error: 'INPUT_NOT_FOUND' };
    if (!mails.length) return { ok: false, error: 'NO_MAILS' };
    const question = String(message.question || '') || questionFrom(readInput(input)) || C.DEFAULT_QUESTION;
    writeInput(input, C.buildPrompt(question, mails, { maxChars: message.maxChars }));
    lastEditable = input;
    if (message.close) closePanel();
    toast(`메일 ${mails.length}건을 입력창에 넣었습니다.\n내용을 확인하고 직접 보내세요.`);
    return { ok: true, count: mails.length };
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || sender.id !== chrome.runtime.id || typeof message.type !== 'string') return false;
    if (message.type === 'exmail-panel-ready') {
      frameReady = true;
      for (const done of readyWaiters.slice()) done(true);
    } else if (message.type === 'exmail-close') {
      closePanel();
    } else if (message.type === 'exmail-ping') {
      sendResponse({ ok: true });
    } else if (message.type === 'exmail-insert') {
      sendResponse(insertMails(message));
    }
    return false;
  });

  $('.launch').addEventListener('click', () => (drawer.classList.contains('open') ? closePanel() : openPanel('')));

  document.addEventListener('focusin', event => {
    const el = event.composedPath ? event.composedPath()[0] : event.target;
    if (isEditable(el) && !host.contains(el)) lastEditable = editableRoot(el);
  }, true);

  // ---------- 명령 가로채기 ----------
  // 로디가 Enter로 보내기 전에 명령만 가로챕니다. 한글은 마지막 글자가 조합 중일 때 Enter가 눌리므로
  // (keyCode 229) 그 경우에도 가로채고, 글자가 확정된 뒤에 입력창을 다시 읽습니다.
  // 같은 Enter 한 번에 이벤트가 여러 개 옵니다(조합 확정 뒤의 keydown, keypress, keyup). 잠깐 동안 같은 글에 대해서만 막습니다.
  let blockUntil = 0, blockedText = '';
  const repeated = el => Date.now() < blockUntil && readInput(el).trim() === blockedText;
  const arm = el => { blockUntil = Date.now() + 400; blockedText = readInput(el).trim(); };
  const isEnter = event => event.key === 'Enter' || event.code === 'Enter' || event.code === 'NumpadEnter';
  function commandTarget(event) {
    if (!alive() || !host.isConnected) return null;
    const el = editableRoot(event.composedPath ? event.composedPath()[0] : event.target);
    if (!isEditable(el) || host.contains(el)) return null;
    return C.parseMailCommand(readInput(el), commands) ? el : null;
  }
  function stop(event) {
    event.preventDefault();
    event.stopImmediatePropagation();
    event.stopPropagation();
  }
  function runCommand(el) {
    const text = readInput(el);
    if (!C.parseMailCommand(text, commands)) return;
    lastEditable = el;
    openPanel(text);
  }
  window.addEventListener('keydown', event => {
    if (!isEnter(event) || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
    const el = commandTarget(event);
    if (!el) return;
    stop(event);
    if (repeated(el)) return; // 조합 확정 뒤에 한 번 더 오는 Enter
    arm(el);
    if (event.isComposing || event.keyCode === 229) setTimeout(() => { arm(el); runCommand(el); }, 80);
    else runCommand(el);
  }, true);
  // keypress·keyup으로 보내는 화면도 있으므로, 방금 가로챈 Enter의 나머지 이벤트를 막습니다.
  for (const type of ['keypress', 'keyup']) {
    window.addEventListener(type, event => {
      if (isEnter(event) && Date.now() < blockUntil && alive()) stop(event);
    }, true);
  }
  window.addEventListener('submit', event => {
    const form = event.target;
    if (!alive() || !host.isConnected || !form || !form.querySelectorAll) return;
    const el = [...form.querySelectorAll('textarea,input[type="text"],[contenteditable]')]
      .map(editableRoot).find(node => isEditable(node) && C.parseMailCommand(readInput(node), commands));
    if (!el) return;
    stop(event);
    if (repeated(el)) return;
    arm(el);
    runCommand(el);
  }, true);

  (document.body || document.documentElement).append(host);
})();
