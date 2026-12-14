#requires -Version 5.1
# 자동 동기화(미리 보내기).
# 외부 PC를 쓰지 않는 동안 새 메일만 미리 내부 PC로 보내, 내부에서 요청하고 기다리는 시간을 없앱니다.
# - 전달 경로는 기존과 같은 자료교환 TXT 한 가지이고, 내용은 사람이 읽을 수 있는 평문 JSON입니다.
# - 외부 PC는 확장프로그램 설정에서 켠 경우에만, 웹메일 탭이 열려 있고 PC를 쓰지 않을 때만 보냅니다.
#   한 번이라도 내부 PC의 메일 요청에 응답한 뒤(서로 연결된 뒤)에만 시작합니다.
# - 내부 PC는 보관해 둔 외부 연결 키로 서명을 확인한 묶음만 받습니다.

$script:MailSyncLedgerLimit=3000
# 직접 불러오기가 받는 최대 건수(1000)와 같게 둡니다. 더 작으면 미리 받은 묶음이 이미 받은 메일을 밀어냅니다.
$script:MailSyncListLimit=1000
# 묶음은 7일 동안만 유효하고 가장 짧은 주기는 5분이므로(7일에 최대 2016개) 그동안 받은 묶음 번호를 모두 기억합니다.
$script:MailSyncSeenLimit=2500
$script:MailSyncSignaturePrefix="EXMAIL-SYNC-V1`n"

function ConvertTo-MailSyncSettings {
 param($Data)
 $value=@{enabled=$false;intervalMinutes=30;idleMinutes=3;count=20}
 if($null -eq $Data){return $value}
 $value.enabled=($Data.enabled -eq $true)
 foreach($rule in @(@('intervalMinutes',5,720),@('idleMinutes',1,120),@('count',1,100))){
  $n=0
  if([int]::TryParse([string]$Data.($rule[0]),[ref]$n) -and $n -ge $rule[1] -and $n -le $rule[2]){$value[$rule[0]]=$n}
 }
 return $value
}

