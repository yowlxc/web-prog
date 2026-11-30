#requires -Version 7.0
param(
    [int]$Port = 18106,
    [string]$ChromiumPath = $env:CHROMIUM_PATH
)

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$name = 'lab6-check-' + [Guid]::NewGuid().ToString('N').Substring(0, 10)
$fixture = ".env.e2e-$name"
$compose = @('compose', '--env-file', $fixture, '-p', $name)
$jwt = [Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
$internal = [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
$password = [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(16))
$base = "http://127.0.0.1:$Port"
$previousChromium = $env:CHROMIUM_PATH

Push-Location $root
try {
    @(
        "JWT_SECRET=$jwt"
        "INTERNAL_SECRET=$internal"
        'ADMIN_EMAIL=admin-e2e@example.test'
        'ADMIN_NAME=Admin E2E'
        "ADMIN_PASSWORD=$password"
        'WEB_BIND=127.0.0.1'
        "WEB_PORT=$Port"
        "WS_ORIGINS=$base"
        "LAB6_TEST_PROJECT=$name"
        'COOKIE_SECURE=false'
    ) | Set-Content -LiteralPath $fixture -Encoding ascii

    docker @compose config --quiet
    if ($LASTEXITCODE -ne 0) { throw 'Проверка Docker Compose завершилась ошибкой' }
    docker @compose up --build -d
    if ($LASTEXITCODE -ne 0) { throw 'Тестовый Compose не запустился' }

    $deadline = [DateTime]::UtcNow.AddSeconds(90)
    $ready = $false
    while ([DateTime]::UtcNow -lt $deadline) {
        try {
            $java = Invoke-WebRequest "$base/api/auth/refresh" -Method Post -TimeoutSec 5 -SkipHttpErrorCheck
            $node = Invoke-WebRequest "$base/api/audit" -TimeoutSec 5 -SkipHttpErrorCheck
            $nuxt = Invoke-WebRequest "$base/login" -TimeoutSec 5 -SkipHttpErrorCheck
            $ready = $java.StatusCode -eq 401 -and $node.StatusCode -eq 401 -and $nuxt.StatusCode -eq 200
        } catch { $ready = $false }
        if ($ready) { break }
        Start-Sleep -Seconds 1
    }
    if (!$ready) { throw 'Сервисы не ответили через Nginx вовремя' }

    $env:CHROMIUM_PATH = $ChromiumPath
    node "--env-file=$fixture" backend-node/checks/e2e.mjs
    if ($LASTEXITCODE -ne 0) { throw 'Сквозная проверка не прошла' }
} finally {
    $env:CHROMIUM_PATH = $previousChromium
    if (Test-Path -LiteralPath $fixture) {
        docker @compose down --volumes
        Remove-Item -LiteralPath $fixture
    }
    Pop-Location
}
