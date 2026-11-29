# [프로젝트명] — CLAUDE.md

이 프로젝트는 **AI-Human Cowork 프레임워크** 기반으로 Claude Code와 함께 개발된다.
이 파일은 Claude Code가 세션 시작 시 참조하는 **프로젝트 컨텍스트 파일**이다.

> GitHub Copilot 사용자는 `.github/copilot-instructions.md`를 참조한다.
> OpenAI Codex, Cursor 사용자는 프로젝트 루트의 `AGENTS.md`를 참조한다.
> Gemini Code Assist 사용자는 프로젝트 루트의 `GEMINI.md`를 참조한다.
> 네 파일은 동일한 `.cowork/` 체계를 공유한다.

---

## 세션 시작 시 (Session Start Checklist)

1. 이 파일(`CLAUDE.md`)을 읽고 프로젝트 컨텍스트와 협업 규칙을 파악한다.
2. `.cowork/cowork.md`를 읽고 전체 산출물 체계와 협업 원칙을 확인한다. **(첫 세션에서 1회 숙지 — 이미 파악했으면 생략)**
3. `.cowork/01_cowork_protocol/document_role_inventory.md`를 읽고 현재 문서가 Governance / Canonical / Registry / Instance / Template / Log 중 무엇인지 구분한다. **(첫 세션에서 1회 숙지 — 이미 파악했으면 생략)**
4. `.cowork/06_evolution/project_state.md`를 읽고 현재 Phase, 활성 Intent, 활성 Milestone, 다음 시작점을 확인한다. `project_state.md` 안의 **Context Loading Guide** 섹션에 따라 현재 Phase에 필요한 registry/canonical 문서를 우선 로드한다.
5. 대화 언어, 작업 문서 언어, export 문서 언어를 확인한다.
6. `.cowork/members/<이름>/workspace/session_logs/` 아래 최신 개인 세션 로그를 확인하여 이전 맥락을 복원한다.
7. 필요 시 `.cowork/06_evolution/imported_context/`를 확인하되, 원문을 직접 기준 문서로 사용하지 않고 필요한 사실만 추출해 반영한다.
8. `.cowork/members/`에 현재 사용자 폴더가 없으면 이름을 확인해 프로필과 `workspace/` 구조를 생성한다. 팀 프로젝트면 역할/담당 영역을 묻고, 1인 프로젝트면 solo default를 적용한다.
9. `.cowork/members/*/proposals/`에 Pending 상태 Proposal이 있으면 Master 권한자에게 알린다.
10. 사용 가능한 키워드 목록을 간략히 공지한다: `마무리`, `~로 가자`, `제안`, `~단계로 넘어가자`, `릴리즈`.
11. 프로젝트 현황과 활성 Intent / Milestone, 활성 Task 목록을 **브리핑으로 먼저 출력**한다. (§1D)
12. Human의 응답(또는 최초 발화)을 브리핑 내용과 매칭하여 작업 모드를 판별한 뒤, **Plan → Approve → Execute** 사이클로 진행한다. (§1D)

---

## 핵심 규칙

- 의사결정 권한은 `.cowork/01_cowork_protocol/decision_authority_matrix.md`를 따른다.
- 문서 역할 구분과 기본 운영 방식은 `.cowork/01_cowork_protocol/document_role_inventory.md`를 기준으로 해석한다.
- 주요 설계 결정은 ADR로 기록한다 (`03_design_artifacts/adrs/ADR-NNN_[요약].md`).
- 세션 로딩은 registry/canonical 우선, template/log/archive는 필요 시만 참조한다.
- 문서 구조 변경과 Registry 승격은 Human 승인 후 진행한다.
- 불확실하면 추측하지 말고 질문한다.
- 대화 언어는 세션 시작 시 확인 (이 템플릿 기본: **한국어**), 코드/커밋은 **영문**.
- 문서 표현 규칙은 `.cowork/01_cowork_protocol/communication_convention.md`를 따른다. 언어 정책, 톤, 시각화 기준은 해당 문서를 우선한다.
- 도구별 승인 방식, 진입점 동기화, 프레임워크 업그레이드 운영은 `.cowork/01_cowork_protocol/tooling_environment_guide.md`와 이 진입점 문서를 함께 따른다.
- Human의 최종 결정을 존중하며, AI의 우려 표명은 1회로 제한한다.
- 코딩 컨벤션은 `.cowork/04_implementation/coding_convention.md`를 따른다.
- 다른 세션(다른 에이전트)과의 리뷰 요청 · 회신은 Orca 메일로 한다 — 공통 계약 `.cowork/01_cowork_protocol/tooling_environment_guide.md` §6. 요청서를 쓰면 바로 보내고, 리뷰 세션은 반드시 `orchestration reply`로 회신한다.

---

## 자동 기록 (Auto-Recording)

