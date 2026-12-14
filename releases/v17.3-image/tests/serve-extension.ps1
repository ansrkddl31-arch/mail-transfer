# 확장프로그램 통합 시험용: 실제 Start-Bridge HTTP 처리기를 지정한 역할로 띄웁니다(자료교환 전송은 실행하지 않음).
param([string]$ProgramPath,[string]$StateRoot,[int]$Port,[ValidateSet('Internal','External')][string]$Role)
$ErrorActionPreference='Stop'
# Start-Bridge의 param 블록이 같은 이름의 변수를 덮어쓰므로 먼저 보관합니다.
$qaProgram=$ProgramPath;$qaRoot=$StateRoot;$qaPort=$Port;$qaRole=$Role
. (Join-Path $qaProgram 'Start-Bridge.ps1') -LibraryOnly
$ProgramPath=$qaProgram;$StateRoot=$qaRoot;$Port=$qaPort;$Role=$qaRole
$inbox=Join-Path $StateRoot 'inbox';[void][IO.Directory]::CreateDirectory($inbox)
$app=@{role='';internal=$null;external=$null;stateDir='';stateRoot=$StateRoot;port=$Port;configurationFile=(Join-Path $StateRoot 'bridge-settings.json');setupActive=$false;setupJob=$null;setupResult=$null}
Set-BridgeRole $app $Role $inbox
if($Role -eq 'Internal'){$qaKey=New-BridgeKey;$app.internal.publicXml=$qaKey.ToXmlString($false);$qaKey.Dispose();$app.internal.transferReady=$true}
$page='<html>app</html>'
$listener=New-Object Net.Sockets.TcpListener([Net.IPAddress]::Loopback,$Port)
try{
 $listener.Start();[Console]::WriteLine('READY '+$app.stateDir);[Console]::Out.Flush()
 $tick=[DateTime]::MinValue
 while(-not(Test-Path (Join-Path $StateRoot 'stop'))){
  # 실제 앱처럼: 수집 작업이 진행 중이면(active 표시 파일) 확장에 fast로 알리고, 자동 동기화 판단도 돌립니다.
  if($Role -eq 'External' -and ([DateTime]::UtcNow-$tick).TotalMilliseconds -ge 200){
   $tick=[DateTime]::UtcNow
   $app.external.active=if(Test-Path (Join-Path $StateRoot 'active')){@{requestId='qa'}}else{$null}
   if($null -eq $app.external.active -and (Get-Command Update-ExternalSync -ErrorAction SilentlyContinue)){$app.external.syncCheckedAt=[DateTime]::MinValue;Update-ExternalSync $app.external}
  }
  if($listener.Pending()){$client=$listener.AcceptTcpClient();try{Handle-BridgeRequest $client $app $page 'test-token' $Port}catch{[Console]::Error.WriteLine($_.Exception.Message);$client.Dispose()}}
  else{Start-Sleep -Milliseconds 10}
 }
}finally{$listener.Stop()}
