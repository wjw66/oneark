@echo off
setlocal
chcp 65001 >nul
pushd "%~dp0" || goto folder_error
node -e "process.exit(parseInt(process.versions.node) >= 20 ? 0 : 1)" 2>nul
if errorlevel 1 goto node_error

node server.mjs --open
set "result=%errorlevel%"
popd
if not "%result%"=="0" pause
exit /b %result%

:node_error
popd
echo 请先安装 Node.js 20 或更高版本，再重新打开。下载地址 https://nodejs.org/
pause
exit /b 1

:folder_error
echo 无法打开程序目录，请先完整解压，再双击启动。
pause
exit /b 1