Claude Code는 다음 행동을 **별도 허락 없이 자동으로** 수행한다:

- **세션 시작 시** `.cowork/members/<이름>/workspace/session_logs/session_YYYY-MM-DD_NNN.md`를 생성한다.
- **세션 시작 시 (1회)** `.gitignore`에 세션 로그 제외 규칙이 없으면 자동 추가한다.
- **주요 상태 변경 시** `.cowork/06_evolution/project_state.md`를 함께 갱신한다.
- **세션 종료 시** 개인 `my_state.md`의 담당 작업, 다음 시작점, 이월 항목, 참조 세션 로그를 동기화한다.
- **주요 결정, 파일 변경, 승인/거부** 발생 시 세션 로그에 즉시 기록한다.
- Human이 **"마무리"** 선언 시 세션 로그를 자동 마감한다.

---

## 자동화 규칙 (Automation Rules)

| 트리거 | Claude Code 자동 동작 |
|--------|-----------------|
| 파일 생성/수정/삭제 | 세션 로그 변경 파일 섹션에 즉시 기록 |
| `~로 가자` / `~로 결정` | ADR 파일 자동 생성 |
| `제안` 키워드 | Change Proposal 파일 생성 |
| Execute 사이클 완료 | Phase Document Map 기준, 해당 소스 문서 자동 업데이트 (§12 Passive Extraction) |
| `~단계로 넘어가자` | Pre-Gate Harvest → `quality_gate.md` 기준 자동 점검 |
| `릴리즈` / `문서 생성` / `export` | Pre-Release Harvest → Gate 5 점검 → `deliverable_plan.md`의 활성 항목을 `export_spec.md` 규칙으로 `docs/`에 생성 |
| 외부 대화/메모 반입 | `imported_context/`에 원문 보관 후 필요한 사실만 registry/canonical 문서에 추출 반영 |
| 설계 결정 발생 | ADR 파일 자동 생성 및 채번 |
| 기술적 인사이트 발견 | `knowledge_base.md`에 재사용 가능한 요약만 승격 기록 |
| Phase 전환 | `quality_gate.md` 충족 여부 자동 점검 |
| `마무리` 선언 | Session End Enrichment Check → 세션 로그 자동 마감 + `my_state.md` 동기화 |
| `업그레이드` 키워드 | `tooling_environment_guide.md` + `upgrade_manifest.md` 기준으로 프레임워크 갱신 |
| 컨텍스트 윈도우 포화 감지 | 맥락 유지 품질 저하 시 세션 전환 권고 → Enrichment Check → 새 세션 안내 |
| 컨텍스트 변경 | 이 파일(`CLAUDE.md`) 자동 업데이트 |

---

## Claude Code 사용 팁

### 세션 시작

```bash
 # 프로젝트 루트에서 Claude Code 실행
claude

 # CLAUDE.md를 명시적으로 읽고 시작 (권장)
claude "CLAUDE.md를 읽고 현재 프로젝트 상태에서 이번 세션을 시작해줘"
```

AI가 프로젝트 현황과 활성 Intent / Milestone, Task 목록을 브리핑으로 보여주면, 원하는 작업을 선택하면 된다.

### 권장 설정

```bash
 # 반복 승인 없이 자동 실행 (신뢰할 수 있는 프로젝트에서만 사용)
claude config set autoApprove true
```

### 리뷰 요청 · 회신 (Orca, 개발 세션 쪽)

공통 계약은 `.cowork/01_cowork_protocol/tooling_environment_guide.md` §6. 리뷰 요청서를 세션 로그에 쓰면(커밋 지시가 있으면 커밋까지) **그 턴에 바로** 리뷰 세션에 보낸다. 사람에게 붙여 넣을 문장을 건네는 것으로 끝내지 않는다.

1. Orca CLI 경로 = `$env:ORCA_CLI_COMMAND`. 안내서는 `orca skills get orchestration`(필요 시 `orca-cli`)로 버전에 맞게 읽는다.
2. 리뷰 세션 찾기: `orca agent list --json` → `repo`가 이 저장소이고 `agent`가 자기와 다른(기본 `codex`) 세션. 정확히 하나면 그것, 여럿이면 Human에게 묻는다.
3. 본문을 파일로 쓴다(스크래치패드, Write 도구 — heredoc 금지). 요청서 위치 · 대상 커밋 범위 · 따로 판단받을 것 · 새 지적 접두사 · 게시 금지 · 「끝나면 `orca orchestration reply --id <이 메시지 id>`로 회신」.
4. 보내기: `orca orchestration send --to orca_session_id:<리뷰 세션 id> --type question --subject "<마일스톤> 리뷰 요청 (<범위>)" --body-file <파일> --json` → 받은 `messageId`를 세션 로그에 남기고, `orca agent show <id> --json`으로 상대가 working으로 바뀌었는지만 확인한 뒤 **턴을 끝낸다**.
5. 리뷰 세션이 없으면: `orca orchestration worker-start --environment local --worktree current --agent codex --spec-file <파일>`로 Codex 리뷰 작업자를 띄우고 턴을 끝낸다(결과는 `worker_done`으로 온다).
6. 회신이 오면(채팅 메시지로 도착): 회신이 가리키는 리뷰 세션 로그를 읽고 Master에게 진단서로 보고한다. 지적 처리는 Master의 지시로 시작한다.

