#requires -Version 5.1
# EX메일 연결 확장프로그램과 앱 사이의 로컬 연결.
# - 외부 PC: 수집 작업(job)을 파일 큐에 넣고, 확장프로그램이 사용자의 웹메일 탭에서 실행한 결과를 받습니다.
#   기존 External-Worker 프로세스와 HTTP 서버 프로세스는 이 폴더의 파일로만 주고받습니다.
# - 내부 PC: 이미 받은 메일 목록을 로디 화면의 확장프로그램에 보여 주고, 다시 불러오기 요청을 받습니다.
# 앱은 고정 ID의 자체 확장프로그램 요청만 받습니다. 웹페이지는 사용자 지정 헤더를 보낼 수 없어 거부됩니다.

$script:ExMailExtensionId='kalnndifkmdlmjgjbfahbhoaecjogjhk'
$script:ExMailExtensionProtocol=1
# 확장프로그램이 이 시간 안에 응답했을 때만 연결된 것으로 봅니다(웹메일 탭이 2초마다 깨웁니다).
$script:ExMailExtensionFreshSeconds=20

function Get-ExtensionProbeDirectory {
 param([string]$StateDirectory)
 return (Join-Path $StateDirectory 'extension-probe')
}
function Test-ExtensionHttpHeaders {
 param($Headers)
 if([string]$Headers['x-exmail-extension'] -cne [string]$script:ExMailExtensionProtocol){return $false}
 $origin=[string]$Headers['origin']
 if(-not [string]::IsNullOrEmpty($origin) -and $origin -cne ('chrome-extension://'+$script:ExMailExtensionId)){return $false}
 return $true
}
# 확장프로그램은 JSON의 비ASCII 문자를 \uXXXX로 보냅니다. 그래서 문자 수와 바이트 수가 같고,
# 큰 결과도 한 번에 읽을 수 있습니다.
function Read-ExtensionHttpBody {
 param($Reader,[int]$Length)
 $buffer=New-Object char[] $Length
 $read=0
 while($read -lt $Length){
  $count=$Reader.Read($buffer,$read,$Length-$read)
  if($count -le 0){throw 'HTTP_BODY_INCOMPLETE'}
  $read+=$count
 }
 $text=New-Object string($buffer,0,$Length)
 if($text -match '[^\x00-\x7F]'){throw 'REQUEST_BODY_NOT_ASCII'}
 return $text
}

