@echo off
rem CHZ CRM 개발 서버 중지 (Windows). docker compose stop 만 한다 — 컨테이너·볼륨·DB 데이터는 그대로 남는다.
rem (down, -v, 볼륨 삭제는 이 파일에 없다.) 프론트 개발 서버는 이름으로 프로세스를 죽이지 않는다 — 그 창에서 직접 닫는다.
rem
rem   stop-dev.bat [--project 이름] [--dry-run] [--no-pause]
chcp 65001 >nul
setlocal EnableExtensions EnableDelayedExpansion

set "SOCK=unix:///mnt/wsl/docker-desktop/shared-sockets/guest-services/docker.sock"
set "ROOT=%~dp0"
if "%ROOT:~-1%"=="\" set "ROOT=%ROOT:~0,-1%"
set "PROJECT=%CRM_DEV_PROJECT%"
set "DRY="
set "NOPAUSE="
set "RC=0"
set "DBLCLICK="
echo %cmdcmdline% | find /i "/c" >nul && set "DBLCLICK=1"

:parse
if "%~1"=="" goto parsed
if /i "%~1"=="--dry-run" ( set "DRY=1" & shift & goto parse )
if /i "%~1"=="--no-pause" ( set "NOPAUSE=1" & shift & goto parse )
if /i "%~1"=="--help" goto usage
if /i "%~1"=="-h" goto usage
if /i "%~1"=="--project" (
  if "%~2"=="" ( echo [오류] --project 뒤에 이름이 필요합니다. & set "RC=2" & goto finish )
  set "PROJECT=%~2" & shift & shift & goto parse
)
echo [오류] 알 수 없는 옵션: %~1
set "RC=2"
goto usage_show

:usage
set "RC=0"
:usage_show
echo.
echo 사용: stop-dev.bat [--project 이름] [--dry-run] [--no-pause]
echo   --project 이름  compose 프로젝트 이름 ^(생략하면 기본 프로젝트 chz-crm^). 환경 변수 CRM_DEV_PROJECT 도 가능
echo   --dry-run       실행할 명령만 출력합니다
echo   --no-pause      끝에서 키 입력을 기다리지 않습니다
goto finish

:parsed
set "PFLAG="
set "PNAME=chz-crm ^(기본^)"
if defined PROJECT (
  echo !PROJECT!| findstr /r /x "[a-z0-9][a-z0-9_-]*" >nul
  if errorlevel 1 ( echo [오류] 프로젝트 이름은 소문자·숫자·-·_ 만 쓸 수 있습니다: !PROJECT! & set "RC=2" & goto finish )
  set "PFLAG=-p !PROJECT!"
  set "PNAME=!PROJECT!"
)

echo.
echo === CHZ CRM 개발 서버 중지 ===
echo 저장소 : !ROOT!
echo compose: !PNAME!
if defined DRY echo ^(--dry-run: 명령만 출력합니다^)
echo.
echo docker compose stop ^(컨테이너만 멈춥니다. DB 데이터는 그대로 남습니다^)
if defined DRY (
  echo [dry-run] wsl.exe -u root --cd "!ROOT!" --exec env DOCKER_HOST=!SOCK! docker compose !PFLAG! stop
  goto stopped
)
wsl.exe -u root --cd "!ROOT!" --exec env DOCKER_HOST=!SOCK! docker compose !PFLAG! stop
if errorlevel 1 (
  echo [오류] 중지에 실패했습니다. Docker Desktop 이 실행 중인지, `wsl -l -v` 에서 docker-desktop 이 Running 인지 확인하세요.
  set "RC=1" & goto finish
)
:stopped
echo.
echo 완료. 다시 시작: start-dev.bat
echo 프론트 개발 서버 창^("CHZ CRM frontend"^)은 직접 닫습니다 — 그 창에서 Ctrl+C 를 누르거나 창을 닫으세요.
goto finish

:finish
if not defined DRY if not defined NOPAUSE if defined DBLCLICK (
  echo.
  pause
)
endlocal & exit /b %RC%
