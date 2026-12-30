# 准备 Office 工具打包资源（不在 git 里，需要本机执行一次）
#
# 用法：
#   powershell -ExecutionPolicy Bypass -File apps/desktop/scripts/prepare-office.ps1
#   powershell -ExecutionPolicy Bypass -File apps/desktop/scripts/prepare-office.ps1 -PluginSource "C:\path\to\opencode-plugin-office-v2"
#
# 产物（apps/desktop/resources/office）：
#   plugin/     opencode-plugin-office v2 插件（含 node_modules）
#   python/     内置 Python 3.12（可再分发，已裁剪 Doc/include/libs/tcl）
#   wheels/     离线 wheels（python-docx / python-pptx / pillow / pymupdf / msoffcrypto-tool 及其依赖，供 Office 与 Seafile 加密文件解密）
param(
  [string]$PluginSource = "C:\Users\35739\Downloads\opencode-plugin-office-v2",
  [string]$PythonSource = ""
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$office = Join-Path $root 'resources/office'

New-Item -ItemType Directory -Force $office | Out-Null

# 1. 插件
if (-not (Test-Path (Join-Path $office 'plugin/package.json'))) {
  if (-not (Test-Path (Join-Path $PluginSource 'package.json'))) {
    throw "找不到插件源码：$PluginSource（用 -PluginSource 指定 opencode-plugin-office v2 目录）"
  }
  Copy-Item $PluginSource (Join-Path $office 'plugin') -Recurse -Force
  Write-Host "plugin: 已复制 $PluginSource"
} else {
  Write-Host "plugin: 已存在，跳过"
}

# 2. 内置 Python（本机 Python 3.12 整目录复制后裁剪）
if (-not (Test-Path (Join-Path $office 'python/python.exe'))) {
  if (-not $PythonSource) {
    $PythonSource = (Get-Command py -ErrorAction SilentlyContinue)
    if ($PythonSource) {
      $PythonSource = (& py -3 -c "import sys; print(sys.base_prefix)")
    }
  }
  if (-not $PythonSource -or -not (Test-Path (Join-Path $PythonSource 'python.exe'))) {
    throw "找不到 Python 3.12 安装目录，用 -PythonSource 指定"
  }
  New-Item -ItemType Directory -Force (Join-Path $office 'python') | Out-Null
  Copy-Item (Join-Path $PythonSource '*') (Join-Path $office 'python') -Recurse -Force
  foreach ($d in @('Doc', 'include', 'libs', 'tcl')) {
    Remove-Item (Join-Path $office "python/$d") -Recurse -Force -ErrorAction SilentlyContinue
  }
  Write-Host "python: 已复制并裁剪 $PythonSource"
} else {
  Write-Host "python: 已存在，跳过"
}

# 3. 离线 wheels
New-Item -ItemType Directory -Force (Join-Path $office 'wheels') | Out-Null
& py -3 -m pip download --only-binary=:all: -d (Join-Path $office 'wheels') `
  python-docx==1.2.0 python-pptx==1.0.2 pillow==11.3.0 pymupdf==1.26.3 `
  msoffcrypto-tool==6.1.2
Write-Host "wheels: 已下载"

# 4. 技能
$skillSrc = Join-Path $office 'plugin/skill/SKILL.md'
if (Test-Path $skillSrc) {
  New-Item -ItemType Directory -Force (Join-Path $office 'skill') | Out-Null
  Copy-Item $skillSrc (Join-Path $office 'skill/SKILL.md') -Force
  Write-Host "skill: 已复制"
}

$size = (Get-ChildItem $office -Recurse -File | Measure-Object Length -Sum).Sum / 1MB
Write-Host ("准备完成：{0} ({1:N1} MB)" -f $office, $size)
