@echo off
rem Builds worldbook.vsix from this folder and installs it in VS Code.
rem Extra arguments go to the VS Code command line, for example --extensions-dir.
setlocal
cd /d "%~dp0.."

set "EDITOR_EXE=%VSCODE_EXECUTABLE_PATH%"
if not defined EDITOR_EXE set "EDITOR_EXE=%LOCALAPPDATA%\Programs\Microsoft VS Code\Code.exe"
if not exist "%EDITOR_EXE%" set "EDITOR_EXE=%ProgramFiles%\Microsoft VS Code\Code.exe"
if not exist "%EDITOR_EXE%" (
  echo VS Code was not found. Set VSCODE_EXECUTABLE_PATH to the full path of Code.exe.
  goto failed
)
for %%I in ("%EDITOR_EXE%") do set "EDITOR_CLI=%%~dpIbin\code.cmd"

where node >nul 2>nul
if not errorlevel 1 goto have_node
rem VS Code contains Node.js, so a computer without Node.js can still build.
echo Node.js is not in PATH. Using the one inside VS Code.
if not exist ".tools\node-shim" mkdir ".tools\node-shim"
> ".tools\node-shim\node.cmd" echo @setlocal
>> ".tools\node-shim\node.cmd" echo @set ELECTRON_RUN_AS_NODE=1
>> ".tools\node-shim\node.cmd" echo @"%EDITOR_EXE%" %%*
set "PATH=%CD%\.tools\node-shim;%PATH%"
:have_node

where npm >nul 2>nul
if not errorlevel 1 goto have_npm
if not exist ".tools\npm\bin\npm-cli.js" (
  echo npm was not found. Install Node.js 24, or unpack npm into .tools\npm.
  goto failed
)
if not exist ".tools\npm-shim" mkdir ".tools\npm-shim"
> ".tools\npm-shim\npm.cmd" echo @node "%%~dp0..\npm\bin\npm-cli.js" %%*
set "PATH=%CD%\.tools\npm-shim;%PATH%"
:have_npm

if exist "node_modules\" goto have_modules
echo Installing dependencies. This needs a network connection the first time.
call npm ci
if errorlevel 1 goto failed
:have_modules

call npm run package:vsix
if errorlevel 1 goto failed

rem The version stays the same during development, so replacing it needs --force.
call "%EDITOR_CLI%" --install-extension worldbook.vsix --force %*
if errorlevel 1 goto failed

echo.
echo Done. Run "Developer: Reload Window" in VS Code to use the new build.
if "%~1"=="" pause
exit /b 0

:failed
echo.
echo Worldbook was not installed.
if "%~1"=="" pause
exit /b 1
