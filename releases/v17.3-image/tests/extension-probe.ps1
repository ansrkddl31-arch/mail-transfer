#requires -Version 7
# 확장프로그램 연결(ExtensionProbe.ps1)과 수집 분기 단위 검사. Windows 화면·Edge·자료교환은 실행하지 않습니다.
$ErrorActionPreference='Stop'
$repo=Split-Path -Parent $PSScriptRoot
$program=Join-Path $repo 'program'
. (Join-Path $program 'Start-External.ps1') -LibraryOnly
$failures=New-Object Collections.Generic.List[string]
function Check([bool]$Condition,[string]$Name){if(-not $Condition){$failures.Add($Name);Write-Host "FAIL $Name"}}
function Expect-Error([scriptblock]$Block,[string]$Code,[string]$Name){
 try{& $Block;$failures.Add("$Name (no error)");Write-Host "FAIL $Name (no error)"}
 catch{if($_.Exception.Message -cne $Code){$failures.Add("$Name ($($_.Exception.Message))");Write-Host "FAIL $Name got $($_.Exception.Message)"}}
}
$root=Join-Path ([IO.Path]::GetTempPath()) ('exmail-ext-'+[Guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($root)
try{
 # ---- HTTP 머리글: 고정 ID 확장만, 웹페이지 거부 ----
 $id=$script:ExMailExtensionId
 Check (Test-ExtensionHttpHeaders @{'x-exmail-extension'='1';origin="chrome-extension://$id"}) 'own extension origin accepted'
 Check (Test-ExtensionHttpHeaders @{'x-exmail-extension'='1'}) 'no origin with header accepted'
 Check (-not(Test-ExtensionHttpHeaders @{'x-exmail-extension'='1';origin='chrome-extension://abcdefghijklmnopabcdefghijklmnop'})) 'other extension rejected'
 Check (-not(Test-ExtensionHttpHeaders @{'x-exmail-extension'='1';origin='https://evil.example'})) 'web origin rejected'
 Check (-not(Test-ExtensionHttpHeaders @{origin="chrome-extension://$id"})) 'missing custom header rejected'

 # ---- 본문 읽기: ASCII JSON만 ----
 $reader=New-Object IO.StringReader('{"a":"\uac00"}')
 Check ((Read-ExtensionHttpBody $reader 14) -ceq '{"a":"\uac00"}') 'ascii body read exactly'
 Expect-Error {Read-ExtensionHttpBody (New-Object IO.StringReader(('{"a":"'+[char]0xAC00+'"}'))) 9} 'REQUEST_BODY_NOT_ASCII' 'non-ascii body rejected'
 Expect-Error {Read-ExtensionHttpBody (New-Object IO.StringReader('{}')) 10} 'HTTP_BODY_INCOMPLETE' 'short body rejected'

 # ---- 하트비트 ----
 Check (-not(Test-ExtensionProbeAvailable $root)) 'no heartbeat -> not available'
 Write-ExtensionHeartbeat $root ([pscustomobject]@{version='1.0.0';mailTab=[pscustomobject]@{present=$true;mainframe=$false}})
 Check (-not(Test-ExtensionProbeAvailable $root)) 'login page tab -> not available'
 Write-ExtensionHeartbeat $root ([pscustomobject]@{version='1.0.0';mailTab=[pscustomobject]@{present=$true;mainframe=$true}})
 Check (Test-ExtensionProbeAvailable $root) 'fresh mainframe heartbeat -> available'
 $hb=Join-Path (Get-ExtensionProbeDirectory $root) 'heartbeat.json'
 Write-BridgeJson $hb @{at=[DateTime]::UtcNow.AddSeconds(-60).ToString('o');version='1';mailTab=@{present=$true;mainframe=$true}}
 Check (-not(Test-ExtensionProbeAvailable $root)) 'stale heartbeat -> not available'

 # ---- 작업 큐 왕복: 작업 프로세스 ↔ 서버 ----
 $worker=Start-ThreadJob -ArgumentList $program,$root -ScriptBlock {
  param($program,$root)
  . (Join-Path $program 'Common.ps1')
  Invoke-ExtensionProbe $root 'read' @{count=3;options=@{idsOnly=$true}} 20 | ConvertTo-Json -Depth 10 -Compress
 }
 $job=$null
 for($i=0;$i -lt 100 -and $null -eq $job;$i++){Start-Sleep -Milliseconds 50;$job=Get-NextExtensionProbeJob $root}
 Check ($null -ne $job -and $job.op -eq 'read' -and $job.args.count -eq 3 -and $job.args.options.idsOnly -eq $true) 'job delivered with arguments'
 Check ($null -eq (Get-NextExtensionProbeJob $root)) 'job delivered once'
 Expect-Error {Save-ExtensionProbeResult $root '{"jobId":"0123456789abcdef0123456789abcdef","ok":true,"value":1}'} 'PROBE_JOB_NOT_ACTIVE' 'unknown job result rejected'
 Save-ExtensionProbeResult $root (@{jobId=$job.jobId;ok=$true;value=@{ok=$true;ids=@('12345678','12345679')}}|ConvertTo-Json -Depth 5 -Compress)
 Expect-Error {Save-ExtensionProbeResult $root (@{jobId=$job.jobId;ok=$true;value=1}|ConvertTo-Json -Compress)} 'PROBE_RESULT_DUPLICATE' 'duplicate result rejected'
 $value=Receive-Job $worker -Wait -AutoRemoveJob | ConvertFrom-Json
 Check ($value.ok -eq $true -and @($value.ids).Count -eq 2) 'worker received page value'
 Check (@(Get-ChildItem (Get-ExtensionProbeDirectory $root) -Filter '*-*.json').Count -eq 0) 'job files cleaned'

 # 확장 쪽 오류 코드를 그대로 전달
 $worker=Start-ThreadJob -ArgumentList $program,$root -ScriptBlock {
  param($program,$root); . (Join-Path $program 'Common.ps1')
  try{Invoke-ExtensionProbe $root 'status' @{} 20;'NO_ERROR'}catch{$_.Exception.Message}
 }
 $job=$null;for($i=0;$i -lt 100 -and $null -eq $job;$i++){Start-Sleep -Milliseconds 50;$job=Get-NextExtensionProbeJob $root}
 Save-ExtensionProbeResult $root (@{jobId=$job.jobId;ok=$false;code='EXTENSION_MAIL_TAB_NOT_FOUND'}|ConvertTo-Json -Compress)
 Check ((Receive-Job $worker -Wait -AutoRemoveJob) -ceq 'EXTENSION_MAIL_TAB_NOT_FOUND') 'extension error code passed through'
 # 확장이 가져가지 않으면 빨리 실패
 $started=[DateTime]::UtcNow
 Expect-Error {Invoke-ExtensionProbe $root 'status' @{} 2} 'EXTENSION_NOT_RESPONDING' 'unpicked job fails'
 Check (([DateTime]::UtcNow-$started).TotalSeconds -lt 5) 'unpicked job fails within timeout'
 # 시간이 지난 작업은 내주지 않음
 $old=Join-Path (Get-ExtensionProbeDirectory $root) 'job-00000000000000000000000000000001.json'
 Write-BridgeJson $old @{jobId='00000000000000000000000000000001';op='status';args=@{};expiresAt=[DateTime]::UtcNow.AddSeconds(-1).ToString('o')}
 Check ($null -eq (Get-NextExtensionProbeJob $root)) 'expired job skipped'
 Remove-Item $old

 # ---- 수집: 확장 탭이면 CDP를 쓰지 않고 같은 결과 ----
 $mime="From: =?UTF-8?B?6rmA6rO87J6l?= <kim@ex.co.kr>`r`nTo: me@ex.co.kr`r`nSubject: =?UTF-8?B?7JiI7IKwIO2ajOydmA==?=`r`nDate: Mon, 14 Dec 2026 09:00:00 +0900`r`nMessage-ID: <m1@ex.co.kr>`r`nMIME-Version: 1.0`r`nContent-Type: text/plain; charset=UTF-8`r`n`r`n안녕하세요 예산 회의 안내입니다.`r`n"
 $script:calls=New-Object Collections.Generic.List[string]
 function global:Invoke-ExtensionProbe {param([string]$StateDirectory,[string]$Operation,[hashtable]$Arguments=@{},[int]$TimeoutSeconds=120)
  $script:calls.Add($Operation+':'+$(if($Arguments.options.idsOnly){'ids'}elseif($Arguments.options.ids){'body'}else{''}))
  switch($Operation){
   'status'{return [pscustomobject]@{ready=$true;reason='AUTHENTICATED_MAIL_SHELL'}}
   'keepAlive'{return [pscustomobject]@{clicked=$false;extendControls=0}}
   'openInbox'{return [pscustomobject]@{ok=$true;state='RECEIVED_INBOX_READY'}}
   'read'{
    if($Arguments.options.idsOnly){return [pscustomobject]@{ok=$true;ids=@('11111111','22222222');pagesRead=1}}
    return [pscustomobject]@{ok=$true;sources=@(foreach($i in $Arguments.options.ids){[pscustomobject]@{ok=$true;original=$mime.Replace('m1@',"m$i@")}})}
   }
  }
 }
 function global:Get-EdgeProfilePages {throw 'EDGE_MUST_NOT_BE_USED'}
 function global:Invoke-EdgeCdp {throw 'CDP_MUST_NOT_BE_USED'}
 function global:Assert-MailOperationContinue {}
 function global:Set-MailOperationPhase {}
 Write-ExtensionHeartbeat $root ([pscustomobject]@{version='1.0.0';mailTab=[pscustomobject]@{present=$true;mainframe=$true}})
 $request=[pscustomobject]@{requestId=('a'*32);count=2;collection=$null;sealedCredential=$null}
 $result=Read-ExternalMailRequest $request (Join-Path $root 'EdgeProfile') $null
 Check ($result.status -eq 'success') "extension collection success ($($result.status) $($result.error.code))"
 Check (@($result.mails).Count -eq 2) 'two mails collected'
 Check (@($result.mails)[0].subject -eq '예산 회의') 'subject decoded'
 Check (@($result.mails)[0].from -like '김과장*') 'sender decoded'
 Check ((@($result.mails)[0].body) -like '*예산 회의 안내*') 'body decoded'
 Check (($script:calls -join ',') -ceq 'status:,keepAlive:,openInbox:,read:ids,read:body') "probe operations in order ($($script:calls -join ','))"

 # 확장 탭이 로그인 상태가 아니면 기존 방식으로 넘어감(여기서는 Edge 호출로 확인)
 function global:Invoke-ExtensionProbe {param([string]$StateDirectory,[string]$Operation) return [pscustomobject]@{ready=$false;reason='LOGIN_PAGE'}}
 $result=Read-ExternalMailRequest $request (Join-Path $root 'EdgeProfile') $null
 Check ($result.status -eq 'failed' -and $result.error.details.exceptionType -ne $null) 'not-ready tab falls back to Edge path'
 $fallbackReached=$false
 function global:Get-EdgeProfilePages {$script:fallbackReached=$true;throw 'EDGE_MUST_NOT_BE_USED'}
 [void](Read-ExternalMailRequest $request (Join-Path $root 'EdgeProfile') $null)
 Check $script:fallbackReached 'Edge path used when extension tab not logged in'

 # ---- 내부: 로디에 보낼 메일 목록 ----
 $state=@{mails=@(
  [pscustomobject]@{id='m1';subject='예산';from='김과장';to='나';date='Mon, 14 Dec 2026 09:00:00 +0900';body=('가'*25000);attachments=@([pscustomobject]@{name='a.pdf'});ai=[pscustomobject]@{status='success';summary='요약'}},
  [pscustomobject]@{id='m2';subject='공지';from='총무';date='';bodyText='본문';attachments=@()}
 );status='대기';busy=$false;updatedAt='2026-12-14 09:10'}
 $list=Get-ExtensionMailList $state
 $json=$list|ConvertTo-Json -Depth 20 -Compress|ConvertFrom-Json
 Check ($json.role -eq 'Internal' -and @($json.mails).Count -eq 2) 'mail list shape'
 Check ($json.mails[0].body.Length -eq 20000 -and $json.mails[0].bodyTruncated -eq $true) 'long body truncated'
 Check ($json.mails[0].summary -eq '요약' -and @($json.mails[0].attachments)[0] -eq 'a.pdf') 'summary and attachment names'
 Check ($json.mails[1].body -eq '본문' -and @($json.mails[1].attachments).Count -eq 0) 'bodyText fallback, empty attachments array'
}finally{
 Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue
}
if($failures.Count){Write-Host ("FAILED {0}: {1}" -f $failures.Count,($failures -join '; '));exit 1}
Write-Host 'PASS extension probe: header pinning, ASCII body, heartbeat freshness, job queue round trip/errors/expiry, extension-tab collection without CDP, Edge fallback, internal mail list'
