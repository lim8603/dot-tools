# Verification Evidence

> 검증 근거 인덱스 — 테스트, 리뷰, NFR, 릴리즈 readiness 근거를 한곳에서 요약하고 연결한다

---

## 목적

이 문서는 Verify 단계에서 생성되는 근거를 **게이트 판정용 canonical 인덱스**로 정리한다.

- 세션 로그나 개별 Task 문서에 흩어진 검증 근거를 빠르게 복원한다
- Gate 4, Gate 5 판정 시 "무엇이 검증되었고 어디에 근거가 있는가"를 한 번에 보여 준다
- 원본 로그, 스크린샷, 외부 리포트를 이 문서에 복제하지 않고 **요약 + 위치 링크**만 유지한다
- TDD처럼 테스트량이 누적되는 프로젝트에서도, 이 문서는 로그 저장소가 아니라 **신뢰 가능한 증거 인덱스**로 유지한다

---

## 문서 정보

| 항목 | 내용 |
|------|------|
| 관련 Intent | INT-001 |
| 관련 Milestone | MS-001~008 (구현·검증·배포) · MS-009~012 (INT-001 로드맵·C-7) · **MS-013 (Run Group·C-6)** |
| 관련 Test Strategy | `test_strategy.md` |
| 관련 Test Case | `test_case.md` |
| 마지막 갱신일 | 2026-08-17 (TASK-040, v0.4.0 준비) |

---

## 운영 원칙

- 이 문서는 Verify/Release 판정의 **증거 요약 인덱스**다.
- 상세 절차와 기대 결과는 `test_strategy.md`, `test_case.md`, `review_checklist.md`, 관련 `TASK-*` 문서에서 관리한다.
- 원본 실행 로그, 외부 리포트, 측정 결과 원문은 원래 위치에 두고, 이 문서에는 무엇을 입증하는지와 위치만 적는다.
- 가능하면 Gate 4, Gate 5 항목은 `EV-*` ID로 추적한다.
- 근거가 아직 부족하면 삭제하지 말고 `Open Evidence Gaps`에 남긴다.

---

## 근거 영역 요약

| 영역 | 최근 상태 | 주요 근거 문서 | 마지막 갱신일 | 비고 |
|------|----------|----------------|--------------|------|
| Review Evidence | In Progress | 세션 로그 #004·#005, 커밋 이력 | 2026-08-15 | 각 Task F5 통과 후 병합 |
| Test Execution Evidence | Pass | `test_case.md`(Auto 3 + Manual 24) | 2026-08-17 | Unit **268**·Integration 3 Pass, Manual **21 Pass**/2 Partial/1 Known Issue(TC-11 WSL, D-23). v1.0.0 최종 재검증(EV-019) |
| NFR Evidence | Partial | `test_strategy.md` §3 | 2026-08-15 | NFR-002/002a 설계 준수. 성능 NFR 별도 측정 없음 |
| Release Readiness Evidence | Pass | `quality_gate.md`, TASK-054·055, EV-019 | 2026-08-17 | **v1.0.0 릴리즈(MS-014)**: Gate 5 Pass — 최종 재검증(EV-019)·docs/ 공식 산출물 13종·README/CHANGELOG 1.0.0. TC-11=Known Issue(D-23). Marketplace 게시+repo public+GitHub Release는 TASK-055 |

---

## Evidence Index

