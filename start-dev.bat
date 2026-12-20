@echo off
rem CHZ CRM 개발 서버 가동 (Windows). 탐색기에서 더블클릭하거나 cmd에서 실행한다. 중지는 stop-dev.bat.
rem 파일은 UTF-8(BOM 없음) + CRLF. 한글이 깨지지 않게 아래에서 코드 페이지를 65001로 맞춘다.
rem
rem   start-dev.bat [--project 이름] [--dry-run] [--init] [--no-pause] [--help]
rem
rem Docker는 README 4-1 / mvp-acceptance 1-1 과 같은 방식: WSL root 에서 WSL 소켓(DOCKER_HOST)으로 docker compose 를 부른다.
rem (이 PC는 Windows 쪽 Docker 연결이 실패한다.) 서비스 이름·순서는 compose.yaml: db -> migrate -> api, worker.
chcp 65001 >nul
setlocal EnableExtensions EnableDelayedExpansion

set "SOCK=unix:///mnt/wsl/docker-desktop/shared-sockets/guest-services/docker.sock"
set "ROOT=%~dp0"
if "%ROOT:~-1%"=="\" set "ROOT=%ROOT:~0,-1%"
set "PROJECT=%CRM_DEV_PROJECT%"
set "DRY="
set "INIT="
set "NOPAUSE="
set "RC=0"
if not defined CRM_API_HOST_PORT set "CRM_API_HOST_PORT=8000"
if not defined CRM_FRONT_PORT set "CRM_FRONT_PORT=5173"

rem 더블클릭으로 열렸으면(cmd /c "...bat") 끝에서 창이 닫히기 전에 멈춘다.
set "DBLCLICK="
echo %cmdcmdline% | find /i "/c" >nul && set "DBLCLICK=1"

:parse
if "%~1"=="" goto parsed
if /i "%~1"=="--dry-run" ( set "DRY=1" & shift & goto parse )
if /i "%~1"=="--init" ( set "INIT=1" & shift & goto parse )
if /i "%~1"=="--no-pause" ( set "NOPAUSE=1" & shift & goto parse )
if /i "%~1"=="--help" goto usage
if /i "%~1"=="-h" goto usage
if /i "%~1"=="--project" (
  if "%~2"=="" ( echo [오류] --project 뒤에 이름이 필요합니다. & set "RC=2" & goto finish )
  set "PROJECT=%~2" & shift & shift & goto parse
)
echo [오류] 알 수 없는 옵션: %~1
goto usage_err

:usage
echo.
echo 사용: start-dev.bat [--project 이름] [--dry-run] [--init] [--no-pause]
echo   --project 이름  compose 프로젝트 이름 지정 ^(생략하면 기본 프로젝트 chz-crm — 개발 데이터가 든 곳^). 환경 변수 CRM_DEV_PROJECT 도 가능
echo   --dry-run       실행할 명령만 출력하고 실제로는 아무것도 하지 않습니다
echo   --init          처음 한 번: frontend npm ci + 계정 시드. 시드 비밀번호는 .env 또는 환경 변수에서만 읽습니다
echo   --no-pause      끝에서 키 입력을 기다리지 않습니다
echo 선택 환경 변수: CRM_API_HOST_PORT ^(기본 8000^), CRM_DB_HOST_PORT ^(기본 55432^), CRM_FRONT_PORT ^(기본 5173^)
set "RC=0"
goto finish
:usage_err
set "RC=2"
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
set "ENVX= CRM_API_HOST_PORT=%CRM_API_HOST_PORT%"
if defined CRM_DB_HOST_PORT set "ENVX=!ENVX! CRM_DB_HOST_PORT=%CRM_DB_HOST_PORT%"

echo.
echo === CHZ CRM 개발 서버 시작 ===
echo 저장소 : !ROOT!
echo compose: !PNAME!   api 포트 %CRM_API_HOST_PORT%   프론트 포트 %CRM_FRONT_PORT%
if defined DRY echo ^(--dry-run: 명령만 출력합니다^)

