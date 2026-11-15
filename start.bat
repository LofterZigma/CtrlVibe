@echo off
setlocal
cd /d "%~dp0"

rem 一键启动：先开 K9 键盘模拟器，再开 CtrlVibe 驱动。
rem 优先用 release 版，没有就用 debug 版；都没有就先编译。

set "SYS=%SystemRoot%\System32"
set "SIM="
set "DRV="
if exist "target\release\ctrlvibe-simulator.exe" set "SIM=target\release\ctrlvibe-simulator.exe"
if not defined SIM if exist "target\debug\ctrlvibe-simulator.exe" set "SIM=target\debug\ctrlvibe-simulator.exe"
if exist "target\release\ctrlvibe.exe" set "DRV=target\release\ctrlvibe.exe"
if not defined DRV if exist "target\debug\ctrlvibe.exe" set "DRV=target\debug\ctrlvibe.exe"

if defined SIM if defined DRV goto run

echo 没有找到已编译的程序，开始编译（第一次需要几分钟）...
where npm >nul 2>nul || (echo 找不到 npm，请先安装 Node.js & pause & exit /b 1)
where cargo >nul 2>nul || set "PATH=%USERPROFILE%\.cargo\bin;%PATH%"
where cargo >nul 2>nul || (echo 找不到 Rust（cargo），请先安装 Rust & pause & exit /b 1)
if not exist "node_modules" call npm install || (pause & exit /b 1)
pushd apps\simulator
call npx tauri build --no-bundle || (popd & pause & exit /b 1)
popd
pushd apps\driver
call npx tauri build --no-bundle || (popd & pause & exit /b 1)
popd
set "SIM=target\release\ctrlvibe-simulator.exe"
set "DRV=target\release\ctrlvibe.exe"

:run
rem 已经在运行的就不重复开
"%SYS%\tasklist.exe" /FI "IMAGENAME eq ctrlvibe-simulator.exe" | "%SYS%\find.exe" /I "ctrlvibe-simulator.exe" >nul
if errorlevel 1 (
  echo 启动键盘模拟器：%SIM%
  start "" "%SIM%"
  rem 等模拟器打开 USB / 蓝牙端口
  "%SYS%\PING.EXE" -n 3 127.0.0.1 >nul
) else (
  echo 键盘模拟器已在运行
)

rem CtrlVibe 只允许一个实例，已经在运行时再启动一次会把窗口从托盘调出来
echo 启动 CtrlVibe：%DRV%
start "" "%DRV%"

endlocal
exit /b 0