| EV ID | 유형 | 검증 대상 / 범위 | 판정 | 관련 Gate | 원본 근거 위치 | 마지막 갱신일 | 비고 |
|-------|------|------------------|------|-----------|----------------|--------------|------|
| EV-001 | Unit | 순수 코어 **231 케이스**(파서·reconcile·오버레이·export·진단·argsLine·이름검증·템플릿·Run Group 계획/검증/스테이지·시퀀서·webview 스크립트 문법 가드·Go 브리지·**Node 브리지: parseScripts·nodeProjectName·packageManager·assembleNodeArgs·buildNodeDebugConfig·nodeProjectFiles**) | Pass | Gate 4 | `out/test/unit`, `npm run test:unit` | 2026-08-17 | CI 가능. 세션 #013 +Node(+12) |
| EV-002 | Integration | 확장 활성화·**16 커맨드**(+newProject·+rescan·+groups/runGroup/stopGroup·**+stop**)·설정 페이지 오픈. 퍼블리셔 `lim8603` | Pass | Gate 4 | `src/test/integration/extension.test.ts`, `npm run test:integration` (3 passing) | 2026-08-17 | VSCode 호스트 실행. 세션 #013 devSwitcher.stop 추가 |
| EV-003 | E2E(Manual) | TC-01·04·05·07·08·12·13 (칩·빌드·디버그·watcher·export/import·target add·Doctor) | Pass | Gate 4 | 세션 로그 #004·#005 F5 | 2026-08-15 | 7 케이스 |
| EV-004 | E2E(Manual) | TC-06(디버그×오버레이)·TC-10(E1 칩) | Partial | Gate 4 | 세션 #005 | 2026-08-15 | 코어 검증됨, 결합 재확인 권장 |
| EV-005 | E2E(Manual) | TC-09(재시작 복원)·TC-02(workspace 3멤버)·TC-03(멀티루트) | Pass | Gate 4/5 | 세션 #006 F5 (scratchpad/verify 픽스처) | 2026-08-16 | 검증 중 버그 2건 발견·수정(features e7b462b·untrusted eb8983a) |
| EV-008 | E2E(Manual) | TC-11(WSL/F18) | Known Issue | Gate 5 | — | 2026-08-17 | **v1.0.0 Known Issue 수용(Human D-23)** — 릴리즈 비차단, README·CHANGELOG 공지. WSL 검증 시 해소 |
| EV-006 | Packaging | `vsce package` → `devswitcher-tools-0.1.0.vsix`(9파일 34.68KB) + 격리 프로필 설치 스모크(`lim8603.devswitcher-tools@0.1.0` 인식) | Pass | Gate 5 | `npx @vscode/vsce package`, `code --install-extension`(격리 dir) | 2026-08-16 | TASK-021. README·LICENSE·CHANGELOG 포함 |
| EV-010 | Packaging/Release | **v0.4.0** `devswitcher-tools-0.4.0.vsix`(13파일 235.6KB) + 격리 프로필 설치 스모크(`lim8603.devswitcher-tools@0.4.0` 인식). main FF 병합·`v0.4.0` 태그·origin push | Pass | Gate 5 | `npx @vscode/vsce package`, `code --install-extension`(격리 dir), `git push origin main/v0.4.0` | 2026-08-17 | TASK-040. Run Group(C-6) 번들 |
| EV-007 | E2E(Manual) | F20 시작 마법사 — 4개 언어 생성(TC-14~17): Rust(`cargo new`+자동전환)·C#(`dotnet new`)·C++/Python(workspace.fs 템플릿, `<iostream>` 온전) | Pass | Gate 4 | 세션 #006 F5 (생성 파일 내용 검증) | 2026-08-16 | TASK-022·023. cmake/python은 scope A로 스위처 미등장(생성만) |
| EV-011 | E2E(Manual) | **Go 어댑터(MS-015, v0.5.0)** — TC-21: 감지(`go.mod`)·target 칩(main 패키지 자동선택)·`go build`/`go run`·delve 디버그(중단점)·Doctor 슬라이스(go 미설치 ❌+E1 → 설치 후 ✓) | Pass | Gate 4 | 세션 #012 F5 (`dlv.exe` 자동설치·중단점 정지) + 실 go1.26.6 스모크(go list/build/run) | 2026-08-17 | TASK-043·044·045 |
| EV-012 | Packaging/Release | **v0.5.0** `devswitcher-tools-0.5.0.vsix`(13파일 237.64KB, prod 107.3kb) + 격리 프로필 설치 스모크(`lim8603.devswitcher-tools@0.5.0` 인식) | Pass | Gate 5 | `npx @vscode/vsce package`, `code --install-extension`(격리 dir) | 2026-08-17 | TASK-045. Go(MS-015) 번들 |
| EV-009 | E2E(Manual) + Unit | **Run Group(C-6, MS-013)** — TC-18~20: 설정 Run Groups 탭 그룹 정의·멤버별 Stage(같은 Stage 병렬)·Stage 순서 계층 기동(프로세스 시작 시점 전진)·이미 실행 중 skip·상태바 통합 메뉴(Run/Stop/Stop all). 순수 계획/검증/스테이지/시퀀서 단위 커버 | Pass | Gate 4 | 세션 #011 F5 (6멤버·Stage 1~5, preset-demo→test-python 순차) + `runGroupPlan.test.ts`·`groupSequencer.test.ts` | 2026-08-17 | ADR-015·D-20. 준비 감지(포트/헬스체크)=후속 마이너(TASK-039) |
| EV-013 | E2E(Manual) + Unit | **Node/TS 어댑터(MS-016, v0.6.0)** — TC-22: 감지(`package.json`·`.vscode-test` 제외)·script 칩(npm scripts)·packageManager 칩(lockfile 자동감지)·`<pm> run <script>`/`build`(배열형 ShellExecution·`$tsc`)·js-debug 디버그(**중단점 정지**·확장 불요)·Doctor(node). 순수 파서/인자/디버그config 단위 커버 | Pass | Gate 4 | 세션 #013 F5(중단점 index.js:2 정지) + 실 node 24 셸 스모크(start·runArgs `--`·build·NODE_OPTIONS) + `nodeBridge.test.ts` | 2026-08-17 | TASK-046·047·048. ADR-016(ShellExecution 배열형)·NFR-002b |
| EV-014 | Packaging/Release | **v0.6.0** `devswitcher-tools-0.6.0.vsix`(13파일 239.61KB, prod 113.1kb) + 격리 프로필 설치 스모크(`lim8603.devswitcher-tools@0.6.0` 인식) + 통합 3 passing(활성화·15 커맨드). **main FF 병합(`55ea62a`)·`v0.6.0` 태그·origin push·브랜치 삭제 완료** | Pass | Gate 5 | `npx @vscode/vsce package`, `code --install-extension`(격리 dir), `npm run test:integration`, `git push origin main/v0.6.0` | 2026-08-17 | TASK-048. Node/TS(MS-016) 번들 |
| EV-015 | E2E(Manual) + Unit | **키보드 단축키(MS-017, v0.7.0)** — TC-23: 정적 `contributes.keybindings`(Build/Run/**Stop**/Debug/Switch/**Groups**/Settings = Ctrl+Alt+B/R/S/D/P/G/,·`when:hasProjects`)·orchestrator setContext·**`devSwitcher.stop`**(태스크+**디버그세션** 종료·user-stop 실패토스트 억제)·**상태바 Stop 버튼**(실행 중일 때만·세션 Map 추적)·General 탭 목록+딥링크(`openGlobalKeybindings` 확장 필터)+행별 Edit. `buildShortcutList` 순수 단위 커버 | Pass | Gate 4 | 세션 #013 F5 전부 통과(단축키·General 탭·딥링크·stop[run+디버그]·상태바 버튼 토글) + `shortcuts.test.ts`(4)·`settingsHtml.test.ts` + 통합 16커맨드 | 2026-08-17 | TASK-049·050. ADR-017 |
| EV-016 | Packaging/Release | **v0.7.0** `devswitcher-tools-0.7.0.vsix`(13파일 241.55KB, prod 116.56kb) + 격리 프로필 설치 스모크(`lim8603.devswitcher-tools@0.7.0` 인식) + 통합 3 passing(활성화·**16 커맨드**) | Pass | Gate 5 | `npx @vscode/vsce package`, `code --install-extension`(격리 dir), `npm run test:integration` | 2026-08-17 | TASK-050. 키보드 단축키(MS-017) 번들. main 병합·태그·push |
| EV-017 | E2E(Manual) + Unit | **Run Group 준비 감지(MS-018, v0.8.0)** — TC-24: 멤버별 **Ready when**(process/port/HTTP)·포트 게이트로 종속 대기·타임아웃 abort+teardown(실패 멤버명)·취소 버튼·기존 무변경. 순수 `pollUntilReady`/`readinessProblems`/`withMemberReadiness`·sequencer 취소·probe(net/http) 단위 커버. UI 재설계(멤버 카드·Add 드롭다운)·seedMemberDefaults | Pass | Gate 4 | 세션 #014 F5 — svc-a(부팅~4s→7801)→svc-b **4초 뒤 시작**(게이트 작동) + 픽스처 스모크(7801 ~4071ms 개방) + `readiness.test.ts`·`groupSequencer.test.ts`(취소)·`runGroupPlan.test.ts` | 2026-08-17 | TASK-051·052·053. **ADR-018** |
| EV-018 | Packaging/Release | **v0.8.0** `devswitcher-tools-0.8.0.vsix`(15파일 273.43KB, prod 130.0kb) + 격리 프로필 설치 스모크(`lim8603.devswitcher-tools@0.8.0` 인식) + **README 스크린샷 재생성**(6개 언어 히어로 "SIX toolchains"·Go/Node 개별 이미지 신규·Rust 트리플 `pc-windows-msvc`, codicon 폰트 Edge 헤드리스 2x) | Pass | Gate 5 | `npx @vscode/vsce package`, `code --install-extension`(격리 dir) | 2026-08-17 | TASK-053. Run Group 준비 감지(MS-018) 번들. **v1.0.0 로드맵 마지막 기능** |
| EV-019 | Unit + Integration + Build | **v1.0.0 최종 검증(TASK-054)** — main(v0.8.0 병합 후) 클린 트리에서 재실행: check-types·lint 클린 → unit **268 passing** → 통합 **3 passing**(16커맨드) → esbuild prod 클린 | Pass | Gate 5 | `npm run check-types`·`lint`·`test:unit`·`test:integration`·`package` (세션 #015) | 2026-08-17 | v1.0.0 릴리즈 베이스라인. TC-11(WSL)만 Known Issue(D-23) |
| EV-020 | Packaging/Release/Publish | **v1.0.0 완주(TASK-055)** — `devswitcher-tools-1.0.0.vsix`(15파일 275.03KB) 격리 설치 스모크(`@1.0.0` 인식) + 비밀정보 스캔(추적 파일+전체 이력 173커밋) 클린 + `v1.0.0` 태그 push + **repo public 전환**(설명·토픽 12·homepage) + **GitHub Release v1.0.0**(vsix 첨부) + **Marketplace `vsce publish` DONE**(`lim8603.devswitcher-tools`) | Pass | Gate 5 | `gh repo edit/view`·`gh release create`·`vsce publish` 출력 (세션 #015) | 2026-08-17 | 첫 Marketplace 게시. 기여 차단: PR 자동닫기+CONTRIBUTING(Issues 유지) |
| EV-022 | Packaging/Release/Publish | **v1.1.0 완주(MS-021)** — `devswitcher-tools-1.1.0.vsix`(15파일 257.54KB, README/CHANGELOG 확정 후 재패키징) 격리 설치 스모크(`@1.1.0` 인식) + main FF 병합(`67fe903`)·`v1.1.0` 태그 push·브랜치 삭제 + **Marketplace `vsce publish` DONE**(`Published lim8603.devswitcher-tools v1.1.0`) + **GitHub Release v1.1.0**(vsix 첨부) | Pass | Gate 5 | `vsce package/publish`·`gh release create` 출력 (세션 #016) | 2026-08-19 | 두 번째 Marketplace 게시(저장된 PAT 재사용, Human 재로그인 불필요) |
| EV-024 | Packaging/Release/Publish | **v1.2.0 완주(TASK-065)** — `devswitcher-tools-1.2.0.vsix`(15파일 247.06KB) 격리 설치 스모크(`@1.2.0` 인식) + main FF 병합(`330b2b0`)·`v1.2.0` 태그 push·브랜치 삭제 + **Marketplace `vsce publish` DONE**(`Published lim8603.devswitcher-tools v1.2.0`) + **GitHub Release v1.2.0**(vsix 첨부) | Pass | Gate 5 | `vsce package/publish`·`gh release create` 출력 (세션 #017) | 2026-08-19 | 세 번째 Marketplace 게시(저장된 PAT 재사용) |
| EV-023 | E2E(Manual) + Unit + 실 스모크 | **MS-022 v1.2.0** — TC-26: ① VS 어댑터(fixtures/vs/demo): 솔루션 루트+app+mathlib 계층·Configuration/Platform 칩·빌드·app 실행("vs-demo: 2 + 3 = 5")·cppvsdbg 디버그·mathlib run/debug 차단 토스트 ② CMake 픽스처 공존(생성물 미등장) ③ B-3 언어 체크박스 필터 ④ 새 아이콘 | Pass | Gate 4 | 세션 #017 F5(Human, "잘 나온다·나머지 다 확인") + unit **318**(+32) + 통합 3 + **실 MSBuild(VS18 v145) 스모크**(vswhere 발견·솔루션/멤버 빌드·TargetPath 평가=빌드 출력 일치·exe 실행/인자) | 2026-08-19 | TASK-063·064. ADR-021·D-25. F5 피드백 1건(토스트 문구 축약) 반영 |
| EV-021 | E2E(Manual) + Unit | **MS-021 v1.1.0 실사용 피드백 7건** — TC-25: ① 중첩 하위 프로젝트 계층 표시(nested 픽스처: 루트+하위 3 인덴트, 퀵픽·설정 카드·드롭다운) ② 하위 exe build/run/debug ③ lib 타겟(mathlib) 빌드 성공·Run/Debug 차단 토스트 ④ `projects.showLibraries` off 필터 ⑤ 타겟 미선택 설정창 정상(블랭크 해소·로딩 표시) ⑥ Ctrl+Alt+T 타겟 퀵픽 ⑦ 루트 "All targets" 전체 빌드+run/debug 안내 ⑧ **런그룹 멤버 Launch=Debug**(중단점 정지·디버그 종료 후 잔여 멤버 유지·그룹 Stop 시 세션 종료) | Pass | Gate 4 | 세션 #016 F5 2회(1차 4건·2차 3건, Human) + unit **286**(+18: classify·타겟타입·projectTree·withMemberLaunch·settingsHtml 가드) + 실 cmake 4.4.2 스모크(File API 3타겟 타입/스코프·`--target mathlib` .lib) | 2026-08-19 | TASK-056~062. ADR-019·ADR-020·D-24 |

---

## Gate 판정 메모

| Gate | 판정 상태 | 핵심 EV ID | 요약 | 비고 |
|------|-----------|------------|------|------|
| Gate 4 | Partial | EV-001·002·003 | Unit·Integration·핵심 Manual Pass. TC-06·10 Partial | MS-007 진행 중 |
| Gate 5 | Pass (조건부) | EV-006 | README·VSIX(TASK-021) 완료·설치 스모크 Pass → v0.1.0 확정. WSL(TC-11) 등 EV-005는 문서화된 잔여 리스크로 수용 | 릴리즈 게이트 |
| Gate 5 (v1.0.0) | Pass | EV-019·EV-008 | 통합 3 Pass·unit 268·NFR(설계 준수, GAP-004 정성 수용)·문서 최종화(README·CHANGELOG 1.0.0)·**공식 산출물 docs/ 13종 생성**(deliverable_plan 활성 전체). TC-11(WSL)은 **Known Issue 수용(Human D-23)** — 릴리즈 비차단 | **v1.0.0 릴리즈 게이트(세션 #015)** |
| Gate 5 (v1.2.0) | Pass | EV-023·EV-024 | F5(Human) Pass·unit 318·통합 3·check-types/lint/esbuild 클린·실 MSBuild 스모크·`devswitcher-tools-1.2.0.vsix`(15파일 247.06KB) 격리 설치 스모크·문서 최종화(CHANGELOG [1.2.0]·README·docs/11 §3·docs 주석 7툴체인 갱신·소스 release_note). TC-11 Known Issue 이월(변동 없음) | **v1.2.0 릴리즈 게이트(세션 #017)** |
| Gate 5 (v1.1.0) | Pass | EV-021 | F5 2회(Human) Pass·unit 286·통합 3·check-types/lint/esbuild 클린·`devswitcher-tools-1.1.0.vsix`(15파일 257.54KB) 격리 설치 스모크(`@1.1.0` 인식)·문서 최종화(CHANGELOG [1.1.0]·README·docs/11 릴리즈노트 §3). TC-11 Known Issue 이월(변동 없음) | **v1.1.0 릴리즈 게이트(세션 #016)** |

---

## Open Evidence Gaps

| ID | 항목 | 부족한 근거 | 다음 액션 | 상태 |
|----|------|------------|----------|------|
| GAP-001 | F18 원격(WSL) 동일 동작 | TC-11 미실행 | WSL 내부 재클론 후 시나리오 1~7 수동 스모크 | **Known Issue 수용(v1.0.0, Human D-23)** — 릴리즈 비차단·README/CHANGELOG 공지. 검증 시 해소 |
| ~~GAP-002~~ | **해소(2026-08-16, 세션 #006)** — TC-09 Pass(features-demo 재시작 복원). features 칩 버그 수정 e7b462b | (해소) | 재시작 복원 확인 |
| ~~GAP-003~~ | **해소(2026-08-16, 세션 #006)** — TC-02(cargo-workspace 3멤버)·TC-03(멀티루트) Pass. untrusted 무한스피너 수정 eb8983a | (해소) | verify 픽스처로 확인 |
| GAP-004 | 성능 NFR 측정 | 측정치 없음 | v0.1은 규모 작아 정성 판단, 필요 시 측정 | Deferred |

## v1.3.2 패치 검증 (EV-025, 2026-09-20)

- 대상: TASK-066, Cargo 프로젝트 중복 식별.
- 재현: 실 dot-probe metadata에서 D:/d: 혼재 확인. VS Code 1.138.0 통합 2건 수정 전 2 !== 1 실패→수정 후 통과.
- 검증: unit 384 Pass, 통합 9 Pass + POSIX 전용 1 skip(Windows), check-types·lint Pass. 기존 활성화·설정 페이지·실 glob 테스트 포함.
- 리뷰: URI 정규화는 비교 키에만 적용. 기존 ID·manifestPath·선택·Run Group 저장 계약 무변경. 전체 경로 소문자화 없음.
- 소비자: 어댑터 목록·계층 정렬·설정 페이지 활성화 통합 테스트 통과. 사용자 dot-probe 화면 자체의 수동 재검증은 미실행.
- VSIX 15 files, 255.59 KB 생성. 격리 user-data/extensions 경로 설치 성공, `lim8603.devswitcher-tools@1.3.2` 확인. Gate 5(v1.3.2) Pass: 패치 범위 검증·리뷰·릴리즈 문서·설치 스모크 완료. GitHub Release v1.3.2 게시·VSIX 첨부 완료. Marketplace 게시 완료(`vsce publish` DONE). 최초 PAT 인증 실패(TF400813)는 Human이 기존 저장소의 PAT를 새 저장소로 복사한 뒤 재시도하여 해소. TC-11(WSL) 기존 Known Issue 유지.

## v1.3.3 패치 검증 (EV-026, 2026-11-18)

- 대상: TASK-067(CMakePresets include·condition) + TASK-068(전체 코드리뷰 36건 중 18건 반영).
- 재현·실측: 사용자 레이아웃(`modules/lockfree` → `../tools/presets/*.json` include) 재현 트리에서 수정 전 프리셋 0개 → 수정 후 `["win-msvc"]`. 실제 cmake 4.4와 대조 — 목록·순서 일치(혼합 트리 5개 포함), `cmake --preset` 실행 시 CMakeCache.txt가 계산한 binaryDir(`${fileDir}` 포함)에 생성. Go `go list -e` 유무 실측(풀 수 없는 import 시 exit 1 → 0). 준비 감지 ::1·리스너 테스트는 수정 전 코드에서 실패·수정 후 통과 확인.
- 검증: tsc·eslint Pass, unit 404 Pass(384→404), 통합 11 Pass + POSIX 전용 1 pending(Windows, VS Code 1.147.0). 새 통합 2건은 워크스페이스 밖·다른 드라이브(C:) 임시 트리에서 Preset 칩 실측.
- 패키지: `npm run package:vsix`(@vscode/vsce) 15 files, 258.88 KB. 격리 user-data/extensions 설치 성공, `lim8603.devswitcher-tools@1.3.3` 확인, 설치 번들에 수정 문자열(`--example`·`CMakeUserPresets.json`·`hostSystemName`·`::1`·`-e`) 존재 확인.
- 배포: main FF(`ba50892`)·`v1.3.3` 태그 push, GitHub Release v1.3.3 게시·VSIX 첨부, Marketplace 게시(`vsce publish` DONE). Gate 5(v1.3.3) Pass.
- 미확인: 사용자 실제 레포에서의 F5 수동 확인(Preset 칩·빌드), Stop/디버그 흐름의 수동 확인. 이월 리뷰 항목은 project_state R-1~R-5. TC-11(WSL) Known Issue 유지.

## 리뷰 이월 R-1~R-5 처리 검증 (EV-027, 2026-11-18, 미배포)

- 대상: TASK-069~073(브랜치 `fix/review-backlog`, main 미병합). ADR-023 · 024 · 025.
- 실측: Node 인자 3셸(cmd · Windows PowerShell 5.1 · Git Bash)×13인자 — 기존 배열형 `a|b` 파이프·변수 확장 확인 → 수정 후 전부 통과. POSIX 이스케이프는 Git `sh`로 13개 확인. pnpm 9/10 · yarn 1/4 `--` 전달 정상. cargo 1.99.1 rustflags 출처 병합 규칙 · `target.'cfg(all())'.linker` 동작 · 실제 rustc 인자(링커 한 인자 · 프로젝트+오버레이 cfg 공존). cmake `-U` 캐시 제거 · `--preset -D` 적용.
- 검증: tsc · eslint Pass, unit 428 Pass(404→428), 통합 단일 루트 15 Pass + 1 pending(POSIX 전용), 멀티루트 호스트 3 Pass. R-2 B2 시나리오(x64 · Target 미설정 · 첫 Build) 통합 재현 통과.
- 미확인: 설정 패널 웹뷰 입력 보존(수동), 가져오기 확인 QuickPick(수동), Node 디버그 경로(js-debug) 인자, VS 솔루션 Clean MSB4126(MSBuild 미실행), R-2 수정 전 실패의 이번 세션 재측정, 패키지·설치 스모크(릴리즈 전).

## v1.4.0 릴리즈 검증 (EV-028, 2026-11-19)

- 대상: TASK-069~073(EV-027 범위) + 릴리즈 커밋 `92dac37`(버전 1.4.0 · CHANGELOG `[1.4.0]` · docs/11 §2.1 · release_note). Human 일괄 리뷰 후 결정 3건 승인(v1.4.0 · Node 셸 고정 · 빌드 이벤트 정책).
- 검증(릴리즈 커밋 직전 작업 트리): tsc · eslint Pass, unit 428 Pass, 통합 단일 루트 15 Pass + 1 pending(POSIX 전용), 멀티루트 3 Pass(Windows).
- 패키지: `npm run package:vsix`(@vscode/vsce) 15 files, 262.85 KB. 격리 user-data/extensions 설치 성공, `lim8603.devswitcher-tools@1.4.0` 확인. 설치 번들에 수정 코드 존재 확인 — `shellArgs:["/d","/s","/c"]`(R-1) · `migrateProjectIds`(R-3) · `structureGlobs`(R-5) · `-U`(R-2).
- 배포: main FF(`92dac37`) · `v1.4.0` 태그 push, GitHub Release v1.4.0 게시 · VSIX 첨부(269,156 bytes), Marketplace 게시(`vsce publish` DONE). Gate 5(v1.4.0) Pass.
- 미확인: EV-027 미확인 항목 중 수동 4건(설정 패널 입력 보존 · 가져오기 확인 QuickPick · Node 디버그 인자 · VS 솔루션 Clean Win32)과 실사용 2건(CMake `build/<platform>` 재구성 · 멀티루트 저장 상태 이전). TC-11(WSL) Known Issue 유지.
- 확인됨(Human, 2026-11-19): v1.3.3 프리셋 include 수정이 회사 실제 레포에서 동작.
- 배포 후 보강(같은 날): 미확인 3건을 통합 테스트로 닫음. 모두 결함을 넣었을 때 실패하는지 확인함(mutation).
  - VS 솔루션 Clean Win32(`vsSolutionClean.test.ts`): 실제 MSBuild(VS 18). 고치기 전 방식 `w32.sln /p:Platform=Win32` → MSB4126 exit 1 재현, 어댑터가 만든 인자(`/p:Platform=x86`) → exit 0 · 산출물 삭제.
  - 멀티루트 저장 상태 이전(`integration-multiroot/stateMigration.test.ts`): 실호스트 스캔 결과로 v1.3.x id `node:package.json` → `node:alpha/package.json`(선택값 · 오버레이 · 활성 · 그룹 멤버). 이전 호출을 빼면 실패.
  - 빌드 이벤트 정책(`buildEventsPolicy.test.ts`): 진짜 Orchestrator · GroupOrchestrator · TaskRunner + 내장 js-debug. Debug = pre → build → post → debug, 그룹 Run 멤버 = pre → run → post, 그룹 Debug 멤버 = pre → build → post → debug. pre-build 호출을 빼면 2건 실패.
  - 설정 패널 입력 보존(`settingsWebviewTyping.test.ts`): 실제 SettingsPanel이 만든 상태 + 실제 웹뷰 HTML을 헤드리스 Chrome에서 실행. 입력 중 배경 상태 → 칸 유지 · 글자 `--port 30` 유지 · 포커스 유지, 포커스가 빠지면 `setRunArgs --port 3001` 1회 + 미뤄 둔 상태 반영. 대조 실험(미루기 제거 = v1.3.3 동작)은 칸이 다시 그려져 글자를 잃음 — 테스트에 포함. (msedge.exe `--dump-dom`은 Windows에서 출력이 없어 Chrome 사용.)
  - 가져오기 확인 QuickPick(`importConfirm.test.ts`): 테스트 호스트에서 실제 QuickPick을 VS Code 명령으로 응답. 포함 → pre/post · env 반영, 명령 빼고 → env만, Escape · 명령 항목 선택 → 아무것도 안 가져옴. 화면은 PrintWindow 캡처(DS_SHOT_DIR, 포커스 무관)로 확인 — 제목 · 선택지 2 · "Commands in this profile" 아래 명령 2개(프로젝트 · 프로필 · 단계).
  - 검증: tsc · eslint, unit 428, 통합 단일 24 + 1 pending, 멀티루트 4.
- 처음 GUI 확인은 SendKeys가 사용자의 다른 VS Code 창으로 들어가 중단(세션 #024 로그). 이후 위 방법(포커스 무관)으로 대체. **EV-027 · EV-028의 미확인 항목 모두 해소**(Node 디버그 인자는 이번 수정 범위 밖).

## v1.5.0 검증 (EV-029, 2026-11-27) — MS-024 / ADR-026

- 대상: TASK-074~078. 커밋 `6a2b00c`(솔루션 문맥 빌드 · 칩 별칭 · MSBuild 속성 입력) + 릴리즈 문서 · 버전 1.5.0.
- 실측(TASK-074, MSBuild 18): 솔루션 metaproj(`MSBuildEmitSolution=1`)로 타깃 이름 치환 규칙 · 폴더 중첩 · `.slnx` 기본 대응 · 규칙 우선순위 · 빌드 제외 멤버의 MSB4057 · `<타깃>:Clean`이 의존 프로젝트까지 정리함을 확인. 단위 테스트 `vsSolution.test.ts` 기댓값 = 실측값. 상세 ADR-026 「실측 결과」.
- 제보 재현(`vsSolutionContext.test.ts`, 실제 MSBuild · 공백 든 경로 · VS Code 태스크 실행):
  - 대조: 고치기 전 방식(멤버 단독 빌드)을 실제 MSBuild로 돌리면 `$(SolutionName)` 속성 시트가 빠져 static_assert 실패 — 제보의 C4003/C2059와 같은 실패를 재현.
  - 수정 후: 멤버 빌드 = `acme.sln /t:app` exit 0, OutDir=`$(SolutionDir)bin\…`, 솔루션 의존 lib가 먼저 빌드됨. 실행 경로 평가 = 실제로 쓰인 파일(x64 · Win32 · `.slnx` Win32). 폴더 중첩 멤버 `/t:Libs\My_Lib` 성공. 빌드 제외 구성 → 이유 안내. 「이 프로젝트만」 Clean → 앱 출력만 삭제, 의존 lib 유지.
- 저장 선택 이전(`vsChipAliases.test.ts`): 1.4.0이 저장한 `Debug`/`Win32` → 솔루션 이름 `Dev`/`x86`, Debug 오버레이 → Dev, 초기화 0건. 별칭 수집은 Orchestrator.gatherValidItems와 같은 방식으로 테스트에서 재현(오케스트레이터 경로 자체는 단위 테스트 없음 — 코드 4줄).
- 설정 페이지(`vsSettingsOption.test.ts`): 실제 패널 상태 + VS 카탈로그를 헤드리스 Chrome에서 실행 — compiler 칸에 `MSBuild properties` textarea, 입력 두 줄이 `setOption msbuildProperties [..]`로 전달.
- 검증: tsc · eslint Pass, unit 446, 통합 단일 35 + 1 pending(POSIX 전용), 멀티루트 4.
- 패키지: `release/devswitcher-tools-1.5.0.vsix` 15 files, 266.13 KB. 격리 extensions 폴더 설치 → `lim8603.devswitcher-tools@1.5.0`. 번들에 `VS_NOT_IN_CONFIGURATION` · `msbuildProperties` · `SolutionName=` · `aliases` 존재.
- 미확인: 제보한 회사 실제 프로젝트에서의 빌드(Human 몫 — 업무 레포). 게시(push · 태그 · GitHub Release · Marketplace)는 Human 확인 대기.

### EV-029 갱신 — 세션 #026 리뷰 지적 R26-01~10 처리 (세션 #028, 2026-11-28)

- 실측(MSBuild 18.12, `MSBuildEmitSolution=1`): 예약 이름 → `Solution:<이름>`(대소문자 무관, `.sln`·`.slnx` 같음) · metaproj 자체 타깃과 겹치는 이름 · `.slnx` 생성 GUID · `GetSolutionConfigurationContents` 출력 · `%XX` 이스케이프 왕복. 상세 ADR-026 「리뷰 후속 실측과 보완」.
- 회귀 통합 테스트 `vsReviewRegressions.test.ts`(실제 MSBuild · 공백 든 경로 · VS Code 태스크 실행) 7건: R26-01 · 02 · 03/07/08 · 04 · 05 · 09 · 10. **수정 전 코드로 7건 모두 실패 → 수정 후 7건 통과**를 같은 세션에서 확인.
- 단위: `vsSolution.test.ts` 리뷰 회귀 6건(구성 XML 기댓값 = `.sln` 실측 출력) · `vsBridge.test.ts` 3건 · `stateStoreAliases.test.ts` 3건(R26-06, 수정 전 1건 실패 확인).
- 리뷰 밖 발견: 「이 프로젝트만」 Clean이 `<ProjectReference>` 프로젝트까지 정리(v1.3.0부터). `BuildProjectReferences=false`로 수정. 빼고 돌리면 R26-02 테스트의 「참조 lib 유지」가 실패하는 것을 확인.
- 검증: tsc · eslint · `git diff --check` Pass, unit 459, 통합 단일 42 + 1 pending(POSIX 전용), 멀티루트 4.
- 패키지: `release/devswitcher-tools-1.5.0.vsix` 재생성 15 files, 268.63 KB. 격리 extensions 폴더 설치 → `lim8603.devswitcher-tools@1.5.0`. 번들에 `BuildingSolutionFile=true` · `CurrentSolutionConfigurationContents=` · `BuildProjectReferences=false` · `Solution:` 존재.
- 미확인: 회사 실제 솔루션 실사용(Human 몫), 실제 Debug 세션 시작(cppvsdbg — 경로 계산은 Run과 같은 `resolveExecutable`로 확인), R26-07 대체 경로 경고 토스트의 화면 표시.

### EV-029 보완 리뷰 (세션 #029, 2026-11-28)

- 검토 대상은 `802763a..a57af40`이다. 타입 검사 · 린트 · diff 공백 검사 통과. 단위 459건, VS Code 통합 단일 루트 42건과 멀티루트 4건 통과. Windows에서 POSIX 전용 1건을 건너뛰었다.
- MSBuild 18.12.3.55912 추가 실측에서 200개 프로젝트 솔루션은 멤버 Build가 성공했으나 직접 `TargetPath` 조회와 프로젝트 Clean은 `ENAMETOOLONG`이었다. 쉼표로 구분한 `/p:`에서는 솔루션 Build가 `Retail`을, Run 경로 조회가 `Release`를 사용했다.
- 세부 결과와 재현은 `members/Seunghyun/workspace/session_logs/session_2026-11-28_029.md`에 기록했다. R28-01~08 후속 조치와 회귀 검증이 남았다. 이번 리뷰에서는 회사 솔루션, 실제 cppvsdbg 시작, VSIX 재설치를 실행하지 않았다.

### EV-029 갱신 — 보완 리뷰 지적 R28-01~08 처리 (세션 #030, 2026-11-28)

- 실측(MSBuild 18.12, node execFile): 응답 파일의 60,000자 `%XX` 값이 그대로 도착, 응답 파일은 놓인 자리에서 처리. `/p:`는 `;` · `,`로 나누고 `%XX`를 풀며, 값에 `"`가 있으면 실행기 인용에 따라 분리가 달라진다. 상세 ADR-026 「보완 리뷰 후속」.
- 회귀 통합 `vsReviewRegressions.test.ts` 보완 4건 + R26-05 케이스 보강(공백 · 한글이 든 폴더): R28-01 200개 프로젝트 솔루션의 경로 조회 · 프로젝트 Clean(응답 파일 40,000바이트 초과, 명령줄 8,000자 미만) · R28-02 · R28-03 · R28-07 · R28-08. **수정 전 코드(`a57af40`)로 5건 실패 → 수정 후 통과.**
- 단위: R28-02 · 03 · 04 · 05 · 06 · 08 및 응답 파일 형식. **수정 전 코드로 7건 실패 → 수정 후 통과.**
- 검증: tsc · eslint · `git diff --check` Pass, unit 464, 통합 단일 46 + 1 pending(POSIX 전용), 멀티루트 4.
- 패키지: `release/devswitcher-tools-1.5.0.vsix` 재생성 15 files, 269.44 KB. 격리 extensions 폴더 설치 → `lim8603.devswitcher-tools@1.5.0`. 번들에 `devswitcher-vs` · `ctx-` · `_LoadRestoreGraphEntryPoints` 존재.
- 미확인: 회사 솔루션 실사용(Human 몫), 실제 cppvsdbg Debug 세션 시작, 대체 경로 경고 토스트의 화면 표시.

### EV-029 재리뷰 (세션 #031, 2026-11-28)

- `a57af40..72ec5f2`의 R28-01~08과 R26 회귀를 확인했다. 타입 검사 · 린트 · diff 공백 검사 통과. 단위 464건, VS Code 통합 단일 루트 46건과 멀티루트 4건 통과. Windows에서 POSIX 전용 1건을 건너뛰었다.
- 200개 프로젝트 솔루션의 Run 경로 조회와 프로젝트 Clean이 통과했다. 별도 MSBuild 18.12.3.55912 실측에서 가져온 속성의 응답 파일이 경로 평가 중 타깃을 실행했고, BOM 없는 응답 파일이 한글 절대 경로를 손상시켜 Run·Clean 경로가 Build와 달라졌다.
- 세부 결과와 재현은 `members/Seunghyun/workspace/session_logs/session_2026-11-28_031.md`에 기록했다. R30-01~09 후속 조치와 회귀 검증이 남았다. 회사 실사용, 실제 cppvsdbg 시작, 원격 호스트, VSIX 재설치는 이번 리뷰에서 실행하지 않았다.

### EV-029 갱신 — 재리뷰 지적 R30-01~09 처리 (세션 #032, 2026-11-28)

- 실측(MSBuild 18.12): BOM 없는 `.sln`은 MSBuild 자신이 ANSI로 읽어 한글 폴더 멤버를 찾지 못한다(MSB3202) — Visual Studio는 BOM을 붙여 저장하므로 픽스처도 그렇게 쓴다. 응답 파일도 같은 이유로 BOM.
- 회귀 통합 `vsReviewRegressions.test.ts` 재리뷰 5건(한글 폴더): R30-01 `@file` 줄 → prepare · 프로젝트/전체 Clean이 같은 오류, 빌드 인자에 `@` 없음 · R30-02 한글 경로 XML로 Build · Run · Clean 일치 · R30-03 pre-build가 대응을 바꾼 뒤 Run 경로가 빌드 출력 · R30-05 임시 폴더가 막혀도 솔루션 경유 빌드 성공 · R30-06 같은 크기 저장 + mtime 되돌림(정수 초로 정확히 고정). **수정 전 코드(`72ec5f2`)로 5건 실패 → 수정 후 통과.** (R30-06은 처음 Date로 시각을 되돌렸을 때 100 ns 반올림 차이로 옛 코드도 통과해, 정수 초 고정으로 고친 뒤 대조했다.)
- 단위: R30-01/09 줄 검증 · 응답 파일 별도 인자 · R30-02 BOM · R30-04 빈 잔여 파일 재작성 · 임시 파일 정리 · R30-07 엔티티 · R30-08 대소문자 구분 두 파일. **수정 전 코드로 5건 실패 → 수정 후 통과.**
- 검증: tsc · eslint · `git diff --check` Pass, unit 468, 통합 단일 51 + 1 pending(POSIX 전용), 멀티루트 4.
- 패키지: `release/devswitcher-tools-1.5.0.vsix` 재생성 15 files, 270.1 KB. 격리 extensions 폴더 설치 → `lim8603.devswitcher-tools@1.5.0`. 번들에 `VS_INVALID_PROPERTY` · BOM · `renameSync` · `spawnSync` 존재.
- 미확인: 회사 솔루션 실사용(Human 몫), 실제 cppvsdbg Debug 세션 시작, 원격 확장 호스트, 경고 토스트 화면, R30-04의 두 프로세스 동시 쓰기(단일 프로세스 단위 테스트와 rename 설계로만 확인).

### EV-029 R30 처리분 재리뷰 (세션 #033, 2026-11-28)

- `72ec5f2..1ee282c`의 R30-01~09와 R26·R28 회귀를 확인했다. 타입 검사 · 린트 · diff 공백 검사 통과. 단위 468건, VS Code 통합 단일 루트 51건과 멀티루트 4건 통과. Windows에서 POSIX 전용 1건을 건너뛰었다.
- MSBuild 18.12.3.55912 추가 실측에서 `@` 단독 줄 차단, BOM 응답 파일의 비BMP 값 보존, 8개 프로세스 동시 생성 성공을 확인했다. 가져온 속성 값의 줄바꿈이 MSBuild 인자 경계를 깨뜨려 경로 평가 중 테스트 타깃을 실행했고, 설정 미리보기에서는 캐시 미스가 동기 평가를 시작했다.
- 세부 판정과 두 설계 검토는 `members/Seunghyun/workspace/session_logs/session_2026-11-28_033.md`에 기록했다. R32-01~07 처리와 회귀 검증이 남았다. 회사 솔루션, 실제 cppvsdbg, 원격·네트워크 드라이브, VSIX 재설치는 이번 리뷰의 실측 범위에 포함하지 않았다.

### EV-029 갱신 — 세 번째 재리뷰 지적 R32-01~07 처리 (세션 #034, 2026-11-29)

- 처리: 속성 줄의 제어 문자 · `.` 이름 거부(R32-01 · 06), Run 경로를 새 훅 `prepareRun`에서 비동기 평가 · `createRunTask`는 캐시 전용 · 동기 MSBuild 제거(R32-02), 캐시 무효화 뒤 MSBuild 재탐지 · 마지막 MSBuild 경로 기억(R32-03), XML 문자가 아닌 참조 보존 · `parseSolution` 예외 격리(R32-04), 응답 파일 쓰기 실패 · 방치 임시 파일 정리(R32-05), 응답 파일 수명 명시(R32-07). ADR-026 「세 번째 재리뷰 후속」.
- 회귀 통합 `vsReviewRegressions.test.ts` 3건(실제 MSBuild): R32-01 줄바꿈 값 → prepare · prepareRun · resolveExecutable · 프로젝트/전체 Clean이 같은 오류, 미리보기 빌드 인자에 없음 · R32-02 새 오버레이에서 `createRunTask`는 평가하지 않고 `prepareRun` 뒤 경로가 빌드 출력 · R32-03 빌드 전후 캐시 무효화에도 Build는 `MSBuild.exe` 절대 경로, Run은 재탐지 후 빌드 출력. R30-03은 `prepareRun`을 거치도록 갱신. **수정 전 코드(`1ee282c` 소스)로 새 3건 실패 → 수정 후 통과**(R30-03은 새 훅이 없어 실패).
- 단위 5건: R32-01 제어 문자 7종 · R32-06 `.` · 한글 · 악센트 · R32-05 쓰기 실패(ENOSPC 주입) · 방치 임시 파일 정리 · R32-03 마지막 MSBuild · R32-04 범위 밖 참조 6종과 경계값. **수정 전 코드로 5건 실패 → 수정 후 통과.**
- 검증: tsc · eslint · `git diff --check` Pass, unit 473, 통합 단일 54 + 1 pending(POSIX 전용), 멀티루트 4.
- 패키지: `release/devswitcher-tools-1.5.0.vsix` 재생성 15 files, 270.38 KB. 격리 extensions 폴더 설치 → `lim8603.devswitcher-tools@1.5.0`. 번들에 `prepareRun` · 제어 문자 메시지 존재, `spawnSync` 없음.
- 미확인: 회사 솔루션 실사용(Human 몫), 실제 cppvsdbg Debug 세션 시작, 원격 확장 호스트, 오류 토스트 화면, 실제 설정 페이지 클릭으로 본 미리보기(어댑터 호출로만 확인).

### EV-029 R32 처리분 재리뷰 (세션 #035, 2026-11-29)

- `1ee282c..8f70698` 소스와 후속 문서 `a0a6bbc`를 검토했다. 타입 검사 · 린트 · diff 공백 검사 통과. 단위 473건, 실제 VS Code 통합 단일 루트 54건과 멀티루트 4건 통과. Windows에서 POSIX 전용 1건 건너뜀.
- Windows MSBuild 18.12.3.55912에서 유니코드 공백의 사용자 속성·응답 파일 구분자 처리와, 속성 시트만 바뀌고 캐시 키가 같을 때 Run이 이전 TargetPath를 사용하는 것을 확인했다. 코어 호출 대조에서 `prepareRun` 대기 중 Stop·그룹 시작 취소 뒤에도 Run이 시작됐다.
- R32 항목별 판정, R26·R28·R30 회귀와 네 가지 설계 판단은 `members/Seunghyun/workspace/session_logs/session_2026-11-29_035.md`에 기록했다. R34-01~06 처리와 회귀 검증이 남았다. 회사 솔루션, 실제 cppvsdbg, 원격 호스트, 실제 설정 UI 클릭·토스트 화면과 VSIX 재설치는 이번 검증에서 실행하지 않았다.

### EV-029 갱신 — 재리뷰 지적 R34-01~06 처리 (세션 #034 후반, 2026-11-29)

- 실측(MSBuild 18.12.3.55912, execFile): U+0020 이상 유니코드 White_Space 20종 전부가 따옴표 밖 인자를 나눈다(명령줄 · 응답 파일 모두; 명령줄의 U+0020은 실행기가 따옴표를 붙여 통과). U+200B · U+FEFF는 나누지 않는다. 응답 파일 안의 따옴표 값은 20종 모두 그대로 · `%XX`와 공백 · 탭 조합도 그대로 · 따옴표로 감싼 프로젝트 경로도 통과 · 끝 `\`는 닫는 따옴표를 삼킴(`%5C`로 해결). 명령줄 따옴표는 값에 남음.
- 처리: 인자 전달 규칙 `msbuildArgv`(R34-01 · 05) · 경로 평가는 항상 새로(R34-02) · Stop은 다음 단계에서 호출 취소, 그룹은 시작 직전과 마지막 단계 뒤 신호 확인(R34-03) · 응답 파일은 실행 직전에만, `createRunTask`는 메모리만(R34-04) · 탐지 실패 확정 시 기억한 MSBuild 폐기(R34-06). ADR-026 「네 번째 재리뷰 후속」.
- 회귀 통합: `vsReviewRegressions.test.ts` 3건(실제 MSBuild) — R34-05 NBSP · 전각 공백 폴더 멤버의 Build · Run 경로 · 프로젝트 Clean 일치 · R34-02 pre-build가 속성 시트만 바꾼 뒤 Run 경로가 새 출력 · R34-01 `x<NBSP>-t:Evil<U+2028>/t:Evil` 값으로 Build · Run 경로 · 프로젝트/전체 Clean 성공(Evil 타깃이 실행됐다면 MSB4057). 새 `stopDuringPrepare.test.ts` 3건 — prepareRun · prepareInvocation 대기 중 Stop이면 run 태스크 없음, Stop 없으면 정상(대조군). **수정 전 코드(`8f70698` 소스)로 새 5건 실패 → 수정 후 통과(대조군은 양쪽 통과).**
- 단위: R34-01/05 전달 규칙(10종 문자 · 경로 · 사용자 값 · 끝 `\`) · R34-02 같은 키 재평가 · R34-06 탐지 실패 뒤 망각 · R34-03 마지막 단계 취소(시퀀서). **수정 전 코드로 4건 실패 → 수정 후 통과.** 응답 파일 형식이 바뀐 R26-02 · R30-04 기대값을 갱신했다.
- 검증: tsc · eslint · `git diff --check` Pass, unit 477, 통합 단일 60 + 1 pending(POSIX 전용), 멀티루트 4. 코드 커밋 `4487c58`.
- 패키지: `release/devswitcher-tools-1.5.0.vsix` 재생성 15 files, 270.75 KB. 격리 extensions 폴더 설치 → `lim8603.devswitcher-tools@1.5.0`.
- 미확인: 회사 솔루션 실사용(Human 몫), 실제 cppvsdbg Debug 세션 시작, 원격 확장 호스트, 토스트 화면, 실제 Stop 버튼 · 그룹 취소 버튼 클릭(코어 메서드 호출로만 확인), 응답 파일 경로 자체에 유니코드 공백이 있는 임시 폴더(ADR-026 남는 경계).

### EV-029 R34 처리분 재리뷰 (세션 #036, 2026-11-29)

- `8f70698..4487c58` 소스와 후속 문서 `4a81357` 검토. 타입 검사 · 린트 · diff 공백 검사 통과. 단위 477건, 실제 VS Code 통합 단일 루트 60건과 멀티루트 4건 통과. Windows에서 POSIX 전용 1건 건너뜀.
- Windows MSBuild 18.12.3.55912에서 유니코드 타깃과 일반 속성값 전달을 확인했다. 같은 응답 파일 경로를 두 번 넣으면 MSB1013, NBSP가 든 응답 파일 경로는 MSB1022를 재현했다. 평가 중 무효화 뒤 Run과 코어 Stop·취소 경계도 추가 확인했다.
- R34 항목별 판정, R26·R28·R30·R32 회귀와 네 가지 설계 판단은 `members/Seunghyun/workspace/session_logs/session_2026-11-29_036.md`에 기록했다. R36-01~06 처리와 회귀 검증이 남았다. 회사 솔루션, 실제 cppvsdbg, 원격 호스트, GUI 클릭·토스트 화면과 VSIX 재설치는 이번 검증에서 실행하지 않았다.

### EV-029 갱신 — 재리뷰 지적 R36-01~06 처리 (세션 #034 끝, 2026-11-29)

- 실측(MSBuild 18.12, execFile): 응답 파일 하나에 인자 전체(따옴표 경로 · `-getProperty` · 중첩 `@` · 같은 속성 3회 · `"/t:Build"` · `/m`)를 담으면 모두 명령줄과 같다. 같은 `@` 파일을 두 번 부르면 `MSB1013`.
- 처리: 호출당 응답 파일 하나(R36-01) · 넘길 수 없는 임시 폴더는 MSBuild 전에 원인과 함께 정지(R36-02) · `prepareRun` 결과를 요청과 함께 전달(R36-03) · 시작하는 동작 앞마다 취소 확인, 단독과 그룹 공통(R36-04) · 프로젝트당 호출 하나(R36-05) · `TaskOptions.preview`로 미리보기는 아무것도 쓰지 않음(R36-06). ADR-026 「다섯 번째 재리뷰 후속」.
- 회귀 통합: `vsReviewRegressions.test.ts` 4건(실제 MSBuild) — R36-01 NBSP 속성 반복 · R36-02 NBSP 임시 폴더(응답 파일이 필요하면 원인과 함께 정지 · 솔루션 경유 빌드는 성공) · R36-03 `prepareRun` 평가 중 무효화 · R36-06 미리보기 두 번 뒤 임시 폴더 비어 있음(같은 태스크를 실행용으로 만들면 파일 생성). `stopDuringPrepare.test.ts` 확장 12건 — 단독 Run: prepareInvocation · validateAction · prepareRun 대기 중 Stop, Stop 없는 대조 · Debug: 대조(js-debug 실제 시작을 표식 파일로 확인)와 디버그 설정 해석 중 Stop · R36-05 겹친 Run · R36-04 그룹 Run 멤버 2건 · 그룹 Debug 멤버 2건. **수정 전 코드(`4487c58` 소스)로 새 8건 실패 → 수정 후 통과**(그룹 prepareRun 취소와 단독 Stop 경우는 R34에서 이미 해소돼 양쪽 통과).
- 단위: R36-01 인자 전체 한 파일(10종 문자 · 중첩 `@` · `/t:` · 반복) · R36-02 임시 폴더 검사. **수정 전 코드로 2건 실패 → 수정 후 통과.**
- 검증: tsc · eslint · `git diff --check` Pass, unit 478, 통합 단일 72 + 1 pending(POSIX 전용), 멀티루트 4. 코드 커밋 `f2f4950`.
- 패키지: `release/devswitcher-tools-1.5.0.vsix` 재생성 15 files, 271.18 KB. 격리 extensions 폴더 설치 → `lim8603.devswitcher-tools@1.5.0`.
- 미확인: 회사 솔루션 실사용(Human 몫), 실제 cppvsdbg, 원격 확장 호스트, 토스트 화면, 실제 Stop · 그룹 취소 버튼 클릭(코어 메서드 호출), pre-build 마지막 명령이 성공하는 순간의 Stop(코드 경로만 — 시점을 맞추는 시험은 만들지 않음).

### EV-029 R36 처리분 재리뷰 (세션 #037, 2026-11-29)

- `4487c58..f2f4950` 소스와 후속 문서 `4d16237` 검토. 타입 검사 · 린트 · diff 공백 검사 통과. 단위 478건, 실제 VS Code 통합 단일 루트 72건과 멀티루트 4건 통과. Windows에서 POSIX 전용 1건 건너뜀.
- Windows MSBuild 18.12.3.55912에서 같은 속성의 반복 순서와 NBSP만 들어간 TEMP의 사전 차단을 확인했다. 일반 공백 TEMP에 중첩한 응답 파일의 경로는 MSB1022였고 인용한 대조는 성공했다. 코어 프로브에서 마지막 pre-build 성공과 Stop을 겹치면 Build가 막히는 것을 확인했다. 여러 명령의 중간과 다른 명령의 프로젝트 잠금 경계는 R38-02·03에 기록했다.
- R36 항목별 판정, R26·R28·R30·R32·R34 회귀 및 설계 판단은 `members/Seunghyun/workspace/session_logs/session_2026-11-29_037.md`에 기록했다. R38-01~05 처리와 회귀 검증이 남았다. 회사 솔루션, 실제 cppvsdbg, 원격 호스트, GUI 버튼·토스트와 VSIX 재설치는 이번에 실행하지 않았다.

### EV-029 갱신 — 재리뷰 지적 R38-01~05 처리 (세션 #034 마지막, 2026-11-29)

- 처리: 묶은 응답 파일 안의 중첩 `@` 경로 따옴표(R38-01) · 임시 폴더 정지는 일반 공백 · 탭 없는 경로만(R38-05) · `prepareRun` 결과는 실행할 Run이 한 번만, 미리보기는 최신 평가(R38-04) · 프로젝트당 동작 하나와 동작별 Stop을 모든 진입점에(Build · Run · Debug · Clean · 빌드 트리 삭제 · 그룹 멤버, R38-03) · 빌드 이벤트 명령마다와 그룹 경로 조회 앞 취소 확인(R38-02). ADR-026 「여섯 번째 재리뷰 후속」 · **ADR-027 신설**.
- 회귀 통합(실제 VS Code 태스크 실행기 · MSBuild 18.12): R38-01/05 일반 공백 임시 폴더 · 일반 공백 + NBSP 임시 폴더에서 NBSP 속성으로 Build · Run 경로 · 프로젝트 Clean 성공(인자 전체 한 파일) · R38-04 Run이 준비한 뒤 속성 시트 변경 · Rescan · Debug 조회 → 미리보기가 새 경로 · R38-02 그룹 멤버 pre-build 두 명령 중 첫 명령 중 취소 → 둘째 명령 · 빌드 · 경로 조회 없음 · R38-03 단독 Run 준비 중 그룹 멤버 거절 + Stop 유효, 그룹 멤버 준비 중 단독 Run 거절 + Stop이 멤버에 도달. **수정 전 코드(`f2f4950` 소스)로 새 6건 실패 → 수정 후 통과.** R36-02 시험은 공백 없는 임시 폴더로 옮김(픽스처 폴더 이름의 공백 때문에 R38-05 규칙상 통과 경로가 됨).
- 단위: `InvocationGate` 3건(프로젝트당 하나 · Stop은 그 동작의 것 · 늦은 release) · R38-01 중첩 경로 따옴표 · R38-05 판정 범위. **수정 전 코드로 R38 2건 실패 → 수정 후 통과**(Gate는 새 모듈).
- 검증: tsc · eslint · `git diff --check` Pass, unit 483, 통합 단일 78 + 1 pending(POSIX 전용), 멀티루트 4. 코드 커밋 `3ad9a97`.
- 패키지: `release/devswitcher-tools-1.5.0.vsix` 재생성 15 files, 271.55 KB. 격리 extensions 폴더 설치 → `lim8603.devswitcher-tools@1.5.0`.
- 미확인: 회사 솔루션 실사용(Human 몫), 실제 cppvsdbg, 원격 확장 호스트, 토스트 화면, 실제 버튼 클릭, Clean과 Run이 겹치는 경우의 통합 시험(Clean은 선택 창이 있어 코어 단위 · 코드로만 확인), pre-build 마지막 명령 성공 순간의 Stop(코드 경로만).

### EV-029 R38 처리분과 ADR-027 재리뷰 (세션 #038, 2026-11-29)

- `f2f4950..3ad9a97` 소스와 문서 `9da5138` 검토. 타입 검사 · 린트 · diff 공백 검사 통과. 단위 483건, 실제 VS Code 통합 단일 루트 78건과 멀티루트 4건 통과. Windows에서 POSIX 전용 1건 건너뜀.
- 실제 MSBuild 통합에서 일반 공백 및 혼합 NBSP TMP의 Build·Run 경로·Clean 통과. 코어 프로브에서 마지막 pre-build 성공과 Stop이 겹쳐 Build가 차단되고, 이미 프로젝트를 잡은 Run 때문에 Clean 태스크가 시작되지 않는 것을 확인했다.
- A R40-01~03은 새 취소 계약의 잔여 경계다. B R40-04~06은 `v1.4.0`의 동일 경로를 확인한 이월 후보다. 상세 `members/Seunghyun/workspace/session_logs/session_2026-11-29_038.md`. 회사 솔루션 · 실제 cppvsdbg · 원격 호스트 · GUI 버튼과 토스트 화면 · VSIX 재설치는 이번에 실행하지 않았다.

### EV-029 갱신 — 재리뷰 A 지적 R40-01~03 처리 (세션 #034, 2026-11-29)

- 처리: 빌드 트리 삭제가 경로마다 Stop 확인 · 남긴 트리 경고(R40-01) · 성공한 빌드 뒤와 그룹 멤버 첫 준비 앞 Stop 확인(R40-02) · 사용자 Stop으로 멈춘 그룹 멤버는 「멈춤」으로 알림(R40-03). ADR-027 「재리뷰 #038 후속」. B R40-04~06은 Master 결정으로 다음 세션(이월 백로그).
- 회귀 통합 `stopDuringPrepare.test.ts` 3건: R40-02 빌드 중 Stop(빌드는 성공) → `prepareRun` · run 없음 · R40-02/03 그룹 멤버가 기본값 처리 중 Stop → `prepareInvocation` 없음, 「사용자가 멈춘 멤버」로 기록 · R40-01 트리 둘 중 첫 삭제 중 Stop → 둘째 유지. **수정 전 코드(`3ad9a97` 소스 + 삭제 메서드 분리만)로 3건 실패 → 수정 후 통과.** VS Code `workspace.fs`가 읽기 전용이라 삭제를 오케스트레이터 메서드 하나로 분리해 시험이 지켜보게 했다(동작 변경 없음).
- 검증: tsc · eslint · `git diff --check` Pass, unit 483, 통합 단일 81 + 1 pending(POSIX 전용), 멀티루트 4. 코드 커밋 `c3ab59a`.
- 패키지: `release/devswitcher-tools-1.5.0.vsix` 재생성 15 files, 271.69 KB. 격리 extensions 폴더 설치 → `lim8603.devswitcher-tools@1.5.0`.
- 미확인: 회사 솔루션 실사용(Human 몫), 실제 cppvsdbg, 원격 확장 호스트, 토스트 화면(R40-03 그룹 알림 문구는 코드로만 — 시험은 「사용자가 멈춘 멤버」 기록까지), 실제 버튼 클릭.

### EV-029 R40 A 처리분 재리뷰 (세션 #039, 2026-11-29)

- `3ad9a97..c3ab59a` 코드와 문서 `7cb66c0` 검토. 타입 검사 · 린트 · diff 공백 검사 통과. 단위 483건, 실제 VS Code 통합 단일 루트 81건과 멀티루트 4건 통과. Windows에서 POSIX 전용 1건 건너뜀.
- R40-01~03 해소 확인. 실제 오케스트레이터를 호출하고 VS Code API 경계에서 기록한 결과, 멤버 Stop은 `stopped` 경고, 진행 취소는 `cancelled` 경고, 실제 준비 실패는 오류로 구분됐다. 삭제 모형에서는 현재 경로의 삭제 성공 또는 실패 뒤 남은 경로가 유지됐다.
- 새 A R42-01은 낮음 수위의 테스트 격리 지적이다. 새 런타임 지적과 새 B 지적은 없었다. 상세 `members/Seunghyun/workspace/session_logs/session_2026-11-29_039.md`. 회사 솔루션 · 실제 cppvsdbg · 원격 호스트 · GUI 버튼과 토스트 화면 · VSIX 재설치는 이번에 실행하지 않았다.

### EV-029 갱신 — 테스트 격리 R42-01 처리 (세션 #034, 2026-11-29)

- R40-01 삭제 통합 시험이 fixture 워크스페이스의 고정 이름 `.ds-r40-tree-1/2`를 재귀 `mkdir`로 재사용해, 같은 이름의 기존 폴더를 지울 수 있었다. 이제 실행마다 `mkdtemp`로 새 상위 폴더를 만들고, 그 안에 트리를 재귀 없이 만들며(이미 있으면 오류), 정리도 그 상위 폴더만 지운다. 전역 설정 `confirmDeleteBuildTree`는 바꾸기 전 값으로 되돌린다.
- 시험 코드만 바뀌었다(제품 코드 · VSIX 변경 없음, `release/devswitcher-tools-1.5.0.vsix` 271.69 KB는 `c3ab59a` 그대로).
- 검증: tsc · eslint Pass, unit 483, 통합 단일 81 + 1 pending, 멀티루트 4. 시험 뒤 fixture에 남은 폴더 없음. 커밋 `913c347`.

### EV-029 게시 — v1.5.0 (세션 #034, 2026-11-29)

- Master 「게시하자」. 게시 전: CHANGELOG · 릴리즈노트의 v1.5.0 날짜를 2026-11-29로, ADR-027의 사용자 동작(Stop이 준비 단계도 멈춤 · 프로젝트당 동작 하나 · VS 유니코드 공백 경로)을 항목으로 추가(`1fcd3ef`). 코드 변경 없음 — 시험 결과는 `913c347` 그대로(unit 483 · 통합 단일 81 + 1 pending · 멀티루트 4).
- 패키지: `release/devswitcher-tools-1.5.0.vsix` 15 files, 271.98 KB(278,508 bytes). 격리 extensions 폴더 설치 → `lim8603.devswitcher-tools@1.5.0`. VSIX 안 CHANGELOG에 날짜와 새 항목 확인.
- 게시: `feature/ms-024-vs-solution-context` → main fast-forward(`6f55fe8..1fcd3ef`, 29+1 커밋) · 태그 `v1.5.0`(annotated) push · GitHub Release v1.5.0(VSIX 첨부 278,508 bytes) · `npx @vscode/vsce publish --packagePath …` → `DONE Published lim8603.devswitcher-tools v1.5.0`.
- 게시 직후 `vsce show`는 1.4.0(전파 지연, v1.4.0 때와 같음 — KB #11).
- 미확인: Human의 회사 레포 실사용, 실제 cppvsdbg, 원격 확장 호스트.

## 그룹 실행 뒤 인계 (EV-030, 2026-11-29) — B R40-04~06, 미게시

- 출처: 재리뷰 #038의 B(v1.4.0부터 있던 동작). Master 결정 #034. ADR-027 「그룹 실행 뒤 인계」 절. 브랜치 `fix/group-hand-off`(main `d0e3a91`에서), 코드 커밋 `3fccded`.
- 처리: `Invocation.markRunning` · 그룹은 실행 중 프로그램만 건너뜀(R40-04) · 단독 Debug · 그룹 Debug 멤버가 세션 끝까지 잡음, 공용 `debugLaunch.ts`(R40-05) · 그룹 Run 멤버가 Run과 post-build 끝까지 잡음(R40-06).
- 회귀 통합 `stopDuringPrepare.test.ts` 4건(실제 js-debug 세션 · 실제 태스크): R40-04 Build 중인 프로젝트는 멤버가 바쁨으로 멈추고 Run 중인 프로젝트는 준비 없이 건너뜀 · R40-05 단독 Debug 세션 중 Build 거절 → 세션 끝난 뒤 Build 실행 · R40-05 그룹 Debug 멤버 세션 중 Build 거절 · 「실행 중」 표시 · R40-06 그룹 Run 멤버의 post-build 동안 멤버가 프로젝트를 잡고 Build 거절. 단위: `Invocation.running`.
- **수정 전 코드(`913c347`의 두 오케스트레이터)로 새 통합 4건 실패 → 수정 후 통과.** R40-06 시험은 처음에 예전 코드에서도 통과했다(post-build 명령의 태스크 잠금이 Build를 막음). 실제 틈(Run 종료 ~ post-build 시작, 명령 사이)을 닫는 것은 멤버의 claim이라, post-build 중 멤버가 잡고 있는지를 확인하도록 고쳐 대조했다.
- 검증: tsc · eslint · `git diff --check` Pass, unit 484, 통합 단일 85 + 1 pending(POSIX 전용), 멀티루트 4.
- 미확인: 실제 cppvsdbg 세션, 실제 버튼 클릭, VSIX 재생성 · 게시(미게시 — 재리뷰 뒤 Human 판단).

### EV-030 TASK-079 독립 리뷰 (세션 #040, 2026-11-29)

- `d0e3a91..3fccded` 코드와 후속 문서 `5fc4b1e` 검토. 타입 검사 · 린트 · diff 공백 검사 통과. 단위 484건, 실제 VS Code 통합 단일 루트 85건과 멀티루트 4건 통과. Windows에서 POSIX 전용 1건을 건너뛰었다.
- 정상 Debug 종료와 그룹 post-build 동안 소유권이 유지되는 통합을 확인했다. 실제 코어에 모형 이벤트를 넣어 이름 불일치 뒤 잠금 잔류, 두 같은 이름 세션의 잘못된 해제, Run 종료 후 잠금은 남되 프로그램이 없을 때의 그룹 Ready 오판을 재현했다.
- A R44-01~03 처리와 회귀 검증이 필요하다. B R44-04~05는 v1.5.0 태그의 기존 경로를 대조한 후속 후보다. 상세 `members/Seunghyun/workspace/session_logs/session_2026-11-29_040.md`. 실제 cppvsdbg, GUI 버튼·토스트, 원격 호스트, VSIX 재생성·설치는 이번에 실행하지 않았다.
- #041 재검증(HEAD 5fc4b1e, 구현 3fccded). 컴파일된 코어와 VS Code 이벤트 모형에서 A 3건을 재현했다. 실제 TaskRunner를 연결한 R44-02 재현은 그룹 Run과 단독 Run 모두에서 post-build 전·진행 중 Ready 오판을 보였다. 타입 검사·린트 통과, 단위 484, 통합 단일 85(Windows POSIX 전용 1건 건너뜀)·멀티루트 4. 상세 session_2026-11-29_041.md.

### EV-030 갱신 — 리뷰 #040 · #041 지적 R44-01~05 처리 (세션 #034, 2026-11-29)

- 처리: 디버그 세션을 시작마다 새 표식(`session.configuration.__devSwitcherLaunch`)으로 찾음 · Stop의 세션 목록도 표식 우선(R44-01) · 「실행 중」은 프로세스가 사는 동안만, 잡혀 있음은 post-build까지 — 단독 Run은 `TaskRunner.start`로(R44-02 · R44-05) · 디버거 시작 예외에도 구독 정리(R44-03) · 그룹이 멈춘 프로그램은 post-build 없음(R44-04). ADR-027 「리뷰 #040 · #041 후속」. 코드 커밋 `dedb42f`.
- 회귀 통합(`stopDuringPrepare.test.ts`, 실제 js-debug · 실제 태스크): R44-02 그룹 Run 멤버 post-build 중 「실행 중 아님」 + 다른 그룹 바쁨 · 단독 Run post-build 중 「실행 중 아님」 + 다른 그룹 바쁨 · R44-01 같은 이름 두 세션(그룹 멤버 둘) — 짧은 쪽 종료가 긴 쪽 잠금을 풀지 않음 · R44-01 같은 이름 두 시작이 함께 대기 — 각자 자기 세션으로 끝남(실제 js-debug가 표식을 `session.configuration`에 실어 줌을 확인). R40-04 시험은 프로세스가 뜬 뒤를 기다리도록 조정. 단위: `markIdle`.
- **수정 전 코드(`3fccded` 소스)로 새 통합 3건 실패 → 수정 후 통과.** 그룹 멤버 둘로 본 R44-01 시험은 예전 코드도 통과했다(준비 단계를 거치며 첫 세션이 먼저 시작돼 이름이 겹치지 않음) — 런처를 직접 두 번 동시에 부르는 시험을 더해 대조했다.
- 검증: tsc · eslint · `git diff --check` Pass, unit 484, 통합 단일 88 + 1 pending(POSIX 전용), 멀티루트 4.
- 미확인(코드 대조만): R44-03 디버거 시작 예외(실제 API로 예외를 만들 수 없음) · R44-04 그룹 Stop 뒤 종료 코드 0(종료 요청된 프로세스를 0으로 끝내는 시험을 만들지 못함) · R44-05 시작 요청 ~ 프로세스 생성 사이 구간(시점을 맞추지 못함). 실제 cppvsdbg, 실제 버튼 클릭, VSIX 재생성 · 게시.

### EV-030 독립 재리뷰 (세션 #042, 2026-11-29)

- 코드 `dedb42f`, 문서 `5e2b800`. A R46-01(중간, 표식 누락 뒤 세션 점유·그룹 정지 손실), B R46-02(중간, 생존 멤버의 별도 준비 게이트 우회). R44-02 종료 직후와 R44-04 이미 시작된 post-build 정지 재현. 실제 VS Code 1.148.0의 임시 node 구성 공급자로 표식 제거 경로를 기준과 대조했다. 동일 태스크 이벤트 대조에서 단독 Run 결과·Stop의 회귀는 관측하지 않았다.
- 타입 검사·린트·diff 검사, 단위 484, 통합 단일 88(Windows POSIX 전용 1건 건너뜀)·멀티루트 4 통과. 자세한 재현과 범위는 `session_2026-11-29_042.md`.

### EV-030 갱신 — 재리뷰 #042 지적 R46-01 · R46-02 · R44-02/04 잔여 처리 (세션 #043, 2026-11-29)

- 처리: 표식이 없으면 이름(VS Code 번호 꼬리 `<이름> 2` 포함)으로 찾되 다른 시작이 가져간 세션 · 그 자식은 제외, 둘 다 없으면 경고 후 놓음(R46-01) · 「실행 중」을 `StartedTask.isRunning()`으로 그 자리에서 읽음(R44-02) · 그룹 멤버가 post-build 끝까지 그룹에 남고 그룹 Stop이 post-build 명령도 끝냄(R44-04) · 건너뛰는 공유 멤버가 앞 그룹의 준비 결과 → 자기 게이트를 거침(R46-02). ADR-027 「재리뷰 #042 후속」. 코드 커밋 `a080ac2`.
- 회귀 통합 8건(`stopDuringPrepare.test.ts`, 실제 js-debug · 실제 태스크 · 실제 TCP 포트): R46-01 표식을 지우는 `node` 구성 공급자 아래 ① 단독 Debug가 세션 끝까지 잡고 Build 거절 ② 그룹 Debug 멤버를 그룹이 추적 · 종료 ③ 이름까지 바꾸면 바로 놓음 ④ 같은 이름 두 시작이 각자 자기 세션으로 끝남 · R44-02 Run 종료 이벤트 안에서 시작한 그룹이 바쁨(단독 Run · 그룹 Run) · R44-04 post-build 중 그룹이 실행 중이고 그룹 Stop이 1.5초 명령을 1.2초 안에 끝냄 · R46-02 앞 그룹 포트 게이트 대기 중 건너뛰는 멤버도 대기 → 포트 열면 둘 다 준비, 자기 게이트(닫힌 포트) 실패 시 준비 실패. 단위 1건(`markRunning(isLive)`).
- **수정 전 코드(`c528af3`의 core 6파일)로 새 통합 8건 실패 → 수정 후 통과.** 7건은 지적한 동작으로 실패했고, ③은 옛 코드에 없는 `isRunning`으로 실패(새 경고 경로 확인용 — 옛 코드도 바로 놓았다).
- 처리 중 실측: 같은 이름 세션이 떠 있으면 VS Code 1.148.0이 두 번째 세션 이름을 `Debug svc 2`로 바꾼다. 이름 일치만 보던 첫 구현은 ④에서 실패했다(긴 시작이 세션을 못 찾고 바로 놓임).
- 검증: tsc · eslint · `git diff --check` Pass, unit 485, 통합 단일 96 + 1 pending(POSIX 전용), 멀티루트 4.
- 미확인: 실제 cppvsdbg · 다른 언어 디버거의 표식 보존과 이름 번호 규칙, 실제 GUI 정지 버튼, 원격 확장 호스트, VSIX 재생성 · 게시.

### EV-030 독립 재리뷰 (세션 #044, 2026-11-29)

- 코드 `a080ac2`, 문서 `d3d5ff1`. 실제 VS Code의 js-debug에서 표식 없는 `svc`/`svc 2`의 오매칭 및 잘못된 정지를 재현했다(A R48-01). 이벤트 대조에서 옛 그룹 teardown이 후속 단독 Run의 post-build를 종료했고(A R48-02), 공유 멤버 종료 뒤 지연된 probe 성공으로 새 의존 작업이 시작됐다(A R48-03). 단독 Stop의 동일 이름 오매핑은 기준에서도 재현됐다(B R48-04).
- 타입 검사·린트·diff 검사, 단위 485, 통합 단일 96(Windows POSIX 전용 1건 건너뜀)·멀티루트 4 통과. 판정과 재현은 `session_2026-11-29_044.md`.

### EV-030 갱신 — 재리뷰 #044 지적 R48-01~04 처리 (세션 #043, 2026-11-29)

- 처리: 이름 대체는 정확한 이름 + 그 이름으로 기다리는 시작이 하나일 때만, 못 찾으면 `StartedTask.untracked` → 그룹 결과에 추적 불가 경고(R48-01) · 그룹 Stop의 post-build 종료는 멤버가 claim을 쥘 때만(R48-02) · 프로그램이 끝난 뒤 통과한 준비 확인은 무효, 끝나면 확인 중단, 건너뛰는 그룹은 같은 실행의 생존 확인(R48-03) · Stop · 정지 버튼은 런처가 가져간 세션 주인 우선(R48-04). ADR-027 「재리뷰 #044 후속」. 코드 커밋 `38de293`.
- 회귀 통합 7건(`stopDuringPrepare.test.ts`, 실제 js-debug · 태스크 · TCP): R48-01 ① 같은 이름이 떠 있을 때 두 번째 시작은 추적 불가, 첫 시작은 자기 세션 유지 ② 같은 이름 두 시작이 함께 대기 — 하나는 추적 불가, 어느 쪽도 남의 세션을 쥐지 않음 ③ `Debug alpha`가 대기 중 다른 프로젝트의 진짜 `Debug alpha 2`를 가져가지 않고 각자 Stop ④ 추적 불가 그룹 Debug 멤버가 `untracked`로 보고되고 추적 목록에 없음 · R48-02 끝난 그룹 멤버의 해체가 뒤 단독 Run의 post-build를 끄지 않음 · R48-03 준비 확인 중 멤버가 끝나면 두 그룹 모두 준비 실패, 15초 제한 전 즉시 · R48-04 같은 이름 두 프로젝트에서 첫 프로젝트 Stop이 쌍둥이 세션을 끄지 않고 쌍둥이 Stop이 끔. 기존 「같은 이름 두 시작 — 각자 자기 세션」 시험은 새 결정(①)에 맞춰 기대값을 바꿨다.
- **수정 전 코드(`a080ac2`의 core 4파일)로 새 통합 7건이 지적 동작 그대로 실패 → 수정 후 통과.** 처음에 두 시험이 옛 코드에 없는 `untracked` 필드 확인에서 먼저 실패해, 그 확인을 「true가 아님」으로 바꿔 동작 확인까지 가게 한 뒤 다시 대조했다.
- 처리 중 실측: VS Code 1.148.0은 같은 이름이 떠 있으면 `<이름> 2` · `<이름> 3` · `<이름> 2 2`로 번호를 붙인다. 앞 시험이 남긴 세션이 뒤 시험 이름을 밀어내 연쇄 실패가 나서, 새 시험은 시험마다 다른 구성 이름을 쓴다.
- 검증: tsc · eslint · `git diff --check` Pass, unit 485, 통합 단일 102 + 1 pending(POSIX 전용), 멀티루트 4.
- 미확인: 실제 cppvsdbg · 다른 언어 디버거의 표식 보존, 실제 GUI 정지 버튼 · 경고 토스트 문구, 원격 확장 호스트, VSIX 재생성 · 게시.

### EV-030 독립 재리뷰 (세션 #045, 2026-11-29)

- 코드 `38de293`, 문서 `bf1d712`. 외부의 같은 이름 디버그 세션을 가져가 Stop이 종료하는 경로를 실제 VS Code 1.148.0에서 기준·새 코드 모두 확인(B R50-02). 새 동적 주인 조회를 붙인 활성 프로젝트 Stop도 외부 세션을 종료하는 회귀를 이벤트 대조로 확인(A R50-01). 공유 멤버의 probe·층 대기 중 종료(B R50-03)와 추적 불가 Debug 다음의 그룹 실패 오보고(B R50-04)는 양쪽에서 재현했다.
- 타입 검사·린트·diff 검사, 단위 485, 통합 단일 102(Windows POSIX 전용 1건 건너뜀)·멀티루트 4 통과. 기존 지적 판정과 별도 확인은 `session_2026-11-29_045.md`.

### EV-030 갱신 — 재리뷰 #045 지적 R50-01~04 처리 (세션 #046, 2026-11-30)

- 처리: 디버그 세션의 이름 대체를 거둠 — 표식이 없으면 추적 불가(R50-02) · 단독 Stop · 정지 버튼도 표식으로만, 이름 · 폴더 규칙과 R48-04의 「누를 때 다시 묻기」 제거(R50-01) · `Invocation.idle`로 건너뛴 공유 멤버의 끝이 이 그룹의 게이트 확인을 즉시 끝냄 + 층을 넘기 전 `MemberHandle.stillReady` 재확인(게이트 멤버 · 건너뛴 프로그램만)(R50-03) · 실패 · 취소 · 정지 안내가 추적 불가 멤버를 「except」로 따로 적음(R50-04). ADR-027 「재리뷰 #045 후속」. 코드 커밋 `c518bce`.
- 회귀 통합 6건(`stopDuringPrepare.test.ts`, 실제 js-debug · 태스크 · TCP): R50-02 ① 표식을 지우면 단독 Debug가 프로젝트를 잡지 않음 ② DevSwitcher 시작이 대기하는 동안 밖에서 같은 이름 세션을 시작 → 시작은 추적 불가, 그 terminate가 밖의 세션을 끄지 않음 · R50-01 밖의 `Debug svc` 세션을 Stop이 끄지 않고, 자기 Debug는 끔 · R50-03 다른 그룹이 띄운 프로그램이 끝나면 이 그룹의 닫힌 포트 게이트(15초)가 즉시 실패, 건너뛴 핸들의 `stillReady` false · R50-04 추적 불가 Debug 다음 멤버가 실패하면 안내에 `except "svc"`. 기존 R46-01(단독 · 그룹) · R48-01(이름 둘 · 번호 이름) · R48-04 시험은 새 결정에 맞춰 위 시험으로 바꾸거나 뺐다(R48-01 그룹 추적 불가 시험은 표식만 지우는 조건으로). 단위 3건: 층 재확인 실패 · 게이트 없는 일회성 멤버는 그대로 진행 · `idle`.
- **수정 전 코드(`38de293`의 core 5파일)로 새 통합 5건(R50-01 · R50-02 둘 · R50-03 · R50-04)이 지적 동작 그대로 실패 → 수정 후 통과.** R50-03은 옛 코드에서 건너뛴 그룹의 게이트가 15초 제한을 다 기다렸다(15017 ms). 처음 대조에서 두 가지를 고쳤다: ① R50-02 밖 세션 시험이 옛 코드에서 통과 — 앞 시험이 남긴 `Debug svc` 세션 때문에 새 세션이 `Debug svc 2`로 번호가 붙어 이름 일치가 일어나지 않음 → 시험 고유 이름 `Debug r50-02`로 바꿔 실패 확인 ② R50-03이 옛 코드에 없는 `stillReady`에서 먼저 실패 → 그 확인을 「false가 아님」으로 바꿔 시간 확인까지 가게 함.
- 검증: tsc · eslint · `git diff --check` Pass, unit 488, 통합 단일 101 + 1 pending(POSIX 전용) · 멀티루트 4. 첫 전체 실행에서 `vsSettingsOption`(헤드리스 Chrome 웹뷰) 1건 실패 → 단독 재실행 통과, 이후 전체 두 번 모두 통과(웹뷰 타이밍 흔들림).
- 미확인: 실제 cppvsdbg · 다른 언어 디버거가 표식을 보존하는지(보존하지 않으면 그 디버거의 Debug는 모두 추적 불가가 된다), 실제 GUI 정지 버튼 · 경고 토스트 문구, 원격 확장 호스트, VSIX 재생성 · 게시.

### EV-030 독립 재리뷰 (세션 #047, 2026-11-30)

- 코드 `c518bce`, 문서 `47852ff`. R50-01~04 원 재현 해소. 실제 VS Code 1.148.0에서 CodeLLDB 1.12.3, debugpy 2026.6.0, Go 확장 0.58.0·Delve 1.27.1, cppvsdbg(cpptools 1.35.6) 첫 시작의 표식 보존을 확인했다. debugpy·cppvsdbg는 Restart 뒤 동일 ID·표식의 세션이 살아 있지만 새 코드의 활성 프로젝트 Stop이 도달하지 않는다(A R52-01).
- 로컬 TCP와 이벤트 대조에서 앞 단계 서비스 종료 이후의 직접 의존 작업 시작(B R52-02), 완료된 공유 준비 검사 40건의 종료 반응 잔류(A R52-03)를 확인했다.
- 타입 검사·린트·diff 검사, 단위 488, 통합 단일 101(Windows POSIX 전용 1건 건너뜀)·멀티루트 4 통과. 재현 및 별도 판단은 `session_2026-11-30_047.md`. coreclr·GUI 버튼/경고 렌더링·원격 호스트·VSIX 미검증.

### EV-030 갱신 — 재리뷰 #047 지적 R52-01~03 처리 (세션 #046, 2026-11-30)

- 처리: 표식 · 세션의 주인 기록을 시작이 끝나도 남겨 Restart한 같은 세션을 Stop이 알아봄(R52-01) · 각 층 직전에 앞의 모든 층의 게이트 멤버 · 건너뛴 프로그램을 재확인(R52-02) · `Invocation.onIdle`이 해제 함수를 돌려주고 준비 확인이 끝나면 해제(R52-03). ADR-027 「재리뷰 #047 후속」. 코드 커밋 `7b4ee09`.
- 회귀: 통합 2건(`stopDuringPrepare.test.ts`) — R52-01 실제 js-debug 세션을 끝낸 뒤 그 세션의 시작 이벤트를 다시 넣으면 Stop의 세션 목록에 다시 들어감 · R52-03 실제 열린 TCP 포트로 준비 확인 5번 → 끝난 뒤 프로그램 끝 대기 등록 0. 단위 3건 — R52-02 1층 A가 2층 준비 중 끝나면 3층 미시작 · `onIdle` 한 번 호출 · 해제한 대기는 바로 풀리고 불리지 않음.
- **수정 전 코드(`c518bce`)로 대조: R52-01 통합 실패(「the restarted session is still the project's」), R52-02 단위 실패(3층 C를 시작해 C의 준비를 기다리다 시간 초과).** R52-03 통합은 옛 코드에서도 통과 — 옛 코드는 Promise 반응이라 이 시험의 등록 함수를 쓰지 않는다. 옛 누수는 리뷰 #047이 abort 40건으로 재현했고, 이 시험은 새 계약(끝나면 해제)만 확인한다.
- 실제 Restart는 이 시험 호스트에 debugpy · cppvsdbg가 없어 실행하지 않았다 — VS Code 1.148.0이 같은 세션 객체로 시작 이벤트를 다시 보내는 동작(리뷰 #047 실측 · `debugService.restartSession`)을 시작 이벤트 재생으로 대신했다.
- 검증: tsc · eslint · `git diff --check` Pass, unit 490, 통합 단일 103 + 1 pending(POSIX 전용) · 멀티루트 4.
- 미확인: 실제 debugpy · cppvsdbg Restart 뒤 Stop, coreclr 표식 보존, GUI 정지 버튼 · 경고 문구, 원격 확장 호스트, VSIX.

### EV-030 독립 재리뷰 (세션 #048, 2026-11-30)

- 코드 `7b4ee09`, 문서 `7d3950d`. 실제 VS Code 1.148.0·debugpy 2026.6.0·cppvsdbg(cpptools 1.35.6)에서 Restart 후 ID·표식 동일, PID 변경, 활성 프로젝트 Stop 표시 및 종료를 확인했다. 기준 `249b82d`는 두 디버거 모두 표시·종료 실패.
- 별도 실제 debugpy 새 세션에서 종료된 실행의 표식 복사만으로 Stop 오인을 재현했다(R54-01). 그룹 계획·시퀀서 대조에서 더는 의존하지 않는 서비스 때문에 독립 분기가 정지했다(R54-02). 종료 시 완료된 TCP 검사 abort는 기준 40회, 새 코드 0회.
- 타입 검사·린트·diff 검사, 단위 490, 통합 단일 103(Windows POSIX 전용 1건 건너뜀)·멀티루트 4 통과. 상세 재현·소유 기록 힙 추정은 `session_2026-11-30_048.md`.

### EV-030 갱신 — 재리뷰 #048 지적 R54-01~02 처리 (세션 #046, 2026-11-30)

- 처리: 표식은 시작이 세션을 찾을 때까지만 프로젝트를 가리키고 이후엔 세션 id만(R54-01) · 각 층 직전에 그 층이 `dependsOn`으로 의존하는 멤버만 재확인(R54-02, Master 결정 좁은 쪽). ADR-027 「재리뷰 #048 후속」. 코드 커밋 `1f76026`.
- 회귀: 통합 1건 — R54-01 실제 js-debug 세션을 끝낸 뒤 그 표식을 복사한 외부 세션(새 id)을 시작하면 Stop 목록에 들어가지 않고, 원래 세션의 시작 재생(Restart)은 들어감. 단위 2건 — R54-02 1층 A가 2층 준비 중 끝났을 때 ① 3층 Z가 A에 의존하지 않으면 그룹 성공 · 정지 없음 ② Z가 A에 의존하면 Z 미시작 · 실패. 기존 R50-03 · R52-02 단위 시험은 의존 정보 없이(모든 앞 멤버가 대상) 그대로 통과.
- **수정 전 코드(`7b4ee09`)로 대조: R54-01 통합 실패(「not the project's」), R54-02 ① 실패(독립 분기 정지), ② 통과(옛 동작도 같음 — 의도대로).**
- 검증: tsc · eslint · `git diff --check` Pass, unit 492, 통합 단일 104 + 1 pending(POSIX 전용) · 멀티루트 4.
- 미확인: 실제 debugpy · cppvsdbg로 표식 복사 경로(이 호스트에 없음 — js-debug로 대조), coreclr 표식 보존, GUI 정지 버튼 · 경고 문구, 원격 확장 호스트, VSIX.

### EV-030 독립 재리뷰 (세션 #049, 2026-11-30)

- 코드 `1f76026`, 문서 `9fd8cc3`. 실제 VS Code 1.148.0·debugpy 2026.6.0·cppvsdbg(cpptools 1.35.6)에서 동일 ID로 Restart 뒤 프로젝트 Stop 표시·종료 통과. 종료된 표식을 복사한 새 ID의 외부 debugpy는 기준에서 Stop이 종료했고 새 코드에서는 생존했다. 실제 js-debug fork와 debugpy subprocess를 부모 체인으로 추적하고 함께 정지했다.
- 직접 `dependsOn`이 없는 뒤 단계는 진행하고 직접 의존이면 중단했다. 실제 코어·로컬 TCP·태스크 이벤트 대조에서는 마지막 단계의 비동기 준비 중 직접 의존이 끝나도 성공을 보고하고 멤버를 남기는 새 회귀(R56-01)를 재현했다.
- 타입 검사·린트·diff 검사, 단위 492, 통합 단일 104(Windows POSIX 전용 1건 건너뜀)·멀티루트 4 통과. 상세 `session_2026-11-30_049.md`.

### EV-030 갱신 — 재리뷰 #049 지적 R56-01 처리 (세션 #046, 2026-11-30)

- 처리: 층이 의존하는 멤버를 층 시작 직전과 층이 준비를 마친 직후 두 번 확인(R56-01). ADR-027 「재리뷰 #049 후속」. 코드 커밋 `af045d9`.
- 회귀: 단위 1건 — 1층 A(게이트) → 2층(마지막) B가 A에 의존, B가 시작한 뒤 준비 중 A가 끝남 → 그룹 실패(`failed: a, ended`) · B 해체.
- **수정 전 코드(`1f76026`의 시퀀서)로 대조: 실패(`aborted: false` — 성공 보고).** 실제 GroupOrchestrator · TCP 경로 재현은 리뷰 #049가 수행했고, 이 수정은 순수 시퀀서 안에서 끝나 단위로 대조했다.
- 검증: tsc · eslint · `git diff --check` Pass, unit 493, 통합 단일 104 + 1 pending(POSIX 전용) · 멀티루트 4.
- 미확인: 실제 GroupOrchestrator에서 prepareInvocation 대기 중 의존 서비스 종료(리뷰 #049 경로) 재실행, coreclr 표식 보존, GUI 정지 버튼 · 경고 문구, 원격 확장 호스트, VSIX.

### EV-030 독립 재리뷰 (세션 #050, 2026-11-30)

- 코드 `af045d9`, 문서 `01203ae`. 실제 GroupOrchestrator·로컬 TCP 및 태스크 이벤트로 A가 B 준비 중 끝나는 #049 경로를 재실행했다. 기준은 성공·B 유지였고 새 코드는 B 해체·그룹 실패로 R56-01 원 재현이 해소됐다. 두 확인이 비동기 준비 사이의 실행과 부수효과를 방지하지는 않는다.
- 실제 VS Code 1.148.0·debugpy 2026.6.0에서 같은 ID·새 PID로 Restart하고 기존 A claim이 해제된 뒤 B 준비를 완료했다. 새 해체 경로가 B와 별도로 Restart한 A까지 종료했다(R58-01). 기준에서는 Restart한 A가 계속 실행됐다.
- 타입 검사·린트·diff 검사, 단위 493, 통합 단일 104(Windows POSIX 전용 1건 건너뜀)·멀티루트 4 통과. 상세 `session_2026-11-30_050.md`.

### EV-030 갱신 — 재리뷰 #050 지적 R58-01 처리 (세션 #046, 2026-11-30)

- 처리: 디버그 시작 핸들의 terminate는 시작이 살아 있는 동안만 세션을 정지(R58-01). ADR-027 「재리뷰 #050 후속」. 코드 커밋 `6021893`.
- 회귀: 통합 1건(`stopDuringPrepare.test.ts`, 실제 js-debug) — 시작 중 terminate는 세션을 끄고, 시작이 끝난 뒤 terminate는 `vscode.debug.stopDebugging`을 한 번도 부르지 않음(그 함수를 시험 동안 바꿔 기록).
- **수정 전 코드(`af045d9`의 런처)로 대조: 실패(끝난 핸들이 stopDebugging 호출).** 실제 debugpy Restart 경로는 이 호스트에 debugpy가 없어 다시 돌리지 않았다(리뷰 #050이 재현).
- 검증: tsc · eslint · `git diff --check` Pass, unit 493, 통합 단일 105 + 1 pending(POSIX 전용) · 멀티루트 4.
- 미확인: 실제 debugpy · cppvsdbg Restart 뒤 그룹 해체, coreclr 표식 보존, GUI 정지 버튼 · 경고 문구, 원격 확장 호스트, VSIX.

### EV-030 독립 재리뷰 (세션 #051, 2026-11-30)

- 검토 범위 `3fee8e7..586214d`, 코드 `6021893`. 실제 VS Code 1.148.0·debugpy 2026.6.0에서 그룹 A의 TCP 게이트 통과 후 B 준비를 멈추고 A를 Restart했다. 같은 세션 ID·새 PID와 원래 A 점유 해제를 확인했다. B 준비 재개 뒤 그룹은 의존 실패를 보고하고 B를 종료했다. A의 새 PID와 포트는 살아 있었고, 활성 프로젝트 Stop으로 닫혔다(R58-01 해소, R52-01 유지). `3fee8e7`의 디버그 런처로 같은 경로를 대조하자 해체가 Restart한 A까지 종료했다. Restart 없이 A를 끝내도 B 해체와 실패 보고를 확인했다(R56-01).
- **R60-01 · B(중간)**. 그룹 Run A 종료와 점유 해제 뒤, B 준비 중 단독 Run A를 시작했다. 실제 VS Code가 별도 실행 객체에 같은 태스크 ID를 부여했다. 그룹 해체가 B와 새 A를 종료했다. `3fee8e7`의 경로에서도 재현됐고, 외부 하네스에서 완료된 핸들의 `terminate()`만 막은 대조에서는 B가 종료되고 새 A가 남았다. 건너뛴 A는 같은 태스크 ID로 재실행해도 그룹 해체 후 살아 있었다.
- `npm run check-types`·`npm run lint`·`git diff --check 3fee8e7..586214d` 통과. 단위 493, 실제 VS Code 통합 단일 105(Windows에서 POSIX 전용 1건 건너뜀)·멀티루트 4 통과. cppvsdbg의 Restart 뒤 그룹 해체, coreclr 표식 보존, GUI 직접 조작·렌더링, 원격 호스트, VSIX는 미검증. 상세 `session_2026-11-30_051.md`.

### EV-030 갱신 — 재리뷰 #051 지적 R60-01 처리 (세션 #052, 2026-12-01)

- 처리: `TaskRunner.start` 핸들의 terminate는 태스크가 끝나기 전(spawn 대기 · 실행 중)에만 정지(R60-01). R58-01과 같은 원칙. ADR-027 「재리뷰 #051 후속」.
- 회귀: 통합 1건(`stopDuringPrepare.test.ts`, 실제 VS Code 태스크) — 그룹 Run 멤버가 끝나 점유를 놓은 뒤 같은 프로젝트의 단독 Run(같은 태스크 정의)을 시작하고 옛 멤버 핸들을 terminate → 단독 Run이 제 시간(3 s)을 다 돌고 돌아옴.
- **수정 전 코드(`77ad2fd`의 TaskRunner)로 대조: 실패** — 단독 Run이 8 s 안에 돌아오지 않음(단언 「the Run came back on its own」). 단언 없이 기다리면 60 s 시간 초과까지 돌아오지 않았다 — 옛 핸들의 정지가 새 Run을 끊고 그 Run을 매달아 둠.
- 검증: tsc · eslint · `git diff --check` Pass, unit 493, 통합 단일 106 + 1 pending(POSIX 전용) · 멀티루트 4. 통합은 2회 같은 결과.
- 관찰(기존): 통합 단일 실행 중 「rejected promise not handled within 1 second: … svc is busy with another action」 경고 1줄. 수정 전 코드(`77ad2fd`)로 돌려도 같은 경고 — 이번 변경과 무관한 시험 쪽 미처리 거절(GROUP_MEMBER_BUSY 경로). 시험은 통과.
- 미확인: 리뷰 #051의 실제 TCP 게이트 · B 준비 대기 경로 그대로의 재현(이 시험은 그룹 해체 대신 옛 핸들 terminate를 직접 부름), cppvsdbg Restart 뒤 그룹 해체, coreclr 표식 보존, GUI 정지 버튼 · 경고 문구, 원격 호스트, VSIX.

### EV-030 독립 재리뷰 (세션 #054, 2026-12-01)

- 검토 범위 `9a042ca..39756d7`, 코드 `126ce25`. 실제 VS Code 1.148.0에서 그룹 A가 TCP 게이트를 통과한 뒤 B 준비를 멈췄다. A 정상 종료와 점유 해제 뒤 동일 태스크 ID의 단독 A를 시작했다. B 준비 재개 후 그룹이 의존 실패를 보고했고 B의 PID·포트는 종료됐다. 새 A는 프로젝트 Stop까지 유지됐다. `77ad2fd` TaskRunner 대조군에서는 새 A까지 종료됐다. R60-01 해소.
- **R62-01 · B(중간).** 태스크 핸들 추적 직후 spawn 이벤트 전에 Stop Group을 호출했다. VS Code가 `Task to terminate not found`를 기록했고, 제품의 종료 안내 뒤에도 멤버가 시작해 실행을 이어갔다. spawn 뒤 Stop Group 재호출로 PID·포트·점유를 정리했다. 수정본 2회와 `77ad2fd` 대조군 1회에서 같았다. 같은 시점의 시작 알림 취소는 두 버전에서 spawn 뒤 프로세스와 점유를 정리했다.
- **R62-02 · B(낮음).** R44-02의 그룹 Run 종료 테스트가 `startMember`의 거절을 늦게 처리해 `GROUP_MEMBER_BUSY` 경고를 냈다. 제품 `runGroup` 대조에서는 `sequenceGroup`이 즉시 거절을 처리해 busy 알림과 그룹 실패를 보고했고, 미처리 거절은 없었다.
- 타입 검사·린트·범위 `git diff --check` 통과. 단위 493건, VS Code 통합 단일 루트 106건(Windows에서 POSIX 전용 1건 건너뜀)·멀티루트 4건 통과. GUI 클릭과 렌더링, 원격 호스트, VSIX는 미검증. 계측과 재현 기록은 `session_2026-12-01_054.md` 참조.

### EV-030 갱신 — 재리뷰 #054 지적 R62-01~02 처리 (세션 #052, 2026-12-01)

- 처리: `TaskRunner`가 뜨기 전에 받은 정지를 기억해 뜰 때 다시 함(끝난 뒤엔 무동작, R60-01 유지) · 프로젝트 Stop도 이 정지를 거침 · 시작 중 그룹의 Stop Group / Stop All은 시작을 취소하고 「stopped」를 한 번 알림 · R44-02 시험이 거절을 바로 받음(R62-02). ADR-027 「재리뷰 #054 후속」. 코드 커밋 `6f2bf6c`.
- 회귀: 통합 4건(`stopDuringPrepare.test.ts`, 실제 VS Code 태스크). 시험이 `vscode.tasks.executeTask`를 감싸 실행이 넘어온 직후 · spawn 전에(시점 확인 단언 포함) 정지를 부른다.
  1. 그룹 멤버 spawn 전 Stop Group → 멤버 종료 · 알림에 「started」 없음 · 「stopped run group」 있음.
  2. 2층 그룹에서 둘째 멤버가 경로 조회 중일 때 Stop Group → 둘째 멤버 시작 안 함.
  3. 단독 Run 프로그램 spawn 전 프로젝트 Stop → 곧 끝남. 4. 단독 Run 빌드 spawn 전 프로젝트 Stop → 곧 끝남 · Run 시작 안 함.
- **수정 전 코드(`39756d7`의 `src/core`)로 대조: 4건 모두 실패** — 1 멤버가 20 s 계속 실행(「Task to terminate not found」), 2 둘째 멤버 `run`, 3 21,170 ms, 4 20,737 ms. 리뷰가 보지 않은 3 · 4(단독 Run)도 같은 결함이었음.
- R40-02 「성공하는 빌드 중 Stop」 시험: 프로젝트 Stop이 이제 시험용 태스크도 TaskRunner로 끝내므로, 정지가 빌드에 닿지 않는 경우(`stopTask` 무동작)를 시험 안에서 만들어 원래 범위(빌드가 성공해도 다음 단계 없음)를 유지.
- R62-02: R44-02 3건 통과, 통합 전체에서 「rejected promise not handled」 경고 사라짐.
- 검증: tsc · eslint · `git diff --check` Pass, unit 493, 통합 단일 110 + 1 pending(POSIX 전용) · 멀티루트 4. 통합 전체 2회 같은 결과.
- 미확인: 프로젝트 Stop이 그룹 멤버에 닿을 때의 그룹 쪽 알림(그룹 래퍼를 거치지 않음 — 이전과 같음), 시작 알림 GUI 클릭 · 렌더링, cppvsdbg Restart 뒤 그룹 해체, coreclr 표식 보존, 원격 호스트, VSIX.

### EV-030 독립 재리뷰 (세션 #055, 2026-12-01)

- 검토 범위 `e1293b7..61a133e`, 코드 `6f2bf6c`. 실제 VS Code 1.148.0에서 #054의 spawn 전 Stop Group은 PID·포트·점유를 정리하고 「stopped run group」을 한 번 알렸다. 같은 시점의 시작 알림 취소는 「cancelled」 한 번을 알렸다. spawn 전 정지한 태스크의 준비 결과는 `{started:false}`였다. 이전 TCP 의존 실패 경로에서 R60-01 유지. 실행 응답 후 spawn 전에 호출한 단독 Run·Build Stop도 정리됐다.
- Stop Group 및 Stop All은 실행 중 A를 추적하는 상태에서 준비 중인 B의 시작을 막았다. Stop All은 시작을 마친 그룹 1개만 집계했고 시작 중 그룹은 개별 정지 알림을 냈다. 추적하지 못한 실제 js-debug 세션은 해당 이름을 담은 정지 경고 1회와 살아 있는 포트를 확인했다.
- **R64-01·02 · B(중간 2건).** 선행 멤버 종료로 추적 목록이 빈 시작 중 그룹은 그룹 메뉴의 Stop All 대상에서 빠졌고 B가 기동했다. B 기동 뒤에도 Stop Group은 그룹이 실행 중이 아니라고 알렸다. 별도로 태스크 실행 응답 이전의 프로젝트 Stop은 콜백을 찾지 못해 Run·Build가 계속 실행됐다. 두 사례를 기준 `e1293b7` 제품 모듈로도 확인했다.
- 타입 검사·린트·범위 `git diff --check` 통과. 단위 493건, VS Code 통합 단일 루트 110건(Windows에서 POSIX 전용 1건 건너뜀)·멀티루트 4건 통과 및 R62-02 미처리 거절 경고 없음. GUI 클릭과 렌더링, 원격 호스트, VSIX는 미검증. 재현 기록은 `session_2026-12-01_055.md` 참조.

### EV-030 갱신 — 재리뷰 #055 지적 R64-01~02 처리 (세션 #052, 2026-12-01, 미커밋 · 리뷰 뒤 커밋)

- 처리: 시작 중인 그룹은 추적 멤버가 모두 끝나도 실행 목록에 남음(`prune`, R64-01) · TaskRunner가 `executeTask` 요청 전에 정지 자리를 두고 응답 전 정지를 응답 즉시 함(`execute`, R64-02). ADR-027 「재리뷰 #055 후속」.
- 회귀: 통합 3건(`stopDuringPrepare.test.ts`). R64-01 — 2층 그룹에서 첫 멤버(300 ms)가 끝나고 둘째가 경로 조회 중일 때 그룹이 목록에 있음 · Stop All이 둘째 시작을 막음 · 「stopped run group」 한 번 · 시작이 끝나면 목록에서 빠짐. R64-02 — `executeTask`를 감싸 요청 직후 · 응답 전에 프로젝트 Stop → 단독 Run 프로그램 · 빌드가 곧 끝남.
- **수정 전 `src/core`(`9b19a2f`)로 대조: 3건 모두 실패** — R64-01 「still listed while it starts」, R64-02 21,244 ms · 20,713 ms.
- 검증: tsc · eslint · `git diff --check` Pass, unit 495, 통합 단일 113 + 1 pending(POSIX 전용) · 멀티루트 4.
- 미확인: 리뷰 #055 하네스(그룹 메뉴 Stop All)로의 재현, GUI 클릭 · 렌더링, 원격 호스트, VSIX. CI는 커밋 · push 뒤(리뷰 통과 후).
- **재리뷰 #056 지적 R66-01(A, 중간 — R64-01 회귀) 처리**: `runGroup`의 `finally`에서 추적 멤버가 없는 그룹을 목록에서 지움. 회귀 통합 1건 — 첫 멤버(300 ms)가 끝나고 추적 못 한 디버그 멤버의 HTTP 준비 확인이 `http://[bad`로 예외 → 그룹이 목록에 없음 · 고친 정의로 다시 시작 시 「already running」 없음. **R66-01 수정만 뺀 코드로 대조: 실패**(「nothing of it runs: off the list」). 검증(숨은 데스크톱 실행 `scripts/run-hidden.ps1`): tsc · eslint · `git diff --check` Pass, unit 495, 통합 단일 114 + 1 pending · 멀티 4.

### EV-030 독립 재리뷰 (세션 #056, 2026-12-01)

- 기준 `9b19a2f` 대비 작업 트리의 미커밋 변경을 검토했다. #055 하네스에서 선행 A 종료 후에도 그룹이 목록에 남아 Stop All·Stop Group 모두 준비 중인 B의 기동을 막았다. 실행 요청 응답 전 프로젝트 Stop은 단독 Run·Build의 PID·포트·점유를 정리했다. R64-01·02 원 재현 해소.
- 실행 중 멤버가 남은 성공은 마지막 멤버 종료 때 목록이 정리됐다. 추적 멤버 없는 성공·멤버 준비 실패·정지에서는 시작 종료 때 두 목록에서 빠졌다. 같은 그룹 중복 시작과 같은 잠금 키의 `run`·`start` 중복 호출이 차단됐다. 다른 키 및 이후 새 실행은 이전 요청의 정지에 영향받지 않았고, 실행 요청 거절 뒤 `run`·`start` 모두 잠금과 정지 콜백을 제거했다.
- **R66-01 · A(중간)**. A 종료 후 추적되지 않는 실제 js-debug 멤버 B의 HTTP 준비 확인이 `ERR_INVALID_URL`을 일으키면 `starting`만 지워지고 빈 `running` 항목이 남는다. 세션 종료 및 설정 정정 후에도 재실행은 「already running」으로 차단됐다. `9b19a2f` 대조에서는 같은 오류 뒤 같은 그룹 ID의 재시작 성공. 회귀 조치 및 재검증까지 통과 판정 보류.
- 타입 검사·린트·`git diff --check` 통과. 단위 495건, VS Code 통합 단일 루트 113건(Windows에서 POSIX 전용 1건 건너뜀)·멀티루트 4건 통과. GUI 직접 조작·원격 확장 호스트·VSIX·미커밋 변경 CI는 미검증. 상세 `session_2026-12-01_056.md`.

### EV-030 독립 재리뷰 (세션 #057, 2026-12-01)

- 기준 `9b19a2f` 대비 미커밋 변경과 `scripts/run-hidden.ps1`을 검토했다. 숨은 데스크톱의 실제 VS Code 1.148.0에서 첫 멤버 종료 후 추적 불가 js-debug 멤버의 HTTP 준비 확인이 `ERR_INVALID_URL`을 냈고, 그룹은 두 목록에서 빠졌다. 정의를 고친 같은 그룹 ID가 실제 프로세스와 포트를 열었다. R66-01 해소.
- 성공 시 추적 멤버가 남으면 목록이 유지됐고 마지막 멤버 종료 뒤 제거됐다. 빈 그룹 성공의 「ran 1 member(s)」와 중단·정지 결과도 유지됐다. **R68-02 · A(낮음)**은 정상 반환의 빈 그룹에서 `onChange`가 같은 상태로 두 번 불리는 중복이다.
- 자식 데스크톱과 활성 입력 데스크톱의 이름이 달랐고, 절대 로그 경로와 종료 코드 23을 확인했다. VSCE 파일 목록에서 실행기는 제외됐다. **R68-01 · A(낮음)**은 `-Cwd`를 바꾸고 상대 `-Log`를 넘길 때 실행기가 호출자 쪽의 다른 로그를 출력하는 결함이다.
- 타입 검사·린트·범위 `git diff --check` 통과. 단위 495건, 숨은 데스크톱의 VS Code 통합 단일 루트 114건(Windows에서 POSIX 전용 1건 건너뜀)·멀티루트 4건 통과. 파일 목록으로 패키징을 확인했다. 상세 `session_2026-12-01_057.md`.

### EV-030 갱신 — 재리뷰 #057 지적 R68-01~02 처리 (세션 #052, 2026-12-01, 재리뷰 없음)

- #057은 막는 지적 없음(낮음 2건) → Master 지시(「리뷰 통과하면 커밋 푸쉬」)에 따라 낮음 2건을 고친 뒤 재리뷰 없이 커밋 · push. 이 두 수정은 리뷰를 거치지 않았다.
- R68-02: `runGroup`의 중단 가지는 목록에 그룹이 남아 있을 때만 지우고 알림, 빈 그룹 성공 가지는 지우기 · 알림을 빼고(`finally`가 이미 함) 「ran N member(s)」만.
- R68-01: `scripts/run-hidden.ps1`이 상대 `-Log`를 호출 위치 기준 절대 경로로 바꿔 넘김(`Path.Combine` — 절대 경로는 그대로). 함께: 이어 쓴 명령(`a & b`)의 출력이 모두 로그로 가도록 명령을 괄호로 감쌈, Windows PowerShell 5가 BOM 없는 스크립트를 ANSI로 읽어 「·」가 깨져 ASCII만 쓰게 바꿈.
- 확인: 실행기 — 다른 `-Cwd` + 상대 로그에서 호출 폴더의 로그에 `one` · `two`가 다 남고 종료 코드 23 전달. tsc · eslint · `git diff --check` Pass, unit 495, 숨은 데스크톱 통합 단일 114 + 1 pending · 멀티 4.

## GitHub Actions CI 도입 · VS 경로 인코딩 (EV-031, 2026-12-01)

- ADR-028. `.github/workflows/ci.yml` — 모든 push · 수동 실행, `windows-latest`, Node 24. `check`(타입 · eslint · unit · 번들) · `integration`(실제 VS Code 단일 루트 · 멀티루트).
- 실행 46655742023(`81eefe7`, check만): 초록. 실행 46656035034(`ce9090d`, integration 추가): 통합 18건 실패 — 전부 VS 솔루션(MSBuild) 시험.
- **원인 1(시험)**: 러너 TEMP가 8.3 짧은 경로(`C:\Users\RUNNER~1`), MSBuild는 긴 경로를 돌려줌 → 같은 파일을 다른 문자열로 비교. 로컬에서 TEMP를 짧은 경로로 두고 재현(`dstool~1` vs `dstools-shortpath-check`) → 시험 기준 폴더를 `realpathSync.native`로 긴 경로화(`d4002ff`) → 같은 조건 VS 시험 37건 통과. 실행 46657327136: 실패 12건으로 줄어듦.
- **원인 2(제품 결함)**: 남은 12건은 한글 폴더(「보완」 · 「한글」)가 MSBuild `-getProperty` 콘솔 출력에서 `??`로 깨짐 → Run/Debug 경로가 없는 파일을 가리킴. 이 PC(MSBuild 18.12, ko-KR, 코드 페이지 949)는 `DOTNET_CLI_UI_LANGUAGE=en-US`로도, 949 밖 문자(태국 문자)로도 콘솔이 UTF-8이라 재현 불가 — 차이는 러너의 VS 2022 MSBuild 17(OEM 코드 페이지 출력)로 판단. 영어 Windows + VS 2022 사용자가 비ASCII 경로에서 겪는 결함.
- **처리(`e400d8b`)**: TargetPath를 `-getResultOutputFile`(UTF-8 파일)로 받고 읽은 뒤 지움. MSB1001(스위치 모름, 17.10 이전)이면 스위치 없이 다시(콘솔). TEMP가 MSBuild가 자르는 문자만 가진 폴더(R36-02)면 콘솔. 결과 파일은 응답 파일과 같은 폴더(`%TEMP%\devswitcher-vs`).
- 검증: unit 495(파일 답 · MSB1001 재시도 2건 추가), 로컬 통합 단일 110 + 1 pending · 멀티 4, 결과 파일 잔여 0. **실행 46659501459(`e400d8b`): check · integration 모두 초록** — 통합 단일 110 + 1 pending · 멀티 4, R30-02 · R28-01 · R38-01/05 등 한글 · 공백 · NBSP 시험이 러너에서 실제로 돎.
- 미확인: MSBuild 17.8 · 17.9 실물의 MSB1001 재시도(가짜 exec 단위 시험만), 러너 MSBuild의 정확한 버전(로그 미확인), 영어 Windows의 GUI 조작.

### EV-030 마감 — v1.5.1 게시 (세션 #052, 2026-12-02)

- Master 「릴리즈」. CHANGELOG `[Unreleased]` → `[1.5.1] - 2026-12-02`(Fixed 11 · Known issues 2), `docs/11_릴리즈노트.md` 2.1 v1.5.1 절 · `.cowork/07_delivery/release_note.md` 표 줄, `package.json` · lock 1.5.1. 릴리즈 커밋 `4695c85`.
- VSIX `release/devswitcher-tools-1.5.1.vsix` 15 파일 275.23 KB(281,834 bytes) — 안에 `scripts/` · 소스 없음, `extension/changelog.md`에 `[1.5.1]`, 번들에 `-getResultOutputFile`. 격리 확장 폴더 설치: `lim8603.devswitcher-tools@1.5.1`.
- 릴리즈 커밋 CI 실행 46678162963 초록(check · integration).
- main FF `d0e3a91..4695c85` push · 태그 `v1.5.1` push · GitHub Release https://github.com/lim8603/dot-tools/releases/tag/v1.5.1 (VSIX 281,834 bytes) · `vsce publish --packagePath` DONE 00:26 KST.
- Marketplace 갤러리 반영: `vsce show` 30초 간격 확인 — 00:34 KST에 1.5.1(게시 뒤 약 8분).
- 미확인: 실사용(Human) — 그룹 Stop · 디버그 Stop, 영어 Windows + VS 2022 비ASCII 경로.

## 그룹 멤버 시작 직전 의존 재확인 (EV-032, 세션 #058, 2026-12-02)

- TASK-080 · ADR-027 「이월 처리 — 멤버 시작 직전 의존 재확인」. 코드 `52dd0e0`(브랜치 `fix/group-dependency-recheck`, 미게시 · 미리뷰).
- 새 시험: 단위 2(`groupSequencer.test.ts` — 가는 길에 의존이 끝난 멤버는 시작하지 않고 그룹은 그 의존으로 실패 · 의존하지 않는 멤버의 끝에는 멈추지 않음), 통합 1(`stopDuringPrepare.test.ts` — 게이트 서비스 svc → 빌드 전 명령 1.5 s인 pre, pre1 도중 svc 종료).
- **수정 전 대조(오케스트레이터만 되돌림): 통합 실패** — `prepareInvocation, validateAction, build, prepareRun, run`이 두 번(pre도 빌드 · 실행). 수정 후 통과: run · build 각 한 번(svc만), `pre2` 없음, 오류 알림 한 번(「"svc" was ready, then ended」).
- 검증: tsc · eslint · `git diff --check` Pass, unit 497, 숨은 데스크톱 통합 단일 115 + 1 pending · 멀티 4(21:40~21:43 KST).
- 미확인: 디버그 멤버 경로의 실측(같은 `goOn`을 거치지만 이번 시험은 Run 멤버), CI 실행(push 전).

### EV-032 독립 리뷰 (세션 #059, 2026-12-02)

- 검토 범위 `5d9cc11..52645fa`, 코드 `52dd0e0`. 실제 VS Code 1.148.0에서 디버그 멤버의 첫 post-build 명령 도중, 그리고 디버그 설정 해석 도중 A가 종료되는 두 경계를 실측했다. 수정본은 다음 명령 및 디버그 시작을 차단했다. 기준은 두 경로에서 실제 js-debug를 시작했다가 해체했다. 진행 중이던 빌드·명령은 프로세스가 종료 결과를 반환할 때까지 실행됐다.
- **R70-01 · A(중간)**. 같은 멤버의 빌드 종료 코드 23과 post-build 비정상 종료가 의존 종료 보고로 대체됐다. 기준은 빌드·명령의 오류를 표시했다. 서로 다른 같은 층 멤버의 독립 실패와 의존 종료를 겹치게 하면 수정본은 두 오류를 각각 표시했다.
- **R70-02 · B(중간)**. 최종 확인 후 B의 spawn을 지연시키거나 B 준비 확인을 늦게 성공시키면 두 버전 모두 A 종료를 지목하고 B를 해체했다. B 준비 확인이 타임아웃되면 두 버전 모두 타임아웃까지 기다린 뒤 B만 실패로 지목했다.
- **R70-03 · B(낮음)**. `prepareInvocation`이 끝난 뒤 A 종료 및 캐시 무효화 조건에서 `validateAction`이 실제 CMake configure를 한 번 더 수행했다. 수정본은 그 뒤 B의 Run을 막았다. 캐시 무효화 시점은 하네스에서 통제했다.
- 타입 검사·린트·`git diff --check`·번들 및 시험 컴파일 통과. 단위 497건, 숨은 데스크톱 VS Code 통합 단일 루트 115건(Windows POSIX 전용 1건 건너뜀)·멀티루트 4건 통과. R70-01 조치 및 재검증까지 게시 보류 권고. 상세 `session_2026-12-02_059.md`.

### R70-01~03 처리 (세션 #060, 2026-12-03)

- 코드 `8d250e6` · ADR-027 「리뷰 #059 후속 — R70-01~03」. Master 「세 건 모두 고치고 재리뷰 요청해」.
- 새 시험: 단위 3(`groupSequencer.test.ts` — 준비 대기 중 의존 끝남 → 즉시 의존 지목 · 알림 없이 준비 실패 시 끝난 의존 지목 · 의존이 살아 있으면 종속 멤버 지목 그대로), 통합 4(`stopDuringPrepare.test.ts` — R70-01 빌드 종료 23 · R70-01 빌드 전 명령 실패(say.js 41) · R70-03 `prepareInvocation` 도중 의존 종료 · R70-02 실제 그룹: svc 게이트 → pre의 닫힌 포트 준비 확인(타임아웃 15 s) 중 svc 종료).
- **수정 전 대조(제품 세 파일만 `56ac041`로 되돌림)**: 단위 R70-02 둘 실패(의존이 살아 있을 때 시험은 통과 — 기존 동작 보존 확인). 통합 4건 모두 실패 — 빌드 · 명령 실패가 「svc: a member it depends on ended」로 덮임(R70-01 둘), `validateAction`까지 진행(R70-03), 14,861 ms 기다림(R70-02). 수정 후 4건 통과(R70-02 4.3 s 안, 「"svc" was ready, then ended」 한 번).
- 검증: tsc · eslint · `git diff --check` Pass, unit 500, 숨은 데스크톱 통합 단일 119 + 1 pending · 멀티 4(17:58~18:01 KST).
- 미확인: 디버그 멤버의 post-build 실패 경로(같은 `runBuildEvents`/`endedIt`를 거치나 시험은 빌드 전 명령), 실제 CMake 재configure 경로(R70-03은 가짜 어댑터의 단계 게이트로 확인), CI(push 전).

### EV-032 독립 재리뷰 (세션 #061, 2026-12-03)

- `56ac041..5f78545`(제품 `8d250e6`)에서 R70-01~03 원래 재현 해소를 확인했다. 실제 빌드와 그룹 Debug post-build 실패가 의존 종료와 겹쳐도 멤버 오류가 유지됐다. 같은 층의 별개 실패도 두 알림에 남았다. 단독 Run·Build의 pre-build 오류와 단독 Debug의 post-build 오류는 기준과 같았다. 실제 CMake 재configure는 검사 전 의존 재확인으로 차단됐다.
- 게이트 및 건너뛴 의존 종료에서 타임아웃을 기다리지 않고 해당 의존을 지목했다. `untilEnded` 직접 구독은 성공·실패·취소·의존 종료·즉시 종료 알림·거절에서 모두 해제됐다. **R72-01 · A(중간)**은 그룹 반환 뒤 건너뛴 종속 멤버의 HTTP 준비 확인이 계속 실행되는 회귀다. 1.25초 사이 누적 요청 1→4, B idle listener 1개 및 원래 B 프로세스 생존을 확인했다. 그룹 소유 프로브 정리 조치 및 재검증까지 통과 보류.
- 타입 검사·린트·번들 및 시험 컴파일·`git diff --check` 통과. 단위 500건, 숨은 데스크톱 VS Code 단일 루트 통합 119건(Windows POSIX 전용 1건 건너뜀)·멀티루트 4건 통과. 상세 `session_2026-12-03_061.md`.

### R72-01 처리 (세션 #060, 2026-12-03)

- 코드 `e7bb70b` · ADR-027 「재리뷰 #061 후속 — R72-01」(R70-01 절의 「취소 · Stop은 단계를 끊는다」 문구도 #061 대조대로 「보고 우선순위」로 정정). Master 「권고대로」.
- 멤버마다 준비 기다림에 자기 중단 장치(`linkedAbort` — 그룹 취소에 이어짐)를 두고, 해체(`MemberHandle.terminate`)가 그것을 끝낸다. 건너뛴 멤버는 프로그램을 두고 기다림만, 띄운 멤버는 프로그램 정지와 함께.
- 새 시험: 통합 1(`stopDuringPrepare.test.ts` — pre를 단독 Run으로 먼저 띄움 → 그룹이 pre를 건너뛰고 HTTP 503 게이트(타임아웃 15 s) 확인 중 svc 종료 → 그룹 반환 뒤 1.5 s 동안 요청 증가 없음 · pre 계속 실행 · pre 실행의 idle 리스너 0).
- **수정 전 대조(`groupOrchestrator.ts`만 `5f78545`로)**: 실패 — 그룹 반환 뒤 요청 1 → 4(#061 재현과 같음). 수정 후 통과.
- 검증: tsc · eslint · `git diff --check` Pass, unit 500, 숨은 데스크톱 통합 단일 120 + 1 pending · 멀티 4(19:21~19:24 KST).
- 미확인: 추적 불가 디버그 멤버의 기다림 종료(같은 장치를 거치나 시험 없음), CI(push 전).

### EV-032 독립 재리뷰 (세션 #062, 2026-12-03)

- `02332ff..0dd1188`(제품 `e7bb70b`). 실제 VS Code 1.148.0에서 그룹 반환 후 건너뛴 단독 B의 HTTP 요청 1→1, B idle listener 0, 원래 B 생존을 확인했다. 태그가 제거된 실제 js-debug B도 프로브만 멈췄다(2→2, 기준 2→5). R72-01 해소.
- 두 그룹이 B의 준비 결과를 공유하는 경로에서, 기다리는 쪽 Stop Group이 소유 그룹의 검사와 B에 영향을 주지 않았다. 소유 그룹이 실패하면 그 결과가 기다리는 쪽으로 전달됐다. 정상 완료, 의존 종료, Stop Group의 동작은 기준과 일치했다.
- **R74-01 · A(낮음)**. 멤버 준비 완료 뒤 `linkedAbort`의 부모 구독이 남는다. 12개 건너뛴 멤버의 준비가 끝나고 다음 층이 대기할 때 12개가 남았다(기준 0). 정상 반환 뒤 캡처한 신호에는 13개, 시작 중 Stop Group 뒤에는 0개였다. 실행 간 누적은 미검증. 후속 정리 항목으로 기록하고 기능 재리뷰 통과로 판단했다.
- 타입 검사·린트·번들 및 시험 컴파일·`git diff --check` 통과. 단위 500건, 숨은 데스크톱 VS Code 단일 루트 통합 120건(Windows POSIX 전용 1건 건너뜀)·멀티루트 4건 통과. CI 미검증. 상세 `session_2026-12-03_062.md`.

### R74-01 처리 · main 반영 (세션 #060, 2026-12-03)

- 코드 `1be27fb`. #062 「후속 정리」 낮음 지적 — #057의 R68 선례대로 고친 뒤 재리뷰 없이 반영.
- `linkedAbort`를 `readiness.ts`(vscode 무의존)로 옮기고 `settle()`을 더함. 준비 기다림이 끝나면(`gated` · 건너뛴 멤버의 `ready`가 정해지면) 그룹 취소 신호에서 리스너를 뗀다. `abort()`도 떼고 끝낸다.
- 새 시험: 단위 4(`readiness.test.ts` — 부모와 함께 끝남 · 혼자 끝나도 부모는 그대로이고 리스너 0 · 12개를 settle하면 리스너 12 → 0이고 이후 취소에 안 끝남 · 이미 취소된 부모 아래에서는 시작부터 끝남, `node:events` `getEventListeners`로 셈). 예전 장치에는 settle이 없어 같은 시험으로 대조할 수 없음.
- 검증: tsc · eslint · `git diff --check` Pass, unit 504, 숨은 데스크톱 통합 단일 120 + 1 pending · 멀티 4(19:32~19:34 KST).
- 미확인: CI(push 전).

### MS-025 마감 — v1.5.2 게시 (세션 #060, 2026-12-03)

- Master 「푸시하면 ci돌아가지? 그거 보고 배포하자」. 절차는 v1.5.1과 같음.
- main push `5d9cc11..331b565`(TASK-080 · 081 기록 포함) → CI 47093971187 초록(검사 · 통합, 20:19 KST).
- 릴리즈 커밋 `6e9ba59`: CHANGELOG `[1.5.2] - 2026-12-03`(Fixed 2 · Known issues 1 — v1.5.1 알려진 이슈 2건 해소), `docs/11_릴리즈노트.md` 2.1 v1.5.2 절(이후 절 번호 한 칸씩) · `.cowork/07_delivery/release_note.md` 표 · 버전 1.5.2. tsc · eslint · unit 504.
- VSIX `release/devswitcher-tools-1.5.2.vsix`(15파일 · 282,544 bytes), 격리 설치(`code --extensions-dir` 스크래치) `lim8603.devswitcher-tools@1.5.2` 인식.
- push `331b565..6e9ba59` → CI 47094855742 초록(20:26 KST) → 태그 `v1.5.2`(`6e9ba59`) · GitHub Release(`devswitcher-tools-1.5.2.vsix` 282,544 bytes) · Marketplace `vsce publish` DONE 20:27 · 갤러리 1.5.2 반영 20:33.
- 미확인: 실사용(Human) — 그룹 멤버의 의존 재확인 동작.

## coreclr 실행 표식 실측 (EV-033, 세션 #058, 2026-12-02)

- TASK-081 · v1.5.1 Known issue 1. 코드 변경 없음 — 실측만.
- 환경: VS Code 1.149.0(시험용 압축본) 숨은 데스크톱, 확장 폴더에 C# 2.160.4 · C# Dev Kit 3.40.215 · .NET Install Tool 3.2.0만, .NET SDK 11.0.100. 대상: `dotnet new console`(PID를 파일에 쓰고 60 s 대기). DevSwitcher 경로는 제품 모듈 그대로(`out/core` — AdapterRegistry · Orchestrator · GroupOrchestrator, 실제 dotnet 어댑터의 빌드 · `createDebugConfig`). 하네스는 저장소 밖(스크래치) + `out/measure-coreclr/`(gitignore), 커밋 안 함.
- **A. Debug**: coreclr 세션 구성에 `__devSwitcherLaunch` 표식이 남음(C# 확장의 구성 해석이 `hotReloadOnSave` · `justMyCode` 등 13개 키를 더하지만 표식은 지우지 않음). `launchedProjectOf` = 그 프로젝트, 「cannot tell which debug session」 경고 없음. 프로젝트 Stop → 세션 끝 · 디버기 프로세스 사라짐.
- **B. Restart**: VS Code가 coreclr 세션을 **같은 세션 id · 같은 표식**으로 다시 시작(시작 2회 · 끝 1회), 디버기 PID 바뀜 — debugpy · cppvsdbg와 같은 방식(R52-01). Restart 뒤에도 그 세션은 프로젝트의 것, 프로젝트 Stop → 새 디버기 · 옛 디버기 모두 사라짐, 활성 세션 없음.
- **C. 그룹 Debug 멤버**: 「started 1 member(s)」(추적 불가 아님), 세션 표식 있음. Stop Group → 디버기 사라짐, 「stopped run group」 한 번, 세션 끝 이벤트 뒤 그룹이 실행 목록에서 빠짐.
- 실행 3회: 1회째는 dotnet 어댑터의 필수 확장(C# Dev Kit)이 없어 「debug cancelled」 — 하네스 환경 문제, Dev Kit 추가 뒤 2 · 3회째 모두 통과. 3회째 A는 앞 실행이 남긴 PID 파일을 읽어 A의 PID 판정은 2회째 값을 씀(B · C는 파일을 지운 뒤라 유효).
- 결론: **coreclr도 표식이 남는다** — 실측한 디버거 6종(js-debug · CodeLLDB · debugpy · Delve · cppvsdbg · coreclr) 모두. v1.5.2 CHANGELOG에서 Known issue 1의 「coreclr is not measured yet」을 걷어 낸다(TASK-082). 표식을 지우는 구성 제공자가 있으면 추적 불가로 알리는 동작(R50-01)은 그대로 둔다.
- 미확인: Hot Reload 켠 상태 · C# Dev Kit 없이 C# 확장만 있는 구성(DevSwitcher는 Dev Kit을 요구) · 첨부(attach) 모드.

## CMake 트리 아래 손으로 만든 솔루션 (EV-034, 세션 #063, 2026-12-10) — TASK-088 / ADR-029

- 출처: Master 실사용 제보(v1.5.2, VS 2022 C++). 손 솔루션이 다른 도구가 만든 `CMakeCache.txt` 폴더 아래에 있어 목록에서 빠지고, 멤버가 단독 빌드되어 `$(SolutionName)` 기반 import가 빠짐.
- 실측: MSBuild 18 단독 빌드 `-getProperty` — `SolutionDir` = 프로젝트 폴더, `SolutionName` · `SolutionPath` = `*Undefined*`. CMake 4.4 생성 타깃 vcxproj(`fixtures/cmake/nested/build`)에는 `CMakeLists.txt` 규칙이 없고 `CMAKE_INTDIR=`가 있음.
- 수정 전 재현: 옛 컴파일본 `filterGeneratedManifests([손 sln, app, 생성물…], ['build'])` → `["app/app.vcxproj"]`(솔루션 빠짐). 새 통합 시험 `vsGeneratedTree.test.ts`를 옛 코드로 → 3 실패(솔루션 누락 · 프로젝트 직접 빌드 · 경고 없음).
- 수정 후: 같은 시험 3 통과 — 실제 VS Code `findFiles` → `listProjects`에서 손 솔루션 · 멤버 유지, 생성물(ALL_BUILD · ZERO_CHECK · 타깃 3 · CMakeFiles 2) 제외, 멤버 빌드가 `acme.sln /t:app`로 실제 MSBuild 성공(솔루션 이름 속성 시트 import), 단독 프로젝트 경고 1회.
- 전체: tsc · eslint 통과, unit 513, 통합 123 + 1 pending, 멀티루트 4(숨은 데스크톱).
- 미확인: 회사 레포 실사용 재확인(Human) · CI(push 전).

### EV-034 갱신 — 리뷰 #064 지적 R76-01~04 처리 (세션 #063, 2026-12-10)

- 리뷰 #064(Codex)가 `a700923`에서 R76-01~04를 재현(실제 CMake 4.4.4 · Ninja Multi-Config · MSBuild 18). Master 「리뷰 받고 다 고치고 커밋 푸시 하자」 — 재리뷰 없이 처리(R68 · R74 선례).
- 실측: 재구성 억제 트리의 ALL_BUILD · 명령 없는 사용자 정의 타깃에는 `NoUpgrade`만 있음. MSBuild 단독 `SolutionExt` = `.sln`, `SolutionFileName` = `*Undefined*`.
- 새 시험: unit 8(억제 트리 · 이름만 ALL_BUILD · 주석 · 대소문자 · 제너레이터 · 매크로 값), 통합 `vsGeneratedTree` 첫 시험에 Ninja 트리(손 솔루션 유지) · 솔루션 없는 억제 트리(전부 제외) 추가.
- 자체 발견: 첫 판 fixture가 `.gitignore`(`fixtures/**/build/`) 대상 — `fixtures/vs-generated/`로 옮겨 추적.
- 전체: tsc · eslint 통과, unit 521, 통합 123 + 1 pending, 멀티루트 4(숨은 데스크톱).
- 미확인: CI(push 뒤 확인) · 회사 레포 재확인(Human) · CMake 3.x 바이너리 · VS 2022 생성물(리뷰도 미확인).

## 폴더별 scan.exclude (EV-035, 세션 #063, 2026-12-10) — TASK-083 / D-27a

- 변경: 멀티루트에서 폴더 자신의 `devSwitcher.scan.exclude`는 그 폴더 안에만 적용. `planScan` — 공통(User + Workspace) 패턴은 전체 검색 1회, 자기 패턴이 있는 폴더만 `RelativePattern`으로 따로 검색하고 공통 검색에서 그 폴더 결과를 뺌. 단일 폴더 · 폴더 패턴 없음은 예전 glob 그대로 1회.
- 수정 전 재현: 멀티루트 fixture에 `alpha/ignored/package.json` 추가, beta가 `ignored` 제외 → 옛 `excludeGlob()` 검색 결과에 `alpha/ignored/package.json` 없음(1 실패).
- 수정 후: 멀티루트 6 통과(폴더 안에만 적용 · 레지스트리 스캔 · 결과 상한 1 검색). unit 527(+6 planScan — 검색 횟수 = 1 + 자기 패턴 있는 폴더 수).
- 전체: tsc · eslint 통과, 통합 123 + 1 pending, 멀티루트 6(숨은 데스크톱).
- 미확인: 검색 시간 실측(횟수로 대신) · 중첩 워크스페이스 폴더(한 폴더가 다른 폴더 안) · CI.

### EV-035 갱신 — 리뷰 #065 지적 R78-01 · R78-02 처리 (세션 #063, 2026-12-10)

- 리뷰 #065(Codex)가 `acb1a9b`에서 재현: R78-01 중첩 워크스페이스 폴더에서 안쪽 파일 중복 · 안쪽 제외 우회, R78-02 상한 검색의 공유 호출 무상한 · 큰 배열 전개 RangeError(모의 16만 건). Master 「리뷰 받고 다 고치고 커밋 푸시 하자」 — 재리뷰 없이 처리.
- 처리: 파일마다 가장 안쪽 소유 폴더(`getWorkspaceFolder`)를 맡은 검색의 결과만 받음(따로 검색하는 폴더 → 그 폴더 것만, 공유 → 따로 검색하지 않는 폴더 것만) + uri 중복 제거. 상한이 있으면 검색마다 남은 개수로 상한, 모이면 중단, 소유 검사로 모자라면 그 검색만 상한 없이 다시. 결과는 하나씩 넣음(전개 없음). 따로 검색할 폴더가 없으면 예전 `findFiles` 1회 그대로.
- 시험: 멀티루트에 중첩 폴더 시험 2(beta 안 폴더를 워크스페이스 폴더로 추가 · 자기 `inner-rule` 제외 → 한 번만 · 제외 적용 / 상한 2). 옛 `workspaceExclude.ts`로 1 실패(중복) → 새 코드 통과. 정리(워크스페이스 파일 복원 · 임시 폴더 재시도 삭제) 확인.
- 전체: tsc · eslint 통과, unit 527, 통합 123 + 1 pending, 멀티루트 8(숨은 데스크톱).
- 미확인: 16만 건 실제 디스크 시간 · 별칭/junction 폴더(리뷰도 미검증).
