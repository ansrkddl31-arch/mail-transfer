#requires -Version 7
# 속도 개선 검사: 자동 동기화(서명 묶음·원장·일정·내부 병합), 연결 키 보관, 증분 새로고침, 수신함 재분석 생략.
# Windows 화면·Edge·자료교환은 실행하지 않습니다. 화면 전송과 유휴 시간은 대역 함수로 바꿉니다.
$ErrorActionPreference='Stop'
$repo=Split-Path -Parent $PSScriptRoot
$program=Join-Path $repo 'program'
. (Join-Path $program 'Start-Bridge.ps1') -LibraryOnly
. (Join-Path $program 'Start-External.ps1') -LibraryOnly
$failures=New-Object Collections.Generic.List[string]
function Check([bool]$Condition,[string]$Name){if(-not $Condition){$failures.Add($Name);Write-Host "FAIL $Name"}}
function Expect-Error([scriptblock]$Block,[string]$Code,[string]$Name){
 try{& $Block;$failures.Add("$Name (no error)");Write-Host "FAIL $Name (no error)"}
 catch{if($_.Exception.Message -cne $Code){$failures.Add("$Name ($($_.Exception.Message))");Write-Host "FAIL $Name got $($_.Exception.Message)"}}
}
$root=Join-Path ([IO.Path]::GetTempPath()) ('exmail-sync-'+[Guid]::NewGuid().ToString('N'))
$ext=Join-Path $root 'External';$int=Join-Path $root 'Internal';$extInbox=Join-Path $root 'ext-inbox';$intInbox=Join-Path $root 'int-inbox'
foreach($folder in @($ext,$int,$extInbox,$intInbox)){[void][IO.Directory]::CreateDirectory($folder)}
$extKey=New-BridgeKey;$otherKey=New-BridgeKey
$script:extPrivateXml=$extKey.ToXmlString($true);$extPublic=$extKey.ToXmlString($false)
function NewMail([string]$Uid,[string]$Subject='제목',[string]$Ai=''){
 $mail=[pscustomobject]@{id="<m$Uid@ex.co.kr>";sourceUid=$Uid;subject=$Subject;from='김과장';to='나';date='Mon, 14 Dec 2026 09:00:00 +0900';body="본문 $Uid";attachments=@()}
 if($Ai){$mail|Add-Member -NotePropertyName ai -NotePropertyValue ([pscustomobject]@{status=$Ai;summary='요약'})}
 return $mail
}
function InternalState{
 $s=New-InternalBridgeState;$s.inbox=$intInbox;$s.attachmentDataDirectory=$int;$s.transferReady=$true;return $s
}
function Uids($mails){return (@($mails|ForEach-Object{[string]$_.sourceUid}) -join ',')}
try{
 # ---- 설정 값 검증 ----
 $settings=ConvertTo-MailSyncSettings ([pscustomobject]@{enabled=$true;intervalMinutes=10;idleMinutes=2;count=15})
 Check ($settings.enabled -and $settings.intervalMinutes -eq 10 -and $settings.idleMinutes -eq 2 -and $settings.count -eq 15) 'settings accepted'
 $settings=ConvertTo-MailSyncSettings ([pscustomobject]@{enabled='yes';intervalMinutes=1;idleMinutes=0;count=5000})
 Check (-not $settings.enabled -and $settings.intervalMinutes -eq 30 -and $settings.idleMinutes -eq 3 -and $settings.count -eq 20) 'invalid settings fall back to safe defaults (off)'
 Check (-not (ConvertTo-MailSyncSettings $null).enabled) 'missing settings mean off'

 # ---- 원장 ----
 Check (-not (Read-MailSyncLedger $ext).paired) 'new ledger is not paired'
 Add-MailSyncLedgerSent $ext @('10000001','10000002','bad','10000001') -Paired
 $ledger=Read-MailSyncLedger $ext
 Check ($ledger.paired -and ($ledger.sent -join ',') -ceq '10000001,10000002') 'ledger keeps valid unique ids'
 $many=@(1..3100|ForEach-Object{[string](20000000+$_)})
 Add-MailSyncLedgerSent $ext $many
 $ledger=Read-MailSyncLedger $ext
 Check ($ledger.sent.Count -eq 3000 -and $ledger.sent[-1] -ceq '20003100' -and $ledger.sent -cnotcontains '10000001') 'ledger keeps newest 3000'
 Remove-Item (Join-Path $ext 'sync-state.json')

 # ---- 서명 묶음 ----
 $id=[Guid]::NewGuid().ToString('N')
 $packet=New-MailSyncPacket $id @((NewMail '10000005'),(NewMail '10000004')) @('10000005','10000004','10000003') $extKey
 $wire=($packet|ConvertTo-Json -Depth 100 -Compress)|ConvertFrom-Json
 Check ($wire.payload -like '*본문 10000005*') 'payload stays readable plain text'
 $read=Read-MailSyncPacket $wire $extPublic
 Check ((Uids $read.mails) -ceq '10000005,10000004' -and ($read.order -join ',') -ceq '10000005,10000004,10000003') 'signed packet verified and read'
 Expect-Error {Read-MailSyncPacket $wire $otherKey.ToXmlString($false)} 'SYNC_SIGNATURE_INVALID' 'other key rejected'
 Expect-Error {Read-MailSyncPacket $wire ''} 'SYNC_KEY_NOT_READY' 'no key rejected'
 $tampered=($packet|ConvertTo-Json -Depth 100 -Compress)|ConvertFrom-Json;$tampered.payload=$tampered.payload.Replace('본문 10000005','바뀐 10000005')
 Expect-Error {Read-MailSyncPacket $tampered $extPublic} 'SYNC_SIGNATURE_INVALID' 'tampered payload rejected'
 $swapped=($packet|ConvertTo-Json -Depth 100 -Compress)|ConvertFrom-Json;$swapped.requestId=('b'*32)
 Expect-Error {Read-MailSyncPacket $swapped $extPublic} 'SYNC_PACKET_INVALID' 'request id must match signed content'
 Expect-Error {Read-MailSyncPacket $wire $extPublic ([DateTime]::UtcNow.AddDays(8))} 'SYNC_PACKET_EXPIRED' 'old packet rejected'
 Check (Test-BridgePublicKeyXml $extPublic) 'public key accepted'
 Check (-not (Test-BridgePublicKeyXml $script:extPrivateXml)) 'private key material refused'

 # ---- 내부: 연결 키 보관 ----
 $s=InternalState
 Set-InternalPublicKey $s $extPublic
 Check ((Read-InternalPublicKey $int) -ceq $extPublic) 'public key persisted'
 $app=@{role=$null;internal=$null;external=$null;configurationFile=(Join-Path $root 'settings.json');stateRoot=$root;stateDir='';port=8765}
 Set-BridgeRole $app 'Internal' $intInbox
 Check ($app.internal.publicXml -ceq $extPublic) 'saved key loaded at start (no handshake needed)'
 Submit-InternalBridgeRequest $app.internal 'refresh' '' '' $int '' 5
 $sent=$app.internal.sendQueue.Dequeue()
 Check ((Read-BridgeJson $sent.path).kind -eq 'mail-request' -and -not $app.internal.connecting) 'first refresh after restart goes straight to mail request'
 Set-InternalPublicKey $s ''
 Check ($null -eq (Read-InternalPublicKey $int) -and $null -eq $s.publicXml) 'reset removes saved key'
 Write-BridgeJson (Join-Path $int 'external-public-key.json') @{schemaVersion=1;publicXml=$script:extPrivateXml}
 Check ($null -eq (Read-InternalPublicKey $int)) 'saved file with private material ignored'
 Remove-Item (Join-Path $int 'external-public-key.json')

 # ---- 내부: 이미 가진 메일 번호(have)와 증분 결과 ----
 $s=InternalState;$s.publicXml=$extPublic
 $s.mails=@((NewMail '10000003'),(NewMail '10000002'),(NewMail '10000001'))
 Submit-InternalBridgeRequest $s 'refresh' '' '' $int '' 5
 $request=Read-BridgeJson $s.sendQueue.Dequeue().path
 Check ($null -eq $request.have) 'no have list until a result established the AI setting'
 $s.busy=$false;$s.resultAiSignature='off'
 Submit-InternalBridgeRequest $s 'refresh' '' '' $int '' 5
 $request=Read-BridgeJson $s.sendQueue.Dequeue().path
 Check ((@($request.have) -join ',') -ceq '10000003,10000002,10000001') 'have list sent'
 # 외부가 새 메일 2건과 순서만 보냄
 $result=@{schemaVersion=4;kind='mail-result';requestId=$s.pendingId;status='success';authenticated=$true;mails=@((NewMail '10000005'),(NewMail '10000004'));failedMails=@();incremental=$true;order=@('10000005','10000004','10000003','10000002');publicXml=$extPublic}
 $file=Join-Path $intInbox ('MailTransfer-Result-'+$s.pendingId+'.txt');Write-BridgeJson $file $result
 Update-InternalBridgeInbox $s $intInbox $int
 Check ((Uids $s.mails) -ceq '10000005,10000004,10000003,10000002') "incremental result rebuilt in inbox order ($(Uids $s.mails))"
 Check (-not $s.busy -and $s.status -like '*4건*' -and $s.status -like '*새 메일 2건*') "incremental status text ($($s.status))"
 $cache=Read-BridgeJson (Join-Path $int 'last-mail-result.json')
 Check (@($cache.mails).Count -eq 4 -and $cache.aiSignature -ceq 'off' -and $cache.incremental -ne $true) 'cache holds the full rebuilt list'
 Remove-Item $file -ErrorAction SilentlyContinue
 # 새 메일이 없는 증분 결과
 Submit-InternalBridgeRequest $s 'refresh' '' '' $int '' 5;[void]$s.sendQueue.Dequeue()
 $file=Join-Path $intInbox ('MailTransfer-Result-'+$s.pendingId+'.txt')
 Write-BridgeJson $file @{schemaVersion=4;kind='mail-result';requestId=$s.pendingId;status='success';authenticated=$true;mails=@();failedMails=@();incremental=$true;order=@('10000005','10000004','10000003')}
 Update-InternalBridgeInbox $s $intInbox $int
 Check ((Uids $s.mails) -ceq '10000005,10000004,10000003' -and -not $s.busy) 'incremental result with no new mail keeps cached mails in new order'
 Remove-Item $file -ErrorAction SilentlyContinue
 # AI 사용 중이면 요약이 있는 메일만 have에 넣음
 $s=InternalState;$s.publicXml=$extPublic
 $s.aiPreferences=@{enabled=$true;extractSchedule=$false;provider=@(Get-MailAiProviders)[0].id;maxCount=10}
 $s.mails=@((NewMail '10000003' '제목' 'success'),(NewMail '10000002' '제목' 'not-requested'),(NewMail '10000001'))
 $s.resultAiSignature=Get-MailAiSignature (ConvertTo-MailAiPreferences $s.aiPreferences)
 Submit-InternalBridgeRequest $s 'refresh' '' '' $int '' 5
 Check ((@((Read-BridgeJson $s.sendQueue.Dequeue().path).have) -join ',') -ceq '10000003') 'with AI on, only summarized mails are skipped'
 $s.busy=$false;$s.aiPreferences.maxCount=20
 Submit-InternalBridgeRequest $s 'refresh' '' '' $int '' 5
 Check ($null -eq (Read-BridgeJson $s.sendQueue.Dequeue().path).have) 'changed AI setting requests everything again'
 # 연결 키 불일치 응답: 새 키로 맞추고 다시 로그인 안내
 $s=InternalState;$s.publicXml=$otherKey.ToXmlString($false)
 Submit-InternalBridgeRequest $s 'login' 'user' 'pass' $int '' 5;[void]$s.sendQueue.Dequeue()
 $file=Join-Path $intInbox ('MailTransfer-Result-'+$s.pendingId+'.txt')
 Write-BridgeJson $file @{schemaVersion=4;kind='mail-result';requestId=$s.pendingId;status='failed';authenticated=$false;mails=@();publicXml=$extPublic;error=@{code='CREDENTIAL_KEY_MISMATCH';message=(Get-MailFailureMessage 'CREDENTIAL_KEY_MISMATCH')}}
 Update-InternalBridgeInbox $s $intInbox $int
 Check ($s.publicXml -ceq $extPublic -and $s.loginNeeded -and -not $s.busy -and $s.loginError -like '*다시 입력*') 'key mismatch reply updates the key and asks to log in again'
 Remove-Item $file -ErrorAction SilentlyContinue

 # ---- 수신함: 관계없는 파일은 한 번만 분석 ----
 $s=InternalState;$s.publicXml=$extPublic
 $stray=Join-Path $intInbox ('MailTransfer-Result-'+('c'*32)+'.txt')
 Write-BridgeJson $stray @{schemaVersion=4;kind='mail-result';requestId=('c'*32);status='success';mails=@((NewMail '10000009'))}
 Update-InternalBridgeInbox $s $intInbox $int
 Check ($s.inboxSkip.ContainsKey($stray) -and @($s.mails).Count -eq 0) 'unrelated result ignored and remembered'
 Check (@(Read-BridgeInbox $intInbox $s.inboxSkip).Count -eq 0 -and @(Read-BridgeInbox $intInbox).Count -eq 1) 'remembered file is not parsed again'
 Start-Sleep -Milliseconds 30
 Write-BridgeJson $stray @{schemaVersion=4;kind='mail-result';requestId=('c'*32);status='success';mails=@((NewMail '10000009'),(NewMail '10000008'))}
 Check (@(Read-BridgeInbox $intInbox $s.inboxSkip).Count -eq 1) 'changed file is read again'
 Remove-Item $stray

 # ---- 외부: 대역 웹메일 탭 ----
 $script:failIds=@{};$script:inboxIds=@('10000005','10000004','10000003');$script:sessionCode='';$script:bodyReads=New-Object Collections.Generic.List[string];$script:bodyBatches=New-Object Collections.Generic.List[int]
 $mime="From: =?UTF-8?B?6rmA6rO87J6l?= <kim@ex.co.kr>`r`nTo: me@ex.co.kr`r`nSubject: =?UTF-8?B?7JiI7IKwIO2ajOydmA==?=`r`nDate: Mon, 14 Dec 2026 09:00:00 +0900`r`nMessage-ID: <mX@ex.co.kr>`r`nMIME-Version: 1.0`r`nContent-Type: text/plain; charset=UTF-8`r`n`r`n안녕하세요 예산 회의 안내입니다.`r`n"
 function global:Invoke-ExtensionProbe {param([string]$StateDirectory,[string]$Operation,[hashtable]$Arguments=@{},[int]$TimeoutSeconds=120)
  switch($Operation){
   'status'{return [pscustomobject]@{ready=$true;reason='AUTHENTICATED_MAIL_SHELL'}}
   'keepAlive'{if($script:sessionCode){return [pscustomobject]@{code=$script:sessionCode}};return [pscustomobject]@{clicked=$false;extendControls=0}}
   'openInbox'{return [pscustomobject]@{ok=$true;state='RECEIVED_INBOX_READY'}}
   'read'{
    if($Arguments.options.idsOnly){return [pscustomobject]@{ok=$true;ids=@($script:inboxIds|Select-Object -First $Arguments.count);pagesRead=1}}
    $script:bodyBatches.Add(@($Arguments.options.ids).Count)
    return [pscustomobject]@{ok=$true;sources=@(foreach($i in $Arguments.options.ids){$script:bodyReads.Add([string]$i);if($script:failIds.ContainsKey([string]$i)){[pscustomobject]@{ok=$false;code=$script:failIds[[string]$i]}}else{[pscustomobject]@{ok=$true;original=$mime.Replace('mX@',"m$i@")}}})}
   }
  }
 }
 function global:Get-EdgeProfilePages {throw 'EDGE_MUST_NOT_BE_USED'}
 function global:Invoke-EdgeCdp {throw 'CDP_MUST_NOT_BE_USED'}
 function global:Assert-MailOperationContinue {}
 function global:Set-MailOperationPhase {}
 function global:Set-OperationStep {}
 function global:Record-OperationFailure {}
 function global:Register-ExternalAttachments {}
 function global:Get-ExternalBridgeKey {param([string]$StateDirectory) $key=New-BridgeKey;$key.FromXmlString($script:extPrivateXml);return $key}
 $script:idle=@{seconds=600;locked=$false}
 function global:Get-BridgeIdleState {return $script:idle}
 $script:sendError='';$script:sentFiles=New-Object Collections.Generic.List[string]
 # 대역 자료교환: 보낸 파일이 내부 수신 폴더에 그대로 도착합니다.
 function global:Send-BridgePacket {param([string]$Path,[string]$Configuration,[string]$Role)
  if($script:sendError){throw $script:sendError}
  $script:sentFiles.Add($Path);Copy-Item -LiteralPath $Path -Destination (Join-Path $intInbox (Split-Path -Leaf $Path))
 }
 Write-ExtensionHeartbeat $ext ([pscustomobject]@{version='1.1.0';mailTab=[pscustomobject]@{present=$true;mainframe=$true}})

 # 묶음 크기: 확장 탭은 5건씩
 $script:inboxIds=@(1..7|ForEach-Object{[string](30000000+$_)})
 $collection=Read-PagedInboxMails (New-ExtensionProbeTab $ext) 7 $null @{'30000002'=$true}
 Check (($script:bodyBatches -join ',') -ceq '5,1' -and @($collection.mails).Count -eq 6 -and $collection.omitted -eq 1 -and @($collection.order).Count -eq 7) "extension tab reads 5 per batch and skips known mail ($($script:bodyBatches -join ','))"
 Check ($script:bodyReads -cnotcontains '30000002') 'known mail body not fetched'
 $script:inboxIds=@('10000005','10000004','10000003');$script:bodyReads.Clear();$script:bodyBatches.Clear()

 # 직접 요청 + have: 새 메일만 읽고 순서를 함께 보냄
 $request=[pscustomobject]@{requestId=('a'*32);count=3;collection=$null;sealedCredential=$null;have=@('10000003','10000001')}
 $result=Read-ExternalMailRequest $request (Join-Path $ext 'EdgeProfile') $null
 Check ($result.status -eq 'success' -and $result.incremental -eq $true -and (Uids $result.mails) -ceq '10000005,10000004' -and ($result.order -join ',') -ceq '10000005,10000004,10000003') 'request with have returns only new mails plus order'
 Check (($script:bodyReads -join ',') -ceq '10000005,10000004') 'only new bodies fetched'
 $request.have=@('10000005','10000004','10000003');$script:bodyReads.Clear()
 $result=Read-ExternalMailRequest $request (Join-Path $ext 'EdgeProfile') $null
 Check ($result.status -eq 'success' -and $result.incremental -eq $true -and @($result.mails).Count -eq 0 -and @($result.order).Count -eq 3 -and $script:bodyReads.Count -eq 0) 'nothing new: order only, no body fetch'
 $request.have=$null
 $result=Read-ExternalMailRequest $request (Join-Path $ext 'EdgeProfile') $null
 Check ($result.status -eq 'success' -and $null -eq $result.incremental -and @($result.mails).Count -eq 3) 'request without have is a full result as before'
 # 예전 키로 잠근 로그인 정보: 로그인된 탭이 있으면 그대로 진행, 없으면 KEY_MISMATCH
 $sealed=Protect-BridgeCredential $otherKey.ToXmlString($false) 'user' 'pass' ('a'*32)
 $request=[pscustomobject]@{requestId=('a'*32);count=3;collection=$null;sealedCredential=([pscustomobject]$sealed)}
 $result=Read-ExternalMailRequest $request (Join-Path $ext 'EdgeProfile') $extKey
 Check ($result.status -eq 'success') 'stale-key credential ignored when the tab is already logged in'
 function global:Get-EdgeProfilePages {return @([pscustomobject]@{type='page';url='about:blank'})}
 function global:Get-ReadyExternalWebmailTab {return @()}
 $real=Get-Command Invoke-ExtensionProbe
 $notReady={param([string]$StateDirectory,[string]$Operation) return [pscustomobject]@{ready=$false;reason='LOGIN_PAGE'}}
 Set-Item function:global:Invoke-ExtensionProbeSaved $real.ScriptBlock;Set-Item function:global:Invoke-ExtensionProbe $notReady
 $result=Read-ExternalMailRequest $request (Join-Path $ext 'EdgeProfile') $extKey
 Check ($result.status -eq 'failed' -and $result.error.code -ceq 'CREDENTIAL_KEY_MISMATCH') "stale-key credential reported when login is needed ($($result.error.code))"
 Set-Item function:global:Invoke-ExtensionProbe (Get-Command Invoke-ExtensionProbeSaved).ScriptBlock
 function global:Get-EdgeProfilePages {throw 'EDGE_MUST_NOT_BE_USED'}

 # ---- 외부: 자동 동기화 작업 ----
 $script:bodyReads.Clear()
 Add-MailSyncLedgerSent $ext @('10000003') -Paired   # 직접 요청으로 이미 보낸 메일
 $jobId=[Guid]::NewGuid().ToString('N')
 $syncRequest=[pscustomobject]@{schemaVersion=4;kind='sync-request';requestId=$jobId;count=20;idleSeconds=180}
 $outcome=Invoke-ExternalSyncJob $syncRequest $ext $extInbox 'config'
 Check ($outcome.code -ceq 'success' -and $outcome.count -eq 2 -and $outcome.sendStatus -ceq 'submitted') "sync job sent new mails ($($outcome.code))"
 Check (($script:bodyReads -join ',') -ceq '10000005,10000004' -and $script:sentFiles.Count -eq 1) 'sync read only unsent mails and sent one file'
 $ledger=Read-MailSyncLedger $ext
 Check (($ledger.sent -join ',') -ceq '10000003,10000005,10000004' -and $ledger.lastOutcome -ceq 'success' -and $ledger.lastSuccessTicks -gt 0) 'ledger records sent mails'
 Check (-not (Test-Path (Join-Path $ext "outbox/MailTransfer-Result-$jobId.txt"))) 'sent packet removed from external outbox'
 $arrived=Join-Path $intInbox "MailTransfer-Result-$jobId.txt"
 $wire=Read-BridgeJson $arrived
 Check ($wire.kind -ceq 'mail-sync' -and $wire.payload -like '*예산 회의 안내*') 'transferred file is a readable mail-sync packet'

 # ---- 내부: 미리 온 묶음 받기 ----
 $s=InternalState
 $s.mails=@((NewMail '10000003'),(NewMail '10000001'))
 Update-InternalBridgeInbox $s $intInbox $int
 Check ((Uids $s.mails) -ceq '10000003,10000001' -and $s.syncDeferred.Count -eq 1) 'without a saved key the packet waits and nothing changes'
 Set-InternalPublicKey $s $extPublic
 Update-InternalBridgeInbox $s $intInbox $int
 Check ((Uids $s.mails) -ceq '10000005,10000004,10000003,10000001') "sync packet merged in inbox order ($(Uids $s.mails))"
 Check ($s.status -like '*2건*미리*' -and $s.updatedAt) "sync status text ($($s.status))"
 Check (@((Read-BridgeJson (Join-Path $int 'last-mail-result.json')).mails).Count -eq 4) 'merged list cached for next start'
 Check ((Read-InternalSyncSeen $int) -ccontains $jobId) 'received packet id remembered'
 Check (Test-Path (Join-Path $int "cleanup-$jobId.json")) 'received packet scheduled for cleanup'
 Invoke-BridgeExchangeCleanup $int $intInbox 'Internal'
 Check (-not (Test-Path $arrived)) 'mail-sync packet removed from receive folder'
 # 같은 묶음 재수신(복사본 이름)과 위조 묶음
 $copy=Join-Path $intInbox "MailTransfer-Result-$jobId (1).txt";Write-BridgeJson $copy $wire
 $s.mails=@($s.mails|Select-Object -Skip 1)
 Update-InternalBridgeInbox $s $intInbox $int
 Check ((Uids $s.mails) -ceq '10000004,10000003,10000001') 'duplicate packet not applied twice'
 Remove-Item $copy -ErrorAction SilentlyContinue
 $forgedId=[Guid]::NewGuid().ToString('N')
 $forged=New-MailSyncPacket $forgedId @((NewMail '10000099' '위조')) @('10000099') $otherKey
 Write-BridgeJson (Join-Path $intInbox "MailTransfer-Result-$forgedId.txt") $forged
 Update-InternalBridgeInbox $s $intInbox $int
 Check ((Uids $s.mails) -ceq '10000004,10000003,10000001' -and $s.status -like '*받지 않았습니다*') 'packet signed by another key is refused'
 Invoke-BridgeExchangeCleanup $int $intInbox 'Internal'
 # 직접 요청이 진행 중이어도 목록에만 더하고 진행 표시는 건드리지 않음
 $s.busy=$true;$s.pendingAt=[DateTime]::UtcNow;$s.status='진행 중'
 $busyId=[Guid]::NewGuid().ToString('N')
 Write-BridgeJson (Join-Path $intInbox "MailTransfer-Result-$busyId.txt") (New-MailSyncPacket $busyId @((NewMail '10000006')) @('10000006','10000005') $extKey)
 Update-InternalBridgeInbox $s $intInbox $int
 Check ((Uids $s.mails) -ceq '10000006,10000004,10000003,10000001' -and $s.status -ceq '진행 중' -and $s.busy) 'sync during a pending request keeps the progress text'
 Invoke-BridgeExchangeCleanup $int $intInbox 'Internal'

 # ---- 외부: 다시 실행하면 새 메일 없음, 사용 중이면 미룸, 전송 실패 처리 ----
 $script:bodyReads.Clear();$script:sentFiles.Clear()
 $syncRequest.requestId=[Guid]::NewGuid().ToString('N')
 $outcome=Invoke-ExternalSyncJob $syncRequest $ext $extInbox 'config'
 Check ($outcome.code -ceq 'SYNC_NOTHING_NEW' -and $script:bodyReads.Count -eq 0 -and $script:sentFiles.Count -eq 0) 'nothing new: no body read, no transfer'
 $script:inboxIds=@('10000006')+$script:inboxIds
 $script:idle=@{seconds=5;locked=$false};$syncRequest.requestId=[Guid]::NewGuid().ToString('N')
 $outcome=Invoke-ExternalSyncJob $syncRequest $ext $extInbox 'config'
 Check ($outcome.code -ceq 'SYNC_POSTPONED_PC_IN_USE' -and $script:sentFiles.Count -eq 0 -and (Read-MailSyncLedger $ext).sent -cnotcontains '10000006') 'user came back: postponed without touching the screen'
 Check (-not (Test-Path (Join-Path $ext "outbox/MailTransfer-Result-$($syncRequest.requestId).txt"))) 'postponed sync leaves no outgoing file'
 $script:idle=@{seconds=600;locked=$true};$syncRequest.requestId=[Guid]::NewGuid().ToString('N')
 Check ((Invoke-ExternalSyncJob $syncRequest $ext $extInbox 'config').code -ceq 'SYNC_POSTPONED_PC_IN_USE') 'locked screen: postponed'
 $script:idle=@{seconds=600;locked=$false};$script:sendError='CLICK_TARGET_NOT_UNIQUE';$syncRequest.requestId=[Guid]::NewGuid().ToString('N')
 Expect-Error {Invoke-ExternalSyncJob $syncRequest $ext $extInbox 'config'} 'CLICK_TARGET_NOT_UNIQUE' 'transfer failure surfaces'
 Check ((Read-MailSyncLedger $ext).sent -cnotcontains '10000006' -and -not (Test-Path (Join-Path $ext "outbox/MailTransfer-Result-$($syncRequest.requestId).txt"))) 'failed transfer: mail stays unsent and file removed'
 $script:sendError='TRANSFER_SUBMITTED_UNCONFIRMED';$syncRequest.requestId=[Guid]::NewGuid().ToString('N')
 Expect-Error {Invoke-ExternalSyncJob $syncRequest $ext $extInbox 'config'} 'TRANSFER_SUBMITTED_UNCONFIRMED' 'unconfirmed transfer surfaces'
 Check ((Read-MailSyncLedger $ext).sent -ccontains '10000006') 'unconfirmed transfer is never resent automatically'
 # 내부 PC의 직접 요청이 와 있으면 양보
 $script:sendError='';$script:inboxIds=@('10000007')+$script:inboxIds;$syncRequest.requestId=[Guid]::NewGuid().ToString('N')
 $waiting=Join-Path $extInbox ('MailTransfer-Request-'+('d'*32)+'.txt');Write-BridgeJson $waiting @{schemaVersion=4;kind='mail-request';requestId=('d'*32)}
 $before=$script:sentFiles.Count
 Check ((Invoke-ExternalSyncJob $syncRequest $ext $extInbox 'config').code -ceq 'SYNC_POSTPONED_REQUEST_WAITING' -and $script:sentFiles.Count -eq $before -and (Read-MailSyncLedger $ext).sent -cnotcontains '10000007') 'pending internal request goes first'
 Remove-Item $waiting
 $script:sendError='';$script:sessionCode='WEBMAIL_SESSION_EXPIRED';$syncRequest.requestId=[Guid]::NewGuid().ToString('N')
 Check ((Invoke-ExternalSyncJob $syncRequest $ext $extInbox 'config').code -ceq 'WEBMAIL_SESSION_EXPIRED') 'expired session: skipped with the session code'
 $script:sessionCode=''

 # ---- 외부: 언제 시작할지 ----
 $script:started=New-Object Collections.Generic.List[string]
 function global:Start-ExternalWorker {param([string]$RequestPath,[string]$StateDirectory,[string]$Inbox,[string]$Configuration,[string]$RequestId)
  $script:started.Add($RequestPath);return @{process=$null;statusFile='';requestId=$RequestId;startedAt=[DateTime]::UtcNow;watchdogAt=[DateTime]::MinValue}
 }
 $now=[DateTime]::UtcNow
 $state=New-ExternalBridgeState;$state.stateDir=$ext;$state.inbox=$extInbox;$state.config='config';$state.transferReady=$true
 Check ((Get-ExternalSyncDecision $state $now) -ceq 'disabled') 'off by default'
 Set-ExternalSyncSettings $state ([pscustomobject]@{enabled=$true;intervalMinutes=30;idleMinutes=3;count=20}) $now
 Check ((Get-ExternalSyncDecision $state $now.AddSeconds(90)) -ceq 'extension-away') 'settings expire when the extension stops reporting'
 Check ((Get-ExternalSyncDecision $state $now) -ceq 'waiting') 'recent attempt: wait for the interval'
 $state.syncNextAt=[DateTime]::MinValue
 $later=$now.AddMinutes(31);Set-ExternalSyncSettings $state ([pscustomobject]@{enabled=$true;intervalMinutes=30;idleMinutes=3;count=20}) $later
 Write-ExtensionHeartbeat $ext ([pscustomobject]@{version='1.1.0';mailTab=[pscustomobject]@{present=$true;mainframe=$false}})
 Check ((Get-ExternalSyncDecision $state $later) -ceq 'webmail-tab-missing') 'needs a logged-in webmail tab'
 Write-ExtensionHeartbeat $ext ([pscustomobject]@{version='1.1.0';mailTab=[pscustomobject]@{present=$true;mainframe=$true}})
 $script:idle=@{seconds=20;locked=$false};Check ((Get-ExternalSyncDecision $state $later) -ceq 'pc-in-use') 'waits while the PC is in use'
 $script:idle=@{seconds=-1;locked=$false};Check ((Get-ExternalSyncDecision $state $later) -ceq 'pc-in-use') 'unknown idle time never starts'
 $script:idle=@{seconds=600;locked=$true};Check ((Get-ExternalSyncDecision $state $later) -ceq 'screen-locked') 'never starts on a locked screen'
 $script:idle=@{seconds=600;locked=$false}
 $state.transferReady=$false;Check ((Get-ExternalSyncDecision $state $later) -ceq 'transfer-not-ready') 'needs transfer module';$state.transferReady=$true
 $state.active=@{requestId='x'};Check ((Get-ExternalSyncDecision $state $later) -ceq 'busy') 'never overlaps another request';$state.active=$null
 $saved=Read-MailSyncLedger $ext;$unpaired=Read-MailSyncLedger $ext;$unpaired.paired=$false;Save-MailSyncLedger $ext $unpaired
 Check ((Get-ExternalSyncDecision $state $later) -ceq 'not-paired') 'never starts before the internal PC has asked once'
 Save-MailSyncLedger $ext $saved
 Check ((Get-ExternalSyncDecision $state $later) -ceq 'start') 'idle, paired, due: start'
 Update-ExternalSync $state $later
 Check ($script:started.Count -eq 1 -and $state.active.sync -eq $true -and $state.phase -ceq 'working') 'sync worker started'
 $syncFile=Read-BridgeJson $script:started[0]
 Check ($syncFile.kind -ceq 'sync-request' -and $syncFile.count -eq 20 -and $syncFile.idleSeconds -eq 180 -and (Split-Path -Parent $script:started[0]) -ceq (Join-Path $ext 'sync')) 'sync request file kept outside the receive folder'
 $records=@((Join-Path $ext "worker-$($state.active.requestId).status.json"),(Join-Path $ext "worker-$($state.active.requestId).trace.json"),(Join-Path $ext "logs/MailTransfer-Trace-$($state.active.requestId).jsonl"))
 [void][IO.Directory]::CreateDirectory((Join-Path $ext 'logs'));foreach($record in $records){Set-Content -LiteralPath $record -Value '{}'}
 Complete-ExternalSync $state $state.active ([pscustomobject]@{phase='done';code='success';collectedCount=2;sendStatus='submitted'}) $later
 Check (-not (Test-Path $script:started[0]) -and $state.syncLastCode -ceq 'success' -and $state.syncFailures -eq 0) 'finished sync cleans its request file'
 Check (@($records|Where-Object{Test-Path $_}).Count -eq 0) 'routine sync leaves no per-run record files'
 foreach($record in $records){Set-Content -LiteralPath $record -Value '{}'}
 Complete-ExternalSync $state $state.active ([pscustomobject]@{phase='done';code='CLICK_TARGET_NOT_UNIQUE';collectedCount=0;sendStatus='failed'}) $later
 Check (@($records|Where-Object{Test-Path $_}).Count -eq 3 -and $state.syncFailures -eq 1) 'failed transfer keeps its records for diagnosis'
 $state.syncFailures=0
 $state.active=$null
 Check ((Get-ExternalSyncDecision $state $later.AddMinutes(1)) -ceq 'waiting') 'next sync waits for the interval'
 # 화면 전송 실패가 3번 이어지면 스스로 멈춤, 다시 켜면 재개
 foreach($n in 1..3){Complete-ExternalSync $state @{requestPath=''} ([pscustomobject]@{phase='done';code='CLICK_TARGET_NOT_UNIQUE';collectedCount=0;sendStatus='failed'}) $later}
 Check ($state.syncSuspended -and (Get-ExternalSyncDecision $state $later.AddHours(2)) -cin @('suspended','extension-away')) 'three transfer failures suspend sync'
 Set-ExternalSyncSettings $state ([pscustomobject]@{enabled=$false}) $later
 Set-ExternalSyncSettings $state ([pscustomobject]@{enabled=$true;intervalMinutes=30;idleMinutes=3;count=20}) $later
 Check (-not $state.syncSuspended -and $state.syncFailures -eq 0) 'turning it off and on resumes'
 Complete-ExternalSync $state @{requestPath=''} ([pscustomobject]@{phase='done';code='WEBMAIL_SESSION_EXPIRED';collectedCount=0;sendStatus='not-started'}) $later
 Check (-not $state.syncSuspended -and $state.syncFailures -eq 0) 'login expiry does not count as a transfer failure'
 Complete-ExternalSync $state @{requestPath='';stopRequested=$true} ([pscustomobject]@{phase='done';code='USER_ABORTED';collectedCount=0;sendStatus='failed'}) $later
 Check ($state.syncSuspended -and $state.syncLastCode -ceq 'USER_ABORTED') 'F4 stop suspends sync until re-enabled'
 Complete-ExternalSync $state @{requestPath=''} ([pscustomobject]@{phase='done';code='SYNC_POSTPONED_PC_IN_USE';collectedCount=0;sendStatus='not-started'}) $later
 Check ($state.syncNextAt -eq $later.AddMinutes(5)) 'postponed sync retries in five minutes'

 # ---- 독립 검토에서 나온 사례 ----
 # (1) 증분 요청에서 새 메일 하나를 읽지 못해도, 가진 메일은 그대로 두고 그 메일만 실패로 알림
 $script:inboxIds=@('40000005','40000004','40000003');$script:failIds=@{'40000005'='ORIGINAL_MAIL_TEXT_NOT_FOUND'}
 $request=[pscustomobject]@{requestId=('a'*32);count=3;collection=$null;sealedCredential=$null;have=@('40000004','40000003')}
 $result=Read-ExternalMailRequest $request (Join-Path $ext 'EdgeProfile') $null
 Check ($result.status -ceq 'partial' -and $result.incremental -eq $true -and @($result.mails).Count -eq 0 -and @($result.failedMails).Count -eq 1 -and ($result.order -join ',') -ceq '40000005,40000004,40000003') "one unreadable new mail is a partial incremental result ($($result.status))"
 $s=InternalState;$s.publicXml=$extPublic;$s.resultAiSignature='off'
 $s.mails=@((NewMail '40000004'),(NewMail '40000003'))
 Submit-InternalBridgeRequest $s 'refresh' '' '' $int '' 5;[void]$s.sendQueue.Dequeue()
 $wireResult=@{schemaVersion=4;kind='mail-result';requestId=$s.pendingId;createdAt=[DateTime]::UtcNow.ToString('o');status=$result.status;authenticated=$true;mails=@();failedMails=@($result.failedMails);incremental=$true;order=@($result.order)}
 Write-BridgeJson (Join-Path $intInbox ('MailTransfer-Result-'+$s.pendingId+'.txt')) $wireResult
 Update-InternalBridgeInbox $s $intInbox $int
 Check ((Uids $s.mails) -ceq '40000004,40000003' -and -not $s.busy -and $s.status -like '*1건은 가져오지 못했습니다*') "internal keeps held mails and reports the unreadable one ($($s.status))"
 Invoke-BridgeExchangeCleanup $int $intInbox 'Internal'
 $script:failIds=@{'40000005'='ORIGINAL_MAIL_TEXT_NOT_FOUND';'40000004'='ORIGINAL_MAIL_TEXT_NOT_FOUND';'40000003'='ORIGINAL_MAIL_TEXT_NOT_FOUND'}
 $request.have=@('49999999')
 $result=Read-ExternalMailRequest $request (Join-Path $ext 'EdgeProfile') $null
 Check ($result.status -ceq 'failed' -and $null -eq $result.incremental) 'nothing held and nothing readable is still a failure'
 $script:failIds=@{}

 # (2) 수신 폴더에 쌓인 묶음을 만든 순서와 다르게 읽어도 목록 순서가 같음
 $older=New-MailSyncPacket ([Guid]::NewGuid().ToString('N')) @((NewMail '10000007'),(NewMail '10000006'),(NewMail '10000005')) @('10000007','10000006','10000005','10000003','10000002') $extKey
 Start-Sleep -Milliseconds 20
 $newer=New-MailSyncPacket ([Guid]::NewGuid().ToString('N')) @((NewMail '10000009'),(NewMail '10000008')) @('10000009','10000008','10000007','10000006','10000005','10000003','10000002') $extKey
 $wireOlder=($older|ConvertTo-Json -Depth 100 -Compress)|ConvertFrom-Json;$wireNewer=($newer|ConvertTo-Json -Depth 100 -Compress)|ConvertFrom-Json
 $s=InternalState;$s.publicXml=$extPublic;$s.mails=@((NewMail '10000003'),(NewMail '10000002'))
 [void](Merge-InternalSyncPacket $s $wireNewer $int);[void](Merge-InternalSyncPacket $s $wireOlder $int)
 Check ((Uids $s.mails) -ceq '10000009,10000008,10000007,10000006,10000005,10000003,10000002') "packets read newest-first still end in inbox order ($(Uids $s.mails))"
 $s=InternalState;$s.publicXml=$extPublic;$s.mails=@((NewMail '10000003'),(NewMail '10000002'))
 [void](Merge-InternalSyncPacket $s $wireOlder $int);[void](Merge-InternalSyncPacket $s $wireNewer $int)
 Check ((Uids $s.mails) -ceq '10000009,10000008,10000007,10000006,10000005,10000003,10000002') "packets read oldest-first end in inbox order ($(Uids $s.mails))"
 $s=InternalState;$s.publicXml=$extPublic
 [void](Merge-InternalSyncPacket $s $wireNewer $int);[void](Merge-InternalSyncPacket $s $wireOlder $int)
 Check ((Uids $s.mails) -ceq '10000009,10000008,10000007,10000006,10000005') "older packet lands below the newer one on an empty list ($(Uids $s.mails))"
 $joined=Join-MailLists @((NewMail '10000009'),(NewMail '10000007'),(NewMail '10000002'),(NewMail '10000001')) @((NewMail '10000006'),(NewMail '10000005')) @('10000007','10000006','10000005') -Older
 Check ((Uids $joined.mails) -ceq '10000009,10000007,10000006,10000005,10000002,10000001' -and $joined.added -eq 2) "older mails go right below their neighbour ($(Uids $joined.mails))"
 Check ((Read-BridgeJson (Join-Path $int 'last-mail-result.json')).orderTicks -match '^\d{15,}$') 'list order time saved with the cache'

 # (4) 미리 받은 묶음이 이미 받은 메일을 밀어내지 않음(직접 불러오기 한도 1000건과 같음)
 $s=InternalState;$s.publicXml=$extPublic;$s.mails=@(1..800|ForEach-Object{NewMail ([string](50000000+$_))})
 $one=($(New-MailSyncPacket ([Guid]::NewGuid().ToString('N')) @((NewMail '59999999')) @('59999999') $extKey)|ConvertTo-Json -Depth 100 -Compress)|ConvertFrom-Json
 [void](Merge-InternalSyncPacket $s $one $int)
 Check ($s.mails.Count -eq 801 -and [string]$s.mails[0].sourceUid -ceq '59999999') "sync merge keeps all 800 held mails ($($s.mails.Count))"

 # (5) 요약 개수 한도로 요약하지 않은 메일은 가진 것으로 봄(다시 읽지 않음)
 $aiPrefs=[pscustomobject]@{enabled=$true;provider='gemini';extractSchedule=$true;maxCount=2}
 $s=InternalState;$s.resultAiSignature=Get-MailAiSignature $aiPrefs
 $limited=NewMail '10000001';$limited|Add-Member -NotePropertyName ai -NotePropertyValue ([pscustomobject]@{status='not-requested';error='AI_LIMIT'})
 $failedAi=NewMail '10000000';$failedAi|Add-Member -NotePropertyName ai -NotePropertyValue ([pscustomobject]@{status='failed';error='AI_TIMEOUT'})
 $s.mails=@((NewMail '10000003' '제목' 'success'),(NewMail '10000002' '제목' 'success'),$limited,$failedAi)
 Check ((@(Get-InternalKnownMailIds $s $aiPrefs) -join ',') -ceq '10000003,10000002,10000001') 'mails skipped by the AI count limit count as held; failed summaries are re-read'

 # (9) 이미 받은 자동 동기화 묶음보다 먼저 만들어진 직접 응답이 늦게 읽혀도 메일이 빠지지 않음
 $s=InternalState;$s.publicXml=$extPublic;$s.resultAiSignature='off'
 $s.mails=@((NewMail '10000004'),(NewMail '10000003'),(NewMail '10000001'))
 Submit-InternalBridgeRequest $s 'refresh' '' '' $int '' 5;[void]$s.sendQueue.Dequeue()
 $directAt=[DateTime]::UtcNow.ToString('o')
 Start-Sleep -Milliseconds 20
 $pushed=($(New-MailSyncPacket ([Guid]::NewGuid().ToString('N')) @((NewMail '10000006')) @('10000006','10000005','10000004','10000003','10000001') $extKey)|ConvertTo-Json -Depth 100 -Compress)|ConvertFrom-Json
 [void](Merge-InternalSyncPacket $s $pushed $int)
 Write-BridgeJson (Join-Path $intInbox ('MailTransfer-Result-'+$s.pendingId+'.txt')) @{schemaVersion=4;kind='mail-result';requestId=$s.pendingId;createdAt=$directAt;status='success';authenticated=$true;mails=@((NewMail '10000005'));failedMails=@();incremental=$true;order=@('10000005','10000004','10000003','10000001')}
 Update-InternalBridgeInbox $s $intInbox $int
 Check ((Uids $s.mails) -ceq '10000006,10000005,10000004,10000003,10000001' -and -not $s.busy) "late direct result keeps the newer pre-synced mail ($(Uids $s.mails))"
 Invoke-BridgeExchangeCleanup $int $intInbox 'Internal'
 Check ((Get-BridgeTimeTicks '2026-12-14T00:00:00.0000000Z') -eq (New-Object DateTime 2026,12,14,0,0,0,([DateTimeKind]::Utc)).Ticks -and (Get-BridgeTimeTicks '') -eq 0 -and (Get-BridgeTimeTicks 'x') -eq 0) 'packet time parsed from text'
 $s.orderTicks=[long]5;Set-InternalPublicKey $s $otherKey.ToXmlString($false)
 Check ($s.orderTicks -eq 0) 'a changed external key restarts the list order clock'
 Set-InternalPublicKey $s ''

 # (10) 받은 묶음 번호는 유효 기간(7일) 동안 올 수 있는 개수만큼 기억
 $s=InternalState;$s.publicXml=$extPublic;$s.syncSeenIds=@(1..2100|ForEach-Object{[Guid]::NewGuid().ToString('N')})
 [void](Merge-InternalSyncPacket $s $wireOlder $int)
 $s.syncSeenIds=@(@($s.syncSeenIds)+@(1..300|ForEach-Object{[Guid]::NewGuid().ToString('N')}))
 Check ((Merge-InternalSyncPacket $s $wireOlder $int).result -ceq 'duplicate') 'an old packet is still refused after 300 newer ones'
 Check (@(Read-InternalSyncSeen $int).Count -eq 2101) 'long seen list survives a restart'
 Remove-Item (Join-Path $int 'sync-inbox.json'),(Join-Path $int 'last-mail-result.json') -ErrorAction SilentlyContinue

 # (3) 일시적인 읽기 실패는 다음 동기화에서 다시 시도, 세 번 실패하면 그만둠
 $script:sendError='';$script:idle=@{seconds=600;locked=$false}
 Add-MailSyncLedgerSent $ext @('40000001')
 $script:inboxIds=@('40000002','40000001');$script:failIds=@{'40000002'='DIRECT_PAGE_READ_FAILED'}
 $syncRequest.requestId=[Guid]::NewGuid().ToString('N')
 $outcome=Invoke-ExternalSyncJob $syncRequest $ext $extInbox 'config'
 $ledger=Read-MailSyncLedger $ext
 Check ($outcome.code -ceq 'DIRECT_PAGE_READ_FAILED' -and $ledger.sent -cnotcontains '40000002' -and $ledger.retry['40000002'] -eq 1) "a failed body read is retried, not recorded as sent ($($outcome.code))"
 $script:failIds=@{};$syncRequest.requestId=[Guid]::NewGuid().ToString('N')
 $outcome=Invoke-ExternalSyncJob $syncRequest $ext $extInbox 'config'
 $ledger=Read-MailSyncLedger $ext
 Check ($outcome.code -ceq 'success' -and $ledger.sent -ccontains '40000002' -and -not $ledger.retry.ContainsKey('40000002')) 'the retry succeeds and clears its counter'
 $script:inboxIds=@('40000003')+$script:inboxIds;$script:failIds=@{'40000003'='ORIGINAL_MAIL_TEXT_NOT_FOUND'}
 $codes=@(foreach($n in 1..3){$syncRequest.requestId=[Guid]::NewGuid().ToString('N');(Invoke-ExternalSyncJob $syncRequest $ext $extInbox 'config').code})
 Check (($codes -join ',') -ceq 'ORIGINAL_MAIL_TEXT_NOT_FOUND,ORIGINAL_MAIL_TEXT_NOT_FOUND,SYNC_NOTHING_NEW' -and (Read-MailSyncLedger $ext).sent -ccontains '40000003') "an unreadable mail is given up after three tries ($($codes -join ','))"
 $script:inboxIds=@('40000004')+$script:inboxIds;$script:failIds=@{'40000004'='WEBMAIL_SESSION_EXPIRED'}
 foreach($n in 1..4){$syncRequest.requestId=[Guid]::NewGuid().ToString('N');[void](Invoke-ExternalSyncJob $syncRequest $ext $extInbox 'config')}
 $ledger=Read-MailSyncLedger $ext
 Check ($ledger.sent -cnotcontains '40000004' -and -not $ledger.retry.ContainsKey('40000004')) 'login or connection failures never give a mail up'
 $script:failIds=@{}
 Invoke-BridgeExchangeCleanup $int $intInbox 'Internal'
 Get-ChildItem -LiteralPath $intInbox -Filter 'MailTransfer-Result-*.txt'|Remove-Item -Force

 # (6) 미룬 동기화는 주기가 아니라 5분 뒤에 다시 확인
 $state=New-ExternalBridgeState;$state.stateDir=$ext;$state.inbox=$extInbox;$state.config='config';$state.transferReady=$true
 $base=[DateTime]::UtcNow.AddHours(3)
 $postponed=Read-MailSyncLedger $ext;$postponed.paired=$true;$postponed.lastAttemptTicks=$base.Ticks;$postponed.lastOutcome='SYNC_POSTPONED_PC_IN_USE';Save-MailSyncLedger $ext $postponed
 Set-ExternalSyncSettings $state ([pscustomobject]@{enabled=$true;intervalMinutes=30;idleMinutes=3;count=20}) $base.AddMinutes(4)
 Check ((Get-ExternalSyncDecision $state $base.AddMinutes(4)) -ceq 'waiting' -and $state.syncNextAt -eq $base.AddMinutes(5)) 'postponed sync waits five minutes'
 Set-ExternalSyncSettings $state ([pscustomobject]@{enabled=$true;intervalMinutes=30;idleMinutes=3;count=20}) $base.AddMinutes(6)
 Check ((Get-ExternalSyncDecision $state $base.AddMinutes(6)) -ceq 'start') 'postponed sync is due again after five minutes, not a full interval'
 $postponed.lastOutcome='success';Save-MailSyncLedger $ext $postponed
 Check ((Get-ExternalSyncDecision $state $base.AddMinutes(6)) -ceq 'waiting' -and $state.syncNextAt -eq $base.AddMinutes(30)) 'a finished sync still waits the full interval'

 # (7) 응답 없음으로 앱이 중지시킨 것은 F4 중지로 보지 않고 실패 1회로 셈
 $state.syncSuspended=$false;$state.syncFailures=0
 Complete-ExternalSync $state @{requestPath='';stopRequested=$true;watchdogAt=$base} ([pscustomobject]@{phase='done';code='USER_ABORTED';collectedCount=0;sendStatus='failed'}) $base
 Check (-not $state.syncSuspended -and $state.syncFailures -eq 1 -and $state.syncLastCode -ceq 'OPERATION_STEP_TIMEOUT') "one timeout does not suspend sync ($($state.syncLastCode))"
 Complete-ExternalSync $state @{requestPath='';stopRequested=$true;watchdogAt=$base} $null $base
 Complete-ExternalSync $state @{requestPath='';stopRequested=$true;watchdogAt=$base} $null $base
 Check ($state.syncSuspended -and $state.syncLastCode -ceq 'OPERATION_STEP_TIMEOUT') 'three timeouts in a row suspend sync'

 # (8) 화면 전송 전에 난 오류는 전송 실패로 세지 않고, 기록은 진단용으로 남김
 $state.syncSuspended=$false;$state.syncFailures=0
 $errorId=[Guid]::NewGuid().ToString('N')
 $records=@((Join-Path $ext "worker-$errorId.status.json"),(Join-Path $ext "worker-$errorId.trace.json"))
 foreach($record in $records){Set-Content -LiteralPath $record -Value '{}'}
 foreach($n in 1..4){Complete-ExternalSync $state @{requestPath='';requestId=$errorId} ([pscustomobject]@{phase='done';code='ANOTHER_INPUT_GUARD_IS_RUNNING';collectedCount=0;sendStatus='error'}) $base}
 Check (-not $state.syncSuspended -and $state.syncFailures -eq 0 -and @($records|Where-Object{Test-Path $_}).Count -eq 2) 'errors before the transfer are not counted as transfer failures and keep their records'
 $nextId=[Guid]::NewGuid().ToString('N');Set-Content -LiteralPath (Join-Path $ext "worker-$nextId.status.json") -Value '{}'
 Complete-ExternalSync $state @{requestPath='';requestId=$nextId} ([pscustomobject]@{phase='done';code='CLICK_TARGET_NOT_UNIQUE';collectedCount=0;sendStatus='failed'}) $base
 Check (@($records|Where-Object{Test-Path $_}).Count -eq 0 -and (Test-Path (Join-Path $ext "worker-$nextId.status.json"))) 'only the latest failed run keeps its records'
 Check ((Get-Content -Raw (Join-Path $program 'External-Worker.ps1')) -match "workerSync -and \`$script:workerSendStatus -eq 'not-started'\)\{'error'\}") 'worker reports pre-transfer sync errors separately'

 # (11) 자동 동기화는 전용 웹메일 창 상태 표시를 바꾸지 않음
 Check ((Get-Content -Raw (Join-Path $program 'Start-Bridge.ps1')) -match "if\(-not \`$State\.active\.sync\)\{\s+if\(\`$status\.phase-in@\('authenticating','collecting','summarizing'\)\)") 'sync does not touch the dedicated browser status'

 # ---- 확장프로그램 폴링 응답: 설정 반영, fast 표시 ----
 $app=@{role='External';external=(New-ExternalBridgeState);stateDir=$ext;setupActive=$false}
 $app.external.stateDir=$ext
 $poll={param($bodyText)
  $stream=New-Object IO.MemoryStream
  Handle-ExtensionBridgeRequest $stream (New-Object IO.StringReader($bodyText)) 'POST' '/api/ext/probe/poll' @{'x-exmail-extension'='1';'content-type'='application/json';'content-length'=[string]$bodyText.Length} $app
  return (([Text.Encoding]::UTF8.GetString($stream.ToArray()) -split "`r`n`r`n",2)[1]|ConvertFrom-Json)
 }
 $reply=& $poll '{"version":"1.1.0","mailTab":{"present":true,"mainframe":true},"sync":{"enabled":true,"intervalMinutes":10,"idleMinutes":2,"count":15}}'
 Check ($reply.role -ceq 'External' -and $reply.fast -eq $false -and $reply.sync.enabled -eq $true -and $app.external.sync.intervalMinutes -eq 10 -and $app.external.sync.count -eq 15) 'poll applies sync settings'
 $app.external.active=@{requestId='x'}
 $reply=& $poll '{"version":"1.0.0","mailTab":{"present":true,"mainframe":true}}'
 Check ($reply.fast -eq $true -and $reply.sync.enabled -eq $false -and -not $app.external.sync.enabled) 'poll without sync settings (old extension) means off; fast while collecting'

 # ---- 확장프로그램 화면용 상태·로그인 주소 ----
 $call={param($target,$method,$path,$bodyText)
  $stream=New-Object IO.MemoryStream
  Handle-ExtensionBridgeRequest $stream (New-Object IO.StringReader($bodyText)) $method $path @{'x-exmail-extension'='1';'content-type'='application/json';'content-length'=[string]$bodyText.Length} $target
  $parts=[Text.Encoding]::UTF8.GetString($stream.ToArray()) -split "`r`n`r`n",2
  return @{head=$parts[0];body=($parts[1]|ConvertFrom-Json)}
 }
 $reply=& $call $app 'GET' '/api/ext/state' ''
 Check ($reply.body.role -ceq 'External' -and $reply.body.busy -eq $true -and $reply.body.setupActive -eq $false -and $null -ne $reply.body.sync -and $reply.body.mailTab -is [bool]) 'external state for the extension screen'
 $reply=& $call $app 'POST' '/api/ext/login' '{"userName":"u","password":"p"}'
 Check ($reply.head -match ' 400 ' -and $reply.body.error -ceq 'ROLE_NOT_INTERNAL') 'login is refused on the external PC'

 $loginDir=Join-Path $root 'LoginInternal';New-Item -ItemType Directory -Force -Path (Join-Path $loginDir 'outbox')|Out-Null
 $inner=InternalState;$inner.attachmentDataDirectory=$loginDir
 $inApp=@{role='Internal';internal=$inner;stateDir=$loginDir;setupActive=$false}
 $reply=& $call $inApp 'GET' '/api/ext/state' ''
 Check ($reply.body.role -ceq 'Internal' -and $reply.body.keyReady -eq $false -and $reply.body.busy -eq $false -and $reply.body.count -eq 0 -and $reply.body.listId -is [string]) 'internal state before the first connection'
 $reply=& $call $inApp 'POST' '/api/ext/login' '{"userName":"u","password":"p"}'
 Check ($reply.body.error -ceq 'EXTERNAL_KEY_NOT_READY' -and -not $inner.busy -and @(Get-ChildItem (Join-Path $loginDir 'outbox')).Count -eq 0) 'login before the connection key is refused without writing a request'
 Set-InternalPublicKey $inner $extPublic
 foreach($bad in @('{"userName":"u","password":""}','{"userName":"","password":"p"}','{"userName":"u"}','{"userName":"u","password":12345}',('{"userName":"u","password":"'+('p'*257)+'"}'))){
  $reply=& $call $inApp 'POST' '/api/ext/login' $bad
  Check ($reply.body.error -ceq 'CREDENTIAL_INVALID' -and -not $inner.busy) "bad login input refused ($($bad.Substring(0,[Math]::Min(34,$bad.Length))))"
 }
 $inApp.setupActive=$true
 $reply=& $call $inApp 'POST' '/api/ext/login' '{"userName":"u","password":"p"}'
 Check ($reply.body.error -ceq 'SETUP_IN_PROGRESS') 'login is refused during setup'
 $inApp.setupActive=$false
 $secret='Pw-'+[Guid]::NewGuid().ToString('N')
 $reply=& $call $inApp 'POST' '/api/ext/login' ('{"userName":"tester01","password":"'+$secret+'","count":7}')
 $written=@(Get-ChildItem (Join-Path $loginDir 'outbox') -Filter 'MailTransfer-Request-*.txt')
 $wire=if($written.Count -eq 1){Get-Content -Raw -LiteralPath $written[0].FullName}else{''}
 $packet=if($wire){$wire|ConvertFrom-Json}else{$null}
 Check ($reply.body.ok -eq $true -and $written.Count -eq 1 -and $packet.kind -ceq 'mail-request' -and $packet.count -eq 7 -and $null -ne $packet.sealedCredential -and -not $wire.Contains($secret) -and -not $wire.Contains('tester01')) 'login from the extension writes one sealed request (no plain credential)'
 $opened=Unprotect-BridgeCredential $extKey $packet.sealedCredential ([string]$packet.requestId)
 Check ($opened.UserName -ceq 'tester01' -and $opened.GetNetworkCredential().Password -ceq $secret) 'the external key opens the sealed login'
 $reply=& $call $inApp 'GET' '/api/ext/state' ''
 Check ($reply.body.busy -eq $true -and $reply.body.keyReady -eq $true -and $reply.body.lastCount -eq 7 -and -not ($reply.body|ConvertTo-Json -Depth 6).Contains($secret)) 'state shows the request in progress and never echoes the password'
 $reply=& $call $inApp 'POST' '/api/ext/login' '{"userName":"u","password":"p"}'
 Check ($reply.body.error -ceq 'REQUEST_ALREADY_PENDING') 'a second login while one is pending is refused'
 $reply=& $call $inApp 'GET' '/api/ext/mails' ''
 Check ($reply.body.role -ceq 'Internal' -and $reply.body.busy -eq $true -and $null -ne $reply.body.listId -and @($reply.body.mails).Count -eq 0) 'mail list reply carries the state'
}finally{
 $extKey.Dispose();$otherKey.Dispose()
 Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue
}
if($failures.Count){Write-Host ("FAILED {0}: {1}" -f $failures.Count,($failures -join '; '));exit 1}
Write-Host 'PASS speed-up (incl. review cases: partial incremental, out-of-order packets, retry counter, 5-minute postpone, timeout vs F4): signed sync packet, ledger, idle/lock/pairing schedule, suspend rules, internal merge/dedupe/forgery refusal, saved connection key, incremental refresh (have/order), stale-key recovery, inbox re-parse skip, extension batch size and fast poll'
