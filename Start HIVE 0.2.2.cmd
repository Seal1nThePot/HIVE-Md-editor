@echo off
setlocal
pushd "%~dp0" || exit /b 1
node scripts\launch-hive-agent.mjs
set "hive_context_result=%ERRORLEVEL%"
popd
if not "%hive_context_result%"=="0" pause
exit /b %hive_context_result%
