// 자동 생성 파일: build-extension.py가 program/Collector.ps1에서 만듭니다. 직접 고치지 마세요.
// 각 함수는 사용자의 mail.ex.co.kr 탭(MAIN world)에서 chrome.scripting으로 실행됩니다.
function exmailPageStatus() {
function mailLoginErrorCode(text){text=String(text||'').replace(/\s+/g,'');
  if(new RegExp("(?:아이디|비밀번호|암호|패스워드).{0,60}(?:틀렸|틀립니다|잘못되|잘못됐|일치하지않|불일치|올바르지않|정확하지않|맞지않|바르지않|다릅니다)|(?:invalid|incorrect|wrong).{0,35}(?:password|credentials|username)|(?:password|credentials|username).{0,35}(?:invalid|incorrect|wrong|doesnotmatch|mismatch)","i").test(text))return "LOGIN_INVALID_CREDENTIALS";
  if(new RegExp("(?:계정|아이디).{0,30}(?:잠겼|잠겨있|잠금상태|잠금처리되|잠금되었습니다|잠금됐|차단되었습니다|차단됐|차단되어있)|account(?:is|was|hasbeen)?(?:currently|temporarily)?(?:locked|disabled)","i").test(text))return "LOGIN_ACCOUNT_LOCKED";
  if(new RegExp("로그인.{0,30}(?:실패했|실패하|실패입니다)|login.{0,30}(?:failed|failure)","i").test(text))return "LOGIN_FAILED";
  if(new RegExp("세션.{0,30}(?:타임아웃|만료되)|session.{0,30}(?:timeout|expired)","i").test(text))return "WEBMAIL_SESSION_EXPIRED";
  return null;
}
function readMailLoginStatus() {
  function visible(element){const r=element.getBoundingClientRect();for(let n=element;n;n=n.parentElement){const c=n.ownerDocument.defaultView.getComputedStyle(n);if(c.display==='none'||c.visibility==='hidden')return false;}return r.width>0&&r.height>0;}
  if(location.protocol!=='https:'||location.hostname!=='mail.ex.co.kr')return {ready:false,reason:'WRONG_ORIGIN'};
  const docs=[document];
  for(let i=0;i<docs.length&&i<10;i++)for(const frame of docs[i].querySelectorAll('iframe,frame')){try{const d=frame.contentDocument;if(d&&d.location.origin===location.origin&&!docs.includes(d))docs.push(d)}catch(_){}}
  for(const d of docs){
    for(const modal of d.querySelectorAll('.x-window,[role="dialog"],[role="alertdialog"],.modal')){
      if(!visible(modal))continue;const code=mailLoginErrorCode(modal.textContent);if(code)return {ready:false,errorCode:code,reason:'VISIBLE_AUTH_ERROR'};
    }
  }
  if(!/^\/mail\/mainframe\/?$/.test(location.pathname)){
    let text='';if(document.body){const walk=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);let node;while((node=walk.nextNode())&&text.length<20000){const p=node.parentElement;if(p&&!p.closest('script,style,noscript,textarea,input,a,button,select,option')&&visible(p))text+=' '+node.textContent;}}
    return {ready:false,errorCode:mailLoginErrorCode(text),reason:'LOGIN_PAGE'};
  }
  if(document.readyState!=='complete')return {ready:false,reason:'PAGE_LOADING'};
  for(const d of docs){
    const controls=[...d.querySelectorAll('a,button,input[type="button"],input[type="submit"],[role="button"]')];
    const text=e=>String(e.value||e.getAttribute('aria-label')||e.textContent||'').replace(/\s+/g,'').trim();
    const logout=controls.some(e=>visible(e)&&(/^로그아웃$/.test(text(e))||/\/logout(?:[/?#]|$)/i.test(e.getAttribute('href')||'')));
    const inbox=[...d.querySelectorAll('.x-tree-action-id-1 a,.x-tree-node-text,.x-tree-node-anchor,[role="treeitem"],a,button')].some(e=>visible(e)&&/^받은메일함(?:\(?\d+\)?)?$/.test(text(e)));
    const compose=controls.some(e=>visible(e)&&/^메일쓰기$/.test(text(e)));
    if(logout&&(inbox||compose))return {ready:true,reason:'AUTHENTICATED_MAIL_SHELL'};
    // Preserve support for the previously validated Ext tree even without a logout control.
    if([...d.querySelectorAll('.x-tree-action-id-1 a')].some(e=>visible(e)&&/^받은메일함(?:\(?\d+\)?)?$/.test(text(e))))return {ready:true,reason:'AUTHENTICATED_INBOX_TREE'};
  }
  return {ready:false,reason:'MAIL_SHELL_NOT_READY'};
}
return readMailLoginStatus();
}
function exmailPageKeepAlive() {
return (function(){
  if(location.protocol!=='https:'||location.hostname!=='mail.ex.co.kr')return {code:'LOGIN_REQUIRED'};
  if(location.pathname==='/login')return {code:'LOGIN_REQUIRED'};
  function vis(e){const r=e.getBoundingClientRect();const c=getComputedStyle(e);return r.width>0&&r.height>0&&c.display!=='none'&&c.visibility!=='hidden'&&!e.disabled;}
  const label=e=>String(e.getAttribute('aria-label')||e.getAttribute('title')||e.value||e.textContent||'').replace(/\s+/g,'');
  const controls=[...document.querySelectorAll('button,a,input[type="button"],input[type="submit"],[role="button"]')];
  const extend=controls.filter(e=>{
    if(!vis(e)||! /^(사용연장|시간연장|세션연장|연장하기|로그인연장|시간늘리기)$/.test(label(e)))return false;
    if(e.tagName==='A'){const box=e.closest('.x-window,[role="dialog"],[role="alertdialog"],.modal');if(!box||!/(로그아웃|세션|남은시간)/.test(box.textContent.replace(/\s+/g,'')))return false;}
    return true;
  });
  if(extend.length>1)return {code:'SESSION_EXTENSION_NOT_UNIQUE'};
  let clicked=false;
  if(extend.length){try{extend[0].click();clicked=true;}catch(_){}}
  return {clicked:clicked,extendControls:extend.length};
})();
}
async function exmailPageOpenInbox() {
// Called only with credentials already decrypted in memory on the external PC.
// One login click. The human must complete the biometric second factor.
function submitMailLogin(userId,password) {
  const fail=(code,details)=>({ok:false,code,...(details?{details}:{})});
  if(location.protocol!=='https:'||location.hostname!=='mail.ex.co.kr'||location.pathname!=='/login')return fail('LOGIN_PAGE_REQUIRED');
  const visible=element=>{
    const r=element.getBoundingClientRect();
    const c=getComputedStyle(element);
    return r.width>0&&r.height>0&&c.display!=='none'&&c.visibility!=='hidden'&&!element.disabled;
  };
  const norm=value=>String(value||'').replace(/\s+/g,' ').trim();
  const passwords=[];
  for(const element of document.querySelectorAll('input[type="password"]'))if(visible(element))passwords.push(element);
  if(passwords.length!==1)return fail('ONE_PASSWORD_FIELD_REQUIRED');
  const pass=passwords[0];
  const scope=pass.form||document;
  const users=[];
  for(const element of scope.querySelectorAll('input')) {
    if(!/^(text|email)$/.test(element.type)||!visible(element)||element.readOnly)continue;
    if(element.compareDocumentPosition(pass)&Node.DOCUMENT_POSITION_FOLLOWING)users.push(element);
  }
  if(users.length!==1)return fail('ONE_USERNAME_FIELD_REQUIRED');
  // Use all explicit labels, including spaced text and image-only login buttons.
  // A child and its clickable wrapper are one physical button, not two choices.
  const candidates=[];
  const isLoginLabel=value=>/^(로그인|login|signin)$/i.test(norm(value).replace(/\s/g,''));
  let examined=0;
  for(const element of document.querySelectorAll('button,a,input[type="submit"],input[type="button"],input[type="image"],img,[role="button"],[onclick],div,span,p,li,label')) {
    if(!visible(element))continue;
    const form=element.closest('form');
    if(pass.form&&form&&form!==pass.form)continue;
    examined++;
    const labels=[element.getAttribute('aria-label'),element.getAttribute('alt'),element.getAttribute('title'),element.textContent];
    if(element.matches('input[type="submit"],input[type="button"],input[type="image"]'))labels.push(element.value);
    let matches=labels.some(isLoginLabel);
    if(!matches&&element.matches('img,input[type="image"]')) {
      const filename=(element.getAttribute('src')||'').split(/[?#]/)[0].split('/').pop();
      matches=/^(?:(?:bt|btn|button)[_-]?)?login(?:[_-]?(?:btn|button|on|off|over|out|normal|hover|[0-9]+))*\.(?:gif|png|svg|webp|jpe?g)$/i.test(filename);
    }
    if(!matches) {
      // Some portals use a styled DIV with an attached event listener, not a button.
      const names=(element.id+' '+String(element.className||'')).split(/\s+/);
      matches=names.some(name=>/^(?:(?:bt|btn|button)[_-]?login|login[_-]?(?:btn|button|submit))$/i.test(name));
    }
    if(!matches) {
      const action=element.getAttribute('onclick')||(/^javascript:/i.test(element.getAttribute('href')||'')?element.getAttribute('href'):'');
      const calls=action.match(/[A-Za-z_$][\w$]*\s*(?=\()/g)||[];
      matches=calls.some(call=>/^(?:(?:go|do|fn|check|proc|submit)[_-]?)?login(?:[_-]?(?:submit|action|check|process))?$/i.test(call.trim()));
    }
    if(!matches)continue;
    const target=element.closest('button,a,input,[role="button"],[onclick]')||element;
    if(visible(target)&&!candidates.includes(target))candidates.push(target);
  }
  const buttons=[];
  for(const target of candidates) {
    // Clicking the inner target also bubbles to its wrapper's normal handler.
    if(!candidates.some(other=>other!==target&&target.contains(other)))buttons.push(target);
  }
  let buttonStrategy='explicit-login-control';
  if(buttons.length===0&&pass.form) {
    const submitters=[];
    for(const control of document.querySelectorAll('button,input')) {
      if(control.form===pass.form&&/^(submit|image)$/.test(control.type)&&visible(control))submitters.push(control);
    }
    if(submitters.length===1){buttons.push(submitters[0]);buttonStrategy='credential-form-submit-control';}
  }
  const buttonDetails={visibleControls:examined,matchedTargets:candidates.length,distinctButtons:buttons.length,strategy:buttonStrategy};
  if(buttons.length!==1)return fail('ONE_LOGIN_BUTTON_REQUIRED',buttonDetails);
  const biometric=[];
  for(const radio of scope.querySelectorAll('input[type="radio"]')) {
    let label='';
    for(const item of radio.labels||[])label+=' '+item.textContent;
    if(!label.trim()) {
      let sibling=radio.nextSibling;
      for(let i=0;sibling&&i<3;i++,sibling=sibling.nextSibling) {
        if(sibling.nodeType===1&&sibling.matches('input'))break;
        label+=' '+sibling.textContent;
      }
    }
    if(/생체\s*인증/.test(label)&&!/OTP|카톡/i.test(label)&&visible(radio))biometric.push(radio);
  }
  if(biometric.length!==1)return fail('BIOMETRIC_OPTION_NOT_IDENTIFIED');
  userId=norm(userId).replace(/@ex\.co\.kr$/i,'');
  if(!userId||typeof password!=='string'||!password)return fail('CREDENTIALS_REQUIRED');
  // Validate the credential fields and biometric choice before filling the form.
  if(!biometric[0].checked)biometric[0].click();
  const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;
  for(const [element,value] of [[users[0],userId],[pass,password]]) {
    setter.call(element,value);
    element.dispatchEvent(new Event('input',{bubbles:true}));
    element.dispatchEvent(new Event('change',{bubbles:true}));
  }
  if(!biometric[0].checked||users[0].value!==userId||pass.value!==password)return fail('LOGIN_FORM_CHANGED');
  password='';
  buttons[0].click();
  return {ok:true,state:'AWAITING_BIOMETRIC',details:buttonDetails};
}
async function openReceivedInbox() {
  if(location.protocol!=='https:'||location.hostname!=='mail.ex.co.kr'||location.pathname!=='/mail/mainframe')return {ok:false,code:'AUTHENTICATED_MAIL_PAGE_REQUIRED'};
  const deadline=Date.now()+12000;let target=null;
  const visible=e=>{const r=e.getBoundingClientRect();for(let n=e;n;n=n.parentElement){const c=getComputedStyle(n);if(c.display==='none'||c.visibility==='hidden')return false;}return r.width>0&&r.height>0;};
  const inbox=e=>/^받은메일함(?:\(?\d+\)?)?$/.test(String(e.textContent||e.getAttribute('aria-label')||'').replace(/\s+/g,''));
  do {
    const anchors=[...document.querySelectorAll('.x-tree-action-id-1 a,.x-tree-node-anchor,.x-tree-node-text,[role="treeitem"],nav a,aside a,.x-tree-view a,.x-tree-panel a,.x-tree-node a')].filter(e=>visible(e)&&inbox(e));
    if(anchors.length){target=anchors[0].closest('a')||anchors[0].querySelector('a')||anchors[0].closest('[role="treeitem"]')||anchors[0];break;}
    await new Promise(resolve=>setTimeout(resolve,200));
  }while(Date.now()<deadline);
  if(!target)return {ok:false,code:'RECEIVED_INBOX_LINK_NOT_FOUND'};
  const options={bubbles:true,cancelable:true,view:window,button:0};
  for(const type of ['mousedown','mouseup','click'])target.dispatchEvent(new MouseEvent(type,{...options,buttons:type==='mousedown'?1:0}));
  do {
    const row=target.closest('.x-tree-action-id-1,.x-tree-node-el,.x-tree-node,[role="treeitem"]');
    const selected=!!(row&&(row.matches('.x-tree-selected,.x-tree-node-selected,[aria-selected="true"]')||row.querySelector('.x-tree-selected,.x-tree-node-selected,[aria-selected="true"]')));
    const activeInbox=[...document.querySelectorAll('.x-tab-strip-active,[role="tab"][aria-selected="true"]')].some(e=>visible(e)&&inbox(e));
    const header=[...document.querySelectorAll('.x-grid3-hd-subject,[data-columnid="subject"],[role="columnheader"]')].some(e=>visible(e)&&(e.matches('.x-grid3-hd-subject,[data-columnid="subject"]')||String(e.textContent).trim()==='제목'));
    if((selected||activeInbox)&&header)return {ok:true,state:'RECEIVED_INBOX_READY'};
    await new Promise(resolve=>setTimeout(resolve,200));
  }while(Date.now()<deadline);
  return {ok:false,code:'RECEIVED_INBOX_NOT_READY'};
}
if(typeof module!=='undefined'&&module.exports)module.exports={submitMailLogin};

return await openReceivedInbox();
}
async function exmailPageRead(count, options) {
// Formatting data for the TXT exchange payload. Uses the source document's
// computed styles, so formatting does not depend on copying a stylesheet.
// No HTML source, script, URL, or event handler is included in the result.
function captureMailBodyFormat(root) {
  if (!root || root.nodeType !== 1) throw new Error('MAIL_BODY_ELEMENT_REQUIRED');
  const permittedTags = new Set('div span p br hr table thead tbody tfoot tr td th caption colgroup col b strong i em u s strike font center blockquote pre code ul ol li dl dt dd h1 h2 h3 h4 h5 h6 a section article'.split(' '));
  const excludedTags = new Set('script style iframe frame object embed applet meta base link form input button textarea select option svg math template noscript'.split(' '));
  const properties = ['color','backgroundColor','fontFamily','fontSize','fontWeight','fontStyle',
    'lineHeight','letterSpacing','textAlign','textDecorationLine','whiteSpace','verticalAlign','textIndent','wordBreak','overflowWrap',
    'marginTop','marginRight','marginBottom','marginLeft',
    'paddingTop','paddingRight','paddingBottom','paddingLeft',
    'borderTopWidth','borderRightWidth','borderBottomWidth','borderLeftWidth',
    'borderTopStyle','borderRightStyle','borderBottomStyle','borderLeftStyle',
    'borderTopColor','borderRightColor','borderBottomColor','borderLeftColor',
    'borderCollapse','borderSpacing','listStyleType'];
  let count = 0;
  function read(node, depth) {
    if (++count > 10000 || depth > 40) throw new Error('MAIL_BODY_COMPLEXITY_LIMIT');
    if (node.nodeType === 3) return {type:'text',text:node.data};
    if (node.nodeType !== 1 || node.namespaceURI !== 'http://www.w3.org/1999/xhtml') return null;
    const tag = node.localName.toLowerCase();
    if (excludedTags.has(tag)) return null;
    const css = node.ownerDocument.defaultView.getComputedStyle(node);
    if (css.display === 'none' || css.visibility === 'hidden') return null;
    const style = {};
    for (const property of properties) if (css[property]) style[property] = css[property];
    const result = {type:'element',tag:permittedTags.has(tag) ? tag : (css.display === 'inline' ? 'span' : 'div'),style,children:[]};
    if (tag === 'td' || tag === 'th') {
      result.colSpan = Math.min(100,Math.max(1,node.colSpan || 1));
      result.rowSpan = Math.min(100,Math.max(1,node.rowSpan || 1));
    }
    if (tag === 'img') {
      return {type:'text',text:node.alt ? '[이미지: '+node.alt+']' : '[이미지]'};
    }
    for (const child of node.childNodes) {
      const captured = read(child,depth+1);
      if (captured) result.children.push(captured);
    }
    return result;
  }
  // Read the root too: body-level font and background styles can affect all children.
  const capturedRoot = read(root,0);
  function plain(node) {
    if (!node) return '';
    if (node.type === 'text') return node.text;
    if (node.tag === 'br') return '\n';
    const content = node.children.map(plain).join('');
    return content + (/^(div|p|tr|li|blockquote|pre|h[1-6])$/.test(node.tag) ? '\n' : '');
  }
  return {version:1,root:capturedRoot,text:plain(capturedRoot).trim()};
}

function renderMailBodyFormat(model, container) {
  if (!model || model.version !== 1 || !model.root) throw new Error('INVALID_MAIL_BODY_FORMAT');
  const permittedTags = new Set('div span p br hr table thead tbody tfoot tr td th caption colgroup col b strong i em u s strike font center blockquote pre code ul ol li dl dt dd h1 h2 h3 h4 h5 h6 a section article'.split(' '));
  const properties = new Set(['color','backgroundColor','fontFamily','fontSize','fontWeight','fontStyle',
    'lineHeight','letterSpacing','textAlign','textDecorationLine','whiteSpace','verticalAlign','textIndent','wordBreak','overflowWrap',
    'marginTop','marginRight','marginBottom','marginLeft',
    'paddingTop','paddingRight','paddingBottom','paddingLeft',
    'borderTopWidth','borderRightWidth','borderBottomWidth','borderLeftWidth',
    'borderTopStyle','borderRightStyle','borderBottomStyle','borderLeftStyle',
    'borderTopColor','borderRightColor','borderBottomColor','borderLeftColor',
    'borderCollapse','borderSpacing','listStyleType']);
  let count = 0;
  const doc = container.ownerDocument;
  function build(node, depth) {
    if (++count > 10000 || depth > 40) throw new Error('MAIL_BODY_COMPLEXITY_LIMIT');
    if (node.type === 'text') return doc.createTextNode(String(node.text || ''));
    if (node.type !== 'element' || !permittedTags.has(node.tag)) throw new Error('INVALID_FORMAT_ELEMENT');
    const element = doc.createElement(node.tag);
    for (const [key,value] of Object.entries(node.style || {})) {
      if (properties.has(key) && typeof value === 'string' && value.length < 300) element.style[key] = value;
    }
    if (node.tag === 'table') element.style.maxWidth = '100%';
    if (node.tag === 'td' || node.tag === 'th') {
      element.colSpan = Math.min(100,Math.max(1,Number(node.colSpan) || 1));
      element.rowSpan = Math.min(100,Math.max(1,Number(node.rowSpan) || 1));
    }
    if (!Array.isArray(node.children)) throw new Error('INVALID_FORMAT_CHILDREN');
    for (const child of node.children) element.appendChild(build(child,depth+1));
    return element;
  }
  // Build completely before replacing the displayed mail.
  const body = build(model.root,0);
  container.replaceChildren(body);
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {captureMailBodyFormat,renderMailBodyFormat};
}

// Uses the logged-in browser's normal original-message page in memory.
// Inbox pages are loaded through their existing store; original-message pages are fetched in memory.
async function readEdgeMailBackground(count,options={}) {
  if(!Number.isInteger(count)||count<1||count>1000)throw new Error('MAIL_COUNT_INVALID');
  if(location.protocol!=='https:'||location.hostname!=='mail.ex.co.kr'||location.pathname!=='/mail/mainframe')throw new Error('AUTHENTICATED_MAIL_PAGE_REQUIRED');
  function originalFromPage(text,parsed,contentType) {
    const pageTexts=[];
    for(const element of parsed.querySelectorAll('textarea,pre,xmp'))pageTexts.push(element.tagName==='TEXTAREA'?element.value:element.textContent);
    pageTexts.push(parsed.body&&parsed.body.textContent||'');
    // textContent loses line breaks represented by BR and block elements.
    let rendered='';
    function walk(node,preformatted) {
      if(node.nodeType===3){
        const value=node.data;
        if(!preformatted&&!value.trim()&&/[\r\n]/.test(value))return;
        rendered+=preformatted?value:value.replace(/\r?\n/g,' ');return;
      }
      if(node.nodeType!==1)return;
      const tag=node.localName;
      if(/^(script|style|button|input|select|noscript)$/.test(tag)||node.hidden||node.style.display==='none')return;
      if(tag==='a'&&/^(PC에\s*저장|헤더\s*보기|닫기)$/.test(node.textContent.trim()))return;
      if(tag==='br'){rendered+='\n';return;}
      if(tag==='textarea'){rendered+=node.value;return;}
      const block=/^(div|p|tr|li|section|article)$/.test(tag)||node.style.display==='block';
      if(block&&rendered&&!rendered.endsWith('\n'))rendered+='\n';
      const pre=preformatted||tag==='pre'||tag==='xmp'||/^pre/.test(node.style.whiteSpace);
      const beforeChildren=rendered.length;
      for(const child of node.childNodes)walk(child,pre);
      if(block&&(rendered.length===beforeChildren||!rendered.endsWith('\n')))rendered+='\n';
    }
    if(parsed.body)walk(parsed.body,false);
    pageTexts.push(rendered);
    const candidates=/^(?:text\/plain|message\/rfc822)/i.test(contentType)?[text,...pageTexts]:[...pageTexts,text];
    // Some viewers keep their source in a JSON or JavaScript string. Read only
    // the literal data; never execute fetched code or use eval/Function.
    const literals=/"(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\]|\\[\s\S])*'/g;
    let match,literalCount=0;
    while((match=literals.exec(text))&&++literalCount<=1024) {
      const quoted=match[0];
      if(quoted.length<80)continue;
      let value;
      try {
        if(quoted[0]==='"')value=JSON.parse(quoted);
        else value=quoted.slice(1,-1).replace(/\\(?:u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|\r\n|[\s\S])/g,token=>{
          const code=token.slice(1);
          if(code[0]==='u'||code[0]==='x')return String.fromCharCode(parseInt(code.slice(1),16));
          if(code==='\n'||code==='\r\n')return '';
          return ({n:'\n',r:'\r',t:'\t',b:'\b',f:'\f'})[code]||code;
        });
      }catch(_){continue;}
      if(typeof value==='string'&&/(?:^|\r?\n)(?:Subject|From|Received|Return-Path|Message-ID):/i.test(value)&&/(?:^|\r?\n)(?:Date|MIME-Version|Content-Type|To):/i.test(value)) {
        if(/&(?:lt|gt);/i.test(value))value=value.replace(/&(?:lt|gt|amp|quot|apos|#\d+|#x[0-9a-f]+);/gi,entity=>{
          const decoder=parsed.createElement('textarea');decoder.innerHTML=entity;return decoder.value;
        });
        candidates.push(value);
      }
    }
    for(const candidate of candidates) {
      const start=candidate.search(/(?:^|\r?\n)(?:Return-Path|Received|Message-ID|Date|To|Cc|Sender|MIME-Version|Content-Type|From|Subject):/i);
      if(start<0)continue;
      const raw=candidate.slice(start).replace(/^\r?\n/,'');
      const separator=/\r?\n\r?\n/.exec(raw);
      if(!separator)continue;
      const header=raw.slice(0,separator.index);
      let current=false,valid=true;
      for(const line of header.split(/\r?\n/)) {
        if(/^[ \t]/.test(line)){if(!current){valid=false;break;}continue;}
        if(!/^[\x21-\x39\x3B-\x7E]+:[ \t]*[^\r\n]*$/.test(line)){valid=false;break;}
        current=true;
      }
      const hasMime=/^(?:MIME-Version|Content-Type):/im.test(header);
      const hasEnvelope=/^(?:From|Received|Return-Path|Message-ID):/im.test(header);
      const fields=header.split(/\r?\n/).filter(line=>/^[\x21-\x39\x3B-\x7E]+:/.test(line)).length;
      // Plain RFC mail can omit MIME headers; a mail can also omit Subject.
      if(valid&&fields>=2&&((/^Subject:/im.test(header)&&hasMime)||hasEnvelope))return raw;
    }
    return '';
  }
  function visible(element) {
    const r=element.getBoundingClientRect();
    for(let node=element;node;node=node.parentElement) {
      const css=getComputedStyle(node);
      if(css.display==='none'||css.visibility==='hidden')return false;
    }
    return r.width>0&&r.height>0;
  }
  function componentFor(grid) {
    for(let node=grid;node;node=node.parentElement) {
      if(!node.id)continue;
      try {
        const component=window.Ext&&window.Ext.getCmp(node.id);
        if(!component)continue;
        const store=typeof component.getStore==='function'?component.getStore():component.store;
        if(store&&typeof store.getAt==='function')return {component,store};
      }catch(_){}
    }
    return {component:null,store:null};
  }
  const idSources=[],ids=[],seen=new Set();let pagesRead=0,dateMetadata={dateFailures:[],unreadableDates:0,dateLimitReached:false};
  let grid=null, component=null, store=null, gridCount=0, visibleGridCount=0;
  if(!options.ids) {
  const deadline=Date.now()+15000;
  do {
    const grids=[];
    for(const header of document.querySelectorAll('.x-grid3-hd-subject')) {
      const candidate=header.closest('.x-grid3');
      if(candidate&&!grids.includes(candidate))grids.push(candidate);
    }
    gridCount=grids.length;
    const active=[];
    for(const candidate of grids) {
      const header=candidate.querySelector('.x-grid3-hd-subject');
      if(header&&visible(header))active.push(candidate);
    }
    visibleGridCount=active.length;
    if(active.length===1){grid=active[0];({component,store}=componentFor(grid));break;}
    await new Promise(resolve=>setTimeout(resolve,200));
  }while(Date.now()<deadline);
  if(!grid) {
    const error=new Error('ONE_ACTIVE_INBOX_REQUIRED');
    error.details={gridCount,visibleGridCount};throw error;
  }
  let dateField='';
  try {
    const model=component&&(typeof component.getColumnModel==='function'?component.getColumnModel():component.colModel);
    for(const column of model&&model.config||[]) {
      if(/받은\s*(날짜|일시|시간)|수신\s*(일시|날짜|시간)/.test(String(column.header||''))&&/^[A-Za-z_][A-Za-z0-9_]{0,60}$/.test(column.dataIndex||'')){dateField=column.dataIndex;break;}
    }
  }catch(_){}
  if(!dateField&&grid.querySelector('.x-grid3-td-timeMillis'))dateField='timeMillis';
  const descendingHeader=!!grid.querySelector('.x-grid3-td-timeMillis.sort-desc,.x-grid3-td-timeMillis .sort-desc');
  let state=null;
  try {state=store&&(typeof store.getSortState==='function'?store.getSortState():store.sortInfo);}catch(_){}
  const ordered=state&&state.field===dateField&&String(state.direction).toUpperCase()==='DESC';
  const componentFound=!!component;
  let sortedRemotely=false;
  if(!ordered&&store&&dateField&&typeof store.sort==='function') {
    if(store.remoteSort) {
      if(typeof store.on!=='function'||typeof store.un!=='function')throw new Error('INBOX_SORT_EVENTS_UNAVAILABLE');
      await new Promise((resolve,reject)=>{
        let done=false;
        const finish=error=>{
          if(done)return;done=true;clearTimeout(timer);
          store.un('load',loaded);store.un('exception',failed);store.un('loadexception',failed);
          if(error)reject(error);else resolve();
        };
        const loaded=()=>finish();
        const failed=()=>finish(new Error('INBOX_SORT_FAILED'));
        const timer=setTimeout(()=>finish(new Error('INBOX_SORT_TIMEOUT')),15000);
        store.on('load',loaded);store.on('exception',failed);store.on('loadexception',failed);
        try {if(store.sort(dateField,'DESC')===false)failed();}catch(_){failed();}
      });
      sortedRemotely=true;
    } else {store.sort(dateField,'DESC');}
    const sorted=typeof store.getSortState==='function'?store.getSortState():store.sortInfo;
    if(!sorted||sorted.field!==dateField||String(sorted.direction).toUpperCase()!=='DESC')throw new Error('INBOX_DATE_SORT_FAILED');
  } else if(!ordered&&(!descendingHeader||state)) {
    const error=new Error('INBOX_DATE_SORT_UNAVAILABLE');
    error.details={gridCount,visibleGridCount,componentFound,storeFound:!!store,dateFieldFound:!!dateField,sortMethodFound:!!(store&&typeof store.sort==='function')};throw error;
  }
  if(!sortedRemotely&&store&&typeof store.reload==='function'&&store.lastOptions) {
    await new Promise((resolve,reject)=>{
      let done=false;
      const canObserve=typeof store.on==='function'&&typeof store.un==='function';
      const finish=error=>{
        if(done)return;done=true;clearTimeout(timer);
        if(canObserve){store.un('load',loaded);store.un('exception',failed);store.un('loadexception',failed);}
        if(error)reject(error);else resolve();
      };
      const loaded=()=>finish();
      const failed=()=>finish(new Error('INBOX_REFRESH_FAILED'));
      const timer=setTimeout(()=>finish(new Error('INBOX_REFRESH_TIMEOUT')),15000);
      // Register before reload: some Ext stores emit load but replace the supplied callback.
      if(canObserve){store.on('load',loaded);store.on('exception',failed);store.on('loadexception',failed);}
      try {
        const accepted=store.reload({callback:(_records,_options,success)=>{
          if(success===false)failed();else loaded();
        }});
        if(accepted===false)failed();
      }catch(_){failed();}
    });
  }
  // One received-inbox page holds a fixed number of rows (e.g. 20). To collect more than one page,
  // walk the store's pages newest-first, gathering mail IDs, until we have the requested count or run out.
  function extractId(record, table) {
    const data = record && record.data;
    if(data) {
      const keys=Object.keys(data);
      let field='';
      for(const key of keys) if(/^(_?uid|mail_?uid|mail_?id|muid|message_?uid)$/i.test(key) && /^\d{6,15}$/.test(String(data[key]))){field=key;break;}
      if(!field) for(const key of keys) if(/^id$/i.test(key) && /^\d{6,15}$/.test(String(data[key]))){field=key;break;}
      if(field) return {id:String(data[field]),src:'loaded-record-field:'+field};
    }
    const cell=table&&table.querySelector('td.x-grid3-td-subject');
    const controls=cell?Array.from(cell.querySelectorAll('[onclick],a[href]')):[];
    for(const control of controls) {
      const value=(control.getAttribute('onclick')||'')+' '+(control.getAttribute('href')||'');
      const numbers=Array.from(new Set(value.match(/(?<!\d)\d{6,15}(?!\d)/g)||[]));
      if(numbers.length===1) return {id:numbers[0],src:'mail-link'};
    }
    if(record&&/^\d{6,15}$/.test(String(record.id))) return {id:String(record.id),src:'loaded-record-id'};
    return null;
  }
  const range=options.dateFrom||options.dateTo?{from:String(options.dateFrom||''),to:String(options.dateTo||'')}:null;
  if(range&&(!/^\d{4}-\d{2}-\d{2}$/.test(range.from)||!/^\d{4}-\d{2}-\d{2}$/.test(range.to)||range.from>range.to))throw new Error('MAIL_DATE_RANGE_INVALID');
  const dateFailures=[];let unreadableDates=0,rangeFinished=false;
  const seoulDate=value=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Seoul',year:'numeric',month:'2-digit',day:'2-digit'}).format(value);
  function receivedDate(record,table){
    const values=[];
    try{if(dateField&&record&&typeof record.get==='function')values.push(record.get(dateField));}catch(_){}
    const data=record&&record.data;
    if(data){if(dateField)values.push(data[dateField]);for(const key of ['timeMillis','receivedAt','receivedDate','receiveTime','recvDate'])if(key!==dateField)values.push(data[key]);}
    if(table){const cell=table.querySelector(dateField?'.x-grid3-td-'+dateField:'.x-grid3-td-timeMillis');if(cell)values.push(cell.getAttribute('title'),cell.textContent);}
    for(let value of values){
      if(value===null||value===undefined||value==='')continue;
      if(value instanceof Date){if(Number.isFinite(value.getTime()))return seoulDate(value);continue;}
      if(typeof value==='number'||/^\d{10,13}$/.test(String(value))){const n=Number(value);if(Number.isFinite(n)&&n>=1e9){const date=new Date(n<1e12?n*1000:n);if(Number.isFinite(date.getTime()))return seoulDate(date);}continue;}
      value=String(value).trim();
      if(/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d\d:?\d\d)$/i.test(value)){const date=new Date(value);if(Number.isFinite(date.getTime()))return seoulDate(date);continue;}
      const m=value.match(/(?:^|\D)(\d{4})[.\/-](\d{1,2})[.\/-](\d{1,2})(?!\d)/);
      if(m){const y=Number(m[1]),month=Number(m[2]),day=Number(m[3]),date=new Date(Date.UTC(y,month-1,day));if(date.getUTCFullYear()===y&&date.getUTCMonth()===month-1&&date.getUTCDate()===day)return `${m[1]}-${m[2].padStart(2,'0')}-${m[3].padStart(2,'0')}`;}
    }
    return '';
  }
  function takeRow(record,table,position){
    const found=extractId(record,table);
    if(!found){const error=new Error('MAIL_ID_NOT_FOUND');error.details={page:pagesRead,rowInPage:position,storeFound:!!store};throw error;}
    if(seen.has(found.id))return;
    seen.add(found.id);
    if(range){
      const date=receivedDate(record,table);
      if(!date){unreadableDates++;if(dateFailures.length<100)dateFailures.push({mailIndex:position,code:'MAIL_RECEIVED_DATE_UNREADABLE',details:{page:pagesRead}});return;}
      if(date>range.to)return;
      if(date<range.from){rangeFinished=true;return;}
    }
    ids.push(found.id);idSources.push(found.src);
  }
  const savedParams={...((store&&store.lastOptions&&store.lastOptions.params)||{})};
  const parameterNames=(store&&store.paramNames)||{};
  const startParam=parameterNames.start||'start',limitParam=parameterNames.limit||'limit';
  function loadStorePage(startAt,limitAt) {
    return new Promise((resolve,reject)=>{
      let done=false;const finish=error=>{if(done)return;done=true;clearTimeout(timer);error?reject(error):resolve();};
      const timer=setTimeout(()=>finish(new Error('INBOX_PAGE_LOAD_TIMEOUT')),20000);
      const params={...savedParams,[startParam]:startAt,[limitParam]:limitAt};
      try {if(store.load({params,callback:(_records,_options,success)=>finish(success===false?new Error('INBOX_PAGE_LOAD_FAILED'):null)})===false)finish(new Error('INBOX_PAGE_LOAD_FAILED'));}
      catch(_){finish(new Error('INBOX_PAGE_LOAD_FAILED'));}
    });
  }
  if(store&&typeof store.load==='function') {
    let toolbar=null;try{toolbar=component.getBottomToolbar?component.getBottomToolbar():component.bottomToolbar;}catch(_){}
    let pageSize=Number(savedParams[limitParam])||Number(toolbar&&toolbar.pageSize)||store.getCount()||20;
    if(!Number.isInteger(pageSize)||pageSize<1||pageSize>1000)throw new Error('INBOX_PAGE_SIZE_INVALID');
    // The currently displayed page may be page 2 or later. Always load actual page 1 first.
    let start=0,exhausted=false,total=0;
    for(let guard=0;ids.length<count&&guard<1000;guard++) {
      await loadStorePage(start,pageSize);
      const pageN=store.getCount();pagesRead++;
      try{total=Number(store.getTotalCount&&store.getTotalCount())||0;}catch(_){}
      if(!pageN){exhausted=true;break;}
      const pageTables=Array.from(grid.querySelectorAll('.x-grid3-row-table'));const before=seen.size;
      for(let i=0;i<pageN&&ids.length<count;i++) {
        let record=null;try{record=store.getAt(i);}catch(_){}
        takeRow(record,pageTables[i],start+i+1);
        if(rangeFinished)break;
      }
      if(rangeFinished){exhausted=true;break;}
      if(seen.size===before)throw new Error('INBOX_PAGE_NO_PROGRESS');
      start+=pageSize;
      if((total>0&&start>=total)||pageN<pageSize){exhausted=true;break;}
    }
    if(range){if(ids.length<count&&!exhausted)throw new Error('INBOX_DATE_SCAN_LIMIT');}
    else if(ids.length<count&&(!exhausted||(total>0&&ids.length<Math.min(count,total))))throw new Error('INBOX_MAIL_COUNT_NOT_REACHED');
    // Refresh the page indicator/list back to page 1 after successful multi-page discovery.
    if(pagesRead>1)await loadStorePage(0,pageSize);
  } else {
    const tables=Array.from(grid.querySelectorAll('.x-grid3-row-table'));pagesRead=1;
    if(range||count>tables.length)throw new Error('INBOX_PAGINATION_UNAVAILABLE');
    for(let i=0;i<tables.length&&ids.length<count;i++) {
      const found=extractId(null,tables[i]);
      if(!found)throw new Error('MAIL_ID_NOT_FOUND');
      if(seen.has(found.id))continue;
      seen.add(found.id);ids.push(found.id);idSources.push(found.src);
    }
  }
  dateMetadata={dateFailures,unreadableDates,dateLimitReached:!!range&&ids.length>=count};
  } else {
    if(!Array.isArray(options.ids)||!options.ids.length||options.ids.length>count)throw new Error('MAIL_IDS_INVALID');
    for(const value of options.ids){const id=String(value);if(!/^\d{6,15}$/.test(id)||seen.has(id))throw new Error('MAIL_IDS_INVALID');seen.add(id);ids.push(id);idSources.push('paged-inbox-id');}
  }
  if(options.idsOnly)return {ok:true,ids,requested:count,collected:ids.length,pagesRead,...dateMetadata};
  if(ids.length<1)throw new Error('NOT_ENOUGH_MAIL_ROWS');
  const target=Math.min(count,ids.length);
  const sources = new Array(target);
  let next = 0,fatalCode='';
  async function worker() {
    while(next<target) {
      const index=next++;
      if(fatalCode){sources[index]={ok:false,code:fatalCode};continue;}
      try{
      // This is the page URL supplied by the user, fetched with the existing login.
      const address=new URL('/mail/manage/viewMime/'+ids[index],location.origin);
      if(address.protocol!=='https:'||address.hostname!=='mail.ex.co.kr')throw new Error('WEBMAIL_ORIGIN_MISMATCH');
      const abort=new AbortController();
      const timer=setTimeout(()=>abort.abort(),15000);
      let response, text;
      try {
        response=await fetch(address.href,{credentials:'same-origin',cache:'no-store',signal:abort.signal});
        if(!response.ok)throw new Error('MAIL_PAGE_HTTP_FAILED');
        const finalUrl=new URL(response.url||address.href);
        if(finalUrl.origin!==address.origin||finalUrl.pathname!==address.pathname)throw new Error('WEBMAIL_LOGIN_REQUIRED');
        text=await response.text();
        if(text.length>12*1024*1024)throw new Error('MAIL_PAGE_SIZE_LIMIT');
      } catch(error) {
        if(error.name==='AbortError')throw new Error('MAIL_PAGE_FETCH_TIMEOUT');
        throw error;
      } finally { clearTimeout(timer); }
      const parsed=new DOMParser().parseFromString(text,'text/html');
      const contentType=response.headers.get('content-type')||'';
      let original=originalFromPage(text,parsed,contentType);
      let frameReadAttempts=0;
      // A source viewer may put its text in a separate same-origin read page.
      if(!original)for(const frame of parsed.querySelectorAll('iframe[src],frame[src]')) {
        if(frameReadAttempts>=2)break;
        let childAddress;
        try{childAddress=new URL(frame.getAttribute('src'),address.href);}catch(_){continue;}
        if(childAddress.origin!==address.origin||childAddress.href===address.href||
            !/^\/mail\//i.test(childAddress.pathname)||!/(view|read|mime|source|raw|body|content)/i.test(childAddress.pathname)||
            /(delete|remove|send|logout|logoff|trash|approve|compose|write)/i.test(childAddress.pathname+childAddress.search))continue;
        frameReadAttempts++;
        const childAbort=new AbortController();
        const childTimer=setTimeout(()=>childAbort.abort(),15000);
        try {
          const childResponse=await fetch(childAddress.href,{credentials:'same-origin',cache:'no-store',signal:childAbort.signal});
          if(!childResponse.ok)continue;
          const childFinal=new URL(childResponse.url||childAddress.href);
          if(childFinal.origin!==address.origin||childFinal.pathname!==childAddress.pathname)continue;
          const childText=await childResponse.text();
          if(childText.length>12*1024*1024)continue;
          const childDoc=new DOMParser().parseFromString(childText,'text/html');
          original=originalFromPage(childText,childDoc,childResponse.headers.get('content-type')||'');
          if(original)break;
        }catch(_){}finally{clearTimeout(childTimer);}
      }
      if(!original) {
        const error=new Error('ORIGINAL_MAIL_TEXT_NOT_FOUND');
        const fields=[];
        try {const record=store&&store.getAt(index);if(record&&record.data)for(const key of Object.keys(record.data))if(/^[A-Za-z_][A-Za-z0-9_]{0,60}$/.test(key))fields.push(key);}catch(_){}
        error.details={mailIndex:index+1,idSource:idSources[index],recordFields:fields,status:response.status||200,
          contentType:contentType.slice(0,120),responseChars:text.length,
          textareaCount:parsed.querySelectorAll('textarea').length,preCount:parsed.querySelectorAll('pre,xmp').length,
          breakCount:parsed.querySelectorAll('br').length,frameCount:parsed.querySelectorAll('iframe,frame').length,
          scriptCount:parsed.querySelectorAll('script').length,frameReadAttempts,subjectTokenPresent:/Subject:/i.test(text),
          mimeTokenPresent:/(MIME-Version|Content-Type):/i.test(text),loginTitle:/login|로그인/i.test(parsed.title),errorTitle:/error|오류/i.test(parsed.title)};
        throw error;
      }
      sources[index]={ok:true,original};
      }catch(error){
        const code=/^[A-Z0-9_]+$/.test(String(error.message))?error.message:'DIRECT_PAGE_READ_FAILED';
        const details={};
        for(const key of ['responseChars','textareaCount','preCount','breakCount','frameCount','scriptCount','frameReadAttempts','subjectTokenPresent','mimeTokenPresent','loginTitle','errorTitle']) {
          const value=error.details&&error.details[key];
          if(typeof value==='boolean'||(Number.isInteger(value)&&value>=0&&value<=12*1024*1024))details[key]=value;
        }
        sources[index]={ok:false,code,details};
        if(/^(WEBMAIL_LOGIN_REQUIRED|LOGIN_REQUIRED|AUTHENTICATED_MAIL_PAGE_REQUIRED|WEBMAIL_SESSION_EXPIRED)$/.test(code))fatalCode=code;
      }
    }
  }
  await Promise.all([worker(),worker()]);
  if(new TextEncoder().encode(JSON.stringify(sources)).length>24*1024*1024)throw new Error('DIRECT_BATCH_SIZE_LIMIT');
  return {ok:true,sources,requested:count,collected:target,pagesRead,idSources};
}
if(typeof module!=='undefined'&&module.exports)module.exports={readEdgeMailBackground};

const extend=()=> (function(){
  if(location.protocol!=='https:'||location.hostname!=='mail.ex.co.kr')return {code:'LOGIN_REQUIRED'};
  if(location.pathname==='/login')return {code:'LOGIN_REQUIRED'};
  function vis(e){const r=e.getBoundingClientRect();const c=getComputedStyle(e);return r.width>0&&r.height>0&&c.display!=='none'&&c.visibility!=='hidden'&&!e.disabled;}
  const label=e=>String(e.getAttribute('aria-label')||e.getAttribute('title')||e.value||e.textContent||'').replace(/\s+/g,'');
  const controls=[...document.querySelectorAll('button,a,input[type="button"],input[type="submit"],[role="button"]')];
  const extend=controls.filter(e=>{
    if(!vis(e)||! /^(사용연장|시간연장|세션연장|연장하기|로그인연장|시간늘리기)$/.test(label(e)))return false;
    if(e.tagName==='A'){const box=e.closest('.x-window,[role="dialog"],[role="alertdialog"],.modal');if(!box||!/(로그아웃|세션|남은시간)/.test(box.textContent.replace(/\s+/g,'')))return false;}
    return true;
  });
  if(extend.length>1)return {code:'SESSION_EXTENSION_NOT_UNIQUE'};
  let clicked=false;
  if(extend.length){try{extend[0].click();clicked=true;}catch(_){}}
  return {clicked:clicked,extendControls:extend.length};
})();
let keepError='';const keep=()=>{try{const state=extend();if(state.code)keepError=state.code;}catch(_){}};
try{keep();if(keepError)throw new Error(keepError);const timer=setInterval(keep,5000);try{const value=await readEdgeMailBackground(count,options);keep();if(keepError){if(!value.sources)throw new Error(keepError);value.sessionError=keepError;}return {ok:true,...value};}finally{clearInterval(timer);}}catch(error){return {ok:false,code:/^[A-Z0-9_]+$/.test(error.message)?error.message:'DIRECT_PAGE_READ_FAILED',details:error.details||{}};}
}
