# 확장프로그램 통합 시험용: 외부 수집 작업(Read-ExternalMailRequest)을 실제 코드로 실행합니다.
# Edge 원격 디버깅은 금지해 두고, 확장프로그램 경로로만 끝나는지 확인합니다.
param([string]$ProgramPath,[string]$StateDirectory,[int]$Count=3)
$ErrorActionPreference='Stop'
$qaProgram=$ProgramPath;$qaState=$StateDirectory;$qaCount=$Count
. (Join-Path $qaProgram 'Start-External.ps1') -LibraryOnly
$ProgramPath=$qaProgram;$StateDirectory=$qaState;$Count=$qaCount
function Get-EdgeProfilePages {throw 'EDGE_MUST_NOT_BE_USED'}
function Invoke-EdgeCdp {throw 'CDP_MUST_NOT_BE_USED'}
function Assert-MailOperationContinue {}
function Set-MailOperationPhase {}
$request=[pscustomobject]@{requestId=('b'*32);count=$Count;collection=$null;sealedCredential=$null}
$result=Read-ExternalMailRequest $request (Join-Path $StateDirectory 'EdgeProfile') $null
[Console]::WriteLine(($result|ConvertTo-Json -Depth 30 -Compress))
