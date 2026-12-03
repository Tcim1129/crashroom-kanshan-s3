$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $projectRoot
$verificationDir = Join-Path $projectRoot 'logs\verification'
New-Item -ItemType Directory -Path $verificationDir -Force | Out-Null
$timestamp = [DateTime]::UtcNow.ToString('yyyy-MM-ddTHH-mm-ss-fffZ')
$logPath = Join-Path $verificationDir ($timestamp + '.log')
$commands = @('typecheck', 'test', 'build')
foreach ($scriptName in $commands) {
  ('> npm run ' + $scriptName) | Tee-Object -FilePath $logPath -Append
  & npm.cmd run $scriptName 2>&1 | Tee-Object -FilePath $logPath -Append
  $commandExitCode = $LASTEXITCODE
  ('exitCode=' + $commandExitCode) | Tee-Object -FilePath $logPath -Append
  if ($commandExitCode -ne 0) {
    throw ('Verification failed: ' + $scriptName + '; see ' + $logPath)
  }
}
('Verified at ' + [DateTime]::UtcNow.ToString('o')) | Tee-Object -FilePath $logPath -Append