rem ---- 0. 사전 확인: .env, WSL, Docker
if not exist "!ROOT!\.env" (
  echo.
  echo [안내] .env 가 없습니다. 처음 한 번 만들어야 합니다:
  echo        copy "!ROOT!\.env.example" "!ROOT!\.env"
  echo        그리고 .env 의 값^(비밀번호·CRM_LOGIN_THROTTLE_KEY 등^)을 직접 정해 바꿉니다. 방법은 README.md 4-2.
  if not defined DRY ( set "RC=1" & goto finish )
)

echo.
echo [1/6] Docker 연결 확인 ^(WSL 소켓^)
call :dc_raw info --format "{{.ServerVersion}}"
if errorlevel 1 (
  echo [오류] Docker 엔진에 닿지 않습니다. 확인할 것:
  echo        1^) Docker Desktop 이 실행 중인지^(트레이 아이콘^)
  echo        2^) cmd 에서 `wsl -l -v` 로 docker-desktop 배포판이 Running 인지
  echo        3^) 소켓 경로 !SOCK! 가 WSL 안에 있는지: wsl -u root -- ls /mnt/wsl/docker-desktop/shared-sockets/guest-services
  set "RC=1" & goto finish
)

echo.
echo [2/6] docker compose up -d --build ^(db, migrate, api, worker^)
call :dc up -d --build
if errorlevel 1 (
  echo [오류] docker compose up 이 실패했습니다. 위 메시지에서 .env 변수 누락·포트 충돌·빌드 오류를 확인하세요.
  echo        상태 확인: wsl -u root --cd "!ROOT!" --exec env DOCKER_HOST=!SOCK! docker compose !PFLAG! ps -a
  set "RC=1" & goto finish
)

