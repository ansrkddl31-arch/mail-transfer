// EX메일 연결 · 로디 화면 (내부 PC)
// 오른쪽 아래 "외부메일" 버튼과 패널을 띄우고, 채팅창에서 "/메일 ..." 명령을 처리합니다.
// 메일은 로디 입력창에 글로 넣기만 합니다. 보내기는 사용자가 내용을 확인하고 직접 누릅니다.
(() => {
  'use strict';
  if (window.top !== window || window.__exmailRodiLoaded) return;
  window.__exmailRodiLoaded = true;
  const C = globalThis.ExMailContext;

  const ERRORS = {
    APP_NOT_RUNNING: 'EX메일 앱이 실행 중이 아닙니다. 이 PC에서 EX메일 앱을 켜세요.',
    APP_TIMEOUT: 'EX메일 앱이 응답하지 않습니다.',
    ROLE_NOT_INTERNAL: '이 PC의 EX메일 앱이 내부 PC 역할이 아닙니다.',
    EXTENSION_NOT_ALLOWED: 'EX메일 앱이 이 확장프로그램을 허용하지 않습니다. 앱을 최신 버전으로 설치하세요.',
    APP_HTTP_404: 'EX메일 앱이 확장프로그램 연결을 지원하지 않는 버전입니다. 앱을 업데이트하세요.',
    REQUEST_ALREADY_PENDING: '이미 메일을 불러오는 중입니다.',
    RECEIVE_FOLDER_NOT_CONFIRMED: 'EX메일 앱에서 수신 폴더를 먼저 설정하세요.',
    BACKGROUND_TRANSFER_NOT_CONFIGURED: 'EX메일 앱에서 자료교환 설정을 먼저 마치세요.',
    SETUP_IN_PROGRESS: 'EX메일 앱에서 설정이 진행 중입니다. 끝난 뒤 다시 시도하세요.',
  };
  const errorText = code => ERRORS[code] || ('오류: ' + code);

  const state = {
    mails: [], selected: new Set(), info: null, settings: { maxChars: 12000, defaultCount: 5 },
    view: 'all', search: '', target: null, question: '', waiting: false,
  };

  function send(message) {
    return new Promise((resolve, reject) => {
      try {
        chrome.runtime.sendMessage(message, reply => {
          if (chrome.runtime.lastError) return reject(new Error('EXTENSION_RELOADED'));
          if (!reply || !reply.ok) return reject(new Error((reply && reply.error) || 'NO_REPLY'));
          resolve(reply);
        });
      } catch (_) { reject(new Error('EXTENSION_RELOADED')); }
    });
  }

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
  // 이미 넣은 메일 부분을 떼어 낸 질문.
  function questionFrom(text) {
    const value = String(text || '');
    const cut = value.indexOf('\n\n[참고: 외부메일');
    const question = (cut >= 0 ? value.slice(0, cut) : value).trim();
    const parsed = C.parseMailCommand(question);
    return parsed ? parsed.question : question;
  }

  // ---------- 패널 ----------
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
  .panel{position:fixed;top:16px;right:16px;bottom:16px;width:400px;max-width:calc(100vw - 32px);background:#fff;color:#1d2433;border:1px solid #cfd6e2;border-radius:12px;box-shadow:0 10px 32px rgba(0,0,0,.22);display:none;flex-direction:column;font-size:13px;overflow:hidden}
  .panel.open{display:flex}
  header{display:flex;align-items:center;gap:8px;padding:12px 14px;border-bottom:1px solid #e3e8ef;background:#f5f8fc}
  header b{font-size:15px;flex:1}
  button{font-size:13px;border:1px solid #c3ccda;background:#fff;color:#1d2433;border-radius:7px;padding:6px 10px;cursor:pointer}
  button:hover{background:#eef3fa}
  button.primary{background:#0b5cad;border-color:#0b5cad;color:#fff;font-weight:600}
  button.primary:hover{background:#094b8c}
  button:disabled{opacity:.5;cursor:default}
  .status{padding:8px 14px;color:#4a5568;border-bottom:1px solid #eef1f5;white-space:pre-wrap}
  .status.error{color:#b42318;background:#fef3f2}
  .tools{display:flex;gap:6px;padding:8px 14px;flex-wrap:wrap;border-bottom:1px solid #eef1f5}
  .tools input{flex:1 1 100%;border:1px solid #c3ccda;border-radius:7px;padding:7px 9px;font-size:13px}
  .chip[aria-pressed="true"]{background:#e0ecfa;border-color:#0b5cad;color:#0b5cad;font-weight:600}
  .list{flex:1;overflow:auto}
  .mail{display:flex;gap:8px;padding:9px 14px;border-bottom:1px solid #f0f2f5;cursor:pointer;align-items:flex-start}
  .mail:hover{background:#f7f9fc}
  .mail input{margin-top:3px}
  .mail .s{font-weight:600;overflow:hidden;text-overflow:ellipsis;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
  .mail .m{color:#667085;font-size:12px;margin-top:2px}
  .mail .p{color:#475467;font-size:12px;margin-top:4px;white-space:pre-wrap;display:none;max-height:180px;overflow:auto;background:#f8fafc;border-radius:6px;padding:6px}
  .mail.preview .p{display:block}
  .empty{padding:24px 14px;color:#667085;text-align:center}
  footer{display:flex;gap:8px;align-items:center;padding:10px 14px;border-top:1px solid #e3e8ef;background:#f5f8fc}
  footer span{flex:1;color:#4a5568}
  .hint{padding:6px 14px 10px;color:#667085;font-size:12px;background:#f5f8fc}
</style>
<button class="launch" type="button">✉ 외부메일</button>
<div class="panel" role="dialog" aria-label="외부메일">
  <header><b>외부메일</b><button class="refresh" type="button">새로 불러오기</button><button class="close" type="button" aria-label="닫기">✕</button></header>
  <div class="status" role="status"></div>
  <div class="tools">
    <input class="search" type="search" placeholder="제목·보낸사람·본문 검색">
    <button class="chip" data-view="all" aria-pressed="true">전체</button>
    <button class="chip" data-view="today" aria-pressed="false">오늘</button>
    <button class="chip" data-view="yesterday" aria-pressed="false">어제</button>
    <button class="chip" data-view="week" aria-pressed="false">최근 7일</button>
  </div>
  <div class="list"></div>
  <footer><span class="count">선택 0건</span><button class="copy" type="button">복사</button><button class="insert primary" type="button">로디 입력창에 넣기</button></footer>
  <div class="hint">채팅창에 <b>/메일 오늘 온 메일 요약해줘</b>처럼 입력하고 Enter를 누르면 메일을 골라 넣습니다. <b>/메일 새로</b>는 외부에서 새로 가져옵니다. 넣은 뒤 내용을 확인하고 직접 보내세요.</div>
</div>`;
  const $ = selector => shadow.querySelector(selector);
  const panel = $('.panel');

  function setStatus(text, isError) {
    const el = $('.status');
    el.textContent = text;
    el.classList.toggle('error', !!isError);
  }
  function describe(info) {
    if (!info) return '';
    const parts = [];
    parts.push(info.updatedAt ? `마지막 수신 ${info.updatedAt} · ${state.mails.length}건` : `받은 메일 ${state.mails.length}건`);
    if (info.busy) parts.push('외부에서 메일을 불러오는 중…');
    if (info.loginNeeded) parts.push('외부 웹메일 로그인이 필요합니다. 외부 PC 브라우저에서 웹메일에 로그인해 두세요.');
    return parts.join('\n');
  }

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
  function selectedMails() { return state.mails.filter(mail => state.selected.has(mail.id)); }

  function render() {
    const list = $('.list');
    list.replaceChildren();
    const mails = visibleMails();
    if (!mails.length) {
      const empty = document.createElement('div');
      empty.className = 'empty';
      empty.textContent = state.mails.length ? '조건에 맞는 메일이 없습니다.' : '받은 메일이 없습니다. "새로 불러오기"를 누르세요.';
      list.append(empty);
    }
    for (const mail of mails) {
      const row = document.createElement('div');
      row.className = 'mail';
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = state.selected.has(mail.id);
      box.addEventListener('click', event => { event.stopPropagation(); toggle(mail.id, box.checked); });
      const text = document.createElement('div');
      text.style.minWidth = '0';
      const subject = document.createElement('div');
      subject.className = 's';
      subject.textContent = mail.subject || '(제목 없음)';
      const meta = document.createElement('div');
      meta.className = 'm';
      meta.textContent = [mail.from, mail.date, mail.attachments && mail.attachments.length ? '첨부 ' + mail.attachments.length : ''].filter(Boolean).join(' · ');
      const preview = document.createElement('div');
      preview.className = 'p';
      preview.textContent = C.cleanBody(mail.body).slice(0, 3000) || mail.summary || '(본문 없음)';
      text.append(subject, meta, preview);
      row.append(box, text);
      row.addEventListener('click', () => row.classList.toggle('preview'));
      list.append(row);
    }
    $('.count').textContent = `선택 ${state.selected.size}건`;
    for (const chip of shadow.querySelectorAll('.chip')) chip.setAttribute('aria-pressed', String(chip.dataset.view === state.view));
    $('.refresh').disabled = !!(state.info && state.info.busy);
  }
  function toggle(id, on) {
    if (on) state.selected.add(id); else state.selected.delete(id);
    $('.count').textContent = `선택 ${state.selected.size}건`;
  }

  async function loadMails() {
    const reply = await send({ type: 'rodi-mails' });
    state.info = reply.data;
    state.mails = Array.isArray(reply.data.mails) ? reply.data.mails : [];
    const ids = new Set(state.mails.map(mail => mail.id));
    for (const id of [...state.selected]) if (!ids.has(id)) state.selected.delete(id);
    render();
    return reply.data;
  }

  async function openPanel() {
    panel.classList.add('open');
    try {
      const hello = await send({ type: 'rodi-hello' });
      state.settings = hello.settings || state.settings;
      if (hello.data.role !== 'Internal') { setStatus(errorText('ROLE_NOT_INTERNAL'), true); return; }
      const info = await loadMails();
      setStatus(describe(info));
    } catch (error) {
      setStatus(errorText(error.message), true);
    }
  }

  // 외부에 새로 요청하고 결과가 들어올 때까지 기다립니다(자료교환 왕복).
  async function refreshAndWait() {
    if (state.waiting) return false;
    state.waiting = true;
    try {
      const before = state.info ? state.info.updatedAt : '';
      await send({ type: 'rodi-refresh', count: undefined });
      setStatus('외부 PC에 메일을 요청했습니다. 자료교환으로 받아올 때까지 기다립니다…');
      const deadline = Date.now() + 15 * 60 * 1000;
      while (Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 3000));
        const info = await loadMails();
        if (!info.busy) {
          if (info.updatedAt && info.updatedAt !== before) { setStatus(describe(info)); return true; }
          setStatus((info.status || '메일을 새로 받지 못했습니다.') + (info.loginNeeded ? '\n' + describe(info) : ''), true);
          return false;
        }
        setStatus('외부에서 메일을 불러오는 중… ' + (info.status || ''));
      }
      setStatus('기다리는 시간이 지났습니다. EX메일 앱에서 진행 상태를 확인하세요.', true);
      return false;
    } catch (error) {
      setStatus(errorText(error.message), true);
      return false;
    } finally {
      state.waiting = false;
      render();
    }
  }

  function insertSelected(target, question) {
    const input = target && target.isConnected ? target : guessInput();
    const mails = selectedMails();
    if (!input) { setStatus('로디 입력창을 찾지 못했습니다. 입력창을 한 번 클릭한 뒤 다시 누르세요.', true); return false; }
    if (!mails.length) { setStatus('넣을 메일을 선택하세요.', true); return false; }
    const q = question || questionFrom(readInput(input)) || C.DEFAULT_QUESTION;
    writeInput(input, C.buildPrompt(q, mails, { maxChars: state.settings.maxChars }));
    state.target = input;
    setStatus(`메일 ${mails.length}건을 입력창에 넣었습니다. 내용을 확인하고 직접 보내세요.`);
    return true;
  }

  async function runCommand(input, text) {
    const command = C.parseMailCommand(text);
    if (!command) return;
    state.target = input;
    state.question = command.question;
    panel.classList.add('open');
    setStatus('메일을 확인하는 중…');
    try {
      const hello = await send({ type: 'rodi-hello' });
      state.settings = hello.settings || state.settings;
      if (hello.data.role !== 'Internal') { setStatus(errorText('ROLE_NOT_INTERNAL'), true); return; }
      await loadMails();
      if (command.filters.refresh && !(await refreshAndWait())) return;
      const picked = C.filterMails(state.mails, command.filters, new Date(), state.settings.defaultCount);
      if (!picked.length) {
        setStatus('조건에 맞는 메일이 없습니다. 목록에서 직접 고르거나 "/메일 새로"로 새로 받아 오세요.', true);
        return;
      }
      state.selected = new Set(picked.map(mail => mail.id));
      render();
      insertSelected(input, command.question);
    } catch (error) {
      setStatus(errorText(error.message), true);
    }
  }

  // ---------- 이벤트 ----------
  $('.launch').addEventListener('click', () => (panel.classList.contains('open') ? panel.classList.remove('open') : openPanel()));
  $('.close').addEventListener('click', () => panel.classList.remove('open'));
  $('.refresh').addEventListener('click', () => refreshAndWait());
  $('.search').addEventListener('input', event => { state.search = event.target.value; render(); });
  for (const chip of shadow.querySelectorAll('.chip')) chip.addEventListener('click', () => { state.view = chip.dataset.view; render(); });
  $('.insert').addEventListener('click', () => insertSelected(state.target, ''));
  $('.copy').addEventListener('click', async () => {
    const mails = selectedMails();
    if (!mails.length) { setStatus('복사할 메일을 선택하세요.', true); return; }
    const input = state.target && state.target.isConnected ? state.target : guessInput();
    const q = (input && questionFrom(readInput(input))) || C.DEFAULT_QUESTION;
    try { await navigator.clipboard.writeText(C.buildPrompt(q, mails, { maxChars: state.settings.maxChars })); setStatus(`메일 ${mails.length}건을 복사했습니다. 입력창에 붙여넣으세요.`); }
    catch (_) { setStatus('클립보드에 복사하지 못했습니다.', true); }
  });

  document.addEventListener('focusin', event => {
    const el = event.composedPath ? event.composedPath()[0] : event.target;
    if (isEditable(el) && !host.contains(el)) lastEditable = editableRoot(el);
  }, true);

  // 로디가 Enter로 보내기 전에 "/메일" 명령만 가로챕니다. 한글 조합 중 Enter는 건드리지 않습니다.
  window.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey || event.isComposing || event.keyCode === 229) return;
    const el = editableRoot(event.composedPath ? event.composedPath()[0] : event.target);
    if (!isEditable(el) || host.contains(el)) return;
    const text = readInput(el);
    if (!C.parseMailCommand(text)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    event.stopPropagation();
    runCommand(el, text);
  }, true);

  (document.body || document.documentElement).append(host);
})();