# 사용자가 마지막으로 마우스·키보드를 쓴 뒤 지난 시간. 알 수 없으면 -1(동기화하지 않음).
function Get-BridgeIdleState {
 if([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT){return @{seconds=-1;locked=$false}}
 if(-not('MailTransfer.IdleProbe'-as[type])){
  Add-Type -TypeDefinition @'
using System;using System.Runtime.InteropServices;
namespace MailTransfer {public static class IdleProbe {
 [StructLayout(LayoutKind.Sequential)]struct LASTINPUTINFO{public uint cbSize;public uint dwTime;}
 [DllImport("user32.dll")]static extern bool GetLastInputInfo(ref LASTINPUTINFO info);
 [DllImport("user32.dll",SetLastError=true)]static extern IntPtr OpenInputDesktop(uint flags,bool inherit,uint access);
 [DllImport("user32.dll")]static extern bool CloseDesktop(IntPtr desktop);
 public static double IdleSeconds(){LASTINPUTINFO info=new LASTINPUTINFO();info.cbSize=(uint)Marshal.SizeOf(typeof(LASTINPUTINFO));if(!GetLastInputInfo(ref info))return -1;return unchecked((uint)Environment.TickCount-info.dwTime)/1000.0;}
 // 화면이 잠겨 있으면 입력 데스크톱을 열 수 없습니다. 잠긴 화면에서는 자료교환 창을 인식할 수 없습니다.
 public static bool DesktopLocked(){IntPtr desktop=OpenInputDesktop(0,false,0x0100);if(desktop==IntPtr.Zero)return true;CloseDesktop(desktop);return false;}
}}
'@
 }
 return @{seconds=[double][MailTransfer.IdleProbe]::IdleSeconds();locked=[bool][MailTransfer.IdleProbe]::DesktopLocked()}
}

# ---- 외부 PC: 이미 보낸 메일 번호와 마지막 시도 기록 ----
function Read-MailSyncLedger {
 param([string]$StateDirectory)
 $ledger=@{schemaVersion=1;paired=$false;sent=@();lastAttemptTicks=[long]0;lastSuccessTicks=[long]0;lastOutcome='';lastCount=0;ai=$null;retry=@{}}
 $path=Join-Path $StateDirectory 'sync-state.json'
 if(-not(Test-Path -LiteralPath $path)){return $ledger}
 try{
  $saved=Read-BridgeJson $path 2097152
  if($saved.schemaVersion -ne 1){return $ledger}
  $ledger.paired=($saved.paired -eq $true)
  $ledger.sent=@(foreach($uid in @($saved.sent)){if([string]$uid -cmatch '^\d{6,15}$'){[string]$uid}})
  foreach($name in @('lastAttemptTicks','lastSuccessTicks')){
   $n=[long]0
   if([long]::TryParse([string]$saved.$name,[ref]$n) -and $n -ge 0 -and $n -le [DateTime]::MaxValue.Ticks){$ledger[$name]=$n}
  }
  $n=0;if([int]::TryParse([string]$saved.lastCount,[ref]$n) -and $n -ge 0){$ledger.lastCount=$n}
  if([string]$saved.lastOutcome -cmatch '^[A-Za-z][A-Za-z0-9_]{0,60}$'){$ledger.lastOutcome=[string]$saved.lastOutcome}
  if($null -ne $saved.ai){try{$ledger.ai=ConvertTo-MailAiPreferences $saved.ai}catch{}}
  if($null -ne $saved.retry){
   foreach($property in @($saved.retry.PSObject.Properties)){
    $n=0
    if([string]$property.Name -cmatch '^\d{6,15}$' -and [int]::TryParse([string]$property.Value,[ref]$n) -and $n -ge 1 -and $n -le 9){$ledger.retry[[string]$property.Name]=$n}
   }
  }
 }catch{}
 return $ledger
}
function Save-MailSyncLedger {
 param([string]$StateDirectory,$Ledger)
 $sent=@($Ledger.sent)
 if($sent.Count -gt $script:MailSyncLedgerLimit){$sent=@($sent[($sent.Count-$script:MailSyncLedgerLimit)..($sent.Count-1)])}
 # 다시 시도할 메일의 실패 횟수. 이미 보낸 메일은 지우고 200개까지만 둡니다.
 $retry=@{}
 if($Ledger.retry -is [hashtable]){
  $done=@{};foreach($uid in $sent){$done[[string]$uid]=$true}
  foreach($uid in @($Ledger.retry.Keys)){if(-not $done.ContainsKey([string]$uid) -and $retry.Count -lt 200){$retry[[string]$uid]=[int]$Ledger.retry[$uid]}}
 }
 Write-BridgeJson (Join-Path $StateDirectory 'sync-state.json') @{schemaVersion=1;paired=[bool]$Ledger.paired;sent=$sent;lastAttemptTicks=[string]$Ledger.lastAttemptTicks;lastSuccessTicks=[string]$Ledger.lastSuccessTicks;lastOutcome=[string]$Ledger.lastOutcome;lastCount=[int]$Ledger.lastCount;ai=$Ledger.ai;retry=$retry}
}
# 본문을 읽지 못한 메일은 다음 두 번의 동기화에서 다시 시도합니다. 세 번째에도 실패한 메일 번호만 돌려주고,
# 그 메일은 자동 동기화에서 그만둡니다(직접 불러오기가 실패 사유를 보여 줍니다).
function Update-MailSyncRetry {
 param([string]$StateDirectory,[string[]]$SourceUids=@())
 $giveUp=New-Object 'Collections.Generic.List[string]'
 if(@($SourceUids).Count -lt 1){return @()}
 $ledger=Read-MailSyncLedger $StateDirectory
 foreach($uid in @($SourceUids)){
  if([string]$uid -cnotmatch '^\d{6,15}$'){continue}
  $n=[int]$ledger.retry[[string]$uid]+1
  if($n -ge 3){$giveUp.Add([string]$uid);$ledger.retry.Remove([string]$uid)}else{$ledger.retry[[string]$uid]=$n}
 }
 Save-MailSyncLedger $StateDirectory $ledger
 return @($giveUp.ToArray())
}
# 내부로 보낸 메일 번호를 기록합니다. 직접 요청으로 보낸 메일도 기록해 같은 메일을 다시 보내지 않습니다.
function Add-MailSyncLedgerSent {
 param([string]$StateDirectory,[string[]]$SourceUids=@(),[switch]$Paired,[switch]$SetAi,$Ai=$null)
 $ledger=Read-MailSyncLedger $StateDirectory
 $known=@{};$list=New-Object 'Collections.Generic.List[string]'
 foreach($uid in @($ledger.sent)){$known[$uid]=$true;$list.Add($uid)}
 foreach($uid in @($SourceUids)){
  if([string]$uid -cmatch '^\d{6,15}$' -and -not $known.ContainsKey([string]$uid)){$known[[string]$uid]=$true;$list.Add([string]$uid)}
 }
 $ledger.sent=@($list.ToArray())
 if($Paired){$ledger.paired=$true}
 if($SetAi){$ledger.ai=$Ai}
 Save-MailSyncLedger $StateDirectory $ledger
}
function Save-MailSyncAttempt {
 param([string]$StateDirectory,[string]$Code,[switch]$Success,[string[]]$SourceUids=@(),[int]$Count=0)
 try{
  if(@($SourceUids).Count){Add-MailSyncLedgerSent $StateDirectory $SourceUids}
  $ledger=Read-MailSyncLedger $StateDirectory
  $ledger.lastAttemptTicks=[DateTime]::UtcNow.Ticks;$ledger.lastOutcome=$Code;$ledger.lastCount=$Count
  if($Success){$ledger.lastSuccessTicks=$ledger.lastAttemptTicks}
  Save-MailSyncLedger $StateDirectory $ledger
 }catch{} # 기록 실패가 전송 결과를 바꾸면 안 됩니다.
}
function Get-MailSyncOutcomeText {
 param([string]$Code,[int]$Count=0)
 switch($Code){
  'success' {return ('자동 동기화: 새 메일 {0}건을 내부로 보냈습니다.' -f $Count)}
  'SYNC_NOTHING_NEW' {return '자동 동기화: 새 메일이 없습니다.'}
  'SYNC_POSTPONED_PC_IN_USE' {return '자동 동기화: PC를 사용 중이라 다음으로 미뤘습니다.'}
  'SYNC_POSTPONED_REQUEST_WAITING' {return '자동 동기화: 내부 PC의 요청을 먼저 처리합니다.'}
  'SYNC_WEBMAIL_NOT_READY' {return '자동 동기화: 로그인된 웹메일 탭을 찾지 못했습니다.'}
  'OPERATION_STEP_TIMEOUT' {return '자동 동기화: 응답이 없어 중지했습니다. 다음 차례에 다시 확인합니다.'}
  default {return ('자동 동기화를 마치지 못했습니다 ('+$Code+').')}
 }
}

# ---- 서명한 묶음 ----
# 묶음에 적힌 시각을 틱으로 바꿉니다. PowerShell 7은 JSON의 시각 글자를 DateTime으로 바꿔 주고 5.1은 글자 그대로 둡니다.
function Get-BridgeTimeTicks {
 param($Value)
 try{
  if($Value -is [DateTime]){return [long]$Value.ToUniversalTime().Ticks}
  $text=[string]$Value
  if([string]::IsNullOrEmpty($text)){return [long]0}
  return [long]([DateTime]::Parse($text,[Globalization.CultureInfo]::InvariantCulture,[Globalization.DateTimeStyles]::RoundtripKind)).ToUniversalTime().Ticks
 }catch{return [long]0}
}
function Test-BridgePublicKeyXml {
 param([string]$Xml)
 if([string]::IsNullOrWhiteSpace($Xml) -or $Xml.Length -gt 4096 -or $Xml -match '<(?:D|P|Q|DP|DQ|InverseQ)>'){return $false}
 $rsa=New-BridgeKey
 try{$rsa.FromXmlString($Xml);return ($rsa.KeySize -ge 2048)}catch{return $false}finally{$rsa.Dispose()}
}
function Get-BridgeKeyFingerprint {
 param([string]$PublicXml)
 $sha=[Security.Cryptography.SHA256]::Create()
 try{return (-join($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($PublicXml))|Select-Object -First 8|ForEach-Object{$_.ToString('x2')}))}finally{$sha.Dispose()}
}
# 메일 내용(payload)은 평문 JSON 글자 그대로 넣고, 그 글자 전체에 외부 PC의 연결 키로 서명합니다.
function New-MailSyncPacket {
 param([string]$RequestId,$Mails,$Order,$Key)
 if(-not(Test-BridgeId $RequestId)){throw 'REQUEST_ID_INVALID'}
 $created=[DateTime]::UtcNow
 $inner=@{requestId=$RequestId;createdTicks=[string]$created.Ticks;order=@($Order|ForEach-Object{[string]$_});mails=@($Mails)}
 $payload=ConvertTo-Json -InputObject $inner -Depth 100 -Compress
 $bytes=[Text.Encoding]::UTF8.GetBytes($script:MailSyncSignaturePrefix+$payload)
 $signature=[Convert]::ToBase64String($Key.SignData($bytes,'SHA256'))
 return @{schemaVersion=4;kind='mail-sync';requestId=$RequestId;createdAt=$created.ToString('o');count=@($Mails).Count;keyId=(Get-BridgeKeyFingerprint $Key.ToXmlString($false));payload=$payload;signature=$signature}
}
# 서명이 맞는 묶음의 내용만 돌려줍니다. 맞지 않으면 예외를 던집니다.
function Read-MailSyncPacket {
 param($Packet,[string]$PublicXml,[DateTime]$Now=[DateTime]::UtcNow)
 if($Packet.schemaVersion -ne 4 -or $Packet.kind -cne 'mail-sync'){throw 'SYNC_PACKET_INVALID'}
 $payload=$Packet.payload
 if($payload -isnot [string] -or $payload.Length -lt 2 -or $Packet.signature -isnot [string]){throw 'SYNC_PACKET_INVALID'}
 if([string]::IsNullOrEmpty($PublicXml)){throw 'SYNC_KEY_NOT_READY'}
 $signature=$null
 try{$signature=[Convert]::FromBase64String($Packet.signature)}catch{throw 'SYNC_PACKET_INVALID'}
 $valid=$false;$rsa=New-BridgeKey
 try{$rsa.FromXmlString($PublicXml);$valid=[bool]$rsa.VerifyData([Text.Encoding]::UTF8.GetBytes($script:MailSyncSignaturePrefix+$payload),'SHA256',$signature)}catch{$valid=$false}finally{$rsa.Dispose()}
 if(-not $valid){throw 'SYNC_SIGNATURE_INVALID'}
 $inner=$null
 try{$inner=$payload|ConvertFrom-Json}catch{throw 'SYNC_PACKET_INVALID'}
 if([string]$inner.requestId -cne [string]$Packet.requestId -or -not(Test-BridgeId ([string]$inner.requestId))){throw 'SYNC_PACKET_INVALID'}
 $ticks=[long]0
 if(-not [long]::TryParse([string]$inner.createdTicks,[ref]$ticks)){throw 'SYNC_PACKET_INVALID'}
 $ageDays=($Now.Ticks-$ticks)/[double][TimeSpan]::TicksPerDay
 if($ageDays -gt 7 -or $ageDays -lt -1){throw 'SYNC_PACKET_EXPIRED'}
 $mails=@($inner.mails|Where-Object{$null -ne $_})
 if($mails.Count -lt 1 -or $mails.Count -gt 100){throw 'SYNC_PACKET_INVALID'}
 foreach($mail in $mails){
  if($mail.subject -isnot [string] -or $mail.body -isnot [string] -or [string]$mail.sourceUid -cnotmatch '^\d{6,15}$'){throw 'SYNC_PACKET_INVALID'}
 }
 $order=@(foreach($uid in @($inner.order)){if([string]$uid -cmatch '^\d{6,15}$'){[string]$uid}})
 return @{requestId=[string]$inner.requestId;mails=$mails;order=$order;createdTicks=$ticks}
}

