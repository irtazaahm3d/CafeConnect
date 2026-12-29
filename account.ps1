param(
  [Parameter(Mandatory)][ValidateSet('staff','admin')][string]$Role,
  [Parameter(Mandatory)][ValidatePattern('^[A-Za-z0-9_]{3,24}$')][string]$Username
)
$secret = Read-Host 'Choose password (12-128 characters)' -AsSecureString
Push-Location -LiteralPath $PSScriptRoot
try {
  $env:ACCOUNT_PASSWORD = [System.Net.NetworkCredential]::new('', $secret).Password
  node --env-file=.env server.mts account $Role $Username
  if ($LASTEXITCODE -ne 0) {throw 'Account creation failed. Check username and password length.'}
} finally {
  Remove-Item Env:ACCOUNT_PASSWORD -ErrorAction SilentlyContinue
  $secret.Dispose()
  Pop-Location
}
