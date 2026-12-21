# Starts TrialQuest on this computer with Docker:  .\dev.ps1        Stops it:  .\dev.ps1 stop
param([ValidateSet('start', 'stop')][string]$Action = 'start')
Set-Location $PSScriptRoot
$supabase = 'supabase@3.7.0'

if ($Action -eq 'stop') {
    docker compose down
    npx -y $supabase stop # the accounts you made are kept
    exit
}

docker info *> $null
if ($LASTEXITCODE -ne 0) { Write-Host 'Open Docker Desktop first, and run this again.'; exit 1 }
npx -y $supabase start
if ($LASTEXITCODE -ne 0) { exit 1 }
$local = npx -y $supabase status -o json | ConvertFrom-Json
$env:LOCAL_SUPABASE_URL = 'http://localhost:56321'
$env:LOCAL_SUPABASE_KEY = $local.PUBLISHABLE_KEY
docker compose up --build --detach --wait
if ($LASTEXITCODE -ne 0) { exit 1 }

Write-Host ''
Write-Host 'Website:   http://localhost:8080'
Write-Host 'Game:      http://localhost:8000'
Write-Host 'Emails:    http://localhost:56324'
Write-Host 'Database:  http://localhost:56323'