echo.
echo [3/6] api 준비 대기 ^(최대 3분, http://127.0.0.1:%CRM_API_HOST_PORT%/api/v1/health^)
if defined DRY (
  echo [dry-run] 3초 간격으로 최대 60회: curl.exe -s -f -o NUL http://127.0.0.1:%CRM_API_HOST_PORT%/api/v1/health
  goto healthok
)
set "TRIES=0"
:healthloop
curl.exe -s -f -o NUL --max-time 3 http://127.0.0.1:%CRM_API_HOST_PORT%/api/v1/health
if not errorlevel 1 goto healthdone
set /a TRIES+=1
if !TRIES! geq 60 goto healthfail
ping -n 4 127.0.0.1 >nul
goto healthloop
:healthfail
echo [오류] 3분 안에 api 가 응답하지 않았습니다. 로그를 보세요:
echo        wsl -u root --cd "!ROOT!" --exec env DOCKER_HOST=!SOCK! docker compose !PFLAG! logs --tail 80 api migrate
set "RC=1" & goto finish
:healthdone
echo api 응답 확인.
:healthok

echo.
echo [4/6] 초기 설정 ^(--init^)
if not defined INIT (
  echo 건너뜀. 처음 한 번만 필요합니다:
  echo   - 프론트 패키지: frontend 폴더에서 npm ci
  echo   - 계정 시드^(README 4-4, 순서 그대로^): python -m chz_crm.provisioning admin  →  python -m chz_crm.provisioning dev-users
  echo     한 번에 하려면: start-dev.bat --init   ^(비밀번호 CRM_SEED_ADMIN_PASSWORD, CRM_SEED_DEV_PASSWORD 를 .env 나 환경 변수에 12자 이상으로 직접 정해 둡니다^)
) else (
  if defined DRY (
    echo [dry-run] pushd "!ROOT!\frontend" ^&^& npm ci
    echo [dry-run] wsl.exe -u root --cd "!ROOT!" --exec env DOCKER_HOST=!SOCK!!ENVX! bash scripts/dev-seed.sh !PROJECT!
  ) else (
    pushd "!ROOT!\frontend"
    call npm ci
    if errorlevel 1 ( popd & echo [오류] npm ci 실패. Node 24 이상인지 확인하세요 & set "RC=1" & goto finish )
    popd
    set "WSLENV_OLD=!WSLENV!"
    set "WSLENV=CRM_SEED_ADMIN_PASSWORD:CRM_SEED_DEV_PASSWORD:CRM_SEED_ADMIN_EMAIL"
    if defined WSLENV_OLD set "WSLENV=!WSLENV!:!WSLENV_OLD!"
    wsl.exe -u root --cd "!ROOT!" --exec env DOCKER_HOST=!SOCK!!ENVX! bash scripts/dev-seed.sh !PROJECT!
    if errorlevel 1 (
      echo [오류] 시드 실패. 2 이면 비밀번호 변수 누락^(이름은 위 메시지^). 그 밖에는 위 로그를 확인하세요.
      set "RC=1" & goto finish
    )
  )
)

echo.
echo [5/6] 프론트 개발 서버 ^(새 창, 포트 %CRM_FRONT_PORT%^)
set "FRONT_UP="
if not defined DRY (
  curl.exe -s -o NUL --max-time 2 http://localhost:%CRM_FRONT_PORT%/
  if not errorlevel 1 set "FRONT_UP=1"
)
if defined FRONT_UP (
  echo 포트 %CRM_FRONT_PORT% 가 이미 응답합니다 — 프론트 창을 새로 띄우지 않습니다.
  goto openbrowser
)
if not exist "!ROOT!\frontend\node_modules" (
  echo [안내] frontend\node_modules 가 없습니다. 처음 한 번: frontend 폴더에서 npm ci  ^(또는 start-dev.bat --init^)
  if not defined DRY ( set "RC=1" & goto finish )
)
if defined DRY (
  echo [dry-run] start "CHZ CRM frontend" /D "!ROOT!\frontend" cmd /k "set CRM_DEV_API=http://127.0.0.1:%CRM_API_HOST_PORT%^&^& npm run dev -- --port %CRM_FRONT_PORT% --strictPort"
  goto openbrowser
)
start "CHZ CRM frontend" /D "!ROOT!\frontend" cmd /k "set CRM_DEV_API=http://127.0.0.1:%CRM_API_HOST_PORT%&& npm run dev -- --port %CRM_FRONT_PORT% --strictPort"
set "TRIES=0"
:frontloop
curl.exe -s -o NUL --max-time 2 http://localhost:%CRM_FRONT_PORT%/
if not errorlevel 1 goto openbrowser
set /a TRIES+=1
if !TRIES! geq 30 (
  echo [오류] 90초 안에 프론트가 응답하지 않았습니다. "CHZ CRM frontend" 창의 메시지를 확인하세요.
  set "RC=1" & goto finish
)
ping -n 4 127.0.0.1 >nul
goto frontloop

:openbrowser
echo.
echo [6/6] 브라우저 열기: http://localhost:%CRM_FRONT_PORT%
if defined DRY (
  echo [dry-run] start "" "http://localhost:%CRM_FRONT_PORT%"
) else (
  start "" "http://localhost:%CRM_FRONT_PORT%"
)
echo.
echo 완료. 로그인이 안 되면 주소가 localhost 인지 확인하세요^(127.0.0.1 로 열면 세션 쿠키가 유지되지 않습니다^).
echo 끝낼 때: stop-dev.bat  ^(프론트 창은 그 창에서 Ctrl+C 또는 창 닫기^)
goto finish

:dc_raw
rem docker 를 WSL root 에서 WSL 소켓으로 부른다 (compose 아님)
if defined DRY (
  echo [dry-run] wsl.exe -u root --cd "!ROOT!" --exec env DOCKER_HOST=!SOCK! docker %*
  exit /b 0
)
wsl.exe -u root --cd "!ROOT!" --exec env DOCKER_HOST=!SOCK! docker %* >nul 2>&1
exit /b %errorlevel%

:dc
if defined DRY (
  echo [dry-run] wsl.exe -u root --cd "!ROOT!" --exec env DOCKER_HOST=!SOCK!!ENVX! docker compose !PFLAG! %*
  exit /b 0
)
wsl.exe -u root --cd "!ROOT!" --exec env DOCKER_HOST=!SOCK!!ENVX! docker compose !PFLAG! %*
exit /b %errorlevel%

:finish
if not defined DRY if not defined NOPAUSE if defined DBLCLICK (
  echo.
  pause
)
endlocal & exit /b %RC%
