@echo off
setlocal
pushd "%~dp0" || exit /b 1
call npm run desktop:office
set "office_exit=%ERRORLEVEL%"
popd
if not "%office_exit%"=="0" pause
exit /b %office_exit%
