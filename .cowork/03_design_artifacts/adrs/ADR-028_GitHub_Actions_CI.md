# ADR-028 — 모든 push에 GitHub Actions CI (Windows 러너)

## ADR ID
`ADR-028`

## 제목
모든 push(브랜치 무관)와 수동 실행에서 GitHub Actions CI를 돌린다. 1단계 `check` 작업은 타입 검사 · eslint · unit · 배포 번들, 2단계 `integration` 작업은 실제 VS Code 통합 시험(단일 루트 · 멀티루트)이다. 러너는 둘 다 `windows-latest`.

## 상태
`Accepted`

## 날짜
2026-12-01

---

## Context (맥락)

- 지금까지 검증(tsc · eslint · unit · 통합)은 모두 개발 PC에서 손으로 돌렸다. 저장소의 워크플로는 외부 PR 자동 닫기(`close-pull-requests.yml`) 하나뿐이고, GitHub Actions 실행 기록은 0건이었다.
- TASK-079는 리뷰 순환이 길었고(R50~R62), 검증 결과는 세션 로그 · EV-030의 글로만 남았다. 커밋마다 같은 검사가 돌았다는 기록이 없다.
- Master(#052): 「오늘은 꼭 CI 초록색좀 보자」 → 선택지 중 「dot-tools에 CI 신설」로 결정(「1번으로 가자」).

## Decision (결정)

1. **트리거**: 모든 브랜치의 `push`, 그리고 `workflow_dispatch`. 같은 ref의 이전 실행은 취소(`concurrency`). 권한은 `contents: read`만.
2. **러너 = `windows-latest`**: 확장을 Windows에서 개발 · 배포하고, 통합 시험 상당수가 Windows 도구(MSBuild · vswhere · cppvsdbg)를 쓴다. Node는 개발 PC와 같은 24.
3. **1단계 `check`**: `npm ci` → `check-types` → `lint` → `test:unit` → `package`(배포 번들).
4. **2단계 `integration`**: `npm ci` → `test:integration`(VS Code를 내려받아 단일 루트 · 멀티루트 호스트). 도구가 없으면 건너뛰는 시험(`this.skip()`)은 러너에 깔린 도구만큼 돈다.
5. 게시(Marketplace · Release)는 CI가 하지 않는다 — 지금처럼 Human 확인 뒤 손으로(D-23 · 기존 릴리즈 절차).

## Alternatives (대안)

| 대안 | 기각 이유 |
|---|---|
| `ubuntu-latest`(빠르고 쌈) | Windows 전용 경로(MSBuild · cppvsdbg · 경로 구분자)가 시험의 큰 몫이다. 리눅스 확인은 필요해지면 matrix로 더한다 |
| main 푸시 · PR만 | 이 저장소는 PR을 받지 않고(자동 닫기), 작업은 기능 브랜치에서 리뷰 순환을 돈다. 브랜치 커밋마다 돌아야 리뷰 범위와 맞는다 |
| 통합 시험을 CI에서 빼기 | 이 확장의 결함 대부분(TASK-079 R40~R62)은 실제 VS Code 이벤트 순서에서만 드러났다. unit만으로는 초록이 의미가 적다 |

## Consequences (결과)

- 리뷰 요청서 · EV에 「CI 실행 #」을 근거로 적을 수 있다.
- 러너의 VS Code는 그때의 stable이다(개발 PC `.vscode-test`는 1.148.0). 버전 차이로 깨지면 그때 고정을 검토한다.
- 러너에 없는 도구(debugpy 등)에 기대는 확인은 여전히 리뷰 세션 · 개발 PC의 실측으로 남는다.
- **첫 실행에서 드러난 것**(EV-031): 개발 PC(한국어 Windows · MSBuild 18)가 가리던 두 가지.
  1. 러너 TEMP의 8.3 짧은 경로 — 시험이 긴 경로로 비교하도록 고침(시험만).
  2. **제품 결함**: VS 2022의 MSBuild 17은 `-getProperty` 답을 콘솔에 OEM 코드 페이지로 써서, 영어 Windows에서 한글 경로가 `??`로 깨졌다. TargetPath를 UTF-8 결과 파일(`-getResultOutputFile`)로 받도록 고침. 다른 로캘 · 다른 MSBuild에서만 드러나는 결함을 잡는 것이 CI의 실제 몫이다.

## 관련

- `.github/workflows/ci.yml`
- ADR-027(TASK-079 리뷰 순환), EV-030
