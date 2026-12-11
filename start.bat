@echo off
setlocal
cd /d "%~dp0"

rem 一键启动 CtrlVibe 驱动。
rem 优先用 release 版，没有就用 debug 版；都没有就先编译。

set "DRV="
if exist "target\release\ctrlvibe.exe" set "DRV=target\release\ctrlvibe.exe"
if not defined DRV if exist "target\debug\ctrlvibe.exe" set "DRV=target\debug\ctrlvibe.exe"

if defined DRV goto run

echo 没有找到已编译的程序，开始编译（第一次需要几分钟）...
where npm >nul 2>nul || (echo 找不到 npm，请先安装 Node.js & pause & exit /b 1)
where cargo >nul 2>nul || set "PATH=%USERPROFILE%\.cargo\bin;%PATH%"
where cargo >nul 2>nul || (echo 找不到 Rust（cargo），请先安装 Rust & pause & exit /b 1)
if not exist "node_modules" call npm install || (pause & exit /b 1)
pushd apps\driver
call npx tauri build --no-bundle || (popd & pause & exit /b 1)
popd
set "DRV=target\release\ctrlvibe.exe"

:run
rem CtrlVibe 只允许一个实例，已经在运行时再启动一次会把窗口调到前台
echo 启动 CtrlVibe：%DRV%
start "" "%DRV%"

endlocal
exit /b 0