# ---- 외부 PC: HTTP 서버 쪽 ----
function Write-ExtensionHeartbeat {
 param([string]$StateDirectory,$Report)
 $tab=$Report.mailTab
 $heartbeat=@{
  at=[DateTime]::UtcNow.ToString('o')
  version=([string]$Report.version).Substring(0,[Math]::Min(20,([string]$Report.version).Length))
  mailTab=@{present=($tab.present-eq$true);mainframe=($tab.mainframe-eq$true)}
 }
 Write-BridgeJson (Join-Path (Get-ExtensionProbeDirectory $StateDirectory) 'heartbeat.json') $heartbeat
}
function Get-ExtensionHeartbeat {
 param([string]$StateDirectory)
 $path=Join-Path (Get-ExtensionProbeDirectory $StateDirectory) 'heartbeat.json'
 if(-not(Test-Path -LiteralPath $path)){return $null}
 try{$value=Read-BridgeJson $path 65536}catch{return $null}
 $at=[DateTime]::MinValue
 if(-not [DateTime]::TryParse([string]$value.at,[Globalization.CultureInfo]::InvariantCulture,[Globalization.DateTimeStyles]::RoundtripKind,[ref]$at)){return $null}
 $age=([DateTime]::UtcNow-$at.ToUniversalTime()).TotalSeconds
 return @{age=$age;fresh=($age -ge -5 -and $age -le $script:ExMailExtensionFreshSeconds);mailTab=$value.mailTab;version=[string]$value.version}
}
# 가장 오래된 대기 작업 하나를 꺼내 '처리 중'으로 바꿉니다. 시간이 지난 작업은 건너뜁니다.
function Get-NextExtensionProbeJob {
 param([string]$StateDirectory)
 $folder=Get-ExtensionProbeDirectory $StateDirectory
 if(-not(Test-Path -LiteralPath $folder -PathType Container)){return $null}
 foreach($file in @(Get-ChildItem -LiteralPath $folder -Filter 'job-*.json' -File -ErrorAction SilentlyContinue|Sort-Object LastWriteTimeUtc,Name)){
  if($file.Name -cnotmatch '^job-([a-f0-9]{32})\.json$'){continue}
  $id=$Matches[1]
  try{$job=Read-BridgeJson $file.FullName 65536}catch{continue}
  if([string]$job.jobId -cne $id){continue}
  $expires=[DateTime]::MinValue
  if(-not [DateTime]::TryParse([string]$job.expiresAt,[Globalization.CultureInfo]::InvariantCulture,[Globalization.DateTimeStyles]::RoundtripKind,[ref]$expires) -or $expires.ToUniversalTime() -lt [DateTime]::UtcNow){continue}
  $taken=Join-Path $folder ('taken-'+$id+'.json')
  try{[IO.File]::Move($file.FullName,$taken)}catch{continue}
  return @{jobId=$id;op=[string]$job.op;args=$job.args}
 }
 return $null
}
function Save-ExtensionProbeResult {
 param([string]$StateDirectory,[string]$Body)
 $value=$Body|ConvertFrom-Json
 $id=[string]$value.jobId
 if($id -cnotmatch '^[a-f0-9]{32}$'){throw 'PROBE_JOB_INVALID'}
 $folder=Get-ExtensionProbeDirectory $StateDirectory
 if(-not(Test-Path -LiteralPath (Join-Path $folder ('taken-'+$id+'.json')))){throw 'PROBE_JOB_NOT_ACTIVE'}
 $target=Join-Path $folder ('result-'+$id+'.json')
 $temp=Join-Path $folder ('.writing-'+[Guid]::NewGuid().ToString('N'))
 [IO.File]::WriteAllText($temp,$Body,(New-Object Text.UTF8Encoding($false)))
 try{[IO.File]::Move($temp,$target)}catch{if(Test-Path -LiteralPath $temp){[IO.File]::Delete($temp)};throw 'PROBE_RESULT_DUPLICATE'}
}

# ---- 외부 PC: 수집 작업 프로세스 쪽 ----
# 확장프로그램이 최근에 응답했고 웹메일 메인 화면 탭이 열려 있을 때만 사용합니다.
# 그렇지 않으면 호출하는 쪽이 기존 Edge 원격 디버깅 방식으로 진행합니다.
function Test-ExtensionProbeAvailable {
 param([string]$StateDirectory)
 $heartbeat=Get-ExtensionHeartbeat $StateDirectory
 return ($null -ne $heartbeat -and $heartbeat.fresh -and $heartbeat.mailTab.mainframe -eq $true)
}
function New-ExtensionProbeTab {
 param([string]$StateDirectory)
 return [pscustomobject]@{extension=$true;stateDirectory=$StateDirectory;webSocketDebuggerUrl=''}
}
function Test-ExtensionProbeTab {
 param($Tab)
 return ($null -ne $Tab -and $null -ne $Tab.PSObject.Properties['extension'] -and $Tab.extension -eq $true)
}
function Invoke-ExtensionProbe {
 param([string]$StateDirectory,[ValidateSet('status','keepAlive','openInbox','read')][string]$Operation,[hashtable]$Arguments=@{},[int]$TimeoutSeconds=120)
 $folder=Get-ExtensionProbeDirectory $StateDirectory
 [void][IO.Directory]::CreateDirectory($folder)
 $id=[Guid]::NewGuid().ToString('N')
 $job=Join-Path $folder ('job-'+$id+'.json')
 $taken=Join-Path $folder ('taken-'+$id+'.json')
 $result=Join-Path $folder ('result-'+$id+'.json')
 $now=[DateTime]::UtcNow
 Write-BridgeJson $job @{jobId=$id;op=$Operation;args=$Arguments;createdAt=$now.ToString('o');expiresAt=$now.AddSeconds([Math]::Min(30,$TimeoutSeconds)).ToString('o')}
 $deadline=$now.AddSeconds($TimeoutSeconds)
 # 확장프로그램이 작업을 가져가는 데는 길어도 몇 초면 됩니다. 가져가지 않으면 연결이 끊긴 것으로 봅니다.
 $pickupDeadline=$now.AddSeconds([Math]::Min(30,$TimeoutSeconds))
 try{
  while($true){
   if(Get-Command Assert-MailOperationContinue -ErrorAction SilentlyContinue){Assert-MailOperationContinue}
   if(Test-Path -LiteralPath $result){
    $value=Read-BridgeJson $result
    if([string]$value.jobId -cne $id){throw 'PROBE_RESULT_INVALID'}
    if($value.ok -ne $true){
     $code=[string]$value.code
     if($code -cnotmatch '^[A-Z][A-Z0-9_]+$'){$code='EXTENSION_PROBE_FAILED'}
     throw $code
    }
    return $value.value
   }
   if([DateTime]::UtcNow -ge $pickupDeadline -and (Test-Path -LiteralPath $job)){throw 'EXTENSION_NOT_RESPONDING'}
   if([DateTime]::UtcNow -ge $deadline){throw 'EXTENSION_PROBE_TIMEOUT'}
   Start-Sleep -Milliseconds 50
  }
 }finally{
  foreach($path in @($job,$taken,$result)){try{if(Test-Path -LiteralPath $path){[IO.File]::Delete($path)}}catch{}}
 }
}
# 기존 CDP Runtime.evaluate 응답과 같은 모양({result:{value}})으로 돌려줘 호출부 처리를 그대로 씁니다.
function Invoke-ExtensionProbeEvaluate {
 param($Tab,[string]$Operation,[hashtable]$Arguments=@{},[int]$TimeoutSeconds=120)
 $value=Invoke-ExtensionProbe $Tab.stateDirectory $Operation $Arguments $TimeoutSeconds
 return [pscustomobject]@{result=[pscustomobject]@{value=$value};exceptionDetails=$null}
}