# ---- 메일 목록 합치기(내부 PC) ----
# 같은 Message-ID가 겹치면 화면에서 구분되도록 수집기와 같은 규칙으로 구분합니다.
function Set-UniqueMailIds {
 param($List)
 $ids=@{}
 foreach($mail in $List){
  $key=[string]$mail.id
  if($ids.ContainsKey($key) -and [string]$mail.sourceUid){
   $mail|Add-Member -NotePropertyName messageId -NotePropertyValue $key -Force
   $mail.id=$key+'#mailbox-uid='+[string]$mail.sourceUid
  }
  $ids[[string]$mail.id]=$true
 }
}
# 새로 받은 메일과 이미 가진 메일을 받은편지함 순서(order)대로 합칩니다.
# -Older: 지금 목록보다 먼저 만들어진 묶음입니다. 지금 순서를 그대로 두고, 없는 메일만 그 묶음의 순서에 맞는 자리에 끼웁니다.
function Join-MailLists {
 param($Existing,$Incoming,$Order,[switch]$KeepRest,[switch]$Older)
 $fresh=@{};$freshIds=@{}
 foreach($mail in @($Incoming)){if($null -ne $mail){$fresh[[string]$mail.sourceUid]=$mail;$freshIds[[string]$mail.id]=$true}}
 $cached=@{}
 foreach($mail in @($Existing)){
  if($null -eq $mail){continue}
  $uid=[string]$mail.sourceUid
  if($uid -and -not $cached.ContainsKey($uid)){$cached[$uid]=$mail}
 }
 $added=0;foreach($uid in $fresh.Keys){if(-not $cached.ContainsKey($uid)){$added++}}
 # 이미 AI 요약이 있는 메일을 요약 없는 사본으로 덮어쓰지 않습니다.
 $pick={param($uid) if($cached.ContainsKey($uid) -and [string]$cached[$uid].ai.status -eq 'success' -and [string]$fresh[$uid].ai.status -ne 'success'){$cached[$uid]}else{$fresh[$uid]}}
 $list=New-Object 'Collections.Generic.List[object]';$placed=@{};$missing=0
 if($Older){
  foreach($mail in @($Existing)){
   if($null -eq $mail){continue}
   $uid=[string]$mail.sourceUid
   if($uid){
    if($placed.ContainsKey($uid)){continue}
    $placed[$uid]=$true
    if($fresh.ContainsKey($uid)){$list.Add((& $pick $uid))}else{$list.Add($mail)}
   }
   elseif($freshIds.ContainsKey([string]$mail.id)){continue}
   else{$list.Add($mail)}
  }
  $sequence=New-Object 'Collections.Generic.List[string]';$listed=@{}
  foreach($value in @(@($Order)+@($Incoming|Where-Object{$null -ne $_}|ForEach-Object{[string]$_.sourceUid}))){
   $uid=[string]$value
   if($uid -and -not $listed.ContainsKey($uid)){$listed[$uid]=$true;$sequence.Add($uid)}
  }
  $find={param($target) for($k=0;$k -lt $list.Count;$k++){if([string]$list[$k].sourceUid -ceq $target){return $k}};return -1}
  for($i=$sequence.Count-1;$i -ge 0;$i--){
   $uid=$sequence[$i]
   if($placed.ContainsKey($uid) -or -not $fresh.ContainsKey($uid)){continue}
   # 그 묶음에서 바로 아래에 있던 메일의 위, 없으면 바로 위에 있던 메일의 아래, 둘 다 없으면 맨 아래에 둡니다.
   $at=-1
   for($j=$i+1;$j -lt $sequence.Count -and $at -lt 0;$j++){if($placed.ContainsKey($sequence[$j])){$at=[int](& $find $sequence[$j])}}
   if($at -lt 0){for($j=$i-1;$j -ge 0 -and $at -lt 0;$j--){if($placed.ContainsKey($sequence[$j])){$at=[int](& $find $sequence[$j]);if($at -ge 0){$at++}}}}
   if($at -ge 0 -and $at -le $list.Count){$list.Insert($at,$fresh[$uid])}else{$list.Add($fresh[$uid])}
   $placed[$uid]=$true
  }
  Set-UniqueMailIds $list
  return @{mails=@($list.ToArray());added=$added;missing=0}
 }
 foreach($value in @(@($Order)+@($Incoming|Where-Object{$null -ne $_}|ForEach-Object{[string]$_.sourceUid}))){
  $uid=[string]$value
  if(-not $uid -or $placed.ContainsKey($uid)){continue}
  if($fresh.ContainsKey($uid)){$list.Add((& $pick $uid));$placed[$uid]=$true}
  elseif($cached.ContainsKey($uid)){$list.Add($cached[$uid]);$placed[$uid]=$true}
  else{$missing++}
 }
 if($KeepRest){
  foreach($mail in @($Existing)){
   if($null -eq $mail){continue}
   $uid=[string]$mail.sourceUid
   if($uid){if($placed.ContainsKey($uid)){continue};$placed[$uid]=$true}
   elseif($freshIds.ContainsKey([string]$mail.id)){continue}
   $list.Add($mail)
  }
 }
 Set-UniqueMailIds $list
 return @{mails=@($list.ToArray());added=$added;missing=$missing}
}
function Save-InternalMailCache {
 param($State,[string]$DataDirectory,[string]$FallbackId)
 $id=[string]$State.cacheRequestId
 if(-not(Test-BridgeId $id)){$id=$FallbackId;$State.cacheRequestId=$id}
 Write-BridgeJson (Join-Path $DataDirectory 'last-mail-result.json') @{schemaVersion=4;kind='mail-result';requestId=$id;createdAt=[DateTime]::UtcNow.ToString('o');status='success';mails=@($State.mails);failedMails=@($State.failedMails);aiSignature=[string]$State.resultAiSignature;orderTicks=[string]$State.orderTicks}
}
# 결과: merged | duplicate. 확인하지 못한 묶음은 예외를 던지고 목록을 바꾸지 않습니다.
function Merge-InternalSyncPacket {
 param($State,$Packet,[string]$DataDirectory)
 $data=Read-MailSyncPacket $Packet ([string]$State.publicXml)
 $id=$data.requestId
 if(@($State.syncSeenIds) -ccontains $id){return @{result='duplicate';added=0}}
 # 수신 폴더의 파일은 만들어진 순서대로 읽히지 않습니다. 지금 목록의 순서를 정한 묶음보다 먼저 만들어진 묶음은
 # 맨 위로 올리지 않고 제자리에 끼워 넣습니다.
 $older=([long]$data.createdTicks -lt [long]$State.orderTicks)
 $joined=if($older){Join-MailLists $State.mails $data.mails $data.order -Older}else{Join-MailLists $State.mails $data.mails $data.order -KeepRest}
 if(-not $older){$State.orderTicks=[long]$data.createdTicks}
 $mails=@($joined.mails)
 if($mails.Count -gt $script:MailSyncListLimit){$mails=@($mails[0..($script:MailSyncListLimit-1)])}
 $State.mails=$mails
 $State.updatedAt=[DateTime]::Now.ToString('yyyy-MM-dd HH:mm')
 $State.syncSeenIds=@(@(@($State.syncSeenIds)+$id)|Select-Object -Last $script:MailSyncSeenLimit)
 try{
  Write-BridgeJson (Join-Path $DataDirectory 'sync-inbox.json') @{schemaVersion=1;ids=@($State.syncSeenIds)}
  Save-InternalMailCache $State $DataDirectory $id
 }catch{} # 저장 실패 시에도 화면 목록은 유지하고, 다음 수신 때 다시 저장합니다.
 if(-not($State.busy -or $State.sending -or $State.connecting)){
  $State.status=if($joined.added -gt 0){('새 메일 {0}건을 미리 받았습니다(자동 동기화).' -f $joined.added)}else{'자동 동기화로 받은 메일을 확인했습니다. 새 메일은 없습니다.'}
 }
 return @{result='merged';added=$joined.added}
}
function Read-InternalSyncSeen {
 param([string]$DataDirectory)
 try{
  $saved=Read-BridgeJson (Join-Path $DataDirectory 'sync-inbox.json') 262144
  if($saved.schemaVersion -eq 1){return @(foreach($id in @($saved.ids)){if(Test-BridgeId ([string]$id)){[string]$id}})}
 }catch{}
 return @()
}

