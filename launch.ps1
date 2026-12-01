param([ValidateSet("web","native")][string]$Mode="web")
$ErrorActionPreference="Stop"
Set-Location -LiteralPath $PSScriptRoot
$base="http://127.0.0.1:8731"
function Test-Sillage {
    try { return (Invoke-RestMethod "$base/health" -TimeoutSec 2) -eq "sillage-webgpu-v1" }
    catch { return $false }
}
if (-not (Test-Sillage)) {
    $node=(Get-Command node.exe).Source
    $server=Start-Process $node -ArgumentList "serve.mjs" -WorkingDirectory $PSScriptRoot -WindowStyle Hidden -PassThru
    for ($i=0; $i -lt 30 -and -not (Test-Sillage); $i++) {
        if ($server.HasExited) { throw "Le serveur ne peut pas ouvrir le port 8731." }
        Start-Sleep -Milliseconds 150
    }
    if (-not (Test-Sillage)) { throw "Serveur Sillage indisponible sur le port 8731." }
}
if ($Mode -eq "web") { Start-Process $base; return }
$runtime=Join-Path $PSScriptRoot ".runtime/nsh"
$cli=Join-Path $runtime "nsh/bin/nsh.exe"
$hostExe=Join-Path $runtime "nsh/runtime/gpui/nsh-gpui-host.exe"
if (!(Test-Path $cli) -or !(Test-Path $hostExe)) {
    New-Item -ItemType Directory -Force $runtime | Out-Null
    $packages=@{
        "nsh-windows-x86_64.zip"="f22684757c75e744a3ede334ee0f3c395970f81e975349f33295d61734b7d640"
        "nsh-gpui-windows-x86_64.tar.gz"="401ffbcd43ec1cea29db983c0714931b893b69720d31310a6757a85392359e42"
    }
    foreach ($name in $packages.Keys) {
        $archive=Join-Path $PSScriptRoot ".runtime/$name"
        Invoke-WebRequest -UseBasicParsing "https://github.com/longbridge/nsh/releases/download/v0.7.2/$name" -OutFile $archive
        if ((Get-FileHash $archive).Hash -ne $packages[$name]) { throw "Empreinte invalide pour $name." }
        tar.exe -xf $archive -C $runtime
        if ($LASTEXITCODE) { throw "Extraction impossible pour $name." }
    }
}
& $cli run native --target gpui --window-size 1280x900
exit $LASTEXITCODE

