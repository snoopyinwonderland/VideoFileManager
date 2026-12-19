# VideoFileManager

Windows에서 큰 방송 녹화 파일을 관리하는 데스크톱 앱입니다. 네 도구를 한 창의 상단 탭으로 전환합니다. 영상 처리는 이 PC에서 수행합니다.

| 탭 | 기능 |
| --- | --- |
| 영상 편집 (File Cutter) | 인물 얼굴·목소리 탐색, 타임라인 수동 편집, 대기열, 여러 buffer 연결, 구간 저장 |
| 생성·수정 시각 | 여러 파일의 생성·수정 시각과 밀리초 간격 변경 |
| Multi File Editor | 저장된 시간표에 따라 파일 날짜 배정, 시간표 추가·복제·이름 변경, 슬롯 복사·붙여넣기, 순서 편집 |
| Screenshot Automation | 여러 영상의 프레임 추출, 구간·간격 설정, 이미지 목록과 이름 관리 |

## 설치와 실행

1. Windows용 Python 3.12와 Node.js 22.12 이상을 설치합니다.
2. 저장소를 내려받고 `setup.cmd`를 실행합니다. Python 가상환경, npm 의존성, 얼굴·음성 모델을 설치하고 화면을 빌드합니다. 첫 설치에는 인터넷이 필요합니다.
3. 이후에는 **`StartStudio.cmd`** 또는 **`작업실 실행.cmd`**를 더블클릭합니다. 서버는 앱이 자동으로 실행합니다.

Python 실행 경로를 직접 지정하려면 설치 전 `TV_CUTTER_PYTHON` 환경변수를 설정하세요. 기존 `.venv`가 있으면 재사용합니다. 개발 시 `npm ci`, `npm run build`, `npm start`를 사용합니다. Electron을 Node 모드로 실행하는 환경에서는 `ELECTRON_RUN_AS_NODE`를 해제하거나 CMD 실행 파일을 사용하세요.

## 시간표 기본값과 저장

Multi File Editor에는 **아침 나나 소연, 낮 수연, 낮 해린, 저녁 7시, 저녁 지원, 연합뉴스TV 주말 오전, 연합뉴스TV 주말 오후, 연합뉴스TV 아침**의 8개 시간표를 포함합니다. 총 479개 입력란의 기존 시각과 빈 칸을 보존합니다. 별도 Multi File Editor 설치는 필요 없습니다.

수정한 시간표는 `studio/data/multi-editor-preferences.json`과 화면의 로컬 저장소에 보관하며 이전 파일은 `.bak`에 남습니다. 기본 시간표는 `studio/tools/multi-editor/src/default-schedules.json`에 있습니다. 날짜 변경은 적용 버튼을 눌러야 실행됩니다.

상단 `파일 선택` 또는 `저장한 영상 가져오기`로 고른 목록을 `편집으로 / 날짜 수정으로 / 시간표로 / 스크린샷으로` 전달할 수 있습니다. 탭을 바꿔도 각 화면을 유지합니다. 연결에 실패한 탭은 다시 누르면 재시도하며 다른 프로그램이 포트를 사용하면 빈 포트로 실행합니다.

## 작업 데이터

작업 결과·초안·대기열·등록 인물은 `studio/data/`에 저장됩니다. 기존 단독 웹 Cutter 데이터는 루트 `data/`에 있습니다. 업데이트 시 두 폴더를 보존하세요. 원본 영상은 자동 선택하지 않으며 최근 작업에서 결과를 열어 이어갈 수 있습니다. 탐색·저장 중인 Cutter를 종료할 때는 중간 상태 보관을 기다립니다. 추출·날짜 변경 중에는 창 종료를 보류합니다.

영상, 인물의 얼굴·음성 등록 자료, 작업 기록, 설치된 모델과 런타임은 Git에 포함하지 않습니다. 모델은 설치 시 공개 배포처에서 다운로드합니다. 모델 출처와 라이선스는 `models/sources.json`, `studio/models/`를 확인하세요. 자동 인식·경계 결과는 저장 전 확인하세요.

기존 편집 영상 폴더 목록을 설정하려면 `archive_roots.example.json`을 `archive_roots.json`으로 복사하고 폴더 경로의 JSON 배열을 입력합니다. 이 PC 전용 설정 파일은 Git에서 제외합니다.

## 검증

- `npm test`: 빠른 탭 전환·실패 후 재시도, 시간표 기본값·디스크 저장·백업, 날짜 배정 규칙.
- `.venv\Scripts\python.exe -m unittest test_analysis_queue test_app`: Cutter 대기열과 앱 동작.
- `STUDIO_TEST_MODE=1`로 Electron을 실행하면 별도 데이터·포트에서 네 화면과 파일 전달, 임시 파일 날짜 변경, 합성 영상 스크린샷 추출을 검사합니다. 결과는 `studio/data/desktop-smoke.json`에 기록합니다.

자세한 편집 사용법은 [작업실 안내](studio/README.md)를 확인하세요. 광고 탐색 기능은 포함하지 않습니다.