# ---- 외부 PC: 언제 보낼지(앱 서버 쪽) ----
# 설정은 확장프로그램 설정 화면에서 옵니다. 확장프로그램이 연결돼 있는 동안만 유효합니다.
function Set-ExternalSyncSettings {
 param($State,$Data,[DateTime]$Now=[DateTime]::UtcNow)
 $next=ConvertTo-MailSyncSettings $Data
 $previous=$State.sync
 if($next.enabled -and ($null -eq $previous -or -not $previous.enabled)){$State.syncSuspended=$false;$State.syncFailures=0} # 다시 켜면 중단 해제
 if($null -eq $previous -or $previous.intervalMinutes -ne $next.intervalMinutes){$State.syncNextAt=[DateTime]::MinValue}
 $State.sync=$next;$State.syncSettingsAt=$Now
}
function Get-ExternalSyncDecision {
 param($State,[DateTime]$Now=[DateTime]::UtcNow)
 $settings=$State.sync
 if($null -eq $settings -or -not $settings.enabled){return 'disabled'}
 if(($Now-$State.syncSettingsAt).TotalSeconds -gt 60){return 'extension-away'}
 if($State.syncSuspended){return 'suspended'}
 if($null -ne $State.active){return 'busy'}
 if(-not $State.transferReady){return 'transfer-not-ready'}
 if($Now -lt $State.syncNextAt){return 'waiting'}
 if(-not(Test-ExtensionProbeAvailable $State.stateDir)){return 'webmail-tab-missing'}
 $ledger=Read-MailSyncLedger $State.stateDir
 if(-not $ledger.paired){return 'not-paired'}
 if($ledger.lastAttemptTicks -gt 0 -and $ledger.lastAttemptTicks -le $Now.Ticks){
  # 미룬 경우(PC 사용 중·내부 요청 우선)는 5분 뒤에, 그 밖에는 정해 둔 주기 뒤에 다시 확인합니다.
  $wait=if([string]$ledger.lastOutcome -like 'SYNC_POSTPONED_*'){5}else{[int]$settings.intervalMinutes}
  $due=(New-Object DateTime -ArgumentList ([long]$ledger.lastAttemptTicks),([DateTimeKind]::Utc)).AddMinutes($wait)
  if($Now -lt $due){$State.syncNextAt=$due;return 'waiting'}
 }
 $idle=Get-BridgeIdleState
 if($idle.locked){return 'screen-locked'}
 if($idle.seconds -lt ([int]$settings.idleMinutes*60)){return 'pc-in-use'}
 return 'start'
}
function Start-ExternalSync {
 param($State,[DateTime]$Now=[DateTime]::UtcNow)
 $id=[Guid]::NewGuid().ToString('N')
 $path=Join-Path (Join-Path $State.stateDir 'sync') ('MailTransfer-Request-'+$id+'.txt')
 Write-BridgeJson $path @{schemaVersion=4;kind='sync-request';requestId=$id;createdAt=$Now.ToString('o');count=[int]$State.sync.count;idleSeconds=([int]$State.sync.idleMinutes*60)}
 $State.operationTrace=$null
 $job=Start-ExternalWorker $path $State.stateDir $State.inbox $State.config $id
 $job.sync=$true;$job.requestPath=$path
 $State.active=$job
 $State.syncNextAt=$Now.AddMinutes([int]$State.sync.intervalMinutes)
 $State.collectionStatus='not-started';$State.collectedCount=0;$State.failedCount=0;$State.collectionError='';$State.sendStage='';$State.sendError=''
 $State.phase='working';$State.status='자동 동기화: 새 메일을 확인합니다.'
}
# 1초 이내 주기로 불려도 실제 판단은 5초에 한 번만 합니다.
function Update-ExternalSync {
 param($State,[DateTime]$Now=[DateTime]::UtcNow)
 if(($Now-$State.syncCheckedAt).TotalSeconds -lt 5){return}
 $State.syncCheckedAt=$Now
 $decision='error'
 try{$decision=Get-ExternalSyncDecision $State $Now}catch{}
 $State.syncDecision=$decision
 if($decision -eq 'start'){Start-ExternalSync $State $Now}
}
# 작업 프로세스가 끝난 뒤 호출합니다. 화면 전송 실패나 응답 없음이 연달아 3번이면 스스로 멈춥니다(자동으로 계속 다시 누르지 않음).
function Complete-ExternalSync {
 param($State,$Job,$Status,[DateTime]$Now=[DateTime]::UtcNow)
 try{if($Job.requestPath -and (Test-Path -LiteralPath $Job.requestPath)){[IO.File]::Delete([string]$Job.requestPath)}}catch{}
 $code=if($null -ne $Status -and $Status.phase -eq 'done'){[string]$Status.code}else{'WORKER_EXITED_NO_RESULT'}
 # 응답이 없어 앱이 스스로 중지시킨 경우입니다. 사용자가 F4로 멈춘 것과 구분합니다.
 $timedOut=($Job.watchdogAt -is [DateTime] -and $Job.watchdogAt -ne [DateTime]::MinValue)
 if($timedOut){$code='OPERATION_STEP_TIMEOUT'}
 $State.syncLastAt=$Now;$State.syncLastCode=$code;$State.syncLastCount=$(if($null -ne $Status){[int]$Status.collectedCount}else{0})
 # 30분마다 도는 작업이라 기록 파일이 쌓이지 않게 지웁니다. 화면 전송 실패, 예상하지 못한 오류, 비정상 종료는 진단용으로 남깁니다.
 # 남기는 기록도 가장 최근에 실패한 한 번의 것만 둡니다.
 $routine=(-not $timedOut -and $null -ne $Status -and $Status.phase -eq 'done' -and [string]$Status.sendStatus -notin @('failed','uncertain','error'))
 if(Test-BridgeId ([string]$Job.requestId)){
  $drop=[string]$Job.requestId
  if(-not $routine){$drop=[string]$State.syncKeptRecordId;$State.syncKeptRecordId=[string]$Job.requestId}
  if((Test-BridgeId $drop) -and ($routine -or $drop -cne [string]$Job.requestId)){
   foreach($path in @((Join-Path $State.stateDir ('worker-'+$drop+'.status.json')),(Join-Path $State.stateDir ('worker-'+$drop+'.trace.json')),(Join-Path (Join-Path $State.stateDir 'logs') ('MailTransfer-Trace-'+$drop+'.jsonl')))){
    try{if(Test-Path -LiteralPath $path){[IO.File]::Delete($path)}}catch{}
   }
  }
 }
 if($code -in @('success','SYNC_NOTHING_NEW')){$State.syncFailures=0;return}
 if($code -in @('SYNC_POSTPONED_PC_IN_USE','SYNC_POSTPONED_REQUEST_WAITING')){$State.syncNextAt=$Now.AddMinutes(5);return}
 if(-not $timedOut -and ($code -eq 'USER_ABORTED' -or $Job.stopRequested)){$State.syncSuspended=$true;$State.syncLastCode='USER_ABORTED';return}
 # 로그인 만료나 준비 단계 오류처럼 화면 전송 전에 끝난 경우는 세지 않고 다음 차례에 다시 확인합니다.
 if(-not $timedOut -and $null -ne $Status -and $Status.phase -eq 'done' -and [string]$Status.sendStatus -notin @('failed','uncertain')){return}
 $State.syncFailures=[int]$State.syncFailures+1
 if($State.syncFailures -ge 3){$State.syncSuspended=$true}
}
function Get-ExternalSyncPublicState {
 param($State)
 $format={param($time) if($time -is [DateTime] -and $time -gt [DateTime]::MinValue){$time.ToLocalTime().ToString('HH:mm')}else{''}}
 return @{
  enabled=[bool]($null -ne $State.sync -and $State.sync.enabled);decision=[string]$State.syncDecision;suspended=[bool]$State.syncSuspended
  lastCode=[string]$State.syncLastCode;lastCount=[int]$State.syncLastCount;lastAt=(& $format $State.syncLastAt);nextAt=(& $format $State.syncNextAt)
 }
}

