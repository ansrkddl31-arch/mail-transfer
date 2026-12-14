#requires -Version 5.1
# Processes exactly one external request (key or mail) in its own process and reports progress as JSON,
# so the shared loopback UI stays responsive while Edge/biometric and the screen send run (10s-minutes).
param([Parameter(Mandatory=$true)][string]$RequestPath,[Parameter(Mandatory=$true)][string]$StateDirectory,[Parameter(Mandatory=$true)][string]$Inbox,[Parameter(Mandatory=$true)][string]$Configuration,[Parameter(Mandatory=$true)][string]$StatusFile,[int]$ControllerPid=0,[long]$ControllerStart=0)
$ErrorActionPreference='Stop'
$root=$PSScriptRoot
. (Join-Path $root 'OperationTrace.ps1')
$traceRequestId=[IO.Path]::GetFileNameWithoutExtension($RequestPath) -replace '^MailTransfer-Request-',''
if($traceRequestId-cmatch'^[a-f0-9]{32}$'){Initialize-OperationTrace $StateDirectory $traceRequestId}
Set-OperationStep 'WORKER_IMPORT' 45
. (Join-Path $root 'Common.ps1')
$workerStateDirectory=$StateDirectory;$workerInbox=$Inbox
. (Join-Path $root 'Start-External.ps1') -LibraryOnly
$StateDirectory=$workerStateDirectory;$Inbox=$workerInbox
$script:workerAiInfo=$null;$script:workerCollectionStatus='not-started';$script:workerCollectedCount=0;$script:workerCollectionError='';$script:workerCollectionDetails=@{};$script:workerFailedCount=0;$script:workerCollectionFailures=@();$script:workerResultPath='';$script:workerSendStatus='not-started';$script:workerSync=$false
function Write-WorkerStatus { param([string]$Phase,[string]$Status,[string]$Code='') try{ Write-BridgeJson $StatusFile @{aiInfo=$script:workerAiInfo;phase=$Phase;status=$Status;code=$Code;collectionStatus=$script:workerCollectionStatus;collectedCount=$script:workerCollectedCount;failedCount=$script:workerFailedCount;collectionFailures=$script:workerCollectionFailures;collectionError=$script:workerCollectionError;collectionDetails=$script:workerCollectionDetails;resultFile=$script:workerResultPath;sendStatus=$script:workerSendStatus;inputLocked=$(if(('MailTransfer.InputGuard'-as[type])){[MailTransfer.InputGuard]::Locked}else{$false});operationPhase=$(if(('MailTransfer.InputGuard'-as[type])){[MailTransfer.InputGuard]::Phase}else{''});at=[DateTime]::UtcNow.ToString('o')} }catch{} }
try{
 Set-OperationStep 'REQUEST_READ' 15
 $packet=Read-BridgeJson $RequestPath
 if(-not(Test-BridgeId ([string]$packet.requestId))){throw 'REQUEST_ID_INVALID'}
 Set-OperationStep 'GUARD_START' 15
 Start-MailInputGuard ([string]$packet.requestId) -Phase '요청 준비' -ControllerPid $ControllerPid -ControllerStart $ControllerStart
 Write-WorkerStatus 'working' '내부 요청을 처리합니다.'
 $packet=Read-BridgeJson $RequestPath
 $id=[string]$packet.requestId
 if(-not (Test-BridgeId $id)){throw 'REQUEST_ID_INVALID'}
 if($packet.kind -eq 'sync-request'){
  $script:workerSync=$true
  # 자동 동기화: 내부 요청 없이, 새 메일만 미리 보냅니다(Sync.ps1). 새 메일이 없으면 화면을 건드리지 않습니다.
  Write-WorkerStatus 'collecting' '자동 동기화: 새 메일을 확인합니다. 마우스·키보드 사용 가능 · F4 중지'
  $sync=Invoke-ExternalSyncJob $packet $StateDirectory $Inbox $Configuration
  $script:workerSendStatus=[string]$sync.sendStatus;$script:workerCollectedCount=[int]$sync.count
  if($sync.code -eq 'success'){$script:workerCollectionStatus='success'}
  Set-OperationStep 'FINISH' 20
  Complete-OperationTrace ''
  Write-WorkerStatus 'done' (Get-MailSyncOutcomeText ([string]$sync.code) ([int]$sync.count)) ([string]$sync.code)
  return
 }
 $outbox=Join-Path $StateDirectory 'outbox';[void][IO.Directory]::CreateDirectory($outbox)
 $resultPath=Join-Path $outbox ('MailTransfer-Result-'+$id+'.txt');$script:workerResultPath=$resultPath
 if(Test-Path -LiteralPath $resultPath){$result=Read-BridgeJson $resultPath}
 else{
  Set-OperationStep 'KEY_PREPARE' 30
  $key=if($packet.kind-eq'attachment-request'){$null}else{Get-ExternalBridgeKey $StateDirectory}
  try{
   if($packet.kind -eq 'key-request'){
    $result=@{schemaVersion=4;kind='public-key';requestId=$id;createdAt=[DateTime]::UtcNow.ToString('o');publicXml=$key.ToXmlString($false)}
   }elseif($packet.kind -eq 'attachment-request'){
    $result=Read-ExternalAttachmentRequest $packet $StateDirectory
   }elseif($packet.kind -eq 'mail-request'){
    Write-WorkerStatus 'authenticating' '외부 웹메일 로그인 상태를 확인합니다. 로그인 요청이면 Edge 창에서 생체 인증을 완료하세요. 인증이 끝나야 메일을 수집합니다.'
    $profile=Join-Path $StateDirectory 'EdgeProfile'
    $result=Read-ExternalMailRequest $packet $profile $key
    # 내부 PC가 연결 키를 보관·갱신할 수 있게 응답마다 공개키를 넣습니다(연결 준비 왕복을 줄임).
    try{$result.publicXml=$key.ToXmlString($false)}catch{}
   }else{throw 'REQUEST_KIND_INVALID'}
  }finally{if($key){$key.Dispose()}}
  if($result.kind-eq'mail-result'){
   $script:workerCollectionStatus=[string]$result.status;$script:workerCollectedCount=@($result.mails).Count
   Set-MailOperationPhase 'AI 요약 중'
   Add-MailAiAnalysis $result $StateDirectory $packet.ai
   $script:workerAiInfo=$result.aiInfo
  }
  if($result.kind-eq'mail-result'){Set-OperationStep 'ATTACHMENT_CATALOG' 60;Register-ExternalAttachments $result.mails $StateDirectory}
  Set-OperationStep 'RESULT_WRITE' 30
  Write-BridgeJson $resultPath $result
 }
 if($result.kind-eq'attachment-result'){
  $script:workerCollectionStatus=if($result.status-eq'success'){'attachment-downloaded'}else{'failed'}
  if($result.status-eq'failed'){$script:workerCollectionError=[string]$result.error.code}
 }
 if($result.kind -eq 'public-key'){$script:workerCollectionStatus='connection-only'}
 if($result.kind -eq 'mail-result'){
  $script:workerCollectionStatus=[string]$result.status;$script:workerCollectedCount=@($result.mails).Count;$script:workerCollectionFailures=@($result.failedMails|Where-Object{$null-ne$_});$script:workerFailedCount=$script:workerCollectionFailures.Count
  if($result.status -eq 'failed'){$script:workerCollectionError=[string]$result.error.code;$script:workerCollectionDetails=$result.error.details}
 }
 $summary=if($result.kind-eq'attachment-result'){if($result.status-eq'success'){'첨부파일 다운로드 완료'}else{Get-AttachmentErrorText ([string]$result.error.code)}}elseif($result.kind -eq 'public-key'){'연결 응답 파일 생성 완료'}elseif($script:workerCollectionStatus -eq 'partial'){'메일 '+$script:workerCollectedCount+'건 수집 · '+$script:workerFailedCount+'건 실패'}elseif($script:workerCollectionStatus -eq 'success'){'메일 '+$script:workerCollectedCount+'건 수집 완료'}else{'메일 수집 실패 ('+$script:workerCollectionError+')'}
 if($result.aiInfo-and$result.aiInfo.status-ne'disabled'){$summary+=' · AI 요약 '+$result.aiInfo.count+'건'+$(if($result.aiInfo.failed){' / AI 실패 '+$result.aiInfo.failed+'건'}else{''})}
 Assert-MailOperationContinue
 Set-OperationStep 'TRANSFER' 180
 Set-MailOperationPhase '자료교환 전송 중' -Locked
 $script:workerSendStatus='working'
 Write-WorkerStatus 'sending' ($summary+' · 자료교환으로 응답을 보내는 중입니다.')
 if($result.kind-eq'attachment-result'-and$result.status-eq'success'){
  $attachmentPath=Join-Path $outbox ([string]$result.file.transportName)
  Send-AttachmentBridgeOnce $attachmentPath $Configuration
 }
 if($result.kind-eq'attachment-result'){Send-AttachmentBridgeOnce $resultPath $Configuration}else{Send-BridgePacket $resultPath $Configuration -Role External}
 # Attachment payloads remain in the external outbox after transfer.
 Set-OperationStep 'FINISH' 20
 $script:workerSendStatus='submitted'
 if($result.kind -eq 'mail-result'){
  # 내부로 보낸 메일 번호와 AI 설정을 기록합니다. 자동 동기화가 같은 메일을 다시 보내지 않게 합니다.
  try{
   $sentUids=@(@($result.mails|Where-Object{$null -ne $_}|ForEach-Object{[string]$_.sourceUid})+@($packet.have|Where-Object{$null -ne $_}|ForEach-Object{[string]$_}))
   $syncAi=$null;try{if($packet.ai.enabled -eq $true){$syncAi=ConvertTo-MailAiPreferences $packet.ai}}catch{}
   Add-MailSyncLedgerSent $StateDirectory $sentUids -Paired -SetAi -Ai $syncAi
  }catch{}
 }
 Add-BridgeExchangeCleanup $StateDirectory $Inbox 'External' $id $RequestPath
 Invoke-BridgeExchangeCleanup $StateDirectory $Inbox 'External'
 $status=if($result.status){[string]$result.status}else{'success'}
 Complete-OperationTrace $(if($result.status-eq'failed'){[string]$result.error.code}else{''})
 Write-WorkerStatus 'done' ($summary+' · 자료교환 전송 제출 완료') $status
}catch{
 $code=$_.Exception.Message;if($code -cnotmatch '^[A-Z][A-Z0-9_]+$'){$code=$_.Exception.GetType().Name}
 Complete-OperationTrace $code
 # 자동 동기화가 화면 전송을 시작하기 전에 멈춘 경우는 전송 실패로 세지 않습니다('error').
 $script:workerSendStatus=if($code -eq 'TRANSFER_SUBMITTED_UNCONFIRMED'){'uncertain'}elseif($script:workerSync -and $script:workerSendStatus -eq 'not-started'){'error'}else{'failed'}
 $message=if(Get-Command Get-BridgeSendFailureMessage -ErrorAction SilentlyContinue){Get-BridgeSendFailureMessage $code}else{$code}
 $summary=if($script:workerCollectionStatus -eq 'partial'){'메일 '+$script:workerCollectedCount+'건 수집 · '+$script:workerFailedCount+'건 실패 · '}elseif($script:workerCollectionStatus -eq 'success'){'메일 '+$script:workerCollectedCount+'건 수집 완료 · ' }elseif($script:workerCollectionStatus -eq 'failed'){'메일 수집 실패 ('+$script:workerCollectionError+') · '}else{''}
 Write-WorkerStatus 'done' ($summary+'처리 실패: '+$message) $code
}
finally{Stop-MailInputGuard}
