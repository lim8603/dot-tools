# ADR-029 — VS 생성물 판정은 파일 내용으로, 솔루션 밖 단독 빌드는 경고

## ADR ID
`ADR-029`

## 제목
`CMakeCache.txt`가 있는 폴더 아래의 `.sln` · `.slnx` · `.vcxproj`는 위치가 아니라 **파일 내용**으로 CMake 생성물인지 판정한다. 생성물만 빼고, 같은 폴더 아래 손으로 만든 솔루션 · 프로젝트는 남긴다. 솔루션 매크로를 쓰는 프로젝트가 소속 솔루션 없이 빌드되면 **경고한다(막지 않는다).**

## 상태
`Accepted` — Master 결정(2026-12-10, 세션 #063): 실사용 제보를 패치 대신 MS-026에 포함, TASK-088로 착수. 판정 표식은 CMake 4.4 · VS 18 실제 생성물(`fixtures/cmake/nested/build`)과 MSBuild 18 실측으로 정했다.

## 날짜
2026-12-10

---

## Context (맥락)

실사용 제보(v1.5.2, VS 2022 C++, 회사 레포): 손으로 만든 솔루션이 `build\vs12\` 아래에 있고, 멤버 `.vcxproj`는 다른 폴더에 있었다. 다른 도구(CMake Tools의 자동 구성, 로컬 설정이 `cmake.sourceDirectory`만 지정)가 외부 라이브러리를 `build\`에 구성하며 `CMakeCache.txt`를 만들었다.

- ADR-021의 판정은 「마커 폴더 아래 매니페스트는 전부 CMake 생성물」이었다. 그래서 손으로 만든 솔루션이 통째로 목록에서 빠졌다.
- 소속 솔루션을 잃은 멤버는 단독 루트가 되어 프로젝트 파일을 직접 빌드했다. ADR-026이 막으려던 바로 그 경로다.
- 실측(MSBuild 18, 2026-12-10): 솔루션 없이 빌드하면 `$(SolutionDir)` = 프로젝트 폴더, `$(SolutionName)` · `$(SolutionPath)` = `*Undefined*`. 솔루션 이름으로 고른 속성 시트 import가 조용히 빠지고, 빈 전처리 정의로 C2365 · C2059 연쇄 오류가 났다. Master가 같은 솔루션을 `msbuild <sln> /t:<프로젝트>`로 빌드하면 성공함을 확인했다.
- 솔루션과 프로젝트의 폴더가 다른 것 자체는 원인이 아니다. 솔루션 참조(`..\..\app\app.vcxproj`)는 `resolveSlnRef`가 풀어 멤버로 묶는다.

## Decision (결정)

1. **마커는 「어디를 볼지」만 정한다.** 마커 폴더(및 하위) 밖의 매니페스트는 지금처럼 읽지 않고 남긴다.
2. **마커 아래는 내용으로 판정한다** (`filterGeneratedManifests`, 순수 함수 · 읽기 함수 주입):
   - 경로에 `CMakeFiles` 폴더가 있으면 뺀다(컴파일러 식별용 `CompilerIdCXX.vcxproj` · `VCTargetsPath.vcxproj`).
   - **솔루션**: 멤버에 `ALL_BUILD` 프로젝트가 있으면 생성물이다. VS 제너레이터는 `project()` 폴더마다 ALL_BUILD를 만든다(`CMAKE_SUPPRESS_REGENERATION`은 ZERO_CHECK만 없앤다). 생성 솔루션이 나열한 `.vcxproj`는 **읽지 않고** 함께 뺀다(큰 트리의 읽기 비용).
   - **그 밖의 `.vcxproj`**: 내용에 `CMAKE_INTDIR=`(컴파일되는 모든 타깃) · `generate.stamp` · `ZERO_CHECK` · `CMakeFiles\` 경로(사용자 정의 · INSTALL 타깃의 규칙 파일)가 있으면 생성물이다. 실측: CMake 4.4가 만든 타깃 `.vcxproj`에는 `CMakeLists.txt` 빌드 규칙이 없다 — 그래서 그 표식은 쓰지 않는다. (리뷰 #064 후속: `NoUpgrade` 표식 추가 · 주석 제외 · VS 제너레이터 트리만 — 아래 절.)
   - 읽지 못한 파일은 남긴다(목록 단계의 자기 읽기가 다시 건너뛴다).
   - 대소문자 무시(Windows)는 분류와 같다(R28-06).
3. **솔루션 밖 단독 빌드 경고** (`standaloneReason`, `prepareInvocation`): 어느 솔루션에도 속하지 않은 `.vcxproj`가 파일 안에서 `$(SolutionDir|Name|Path|FileName|Ext)`를 쓰면, Build · Run · Debug 전에 세션당 한 번 경고한다. 문구는 실측값(프로젝트 폴더 · `*Undefined*`)과 확인할 곳(솔루션이 워크스페이스 안에 있는지, `devSwitcher.scan.exclude`)을 말한다. 기존 「솔루션 경유 불가」 경고(`fallbackReason`)와 같은 장치를 쓴다.
   - 막지 않는 이유: 솔루션 없이 쓰려고 만든 프로젝트도 `$(SolutionDir)`를 쓴다(그때 MSBuild가 프로젝트 폴더로 채우는 것을 기대한다). 빌드 결과를 확장이 판단할 수 없다.
   - 속성 시트(`.props`) 안에서만 쓰는 매크로는 보지 않는다. 프로젝트 파일 자신이 쓰는 것만 본다.
4. **.NET은 TASK-085에서 같은 규칙을 적용할지 정한다.** 「솔루션 매크로를 쓰는 프로젝트가 솔루션 없이 빌드되면 경고」는 언어와 무관한 원칙으로 둔다. .NET은 `.sln`을 다루지 않는 결정(MS-010)이 있어, 솔루션 경유 빌드 여부와 함께 그 Task의 결정으로 남긴다.

## 리뷰 #064 후속 (세션 #063, 2026-12-10)

Master 「리뷰 받고 다 고치고 커밋 푸시 하자」. R76-01~04를 모두 고쳤다. 결정 1~4의 방향은 그대로이고, 판정 표식을 실측대로 고쳤다.

- **R76-01 — 이름 하나 · 주석으로 손 파일을 빼던 것.**
  - 마커는 **Visual Studio 제너레이터 트리만** 쓴다. `CMakeCache.txt`의 `CMAKE_GENERATOR:INTERNAL`이 `Visual Studio …`가 아니면(Ninja · Makefiles) 그 아래는 판정하지 않는다. 캐시를 읽지 못하거나 줄이 없으면 VS로 보고 내용 판정에 맡긴다.
  - 솔루션의 ALL_BUILD 멤버를 스캔이 찾았으면 **그 파일 내용**이 CMake 생성물일 때만 솔루션을 생성물로 본다. 찾지 못했을 때만 이름으로 본다.
  - 프로젝트 표식과 매크로 판정은 XML 주석을 지운 뒤에 한다(MSBuild가 읽는 것만).
- **R76-02 — 재구성 억제 트리의 솔루션이 스캔에 없을 때.** 실측(CMake 4.4.4 · VS 18): `CMAKE_SUPPRESS_REGENERATION ON`이면 ALL_BUILD와 명령 없는 사용자 정의 타깃에 기존 표식(`CMAKE_INTDIR=` · `generate.stamp` · `ZERO_CHECK` · `CMakeFiles\`)이 하나도 없다. CMake가 VS 제너레이터의 모든 프로젝트에 쓰는 **`<VCProjectUpgraderObjectName>NoUpgrade`**를 첫 표식으로 더했다. Visual Studio는 이 속성을 쓰지 않는다. 기존 표식은 다른 CMake 버전을 위해 남긴다.
- **R76-03 — 경고 문구.** 실측(MSBuild 18): 솔루션 밖에서 `SolutionExt` = `.sln`, `SolutionFileName` = `*Undefined*`. 경고는 쓰인 매크로마다 실제 값을 적는다(`$(SolutionDir) = the project's folder` 등).
- **R76-04 — 대소문자.** 생성 솔루션의 멤버 참조도 분류와 같은 규칙으로 찾는다. 정확한 철자가 먼저이고, 없을 때만 대소문자를 무시해 하나뿐인 파일을 쓴다(R30-08).
- **읽기 · 메모리(리뷰 항목 4).** 버린 파일의 내용은 결과에 남기지 않는다. 솔루션은 한 번만 파싱한다. 생성 솔루션이 보이면 읽는 것은 솔루션과 그 ALL_BUILD 두 개다. 솔루션이 스캔에서 숨겨진 생성 트리는 프로젝트 수만큼 읽는다. 그 경우는 받아들인다(설정이 솔루션만 숨긴 드문 경우다).
- **자체 발견 — 시험 fixture가 git에 없었다.** 첫 판의 시험이 읽던 `fixtures/cmake/nested/build`는 `.gitignore`(`fixtures/**/build/`) 대상이다. CI 설정에 CMake 단계가 없으므로, CI에서는 파일을 찾지 못해 실패할 상태였다(CI 실행으로 확인하지는 않음, push 전이라 영향 없음). 실제 생성물을 `fixtures/vs-generated/`(default · suppressed · 생성기 줄만 남긴 캐시)로 옮겨 추적한다.

## Alternatives (대안)

| 대안 | 기각 이유 |
|---|---|
| 폴더 판정 유지 + 「이 폴더는 제외하지 말라」 설정 | 사용자가 원인을 알아야 쓸 수 있다. 이번 제보도 원인을 찾는 데 시간이 걸렸다 |
| `CMakeCache.txt`의 `CMAKE_GENERATOR`로 트리 소유를 판정 | 생성기가 VS여도 같은 트리 안에 손으로 만든 솔루션이 있을 수 있다(이번 제보). 트리 단위 판정은 같은 결함을 남긴다 |
| 솔루션 소속을 먼저 매핑하고, 손 솔루션이 가리키는 프로젝트만 살리기 | 손 솔루션 자체가 마커 아래에 있으면 그것이 손으로 만든 것인지부터 알아야 한다. 결국 내용 판정이 필요하다 |
| 솔루션 매크로를 쓰는 단독 빌드를 막기 | 3의 「막지 않는 이유」 |

## Consequences (결과)

- 손으로 만든 솔루션이 CMake 트리 안에 있어도 목록에 남고, 멤버는 솔루션을 거쳐 빌드된다(ADR-026).
- 워크스페이스 루트가 마커여도 전부 사라지지 않는다. 생성물만 빠진다.
- 스캔마다 마커 아래의 솔루션과 「생성 솔루션이 나열하지 않은」 `.vcxproj`를 읽는다. 생성 트리의 프로젝트는 대부분 생성 솔루션의 멤버라 읽지 않는다(단위 시험이 「솔루션만 읽음」을 지킨다).
- 손으로 만든 `.vcxproj`가 마커 아래에 있으면서 `CMAKE_INTDIR=` 등 CMake 표식을 쓰면 생성물로 보고 뺀다. 드문 경우로 받아들인다.
- ADR-021 「감지·제외」의 「마커 폴더(및 하위) 매니페스트는 전부 제외」를 이 결정이 대체한다.

## 검증

- 단위: 실제 CMake 생성물 fixture + 손 솔루션(`build/vs12/`, 멤버는 밖)으로 판정 · 분류(멤버가 손 솔루션의 sub), 생성 트리 전체 제외와 읽기 범위, 루트 마커, 대소문자.
- 통합(실제 VS Code · MSBuild): 워크스페이스에 같은 모양을 만들어 `findFiles` → `listProjects` → 멤버 빌드가 솔루션 경유로 성공, 단독 프로젝트 경고 1회. **고치기 전 코드에서 3건 모두 실패**(솔루션 누락 · 단독 빌드 · 경고 없음) → 고친 뒤 통과.

## 관련

- ADR-021(VS 어댑터) · ADR-026(솔루션 멤버는 솔루션 경유) · ADR-019(부모 · 자식 모델)
- MS-026 · TASK-088 · (TASK-085) · INT-003
