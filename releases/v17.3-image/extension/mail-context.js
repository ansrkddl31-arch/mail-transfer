// EX메일 연결 · 로디 질문에 붙일 메일을 고르고 글로 만드는 순수 함수.
// 로디 화면(content script)과 테스트(node)에서 같이 씁니다. 네트워크·화면 접근 없음.
(function (root) {
  'use strict';
  const DEFAULT_QUESTION = '아래 메일을 요약해줘.';
  const MAX_COUNT = 20;
  // 로디에는 자체 "/메일"(내부 메일) 기능이 있어 겹치지 않는 말을 씁니다. 설정 화면에서 바꿀 수 있습니다.
  const DEFAULT_COMMANDS = ['/외부메일', '/ex'];

  function normalizeCommands(list) {
    const out = [];
    for (const item of Array.isArray(list) ? list : []) {
      const word = String(item || '').trim();
      if (word.length >= 2 && word.length <= 20 && !/\s/.test(word) && !out.includes(word)) out.push(word);
    }
    return out.length ? out.slice(0, 5) : DEFAULT_COMMANDS.slice();
  }

  // "/외부메일 오늘 온 메일 요약해줘", "/외부메일 3건 @김과장 회신 초안", "/ex 새로 #예산"
  function parseMailCommand(text, commands) {
    const raw = String(text || '').replace(/\u00a0/g, ' ').trim();
    const lower = raw.toLowerCase();
    const name = normalizeCommands(commands).sort((a, b) => b.length - a.length)
      .find(word => lower.startsWith(word.toLowerCase()) && (raw.length === word.length || /\s/.test(raw[word.length])));
    if (!name) return null;
    let rest = raw.slice(name.length);
    const filters = { count: 0, days: 0, dayOffset: null, sender: '', keyword: '', refresh: false };
    const take = (pattern, apply) => {
      rest = rest.replace(pattern, (...m) => { apply(m); return ' '; });
    };
    // 문법 토큰은 질문에서 지웁니다. "오늘/어제/최근 N일"은 질문 문장에도 남깁니다.
    take(/(^|\s)(새로고침|새로|최신)(?=\s|$)/g, () => { filters.refresh = true; });
    take(/(^|\s)(?:from:|보낸사람:|@)(\S+)/gi, m => { filters.sender = m[2]; });
    take(/(^|\s)#(\S+)/g, m => { filters.keyword = m[2]; });
    take(/(^|\s)"([^"]+)"/g, m => { filters.keyword = m[2]; });
    take(/(^|\s)(\d{1,3})\s*(?:건|개|통)?(?=\s|$)/g, m => { filters.count = Number(m[2]); });
    if (/(^|\s)오늘/.test(rest)) filters.dayOffset = 0;
    else if (/(^|\s)어제/.test(rest)) filters.dayOffset = 1;
    else if (/(^|\s)그제|그저께/.test(rest)) filters.dayOffset = 2;
    const recent = rest.match(/최근\s*(\d{1,2})\s*일/);
    if (recent) { filters.days = Number(recent[1]); filters.dayOffset = null; }
    else if (/이번\s*주/.test(rest)) { filters.days = 7; filters.dayOffset = null; }
    if (filters.count > MAX_COUNT) filters.count = MAX_COUNT;
    const question = rest.replace(/\s+/g, ' ').trim();
    return { question: question || DEFAULT_QUESTION, filters };
  }

  // RFC 2822 날짜("Tue, 3 Dec 2026 09:10:11 +0900")와 "2026-12-03 09:10" 형식을 읽습니다.
  function parseMailDate(value) {
    const text = String(value || '').trim();
    if (!text) return null;
    let time = Date.parse(text.replace(/\s*\([^)]*\)\s*$/, ''));
    if (Number.isNaN(time)) {
      const m = text.match(/(\d{4})[-./](\d{1,2})[-./](\d{1,2})(?:[ T](\d{1,2}):(\d{2}))?/);
      if (!m) return null;
      time = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] || 0), Number(m[5] || 0)).getTime();
    }
    return Number.isNaN(time) ? null : new Date(time);
  }

  function startOfDay(date) { return new Date(date.getFullYear(), date.getMonth(), date.getDate()); }

  function mailText(mail) {
    return [mail.subject, mail.from, mail.to, mail.body, mail.summary].map(v => String(v || '')).join('\n').toLowerCase();
  }

  function dateRange(filters, now) {
    const f = filters || {};
    const today = startOfDay(now || new Date());
    if (f.days > 0) { const from = new Date(today); from.setDate(from.getDate() - (f.days - 1)); return { from, to: null }; }
    if (f.dayOffset !== null && f.dayOffset !== undefined) {
      const from = new Date(today); from.setDate(from.getDate() - f.dayOffset);
      const to = new Date(from); to.setDate(to.getDate() + 1);
      return { from, to };
    }
    return { from: null, to: null };
  }

  // 날짜·보낸사람·키워드 조건 검사(개수 제한 없음). 패널 목록 거르기에도 씁니다.
  function matchMail(mail, filters, now) {
    const f = filters || {};
    const { from, to } = dateRange(f, now);
    const date = parseMailDate(mail.date);
    if (from && (!date || date < from)) return false;
    if (to && (!date || date >= to)) return false;
    const sender = String(f.sender || '').toLowerCase();
    if (sender && !String(mail.from || '').toLowerCase().includes(sender)) return false;
    const keyword = String(f.keyword || '').toLowerCase();
    if (keyword && !mailText(mail).includes(keyword)) return false;
    return true;
  }

  // 조건에 맞는 메일을 최근 순으로 고릅니다. 날짜 조건이 없으면 최근 메일 defaultCount건.
  function filterMails(mails, filters, now, defaultCount) {
    const f = filters || {};
    const hasDate = !!dateRange(f, now).from;
    const list = (Array.isArray(mails) ? mails : []).map((mail, index) => ({ mail, index, date: parseMailDate(mail.date) }))
      .filter(({ mail }) => matchMail(mail, f, now))
      .sort((a, b) => ((b.date ? b.date.getTime() : 0) - (a.date ? a.date.getTime() : 0)) || (a.index - b.index));
    const limit = Math.min(MAX_COUNT, f.count > 0 ? f.count : (hasDate ? MAX_COUNT : (defaultCount || 5)));
    return list.slice(0, limit).map(entry => entry.mail);
  }

  // 회신 인용·서명 아래는 질문 길이만 차지하므로 잘라냅니다.
  function cleanBody(text) {
    const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
    const out = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (/^-{2,}.*(original message|원본\s*메일|전달된\s*메일|forwarded message)/i.test(line)) break;
      // Outlook식 인용 머리글: "보낸 사람:" 다음 몇 줄 안에 "보낸 날짜:"/"Sent:"가 있으면 이전 메일입니다.
      if (out.length && /^(from|보낸\s*사람)\s*:/i.test(line) &&
          lines.slice(i + 1, i + 4).some(next => /^(sent|date|보낸\s*날짜|날짜)\s*:/i.test(next.trim()))) break;
      if (/^>/.test(line)) continue;
      out.push(lines[i].replace(/\s+$/, ''));
    }
    return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  }

  function buildPrompt(question, mails, options) {
    const opts = options || {};
    const maxChars = Math.max(2000, Number(opts.maxChars) || 12000);
    const list = Array.isArray(mails) ? mails : [];
    const q = String(question || DEFAULT_QUESTION).trim();
    if (!list.length) return q;
    const headers = list.map((mail, i) => {
      const lines = ['=== 메일 ' + (i + 1) + ' ===', '제목: ' + (mail.subject || '(제목 없음)'), '보낸사람: ' + (mail.from || '')];
      if (mail.to) lines.push('받는사람: ' + mail.to);
      if (mail.date) lines.push('날짜: ' + mail.date);
      if (Array.isArray(mail.attachments) && mail.attachments.length) lines.push('첨부: ' + mail.attachments.join(', '));
      return lines.join('\n');
    });
    const intro = q + '\n\n[참고: 외부메일 ' + list.length + '건 · EX메일에서 가져옴]';
    const fixed = intro.length + headers.reduce((n, h) => n + h.length + 10, 0);
    const budget = Math.max(200, Math.floor((maxChars - fixed) / list.length));
    const blocks = list.map((mail, i) => {
      let body = cleanBody(mail.body);
      if (!body && mail.summary) body = '(요약) ' + mail.summary;
      if (body.length > budget) body = body.slice(0, budget).replace(/\s+\S*$/, '') + ' …(이하 생략)';
      return headers[i] + '\n본문:\n' + (body || '(본문 없음)');
    });
    return intro + '\n\n' + blocks.join('\n\n');
  }

  const api = { parseMailCommand, normalizeCommands, DEFAULT_COMMANDS, parseMailDate, matchMail, filterMails, cleanBody, buildPrompt, DEFAULT_QUESTION, MAX_COUNT };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ExMailContext = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