# ---- 외부 PC: 수집과 전송(작업 프로세스 쪽) ----
# 확장프로그램이 연결된 웹메일 탭에서만 읽습니다. 전용 Edge 창을 띄우거나 로그인을 시도하지 않습니다.
function Read-ExternalSyncMails {
 param($Request,[string]$StateDirectory)
 $count=0
 if(-not [int]::TryParse([string]$Request.count,[ref]$count) -or $count -lt 1 -or $count -gt 100){throw 'MAIL_COUNT_INVALID'}
 $ledger=Read-MailSyncLedger $StateDirectory
 $tab=Get-ExternalExtensionProbeTab $StateDirectory
 if($null -eq $tab){return @{kind='sync-skip';code='SYNC_WEBMAIL_NOT_READY'}}
 $collection=$null
 try{
  Set-OperationStep 'INBOX_SELECT' 45
  $keep=Invoke-ExtensionProbeEvaluate $tab 'keepAlive' @{} 30
  if($null -ne $keep.result.value -and [string]$keep.result.value.code -cmatch '^[A-Z][A-Z0-9_]+$'){return @{kind='sync-skip';code=[string]$keep.result.value.code}}
  [void](Select-ReceivedInbox $tab)
  $known=@{};foreach($uid in @($ledger.sent)){$known[$uid]=$true}
  $collection=Read-PagedInboxMails $tab $count $null $known
 }catch{
  if($_.Exception.Message -eq 'USER_ABORTED'){throw}
  $code='MAIL_COLLECTION_FAILED';if($_.Exception.Message -cmatch '^[A-Z][A-Z0-9_]+$'){$code=$_.Exception.Message}
  return @{kind='sync-skip';code=$code}
 }
 $mails=@($collection.mails);$failures=@($collection.failures)
 # 로그인·연결 문제로 읽지 못한 메일은 횟수를 세지 않고 다음에 다시 읽습니다. 그 밖의 실패는 일시적인 통신 오류일 수도
 # 있으므로 두 번 더 시도하고, 세 번째에도 실패한 메일만 그만둡니다(직접 불러오기가 실패 사유를 보여 줍니다).
 $counted=@(foreach($failure in $failures){
  if([string]$failure.sourceUid -and [string]$failure.code -notmatch '^(?:LOGIN_|WEBMAIL_|AUTHENTICATED_MAIL_PAGE_REQUIRED$|DEBUG_|EXTENSION_|MAIL_PAGE_HTTP_FAILED$|MAIL_PAGE_FETCH_TIMEOUT$|PROBE_RESULT_INVALID$)'){[string]$failure.sourceUid}
 })
 $giveUp=@();try{$giveUp=@(Update-MailSyncRetry $StateDirectory $counted)}catch{}
 if($mails.Count -lt 1){
  if($giveUp.Count){try{Add-MailSyncLedgerSent $StateDirectory $giveUp}catch{}}
  $code=if($failures.Count -and $giveUp.Count -ne $failures.Count){[string]$failures[0].code}else{'SYNC_NOTHING_NEW'}
  return @{kind='sync-skip';code=$code}
 }
 return @{schemaVersion=4;kind='mail-result';requestId=[string]$Request.requestId;status=$(if($failures.Count){'partial'}else{'success'});mails=$mails;failedMails=$failures;order=@($collection.order);giveUp=$giveUp}
}
# 내부 PC의 직접 요청이 수신 폴더에 와 있는지 봅니다. 와 있으면 자동 동기화가 양보합니다.
function Test-ExternalRequestWaiting {
 param([string]$StateDirectory,[string]$Inbox)
 foreach($file in @(Get-ChildItem -LiteralPath $Inbox -Filter 'MailTransfer-Request-*.txt' -File -ErrorAction SilentlyContinue)){
  if($file.Name -cnotmatch '^MailTransfer-Request-([a-f0-9]{32})(?: \([0-9]+\))?\.txt$'){continue}
  if(([DateTime]::UtcNow-$file.LastWriteTimeUtc).TotalMinutes -gt 10){continue}
  if(Test-Path -LiteralPath (Join-Path $StateDirectory ('cleanup-'+$Matches[1]+'.json'))){continue}
  return $true
 }
 return $false
}
# 결과: @{code;count;sendStatus}. 화면 전송이 실패하면 예외를 던집니다.
function Invoke-ExternalSyncJob {
 param($Request,[string]$StateDirectory,[string]$Inbox,[string]$Configuration)
 $id=[string]$Request.requestId
 if(-not(Test-BridgeId $id)){throw 'REQUEST_ID_INVALID'}
 $outcome=@{code='';count=0;sendStatus='not-started'}
 $collected=Read-ExternalSyncMails $Request $StateDirectory
 if($collected.kind -eq 'sync-skip'){
  Save-MailSyncAttempt $StateDirectory ([string]$collected.code) -Success:($collected.code -eq 'SYNC_NOTHING_NEW')
  $outcome.code=[string]$collected.code;return $outcome
 }
 $outcome.count=@($collected.mails).Count
 $yield={if(Test-ExternalRequestWaiting $StateDirectory $Inbox){Save-MailSyncAttempt $StateDirectory 'SYNC_POSTPONED_REQUEST_WAITING';$outcome.code='SYNC_POSTPONED_REQUEST_WAITING';$outcome.count=0;return $true};return $false}
 if(& $yield){return $outcome}
 # 마지막 직접 요청에서 쓴 AI 요약 설정을 그대로 따릅니다. 요약 실패는 전송을 막지 않습니다.
 $ledger=Read-MailSyncLedger $StateDirectory
 if($null -ne $ledger.ai -and $ledger.ai.enabled -eq $true){
  try{Set-MailOperationPhase 'AI 요약 중';Add-MailAiAnalysis $collected $StateDirectory $ledger.ai}
  catch{if($_.Exception.Message -eq 'USER_ABORTED'){throw}}
 }
 Set-OperationStep 'ATTACHMENT_CATALOG' 60
 Register-ExternalAttachments $collected.mails $StateDirectory
 $key=Get-ExternalBridgeKey $StateDirectory
 try{$packet=New-MailSyncPacket $id @($collected.mails) @($collected.order) $key}finally{$key.Dispose()}
 $uids=@(@($collected.mails|ForEach-Object{[string]$_.sourceUid})+@($collected.giveUp))
 if(& $yield){return $outcome}
 # 수집하는 동안 사용자가 돌아왔으면 화면을 건드리지 않고 다음 차례로 미룹니다.
 $idle=Get-BridgeIdleState
 if($idle.locked -or $idle.seconds -lt [int]$Request.idleSeconds){
  Save-MailSyncAttempt $StateDirectory 'SYNC_POSTPONED_PC_IN_USE'
  $outcome.code='SYNC_POSTPONED_PC_IN_USE';return $outcome
 }
 $outbox=Join-Path $StateDirectory 'outbox';[void][IO.Directory]::CreateDirectory($outbox)
 $path=Join-Path $outbox ('MailTransfer-Result-'+$id+'.txt')
 Write-BridgeJson $path $packet
 Assert-MailOperationContinue
 Set-OperationStep 'TRANSFER' 180
 Set-MailOperationPhase '자료교환 전송 중' -Locked
 $outcome.sendStatus='working'
 if(Get-Command Write-WorkerStatus -ErrorAction SilentlyContinue){$script:workerSendStatus='working';Write-WorkerStatus 'sending' ('자동 동기화: 새 메일 '+$outcome.count+'건을 자료교환으로 보내는 중입니다.')}
 try{Send-BridgePacket $path $Configuration -Role External}
 catch{
  $code=[string]$_.Exception.Message;if($code -cnotmatch '^[A-Z][A-Z0-9_]+$'){$code='TRANSFER_FAILED'}
  # 눌렀는지 알 수 없으면 같은 메일을 자동으로 다시 보내지 않습니다. 직접 불러오기로 받을 수 있습니다.
  if($code -eq 'TRANSFER_SUBMITTED_UNCONFIRMED'){Save-MailSyncAttempt $StateDirectory $code -SourceUids $uids}
  else{Save-MailSyncAttempt $StateDirectory $code;try{if(Test-Path -LiteralPath $path){[IO.File]::Delete($path)}}catch{}}
  throw
 }
 $outcome.sendStatus='submitted';$outcome.code='success'
 Save-MailSyncAttempt $StateDirectory 'success' -Success -SourceUids $uids -Count $outcome.count
 Add-BridgeExchangeCleanup $StateDirectory $Inbox 'External' $id (Join-Path $Inbox ('MailTransfer-Request-'+$id+'.txt'))
 Invoke-BridgeExchangeCleanup $StateDirectory $Inbox 'External'
 return $outcome
}
