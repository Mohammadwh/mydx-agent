# Installs only the current-user MyDX launcher. Does not enable automatic startup.
$ErrorActionPreference = 'Stop'
if (Get-Command py -ErrorAction SilentlyContinue) { $Python = 'py'; $PythonArgs = @('-3') } elseif (Get-Command python -ErrorAction SilentlyContinue) { $Python = 'python'; $PythonArgs = @() } else { throw 'Install Python 3.10+ first.' }
& $Python @PythonArgs -c 'import sys; assert sys.version_info >= (3,10)'
if ($LASTEXITCODE -ne 0) { throw 'Python 3.10+ required.' }
if (!(Get-Command node -ErrorAction SilentlyContinue) -or !(Get-Command npx.cmd -ErrorAction SilentlyContinue)) { throw 'Install Node.js 22+ with npm first.' }
& node -e 'if (+process.versions.node.split(".")[0] < 22) process.exit(1)'
if ($LASTEXITCODE -ne 0) { throw 'Node.js 22+ required.' }
$Dir = Join-Path $HOME '.mydx/bin'
New-Item -ItemType Directory -Force $Dir | Out-Null
$Temp = Join-Path $Dir ([System.IO.Path]::GetRandomFileName())
try {
  Invoke-WebRequest -Uri 'https://mcp.skyfalcon.ir/download/agent.py' -OutFile $Temp -MaximumRedirection 0
  & $Python @PythonArgs -c 'import ast,sys; ast.parse(open(sys.argv[1],encoding="utf-8").read())' $Temp
  if ($LASTEXITCODE -ne 0) { throw 'Downloaded launcher is invalid.' }
  Move-Item -Force $Temp (Join-Path $Dir 'mydx-agent.py')
} finally { if (Test-Path $Temp) { Remove-Item $Temp } }
Write-Host 'Installed. Run the pairing command from the MyDX dashboard using the installed path.'
Write-Host 'No automatic startup has been configured.'
