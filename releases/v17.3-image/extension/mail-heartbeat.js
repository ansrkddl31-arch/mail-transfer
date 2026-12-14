// 외부 PC: 웹메일 탭이 열려 있는 동안 2초마다 확장프로그램을 깨워 EX메일 앱의 수집 작업을 확인합니다.
// 이 스크립트는 메일 내용을 읽지 않습니다. 실제 읽기는 앱이 요청할 때만 background.js가 실행합니다.
(() => {
  if (window.top !== window) return;
  let timer = 0;
  const tick = () => {
    try {
      chrome.runtime.sendMessage({ type: 'mail-tick' }).catch(() => {});
    } catch (_) {
      clearInterval(timer); // 확장프로그램을 다시 불러오면 이 페이지의 연결은 끊깁니다.
    }
  };
  tick();
  timer = setInterval(tick, 2000);
})();
