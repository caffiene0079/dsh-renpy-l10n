<#
.SYNOPSIS
  起 Index-Translate-Omni 35B-A3B 的 llama-server（本机实测配置）。

.DESCRIPTION
  Q4_K_M 是 21.17GB，24GB 卡装不下，必须用 --n-cpu-moe 把若干专家层压到内存。
  实测：n-cpu-moe 6 或 3 都约 5.5 行/s，但 5 会掉到 0.15 行/s —— 别取中间值。

  上下文：-Ctx 16384 是【推荐上限】——它就是官方文本翻译评测的口径，
  实测 90 行一批只有 2.5K prompt，16K 有 6 倍余量。再往上不提质量，只多占显存；
  这个模型 41 层里只有 10 层 full attention，KV 才 20KB/token（16K 仅 0.33GB），
  开不大不是 KV 的问题，是权重 21.17GB 本身就占满了 24GB 卡。

.EXAMPLE
  pwsh -File start-server.ps1 -Model '<模型目录>\Index-Translate-omni-35B.Q4_K_M.gguf'
  pwsh -File start-server.ps1 -Model '<模型目录>\Index-Translate-omni-35B.Q4_K_M.gguf' -CpuMoe 3 -Ctx 65536 -Parallel 2
  # Windows PowerShell 5.1 读取无 BOM 的中文 UTF-8 脚本会解析乱码；请用 pwsh 7，
  # 或先将此文件存为 UTF-8 BOM。另：-Ctx 是服务器总上下文，每槽=-Ctx/-Parallel，
  # 以服务端日志 n_ctx_slot 为准（65536 x 2 → 每槽 32768）。
#>
param(
  [Parameter(Mandatory = $true)]
  [string]$Model,
  [int]$Port      = 8906,
  [int]$Ctx       = 16384,   # 总上下文（不是每槽）；带 --parallel P 时每槽=Ctx/P
  [int]$Parallel  = 2,
  [int]$CpuMoe    = 6,
  [int]$Threads   = 8,
  [switch]$Force
)

$ErrorActionPreference = 'Stop'
$srv = Join-Path $env:USERPROFILE '.unsloth\llama.cpp\build\bin\Release\llama-server.exe'

if (-not (Test-Path -LiteralPath $srv))  { throw "找不到 llama-server: $srv" }
if (-not (Test-Path -LiteralPath $Model)) { throw "找不到模型: $Model（先准备 GGUF 并传 -Model <路径>；本 skill 不附模型下载脚本）" }

# 端口被占就报清楚，绝不按名字批量杀进程
$busy = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
if ($busy) {
  $procId = ($busy | Select-Object -First 1).OwningProcess
  $proc = Get-Process -Id $procId -ErrorAction SilentlyContinue
  if ($Force -and $proc -and $proc.Path -like '*llama-server.exe') {
    Write-Host "停止占用 $Port 的 llama-server (pid $procId)" -ForegroundColor Yellow
    Stop-Process -Id $procId -Force
    Start-Sleep -Seconds 3
  } else {
    throw "端口 $Port 已被 pid $procId ($($proc.Path)) 占用；确需替换请加 -Force"
  }
}

$log = Join-Path (Split-Path -Parent $Model) 'idxtrans-server.log'
$err = Join-Path (Split-Path -Parent $Model) 'idxtrans-server.err.log'
$srvArgs = @('-m', $Model, '-c', $Ctx, '--parallel', $Parallel, '-ngl', '99',
          '--n-cpu-moe', $CpuMoe, '--threads', $Threads,
          '--host', '127.0.0.1', '--port', $Port, '--jinja')

Write-Host "启动: llama-server $($srvArgs -join ' ')"
$p = Start-Process -FilePath $srv -ArgumentList $srvArgs -RedirectStandardOutput $log -RedirectStandardError $err -PassThru -WindowStyle Hidden

$ok = $false
for ($i = 0; $i -lt 180; $i++) {
  Start-Sleep -Seconds 2
  try {
    if ((Invoke-RestMethod "http://127.0.0.1:$Port/health" -TimeoutSec 3).status -eq 'ok') { $ok = $true; break }
  } catch {}
}
if (-not $ok) {
  Write-Host "启动失败，日志尾部：" -ForegroundColor Red
  Get-Content -LiteralPath $err -Tail 25 -ErrorAction SilentlyContinue
  throw "llama-server 未就绪"
}

$mem = (nvidia-smi --query-gpu=memory.used,memory.free --format=csv,noheader) -join ' '
Write-Host "✅ 就绪 pid=$($p.Id)  端口=$Port  上下文=$Ctx x $Parallel  显存: $mem" -ForegroundColor Green
Write-Host "冒烟: curl http://127.0.0.1:$Port/v1/models"
Write-Host "日志: $err"
