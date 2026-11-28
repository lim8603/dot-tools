# ADR-026 — VS 솔루션 멤버 프로젝트는 솔루션을 거쳐 빌드한다

## ADR ID
`ADR-026`

## 제목
솔루션에 속한 `.vcxproj`의 빌드 · Clean은 그 솔루션을 거쳐 실행한다(`MSBuild <sln> -t:<프로젝트 타깃>`). 멤버의 구성 · 플랫폼 칩은 솔루션 기준으로 보인다. MSBuild가 솔루션을 거쳐 답하지 못하는 실행 경로 계산만 솔루션 문맥(구성 대응 + 솔루션 매크로)을 재현해 프로젝트를 직접 평가한다. 사용자는 설정 페이지에서 MSBuild 속성을 자유롭게 더할 수 있다.

## 상태
`Accepted` — 방향은 Human 결정(2026-11-27, 세션 #025). 타깃 이름 규칙 · `.slnx` 대응 · 빌드 제외 구성의 동작은 TASK-074 실측으로 정했다(아래 「실측 결과」).

## 날짜
2026-11-27

---

## Context (맥락)

실사용 제보(v1.4.0, VS 2022): 솔루션 멤버 `.vcxproj`를 고르면 확장이 프로젝트 파일을 직접 빌드한다. 현업 프로젝트는 솔루션을 거칠 때만 정의되는 값에 기댄다.
- `$(SolutionName)`이 비면 `PropertySheet.user.$(SolutionName).props` 조건부 import가 조용히 빠진다. 그 결과 전처리 정의가 빈 값이 되어 C4003 → C2220/C2059로 실패한다.
- `$(SolutionDir)`이 비면 OutDir과 라이브러리 경로가 어긋나 LNK1104로 실패한다.

**같은 원인의 세 번째 증상이다.** ADR-021(v1.2)은 멤버 빌드에 `/p:SolutionDir`를 흉내 내 넣었고, v1.4(R-4)는 Win32 ↔ x86 이름 차이를 따로 맞췄다. 원인은 하나다. Visual Studio는 프로젝트 하나를 빌드할 때도 언제나 솔루션 문맥에서 빌드하는데, 이 확장은 솔루션 밖에서 빌드하고 솔루션이 주는 값을 하나씩 흉내 냈다.

실측(MSBuild 18, 2026-11-27):
- `msbuild x.sln`이 각 프로젝트에 넘기는 값(생성된 metaproj의 `Properties=`): `BuildingSolutionFile=true` · `CurrentSolutionConfigurationContents` · `SolutionDir` · `SolutionExt` · `SolutionFileName` · `SolutionName` · `SolutionPath`. 구성 · 플랫폼은 솔루션 구성표(`ProjectConfigurationPlatforms`)로 프로젝트 이름에 대응된다(x86 → Win32).
- `MSBuild demo.sln -t:app`은 app과 그 의존 lib만 빌드한다. VS의 「프로젝트 빌드」와 같다.
- `-getTargetResult` · `-getProperty`는 솔루션에 걸 수 없다(MSB1063). 실행 경로는 솔루션을 거쳐 얻을 수 없다.

## Decision (결정)

1. **멤버 빌드 · Clean = 솔루션 경유.** `MSBuild <sln> -t:<타깃> /p:Configuration=<솔루션 구성> /p:Platform=<솔루션 플랫폼> /m`, Clean은 `-t:<타깃>:Clean`. 타깃 이름은 MSBuild 자신의 규칙(metaproj가 만드는 이름)을 따른다. 솔루션 루트 · 솔루션 밖 단독 `.vcxproj`의 빌드는 지금 그대로다.
2. **멤버 칩 = 솔루션 기준.** 멤버의 Configuration · Platform 칩은 솔루션의 구성 · 플랫폼 목록을 보인다(VS 구성 관리자와 같다). R-4의 `solutionPlatformFor`(Win32 ↔ x86 추측)는 솔루션 구성표를 읽는 대응으로 대체된다.
3. **실행 경로 = 솔루션 문맥 재현 평가.** MSBuild가 솔루션을 거쳐 답하지 않으므로 `.vcxproj`를 직접 `-getProperty:TargetPath`로 평가하되, (a) 솔루션 구성표가 대응한 프로젝트 구성 · 플랫폼과 (b) 솔루션 매크로 다섯(`SolutionDir/Ext/FileName/Name/Path`)을 넘긴다. **흉내가 남는 곳은 여기 하나다.** 통합 테스트가 「평가한 경로 = 솔루션 경유 빌드가 실제로 쓴 파일」을 지킨다.
4. **저장 선택 이전 = 칩 항목 별칭.** 이미 저장된 멤버의 값(프로젝트 이름, 예: Win32)은 솔루션 이름(x86)으로 옮긴다. 옮기지 않으면 reconcile이 목록에 없는 값을 버려 기본값(x64)으로 조용히 바뀐다. 방법은 어댑터 무지(INV-2)를 지키는 일반 장치다. `ChipItem.aliases`(선택 필드)로 칩 항목이 「예전 id」를 선언하면, reconcile은 그 값을 버리지 않고 항목 id로 바꿔 저장한다. VS 멤버는 구성표에서 **하나의 솔루션 이름에서만** 오는 프로젝트 이름을 별칭으로 낸다(여럿에서 오면 별칭 없음 → 지금처럼 기본값). ADR-025처럼 별도 이전 단계를 두지 않는 이유: 이 값은 어댑터만 아는 대응이라 코어 이전 단계에 넣으면 코어가 VS를 알아야 한다.
5. **탈출구: MSBuild 속성 자유 입력.** VS 설정 페이지 Compiler 칸에 `Name=Value` 목록(`stringList`)을 둔다. 빌드 · Clean · 실행 경로 평가에 맨 뒤 `/p:`로 붙어 앞의 값을 덮을 수 있다. 환경 변수를 속성으로 읽는 MSBuild 특성상 환경 변수 용도도 여기서 된다.

## 실측 결과 (TASK-074, MSBuild 18, 2026-11-27)

`MSBuildEmitSolution=1`로 metaproj를 내보내 읽었다. 단위 테스트 `vsSolution.test.ts`의 기댓값이 이 실측값이다.

- **타깃 이름** = 솔루션 폴더 경로 + 프로젝트 이름을 `\`로 잇는다. 각 부분에서 `' @ $ % ; . ( )`는 `_`로 바꾸고, 나머지(공백 `, + # ! [ ] { } ~ &`)는 그대로 둔다. 예: `Libs\My_Lib`, `Libs\Inner\Core`, `Foo Bar_x_`, `Ext_Libs _v2_\Core`. Clean은 `<타깃>:Clean`.
- **같은 이름 프로젝트**: 다른 폴더면 경로로 갈린다(`app` · `Tools\app`). `.slnx`는 같은 폴더의 같은 이름을 파일 자체가 거부한다.
- **쉼표**: 치환되지 않는데 `/t:`가 쉼표로 타깃을 나눈다. 이름에 쉼표가 든 멤버는 지정할 수 없다 → 이 멤버만 직접 빌드(솔루션 매크로 주입)로 되돌린다.
- **`.slnx` 이름** = 파일 이름(확장자 제외), `DisplayName`이 있으면 그것. 폴더는 `<Folder Name="/a/b/">` 경로.
- **`.slnx` 대응**: 규칙 없으면 vcxproj 기본(x86 → Win32, Any CPU → x64, 나머지·구성은 같은 이름). 구성 · 플랫폼을 선언하지 않으면 `Debug|Any CPU` · `Release|Any CPU`. 규칙(`BuildType` · `Platform` · `Build`)은 순서와 무관하게 **더 구체적인 규칙**이 이기고, 동점이면 구성을 지정한 규칙이 플랫폼을 지정한 규칙을 이긴다. `Solution`이 없는 규칙은 `*|*`.
- **빌드 제외 멤버**(구성표 `Build.0` 없음 · `.slnx` `Build Project="false"`)를 `/t:`로 지정하면 다른 프로젝트들이 「대상 없음」(MSB4057)으로 실패한다 → 빌드 · Clean 전에 「이 솔루션 구성에서는 빌드하지 않는 프로젝트」라고 알리고 멈춘다(VS도 이 경우 건너뛴다).

## 리뷰 후속 실측과 보완 (세션 #028, 2026-11-28, MSBuild 18.12)

세션 #026 코드 리뷰(R26-01~10)를 처리하며 다시 쟀다. 결정 1~5는 그대로다. 결정 3의 「재현」 범위만 실측대로 넓혔다.

- **예약 이름**: 고유 이름 전체가 `Build` · `Clean` · `Rebuild` · `Publish`(대소문자 무관)이면 MSBuild가 `Solution:<이름>`으로 바꾼다. Clean은 `Solution:<이름>:Clean`이다. 폴더 안(`Libs\Build`)은 그대로다. `.sln` · `.slnx`가 같다.
- **솔루션 자체 타깃과 겹치는 이름**(`Restore` · `ValidateProjects` · `GetSolutionConfigurationContents` 등, `_`로 시작하는 NuGet 내부 타깃 포함): 빌드 타깃은 metaproj의 것이 이긴다. `:Clean`은 프로젝트의 것이다. 이런 멤버의 빌드는 쉼표 이름과 같이 직접 호출(솔루션 문맥)로 되돌리고 경고를 띄운다.
- **솔루션 빌드가 프로젝트에 넘기는 값은 일곱 개다**(metaproj `Properties=`): 구성 · 플랫폼 외에 `BuildingSolutionFile=true` · `CurrentSolutionConfigurationContents` · 솔루션 매크로 다섯. 직접 호출(실행 경로 평가 · 「이 프로젝트만」 Clean)에 일곱 개를 모두 넘긴다. 첫 판은 다섯 개만 넘겨, 앞의 두 값에 따라 출력 폴더가 바뀌는 프로젝트에서 Build와 Run · Clean이 다른 경로를 봤다(R26-02).
- **`CurrentSolutionConfigurationContents`**: MSBuild가 만드는 모양(`<SolutionConfiguration>` 안에 프로젝트마다 GUID · 절대 경로 · 빌드 여부 · 프로젝트 구성 · 빌드되는 의존 프로젝트)대로 만든다. `.sln` 실측 출력과 글자까지 같다(단위 테스트 기댓값). `.slnx`는 MSBuild가 GUID를 내부에서 지어내므로 대신 쓰는 GUID로 맞춘다. 읽는 쪽(AssignProjectConfiguration)은 절대 경로로도 찾으므로 결과가 같다. 명령줄로는 `%XX` 이스케이프(`% ; , " CR LF`)로 넘기고, 실측에서 값이 그대로 도착했다. MSBuild가 솔루션을 거쳐 이 값을 내주게 하는 방법은 막혀 있다. 솔루션에 `-getTargetResult`를 걸 수 없고(MSB1063), MSBuild 태스크는 `.slnx`를 읽지 못한다(MSB4068).
- **사용자 `Configuration=` · `Platform=` 속성**: 솔루션 빌드에서는 이 두 값이 **솔루션 구성**을 고르고, 프로젝트는 대응표의 구성을 받는다. 직접 호출도 같게 했다. 대응 · 빌드 제외 판정 · 구성 XML은 이 두 값을 반영한 솔루션 구성으로 정한다. 직접 호출에는 이 두 값을 빼고 나머지 사용자 속성을 맨 뒤에 붙인다(R26-04).
- **「이 프로젝트만」 Clean**: 프로젝트를 직접 부르면 MSBuild의 `CleanReferencedProjects`가 `<ProjectReference>`까지 정리한다(조건은 `BuildingInsideVisualStudio != true`). `BuildProjectReferences=false`로 막는다. VS의 「프로젝트만 → 정리만」과 같다. 빼면 참조 lib가 지워지는 것을 통합 테스트로 확인했다.
- **이름 비교**: 솔루션 구성 이름(`.slnx` 규칙 · `.sln` 대응표 · 조합 존재)은 대소문자를 무시한다(R26-08). 멤버 경로는 `.`과 안쪽 `..`를 푼 뒤 비교한다. 앞쪽 `..`는 남긴다(R26-07). 분류(`classifyVsManifests`)도 같은 파서를 쓴다.

## 보완 리뷰 후속 (세션 #030, 2026-11-28, MSBuild 18.12)

세션 #029 보완 리뷰(R28-01~08)를 처리하며 정한 것이다. 결정 1~5는 그대로다.

- **구성 XML은 응답 파일로 넘긴다**(R28-01). 큰 솔루션(멤버 200개)의 XML은 약 56,000자다. Windows가 받는 명령줄 한도는 32,767자라서 `ENAMETOOLONG`이 났다. `@<temp>\devswitcher-vs\ctx-<sha1>.rsp` 한 줄에 `-p:CurrentSolutionConfigurationContents=…`를 쓴다. 응답 파일은 공백으로 인자를 나누므로 공백 · 탭도 `%XX`로 이스케이프한다. 실측 결과 60,000자 값이 그대로 도착했고, MSBuild는 응답 파일을 놓인 자리에서 처리했다(인자 순서와 「마지막 /p: 우선」 유지). 파일 이름이 내용 해시라 같은 문맥이면 같은 파일을 다시 쓰고, TargetPath 캐시 키도 안정적이다.
- **MSBuild 속성 칸 = 한 줄에 속성 하나, 값은 적은 그대로**(R28-02, 결정 5 구체화). 실측: 명령줄 `/p:`는 `;`와 `,`로 값을 나누고 `%XX`를 푼다. 값에 `"`가 있으면 나누는 방식이 실행기(node · VS Code 태스크)의 인자 인용에 따라 달라진다. 확장이 MSBuild의 해석을 흉내 낼 수 없으므로 해석의 여지를 없앴다. DevSwitcher가 값 안의 `;` `,` `"`를 `%XX`로 바꿔 넘기고, 사용자가 쓴 `%XX`는 MSBuild 이스케이프로 둔다. 구성 판정(`effectiveConfiguration`)은 MSBuild가 받는 바로 그 값을 읽는다. 게시 전 기능이라 바꿀 수 있었다. `DefineConstants=A;B`처럼 값에 `;`를 넣으려는 흔한 의도와도 맞는다.
- **metaproj 자체 타깃 목록은 실측 전체 목록과 정확히 일치할 때만**(R28-03). `_`로 시작한다고 모두 직접 빌드로 돌리면 `_ReviewApp` 같은 정상 멤버가 솔루션 의존 프로젝트를 잃는다. NuGet 내부 타깃 이름은 MSBuild 18.12 실측값을 고정해 둔다.
- **`.slnx` 속성은 처음부터 한 쌍씩 읽는다**(R28-04). 다른 속성 값 안의 `Path=`를 속성으로 읽지 않는다.
- **분류는 Windows에서 대소문자를 무시한다**(R28-06). 솔루션의 `APP.VCXPROJ`도 검색된 `app.vcxproj`의 멤버가 된다. 멤버 경로는 실제 파일의 철자를 따른다.
- **동기 태스크 생성도 솔루션 파일 stamp를 확인한다**(R28-07). pre-build 이벤트가 준비(`prepareInvocation`)와 태스크 생성 사이에 솔루션을 저장할 수 있다. stamp는 MSBuild가 읽을 로컬 파일의 `statSync`(mtime + 크기)다.
- **기본값은 이미 저장된 다른 칩 값에 맞춘다**(R28-08). 플랫폼만 저장돼 있으면 그 플랫폼과 짝이 되는 구성을 고른다.
- **오버레이만 저장된 프로젝트도 reconcile 대상이다**(R28-05). 프로필 가져오기가 이런 상태를 만들 수 있다.

## 재리뷰 후속 (세션 #032, 2026-11-28, MSBuild 18.12)

세션 #031 재리뷰(R30-01~09)를 처리하며 정한 것이다. 결정 1~5는 그대로다.

- **응답 파일은 어댑터 것만, 별도 인자로**(R30-01). 속성 목록 안의 `@` 항목을 응답 파일로 넘기던 방식은 가져온 프로필의 `@file` 줄을 임의 MSBuild 스위치 파일로 바꿀 수 있었다(경로 조회만으로 타깃 실행 실측). 이제 `msbuildBuildArgs` · `targetPathArgs`가 `responseFiles`를 따로 받고, `properties`는 모두 `/p:`다. 사용자 줄은 MSBuild 속성 이름 규칙(`[A-Za-z_][A-Za-z0-9_.-]*`) + `=`를 만족해야 하며, 아닌 줄은 Build · Run · Debug · Clean을 똑같이 `VS_INVALID_PROPERTY`로 멈춘다(R30-09).
  - 범위 밖으로 둔 것: 올바른 속성 자체도 MSBuild에서 코드를 실행할 수 있다(`CustomAfterMicrosoftCommonTargets` 같은 import 속성). 이는 CMake `-D`나 다른 언어의 컴파일러 플래그와 같은 부류이고, 가져오기 확인은 셸 명령만 보이는 기존 정책(#023 · #024)을 따른다. 바꾸려면 언어 전체에 걸친 별도 결정이 필요하다.
- **응답 파일 = UTF-8 BOM + 원자적 쓰기**(R30-02 · R30-04). BOM이 없으면 한국어 Windows의 MSBuild가 응답 파일을 ANSI 코드 페이지로 읽어 XML 속 한글 경로를 깨뜨린다(재리뷰 실측, 통합 테스트로 재현). `.sln` 자체도 같아서 Visual Studio는 BOM을 붙여 저장한다. 쓰기는 임시 파일 → rename 순이고, 같은 이름의 파일은 내용이 같을 때만 다시 쓴다.
- **응답 파일 실패는 경로 조회만 막는다**(R30-05). `prepareInvocation`의 평가 준비 전체를 `try` 안에 둔다. 솔루션 경유 빌드는 응답 파일이 필요 없다.
- **Run 태스크는 캐시에 없으면 동기로 평가한다**(R30-03). pre-build가 대응표를 바꾸면 빌드는 새 모델을 쓰는데, Run은 준비 단계에서 데운 옛 경로만 찾았다. 캐시에 없을 때만 MSBuild를 동기로 한 번 부르므로, 드문 경우에 잠깐 멈출 수 있다.
- **솔루션 stamp = mtime + ctime + 크기(전체 정밀도)**(R30-06). 크기가 같은 저장에서 도구가 mtime을 되돌려도 ctime은 바뀐다.
- **XML 엔티티는 한 번에 해석한다**(R30-07). `&#38;amp;`는 `&amp;`라는 글자다.
- **분류는 정확한 철자를 먼저 찾는다**(R30-08). 대소문자를 무시한 대응은 정확히 같은 파일이 없고, 무시했을 때 맞는 파일이 하나뿐일 때만 쓴다. 대소문자를 구분하는 Windows 폴더의 `App.vcxproj` · `app.vcxproj`는 두 프로젝트로 남는다.

## Alternatives (대안)

| 대안 | 기각 이유 |
|---|---|
| 솔루션 매크로만 주입(제보 제안 1, 세션 #025 첫 수정) | 같은 원인의 세 번째 흉내다. 솔루션이 주는 다른 값(`BuildingSolutionFile` · 구성표 · 의존 순서)에 기대는 프로젝트가 나오면 다시 제보가 온다 |
| 실행 경로를 빌드 출력의 `app.vcxproj -> C:\…\app.exe` 줄에서 읽기 | 출력 형식 · 로케일 · 상세도에 따라 바뀐다. 빌드 없이 Debug 경로를 물을 때 답이 없다 |
| 멤버 칩을 프로젝트 기준으로 두고 빌드 때 솔루션 이름으로 바꾸기 | 칩에 보이는 값과 실제로 넘기는 값이 달라진다. 대응이 1:1이 아닌 솔루션(한 솔루션 구성이 프로젝트마다 다른 구성으로 대응)을 칩이 표현하지 못한다 |

## Consequences (결과)

- 멤버를 빌드하면 솔루션이 정한 의존 프로젝트도 함께 빌드된다(VS와 같다). 첫 빌드가 길어질 수 있다.
- 멤버 칩 표시가 바뀐다(Win32 → x86 등). 저장 선택은 자동으로 옮긴다.
- 실행 경로 평가는 여전히 재현이다. 솔루션이 주는 값 중 OutDir에 영향을 주는 새 값이 생기면 이 한 곳만 고치면 되고, 통합 테스트가 어긋남을 잡는다.
- **같은 부류 · 범위 밖:** .NET 어댑터도 솔루션 안의 `.csproj`를 단독 빌드한다(`$(SolutionDir)` 미정의 가능). .NET은 `.sln`을 다루지 않는 v1 결정(MS-010)이 있어 이번 범위에서 빼고 이월 백로그에 남긴다.
- ADR-021(VS 어댑터)의 「멤버는 `/p:SolutionDir`로 단독 빌드」 부분을 대체한다.

## 관련

- ADR-019(부모 · 자식 프로젝트 모델) · ADR-021(VS 어댑터) · ADR-025(저장 상태 이전)
- MS-024 · TASK-074~078 · INT-003
