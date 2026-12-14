#!/usr/bin/env python3
"""한 파일 배포 묶음을 만듭니다.

앱 자동설치 BAT와 확장프로그램(압축 풀린 폴더)을 ZIP 하나에 넣습니다.
먼저 build-extension.py 와 build.py 를 실행해 두어야 합니다.
"""
import json, zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent
DIST = ROOT / 'dist'
REV = '이미지7'
INSTALLER = DIST / 'EX메일-익스플로러-자동설치-v17.3-이미지자동전송7.bat'
TOP = f'EX메일 v17.3 {REV}'

README = f"""EX메일 익스플로러 v17.3 {REV} · 한 파일 묶음

이 폴더 안에 필요한 것이 모두 들어 있습니다. 내부 PC와 외부 PC에서 똑같이 합니다.

[1] 앱 설치
  "{INSTALLER.name}" 을 더블클릭합니다.
  (기존 앱이 켜져 있으면 설치가 먼저 종료시킵니다. 설정과 받은 메일은 그대로 남습니다.)

[2] 확장프로그램 설치 (Edge)
  1. 이 폴더를 지우지 않을 곳에 둡니다. 폴더를 지우면 확장프로그램도 사라집니다.
  2. Edge 주소창에 edge://extensions 입력 → 왼쪽 아래 "개발자 모드" 켜기.
  3. "압축 풀린 항목 로드" → 이 폴더 안의 "EX메일 연결 확장프로그램" 폴더 선택.
     이미 설치돼 있으면 같은 자리에 덮어쓴 뒤 새로고침(↻)만 누릅니다.

[3] 쓰기 · 이제 화면은 전부 확장프로그램입니다 (앱은 켜 두기만 하면 됩니다)
  외부 PC: 앱을 외부 역할로 켜고, Edge에서 mail.ex.co.kr 에 로그인해 메일 화면 탭을 열어 둡니다.
  내부 PC:
    1. 앱을 내부 역할로 켜 둡니다.
    2. Edge에서 로디를 연 채로 도구 모음의 "EX메일 연결" 아이콘을 누릅니다.
    3. 처음 한 번만 "이 사이트에 ✉ 외부메일 버튼 달기"를 누르고 허용합니다.
    4. 그 화면에서 "새로 불러오기"·로그인·메일 보기·입력창에 넣기를 모두 합니다.
    로디 채팅창에서는 "/외부메일 오늘 온 메일 요약해줘" (짧게 "/ex ...") 처럼 입력합니다.
    "/메일"은 로디 자체 기능(내부 메일)이라 쓰지 않습니다.

새 메일 미리 보내기(자동 동기화)는 기본값이 꺼짐입니다.
켜려면 외부 PC에서 확장프로그램 아이콘 → 열린 화면의 "미리 보내기"를 체크합니다.

자세한 설명은 "EX메일 연결 확장프로그램" 폴더 안의 사용방법.txt 를 보세요.
회사 정책으로 확장프로그램 설치가 막혀 있어도 [1]의 앱은 기존 방식대로 동작합니다.
"""


def main() -> None:
    version = json.loads((ROOT / 'extension' / 'manifest.json').read_text(encoding='utf-8'))['version']
    extension = DIST / f'EX메일-연결-확장프로그램-{version}.zip'
    for needed in (INSTALLER, extension):
        if not needed.is_file():
            raise SystemExit(f'missing {needed.name}: run build-extension.py and build.py first')
    target = DIST / f'EX메일-한번에-v17.3-{REV}.zip'
    count = 0
    with zipfile.ZipFile(target, 'w', zipfile.ZIP_DEFLATED) as bundle:
        # 메모장에서 바로 읽히도록 BOM과 CRLF로 씁니다.
        bundle.writestr(f'{TOP}/0-먼저-읽으세요.txt', ('﻿' + README).replace('\n', '\r\n').encode('utf-8'))
        bundle.writestr(f'{TOP}/{INSTALLER.name}', INSTALLER.read_bytes())
        with zipfile.ZipFile(extension) as source:
            for name in sorted(source.namelist()):
                if name.endswith('/'):
                    continue
                bundle.writestr(f'{TOP}/{name}', source.read(name))
                count += 1
    print(f'Bundled installer BAT + {count} extension files -> {target.name}')


if __name__ == '__main__':
    main()
