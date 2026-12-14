"""EX메일 연결 확장프로그램 생성.

웹메일을 읽는 JS는 새로 쓰지 않고 program/Collector.ps1의 검증된 코드를 그대로 뽑아
extension/page-probe.generated.js로 만듭니다. Collector.ps1이 바뀌면 이 스크립트를 다시 실행하세요.
--check: 생성 파일이 최신인지 확인만 합니다(테스트용).
"""
from pathlib import Path
import json, re, subprocess, sys, zipfile

ROOT = Path(__file__).resolve().parent
EXT = ROOT / 'extension'
DIST = ROOT / 'dist'
GENERATED = EXT / 'page-probe.generated.js'
EXTENSION_ID = 'kalnndifkmdlmjgjbfahbhoaecjogjhk'


def here_string(source: str, function: str) -> str:
    """function 이름 뒤의 첫 PowerShell here-string(@' ... '@) 본문."""
    start = source.index('function ' + function + ' {')
    match = re.compile(r"@'\r?\n(.*?)\r?\n'@", re.S).search(source, start)
    if not match:
        raise SystemExit('here-string not found: ' + function)
    return match.group(1)


def generate() -> str:
    collector = (ROOT / 'program' / 'Collector.ps1').read_text(encoding='utf-8-sig')
    status = here_string(collector, 'Get-MailLoginStatusExpression').rstrip()
    if not status.endswith('readMailLoginStatus()'):
        raise SystemExit('unexpected login status expression')
    status = status[:-len('readMailLoginStatus()')].rstrip()
    keep_alive = here_string(collector, 'Get-MailSessionKeepAliveExpression').strip()
    if not (keep_alive.startswith('(function(){') and keep_alive.endswith('})()')):
        raise SystemExit('unexpected keep-alive expression')
    open_inbox = here_string(collector, 'Select-ReceivedInbox')
    if 'async function openReceivedInbox()' not in open_inbox:
        raise SystemExit('openReceivedInbox not found')
    format_script = here_string(collector, 'Get-MailFormatScript')
    read = here_string(collector, 'Get-DirectMailExpression')
    if 'async function readEdgeMailBackground(count,options={})' not in read:
        raise SystemExit('readEdgeMailBackground not found')
    # Get-DirectMailExpression이 CDP로 보낼 때 덧붙이는 실행부와 같은 처리입니다.
    wrapper = (
        "const extend=()=> " + keep_alive + ";\n"
        "let keepError='';const keep=()=>{try{const state=extend();if(state.code)keepError=state.code;}catch(_){}};\n"
        "try{keep();if(keepError)throw new Error(keepError);const timer=setInterval(keep,5000);"
        "try{const value=await readEdgeMailBackground(count,options);keep();"
        "if(keepError){if(!value.sources)throw new Error(keepError);value.sessionError=keepError;}return {ok:true,...value};}"
        "finally{clearInterval(timer);}}"
        "catch(error){return {ok:false,code:/^[A-Z0-9_]+$/.test(error.message)?error.message:'DIRECT_PAGE_READ_FAILED',details:error.details||{}};}\n"
    )
    parts = [
        '// 자동 생성 파일: build-extension.py가 program/Collector.ps1에서 만듭니다. 직접 고치지 마세요.',
        '// 각 함수는 사용자의 mail.ex.co.kr 탭(MAIN world)에서 chrome.scripting으로 실행됩니다.',
        'function exmailPageStatus() {\n' + status + '\nreturn readMailLoginStatus();\n}',
        'function exmailPageKeepAlive() {\nreturn ' + keep_alive + ';\n}',
        'async function exmailPageOpenInbox() {\n' + open_inbox + '\nreturn await openReceivedInbox();\n}',
        'async function exmailPageRead(count, options) {\n' + format_script + '\n' + read + '\n' + wrapper + '}',
        '',
    ]
    return '\n'.join(parts)


def main() -> None:
    text = generate()
    if '--check' in sys.argv:
        if GENERATED.read_text(encoding='utf-8') != text:
            raise SystemExit('page-probe.generated.js is stale: run build-extension.py')
        print('page-probe.generated.js is current')
        return
    GENERATED.write_text(text, encoding='utf-8')
    subprocess.run(['node', '--check', str(GENERATED)], check=True)
    manifest = json.loads((EXT / 'manifest.json').read_text(encoding='utf-8'))
    DIST.mkdir(exist_ok=True)
    name = DIST / f"EX메일-연결-확장프로그램-{manifest['version']}.zip"
    files = sorted(p for p in EXT.rglob('*') if p.is_file() and not p.name.startswith('.'))
    with zipfile.ZipFile(name, 'w', zipfile.ZIP_DEFLATED) as z:
        for p in files:
            z.write(p, 'EX메일 연결 확장프로그램/' + str(p.relative_to(EXT)))
    print(f'Generated {GENERATED.name}; packed {len(files)} files -> {name.name}; extension id {EXTENSION_ID}')


if __name__ == '__main__':
    main()