# ---- 내부 PC: 로디 화면에 보여 줄 메일 ----
function Get-ExtensionMailList {
 param($State,[int]$BodyLimit=20000)
 $mails=New-Object Collections.Generic.List[object]
 foreach($mail in @($State.mails)){
  if($null -eq $mail){continue}
  $body=[string]$mail.body
  if([string]::IsNullOrEmpty($body)){$body=[string]$mail.bodyText}
  $truncated=$body.Length -gt $BodyLimit
  if($truncated){$body=$body.Substring(0,$BodyLimit)}
  $summary=''
  if($null -ne $mail.ai -and [string]$mail.ai.status -eq 'success'){$summary=[string]$mail.ai.summary}
  $mails.Add(@{
   id=[string]$mail.id;subject=[string]$mail.subject;from=[string]$mail.from;to=[string]$mail.to;date=[string]$mail.date
   body=$body;bodyTruncated=$truncated;summary=$summary
   attachments=@(foreach($attachment in @($mail.attachments)){if($null -ne $attachment -and $attachment.name){[string]$attachment.name}})
  })
 }
 $reply=Get-ExtensionInternalState $State
 $reply.mails=@($mails.ToArray())
 return $reply
}
# 확장프로그램 화면이 몇 초마다 묻는 가벼운 상태(메일 본문 없음). listId가 바뀌면 그때 목록을 다시 받습니다.
function Get-ExtensionInternalState {
 param($State)
 return @{
  role='Internal';status=[string]$State.status
  busy=[bool]($State.busy -or $State.sending -or $State.connecting -or $State.connectionResetPending)
  sending=[bool]$State.sending;updatedAt=[string]$State.updatedAt
  loginNeeded=[bool]$State.loginNeeded;loginError=[string]$State.loginError;sessionReady=[bool]$State.sessionReady
  keyReady=(-not [string]::IsNullOrEmpty([string]$State.publicXml))
  configured=[bool]$State.configured;transferReady=[bool]$State.transferReady
  count=@($State.mails).Count;failedCount=@($State.failedMails).Count;lastCount=[int]$State.lastCount
  resultId=[string]$State.cacheRequestId
  listId=([string]$State.cacheRequestId+'|'+[string]$State.orderTicks+'|'+[string]$State.updatedAt+'|'+@($State.mails).Count)
 }
}
function Get-ExtensionExternalState {
 param($State)
 return @{
  role='External';phase=[string]$State.phase;status=[string]$State.status;busy=[bool]($null -ne $State.active)
  inputLocked=[bool]$State.inputLocked;transferReady=[bool]$State.transferReady
  lastResult=[string]$State.lastResult;lastAt=[string]$State.lastAt
  mailTab=[bool](Test-ExtensionProbeAvailable $State.stateDir);sync=(Get-ExternalSyncPublicState $State)
 }
}