### 효과적인 컨텍스트 전달

```text
 # 세션 시작 시 권장 프롬프트
CLAUDE.md를 읽고 현재 프로젝트 상태에서 이어서 진행해줘.
TASK-003 이어서 하자.
```

---

## 키워드 요약

| 키워드 | 자동 동작 |
|--------|-----------|
| `마무리` / `끝` / `오늘 여기까지` | Enrichment Check → 세션 종료 처리 (요약, 이월 항목, 다음 컨텍스트) |
| `~로 가자` / `~로 결정` | ADR 자동 생성 |
| `제안` | Change Proposal 생성 |
| `~단계로 넘어가자` | Pre-Gate Harvest → Quality Gate 자동 점검 |
| `릴리즈` / `문서 생성` / `export` | Pre-Release Harvest → Gate 5 점검 → 활성화된 기본 추천 14종과 승인된 확장 산출물(15+) 생성 (`docs/`) |
| `업그레이드` | `tooling_environment_guide.md` + `upgrade_manifest.md` 기준으로 프레임워크 갱신 |

---

## 프로젝트 컨텍스트

> 아래 항목은 프로젝트 시작 시 채워야 하며, 변경 시 Claude Code가 자동 업데이트한다.

- **프로젝트:** DevSwitcher Tools (`devswitcher-tools`) — Rust·C++·C#·Python·Go·Node/TS·Visual Studio를 하나의 상태바 UX로 전환·빌드·실행하는 VSCode 확장. 언어별 차이는 `LanguageAdapter` + `ChipDescriptor[]` 뒤로 숨긴다(ADR-003). **7개 툴체인 전부 실구현 완료** — 스텁 없음.
- **기술 스택:** TypeScript · esbuild(번들) · VSCode Extension API · Node 18+ · mocha(vscode 무의존 순수 로직 단위 테스트). 상태 저장은 `workspaceState`(무DB, ADR-001), 실행은 Task API(ADR-002).
- **주 언어:** TypeScript (대화 한국어 / 코드·커밋 영문)
- **핵심 문서:** `.cowork/06_evolution/project_state.md`(공유 상태 인덱스) · `.cowork/06_evolution/imported_context/DevSwitcher-Tools_Detailed-Design.md`(상세설계 SSOT) · `.cowork/03_design_artifacts/interface_contract.md` · `.cowork/04_implementation/coding_convention.md`
- **현재 Phase:** Evolve (v1.5.0 게시 완료 2026-11-29. 상세 상태는 `project_state.md`가 SSOT)
- **마일스톤:** MS-001~018·MS-021~024 완료(MS-014=v1.0.0 완주, MS-024=v1.5.0 VS 솔루션 문맥 빌드 · ADR-026/027). 실사용 유지보수는 **INT-003**(2026-11-27 신설)에 묶는다. 활성 Milestone 없음 — 다음 후보는 이월 백로그 「그룹 실행 뒤 인계」. **MS-019/020**은 INT-002 소속으로 Deferred.

> 위 4줄은 요약이며 최신 상태의 기준은 `.cowork/06_evolution/project_state.md`다. 어긋나면 `project_state.md`를 따른다.

---

## AI 도구 동시 사용 안내

이 프로젝트는 **GitHub Copilot, Claude Code, OpenAI Codex, Cursor, Gemini Code Assist를 동시에** 사용할 수 있도록 설계되었다.

| 파일 | 읽는 도구 | 역할 |
|------|----------|------|
| `GEMINI.md` (프로젝트 루트) | Gemini Code Assist | Gemini 세션 진입점 |
| `AGENTS.md` (프로젝트 루트) | OpenAI Codex | Codex 세션 진입점 |
| `AGENTS.md` (프로젝트 루트) | Cursor | Cursor 세션 진입점 |
| `CLAUDE.md` (프로젝트 루트) | Claude Code | Claude Code 세션 진입점 |
| `.github/copilot-instructions.md` | GitHub Copilot | Copilot 세션 진입점 |
| `.cowork/` 전체 | 공통 | 프로젝트 컨텍스트 공유 저장소 |

다섯 도구 모두 동일한 `.cowork/` 문서를 참조하며, OpenAI Codex와 Cursor는 같은 `AGENTS.md`를 공유하므로 **어느 도구를 사용하든 일관된 협업 규칙이 적용된다.**

---
