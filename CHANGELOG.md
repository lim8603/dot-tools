# Changelog

All notable changes to DevSwitcher Tools are documented here.
The format is based on [Keep a Changelog](https://keepachangelog.com/).

## [Unreleased]

### Fixed

- **A hand-written Visual Studio solution disappeared when a CMake build tree was created
  around it.** Everything under a `CMakeCache.txt` was treated as CMake output, so a `.sln`
  kept in, say, `build/vs12/` vanished as soon as another tool configured CMake into
  `build/`, and its projects built on their own — without `$(SolutionName)` /
  `$(SolutionDir)`, which broke property-sheet imports and output paths. Generated files are
  now recognised by their content (ALL_BUILD, CMake's own markers, Visual Studio generator
  trees only); hand-written solutions and projects next to them stay.
- **A pattern in one folder's `devSwitcher.scan.exclude` hid matching folders in every
  folder of a multi-root workspace.** It now applies inside the folder that declares it.

### Added

- A warning, once per session, when a C++ project that no solution lists uses solution
  macros: it says what MSBuild sets them to when the project builds on its own.

## [1.5.2] - 2026-12-03

### Fixed

- **A run-group member could start after a service it depends on had ended while it was
  preparing.** It went on to build and start its program, and was then torn down with the
  group, leaving files or ports it had created. A member now checks what it depends on
  before every step that starts something — its pre-build commands, the adapter's checks,
  its build, its post-build, the program or the debugger — and starts nothing more once one
  has ended; the group fails naming that service. A step already running is not cut short:
  if it fails on its own, the member reports its own error.
- **A run group waited out a member's readiness timeout after the service that member
  depends on had ended, and then blamed the member.** The group now stops waiting as soon as
  the service ends and names it. A group that fails this way also stops its own readiness
  checks of members it skipped as already running, and leaves those programs running.

### Known issues

- A debugger whose configuration provider drops DevSwitcher's launch tag cannot be tracked:
  while it runs the project is not held, and Stop or a run group cannot stop it. DevSwitcher
  says so when it starts. The tag was measured to survive js-debug, CodeLLDB, debugpy, Delve,
  cppvsdbg and coreclr.

## [1.5.1] - 2026-12-02

### Fixed

- **Stop and Stop Group pressed right after a task was requested were lost.** VS Code cannot
  end a task whose process has not started yet, so a Stop in that moment did nothing and the
  program or build ran on (a run group even said "stopped", then "started"). The stop is now
  kept and made as soon as the process starts.
- **Stop Group on a group that was still starting stopped only what already ran.** Members
  still preparing came up after the stop, and while a member was preparing the group could
  answer "not running". Stop Group and Stop All now stop the start itself — nothing more
  starts — and the group reports "stopped" once. A group whose start failed with an error no
  longer stays listed as running.
- **A run group's teardown could stop something it no longer held.** Long after a member's
  program ended, tearing the group down stopped a later Run of the same project (VS Code
  reuses the task's id) or a debug session restarted under the same id (debugpy, cppvsdbg).
  A member that is over now stops nothing.
- **Stop could end a debug session DevSwitcher did not start.** Debug sessions were matched
  by name (`Debug <project>`), so a session of the same name started elsewhere could be
  stopped or kept the project busy. Each launch now carries its own tag and only the tagged
  session (and its child sessions) counts; a restarted session is still recognised. A
  debugger that drops the tag is reported as "cannot be tracked" — the project is not held
  and Stop or a run group cannot stop that session — instead of guessing.
- **A run group could start a member after what it depends on had ended.** Right before a
  layer starts and again once it is ready, the members it depends on (`dependsOn`) that must
  stay up — services behind a readiness gate, and programs skipped as already running — are
  checked; if one has ended, the group fails ("… was ready, then ended while the group was
  still starting") and tears down. A readiness check that passes after its program ended no
  longer counts, and a check stops as soon as the program ends.
- **A run group skipping a member another group started did not wait for it.** It now waits
  for that group's readiness and then applies its own readiness gate for the member.
- **Stop Group left a member's post-build running**, and a member the group stopped could
  still run its post-build. Stop Group now ends the post-build, and a stopped member gets
  none. A failed or cancelled group names a debug member it could not stop instead of saying
  every member was stopped.
- **Visual Studio: Run and Debug could not find the executable under a non-ASCII path on an
  English Windows.** VS 2022's MSBuild writes the evaluated path to the console in the OEM
  code page, so a Hangul folder came back as `??`. The path is now read from a UTF-8 result
  file (`-getResultOutputFile`); an MSBuild older than 17.10 is asked again on the console.
- **A project being debugged could be built or cleaned under the debugger.** A debug
  session — from Debug or from a run group's Debug member — now holds its project until it
  ends, as a running task already did: another Build, Run, Debug or Clean of that project is
  turned away meanwhile.
- **A run group treated a project that was only building as "already running".** A group
  skips a member as ready only when that project's program runs (a Run or a debug session);
  a Build, Clean or preparation holding the project stops the group with "busy" instead of
  letting its dependents start against a service that is not there.
- **A run-group member's post-build could overlap a new action on the same project.** The
  member now keeps its project through the run and the post-build after it; a Stop on the
  project cancels that post-build.

### Known issues

- A debugger whose configuration provider drops DevSwitcher's launch tag cannot be tracked:
  while it runs the project is not held, and Stop or a run group cannot stop it. DevSwitcher
  says so when it starts. The tag was measured to survive js-debug, CodeLLDB, debugpy, Delve
  and cppvsdbg; coreclr is not measured yet.
- If a service a run-group member depends on ends while that member is preparing, the member
  starts and is then torn down with the group (files or ports it created may remain).

## [1.5.0] - 2026-11-29

### Fixed

- **Visual Studio: a project inside a solution failed to build when it relied on the
  solution.** The project was built on its own, so `$(SolutionName)`, `$(SolutionDir)` and
  the other values only a solution build defines were empty: a property sheet imported by
  solution name was silently skipped (C4003 / C2059), and output and library paths moved
  (LNK1104). A project inside a solution now builds through it
  (`MSBuild app.sln /t:<project>`), exactly as Visual Studio builds one project — the
  solution macros, the configuration mapping (x86 → Win32) and the build order of the
  projects it depends on all come from MSBuild. Run and Debug find the executable the same
  way: the path lookup hands the project everything a solution build does (including
  `BuildingSolutionFile` and the solution configuration contents), so it names the file the
  build wrote even when the output directory depends on those values.
- **Visual Studio: "Clean <project>" also cleaned the projects it references.** A
  `<ProjectReference>` was cleaned along with the project (MSBuild cleans references when a
  project is built directly). It now cleans that project only, as Visual Studio's
  Project Only → Clean Only does.

### Changed

- **Visual Studio: Configuration and Platform chips of a project inside a solution list the
  solution's configurations** (Visual Studio's Configuration Manager), e.g. `x86` instead of
  `Win32`. Saved selections move to the solution names automatically.
- **Visual Studio: building a project also builds the projects it depends on in the
  solution**, as in Visual Studio. "Clean <project>" still cleans that project only.
- **Visual Studio: a project the selected solution configuration does not build** (unticked
  in the Configuration Manager, or not part of it) now says so, instead of an unrelated
  MSBuild error — for Build and for "Clean <project>" alike. A configuration/platform pair
  the solution does not have is reported the same way, and the chips start on a pair the
  solution has.
- **Visual Studio: `Configuration=` / `Platform=` in the MSBuild properties pick the
  solution configuration** for a project inside a solution, exactly as they do on
  `msbuild app.sln` — the project's own configuration then comes from the solution's
  mapping, for Build, Run, Debug and Clean alike.
- **Stop also stops an action that has not started a task yet** — while it prepares
  (configure, MSBuild lookup, the run path), checks, or runs its pre-build commands, for
  every language. Nothing further starts: no next pre-build command, build, run, debugger
  or build-tree deletion. A run-group member stopped this way is reported as stopped.
- **One action per project at a time.** While a Build, Run, Debug, Clean, Delete Build Tree
  or run-group member is still preparing a project, another one for the same project is
  turned away ("a task is already running"), as it already was while a task ran.
- **Visual Studio: paths and MSBuild property values with non-breaking or other Unicode
  spaces reach MSBuild whole** (they go in a response file). A temp folder MSBuild cannot be
  handed — one with such a space and no plain space — is reported before the build, naming
  the TMP/TEMP fix.

### Added

- **Visual Studio: free-form MSBuild properties** on the settings page — `Name=Value`, one
  per line, passed as `/p:` to build, clean and the run/debug path lookup, after everything
  DevSwitcher sets, so they can override it. Each line is one property and its value is
  taken as written, `;` and `,` included (`DefineConstants=A;B` is one property); `%XX` is
  MSBuild's escape. Each line is trimmed (write `%20` for an outer space). A line that is
  not `Name=Value` with a valid property name (letters, digits, `_` and `-`), or that holds a
  line break or another control character (write `%0A`), stops Build, Run, Debug and Clean
  alike with a message naming it — it is never passed to MSBuild as anything else.
  The settings page's command preview shows a Run line only once a Run or Debug has found
  the executable for that configuration; it never runs MSBuild itself.

### Known issues

- A Visual Studio project whose name contains a comma cannot be named in MSBuild's `/t:`
  (the comma separates targets), and one named like the solution's own targets (`Restore`,
  `ValidateProjects`, …) is shadowed by them. Such a project still builds on its own — in
  its solution's context, with the configuration mapping passed along — and a warning says
  so; projects it depends on in the solution are not built first. (A project named `Build`,
  `Clean`, `Rebuild` or `Publish` is fine: MSBuild renames its target and DevSwitcher
  follows.)

## [1.4.0] - 2026-11-19

### Security

- **Node.js run args could run commands.** A run arg such as `a|b` was piped into a
  command by cmd, PowerShell and bash alike, `%PATH%` / `$HOME` were expanded, and quotes
  or empty arguments were mangled. Node tasks now run in a shell the extension picks
  (`cmd.exe` on Windows, `/bin/sh` elsewhere) with every argument escaped by the
  extension; your terminal's shell setting no longer applies to them.

### Changed

- **CMake build folders per platform.** Choosing an Architecture (`-A`) builds in
  `build/<platform>`; Host default keeps `build/`. cmake cannot switch the platform of an
  existing tree, so switching used to fail. A project already built for x64 configures
  once more in `build/x64`.
- **Multi-root workspaces: project ids include the folder name** (`node:api/package.json`),
  so two folders with a root manifest of the same kind are two projects. Saved
  selections, invocation settings and run groups move to the new ids automatically.
  Single-folder workspaces are unchanged.
- **Pre/post-build commands run for Debug and run-group members too** — pre-build before
  anything builds or runs; post-build after the build succeeded (Run: after the program
  exits successfully).
- **Optimization options that depend on the profile** (Rust `opt-level`, `codegen-units`;
  .NET `Optimize`) offer "default" instead of a fixed value, so picking `0` in release
  (or `false` in Release) is no longer dropped as "the default".

### Fixed

- CMake: the Target list now comes from the tree the build uses (selected preset,
  platform, invocation settings), so the first build with an Architecture chosen no
  longer configures twice and fails; a cleared compiler/linker flag leaves the CMake cache;
  invocation env reaches the configure step; preset projects apply the compiler/linker
  settings; configure errors show cmake's message.
- Rust: the linker setting keeps paths with spaces and no longer replaces the project's
  own rustflags (`.cargo/config.toml`).
- Node: pnpm/yarn workspace members pick up the package manager from the workspace root
  (lockfile or `packageManager` field).
- Visual Studio: cleaning the whole solution from a Win32 project passes the solution's
  `x86` platform.
- Importing a profile that carries pre/post-build commands lists them and asks first.
- The settings page no longer loses what you are typing when a background update arrives.
- Adding a folder to the workspace rescans it; a new Go `main` package appears without a
  manual Rescan.

## [1.3.3] - 2026-11-18

### Fixed

- **CMake presets that live in an `include`d file were ignored.** A project whose
  `CMakePresets.json` only includes a shared presets file was treated as having no
  presets, so it was configured with `cmake -S . -B build` instead of `cmake --preset`.
  Presets are now read the way cmake reads them: included files are followed (relative to
  the including file, with macros expanded), `condition`s hide presets that do not apply
  to this OS, `binaryDir` macros such as `${fileDir}` are expanded, and the Preset list is
  in `cmake --list-presets` order — your `CMakeUserPresets.json` presets come first.
- **A CMake preset without `binaryDir` configured inside the source folder.** It is now
  configured with `-B <source>/build/<preset>`, the folder every other step already used.
- **Changing a CMake option or platform did not reconfigure an already built tree.** The
  next build kept the old flags/platform until a Rescan.
- **Editing a manifest needed a manual Rescan.** A new `[[bin]]`, feature, target
  framework or preset now shows up when the file is saved. `CMakePresets.json` and
  `CMakeUserPresets.json` are watched too.
- **Clean could create the CMake build tree it was asked to clean** (by configuring to
  pick a default target). Clean no longer asks for a target.
- **Delete Build Tree could offer a folder that contains the sources** — an in-source
  preset seen from a nested sub-project, or an output folder of `..`. It is now refused.
- **Run group: a member started in the same stage as a member that failed to start was
  left running** and could no longer be stopped from the group.
- **Run group port readiness ignored services listening on IPv6 `::1` only** (a dev
  server bound to `localhost`); both loopback addresses are tried now.
- **Stop did not stop a pre/post-build command**, and stopping during the build that
  precedes debugging reported "build failed".
- **Rust examples:** running an `example` target used `--bin` and failed, and debugging
  one could attach to a different binary. Examples now use `--example`.
- **Rust workspace members** could build with default features although they were turned
  off, after a restart. Clean and Delete Build Tree now follow a custom output folder.
- **Go:** one package with an unresolvable import hid every runnable package.
- **Python:** the Environment chip now defaults to the project's virtual environment when
  it has one, and Doctor notices a Python installed after start-up.
- **Run args** with spaces kept their quotes when edited again on the settings page.
- **Profile import** rejects an invocation whose fields have the wrong type — a text
  `preBuild` value used to run as one shell command per character.

## [1.3.2] - 2026-09-20

### Fixed

- **Duplicate Rust projects on Windows.** Cargo metadata can return the same manifest
  with both uppercase and lowercase drive letters (`D:` / `d:`). Discovery now compares
  paths using VS Code's URI normalization, so each manifest appears once in the project
  switcher and settings page, and already-discovered workspace members are not queried
  again. Existing project IDs, saved selections, and execution paths are unchanged.
  Full paths are not lowercased, preserving case-sensitive paths on POSIX hosts.

## [1.3.1] - 2026-08-28

### Fixed

- **`devSwitcher.scan.exclude` was silently ignored in a multi-root workspace.** The
  setting was contributed without a `scope`, which VS Code defaults to `window`, and a
  window-scoped setting cannot be set from a workspace folder's `.vscode/settings.json`.
  Writing the exclusion where it most naturally belongs — next to the folder it applies
  to — did nothing, and the only sign was a hover: *"This setting cannot be applied in
  this workspace."* The workaround was to move it into the `.code-workspace` file.

  It is now declared `scope: "resource"`, and the scan reads each workspace folder's value
  with that folder's uri as the resource scope — `inspect()` without a resource leaves
  `workspaceFolderValue` undefined, so the declaration alone would not have been enough.
  User, Workspace and Workspace Folder values are unioned, as User and Workspace already
  were.

  A pattern set on one folder still applies to the whole scan, because the scan is a
  single workspace-wide `findFiles`. Confining an exclusion to the folder that declared it
  would mean scanning per folder; that is not part of this fix.

  Single-root workspaces are unaffected — `.vscode/settings.json` was already the
  Workspace level there and always worked.

## [1.3.0] - 2026-08-26

### Added

- **Clean, and Delete Build Tree.** Neither VS Code nor DevSwitcher had a clean concept
  (VS Code's task groups are `build` and `test`), so tidying a project meant dropping to a
  terminal. Two commands now cover it, in the Command Palette:
  - **Clean** removes build output and leaves the build tree configured. It asks which
    scope first, because "clean" means something different in every toolchain: cargo
    offers this package or the whole workspace, a `.vcxproj` offers itself or its whole
    solution, and CMake offers a single entry because it has no per-target clean. Only
    what a toolchain can genuinely do is listed, and each entry says which command runs
    and what disappears. Node and Python have no standard clean command and do not offer
    this.
  - **Delete Build Tree…** removes the build directory itself. This is what it takes to
    undo a `build/` directory that versions before 1.2.1 wrote into a vendored tree or a
    git submodule — 1.2.1 stopped new ones appearing but could not remove the old ones.
    It lists every directory before deleting — each with what it actually is, since
    `<project>/build` and `<root>/build` are indistinguishable as bare paths and a
    sub-project's CMake tree belongs to its root — refuses anything outside the workspace
    folder or equal to the project's source directory. Directories go outright rather
    than to the trash: a build tree is deleted in order to rebuild it, so its contents
    are worthless by then, and trashing a multi-gigabyte one would not give the disk
    space back. The list is a picker, like every other choice in DevSwitcher, and
    each row can be unticked: a .NET project proposes `bin` and `obj` separately, so
    keeping the restore results does not mean cancelling. Available for Cargo, CMake and .NET; Go builds outside the module,
    and the Visual Studio adapter would have to guess where MSBuild put its output.
- **`devSwitcher.scan.exclude`** — folders the workspace scan skips, so their manifests
  never become projects. For vendored trees, git submodules and anything else you do not
  want in the switcher. Write a folder name or a glob. User and Workspace values are
  combined rather than overridden, because exclusions are additive and a project's
  settings should not silently discard your own. Re-inclusion with `!` is not supported.
- **`devSwitcher.confirmDeleteBuildTree`** (default `true`) — whether Delete Build Tree…
  asks first. Off deletes straight away; the path guards still apply, since they protect
  against a wrong path rather than against a deliberate one.
- **`devSwitcher.cmake.configureOnSelect`** (default `false`) — configure a CMake project
  when it is merely selected, so its target list is ready before the first build. Off by
  default, and that default matters: configuring writes a build tree into the source
  directory, which is exactly what 1.2.1 stopped doing to repositories you only read.
  Turn it on only if you own every CMake project in the workspace.

### Changed

- **A chip with nothing to list now says so.** Since 1.2.1, a CMake project that has never
  been built has no target list, and the settings page rendered that as `0` — which reads
  like a failure. It now reads "not listed yet" and explains that DevSwitcher will not
  build or configure a project just to fill a card in.

### Fixed

- **Switching projects no longer spawns a process per project.** 1.2.1 gave chips a way to
  say "answer from what you already know" and taught CMake to respect it; the other
  adapters ignored it. Switching projects, opening the settings page and the rescan
  bookkeeping pass were still running `dotnet msbuild`, `cargo metadata`, `rustup target
  list` and `go list` — and, worst of them, one Python probe per candidate interpreter on
  every render. They now answer from cache on those paths and fetch for real only when a
  picker or an action asks. No files were ever written by these; this is speed, not
  pollution. `rustup target list` had no cache at all and now has one.

## [1.2.1] - 2026-08-25

### Fixed

- **Looking at a CMake project no longer configures it.** Listing a project's targets
  requires a configured build tree, and several paths asked for that list without the
  user requesting anything — most of all on activation and on every rescan, across every
  project with stored state. The effect was `cmake -S … -B <project>/build` writing a
  build tree into source directories: in a workspace with vendored trees or git
  submodules, our files then showed up as local changes in repositories the user treats
  as read-only. Activation, rescan, switching projects, opening the settings page and
  clicking a project card are now all side-effect free. Opening the Target picker or
  running build/run/debug still configures — those are explicit requests, and a project
  with a single target is still auto-selected rather than prompting.
- **The project list no longer reshuffles.** Workspace scan results were used in the
  order the file search returned them, which is not guaranteed and does vary, so entries
  moved around the switcher and the settings page between rescans. The scan is now
  ordered by path.

Note: this stops new build trees from appearing. Any that already exist have to be
removed by hand.

## [1.2.0] - 2026-08-19

### Added

- **C++ (Visual Studio) adapter** — native `.sln`/`.slnx` solutions and `.vcxproj` C++
  projects join the switcher (Windows). The solution is the root entry ("build all"),
  each `.vcxproj` a sub-entry with **Configuration** and **Platform** chips. Builds run
  **MSBuild** directly (located via `vswhere`, Visual Studio and Build Tools installs
  included, with a PATH fallback); run/debug resolve the binary via MSBuild's own
  evaluation (`-getProperty:TargetPath`, MSBuild 17.8+) and debug with `cppvsdbg`.
  Library projects (static/dynamic) build but show a toast on run/debug, like the CMake
  adapter. Solutions and projects generated by CMake's VS generator are excluded
  automatically (CMakeCache.txt marker), and a solution's C# projects keep appearing as
  their own .NET entries.
- **Language enable filter** (`devSwitcher.languages.enabled`; checkboxes in the settings
  **General** tab) — untick languages you don't use to hide their projects from the
  switcher and skip their scans. Fail-open: an empty or invalid list means all languages.

### Changed

- **Extension icon** — refreshed with a flat vector design.

## [1.1.0] - 2026-08-19

First field-feedback release: nested CMake projects Visual-Studio style, library
targets, run-group debug launch, and several fixes reported from real-world use.

### Added

- **Nested CMake sub-projects** — a `project()` root now shows the `add_subdirectory`
  directories that declare targets as indented sub-projects (project switcher, settings
  Project tab, and the settings project dropdown), Visual-Studio-solution style. A
  sub-project configures and builds through its root's build tree, and its **Target**
  picker only offers the targets declared under its own directory.
- **Library targets** — the Target picker now lists static/shared/module libraries
  (annotated, e.g. *static library*) so a library can be built on its own. Running or
  debugging a library target shows a toast instead (like Visual Studio): it *builds,
  but cannot run*.
- **Show libraries preference** (`devSwitcher.projects.showLibraries`, default on; also
  in the settings **General** tab) — turn off to hide library-only sub-projects from the
  project switcher and library targets from the Target picker.
- **All targets** — a root CMake project's Target picker gains an **All targets** entry
  that builds the whole tree (`cmake --build` with no `--target`). Run/Debug with it
  selected asks for a single executable target instead.
- **Debug a run-group member** — each run-group member card gains a **Launch** mode
  (Run / **Debug**): a Debug member starts under its toolchain's debugger during the
  group launch, with the same readiness gating and group teardown (stopping the group
  stops the debug session too).
- **Switch Target shortcut** — `Ctrl+Alt+T` (`Cmd+Alt+T`) opens the active project's
  target picker (Node: the npm script picker).

### Fixed

- **Settings page could open blank** when project metadata was slow or failed to load
  (e.g. a CMake project whose first `cmake` configure takes a while, with no target
  selected yet). The page now paints immediately, shows a loading hint while slow data
  (target lists, toolchain probes) fills in, and surfaces an in-page error instead of
  staying empty if state-building fails.
- **Marketplace icon rendered as a black square** — the icon background was genuinely
  opaque black; it is now transparent (with a tight drop shadow), so the icon sits
  cleanly on light and dark Marketplace/GitHub backgrounds.

## [1.0.0] - 2026-08-17

**First stable release.** DevSwitcher Tools is now published on the Visual Studio Marketplace
and the repository is public on GitHub.

v1.0.0 wraps up the 0.x line — six supported toolchains (Rust, C++/CMake, C#, Python, Go,
Node.js/TypeScript) behind one status-bar UX, with per-project option chips, file-untouched
invocation overlays, profiles export/import, a full settings page, run groups with readiness
gates, keyboard shortcuts, the New Project wizard, and Doctor diagnostics.

### Added

- **Marketplace distribution** — install directly from the Visual Studio Marketplace
  (`lim8603.devswitcher-tools`); the `.vsix` remains available from GitHub Releases.
- **Official project documentation** under `docs/` (requirements, functional spec,
  architecture, API contract, WBS, test docs, release notes, user manual — in Korean).

### Known issues

- **WSL / Remote manual verification is pending** — the extension is built remote-safe
  (`workspace.fs`, `extensionKind: ["workspace"]`), but the WSL manual test pass (TC-11) has
  not been run for this release. Tracked as a known issue; see *Known limitations* in the
  README.

## [0.8.0] - 2026-08-17

### Added

- **Run-group readiness gates** — each run-group member can now declare when it counts as
  "ready" for its dependents, in the **Run Groups** tab's per-member **Ready when** control:
  - **process start** (default, unchanged) — ready as soon as the process launches.
  - **port open** — ready once a TCP connection to `localhost:<port>` succeeds.
  - **HTTP status** — ready once `GET <url>` returns the expected status (default `200`).

  Gates poll until they pass or the member's **timeout** elapses. A member that never becomes
  ready aborts the group start and tears the already-started members back down, and a long
  readiness wait can be **cancelled** from the progress notification. Members without a gate
  keep the previous process-launch behaviour, so existing groups are unaffected.

### Changed

- **Run Groups tab, tidied up** — members are now shown as cards (ordered by stage) with their
  stage, readiness gate, and a **Remove** button; projects are added from an **Add a project**
  dropdown instead of a full checkbox list. Group members also seed their default chip values
  on run (e.g. the Node **Script** → `start`), so a member that was never the active project
  no longer has to be configured by hand first.
- **Project tab, richer** — the settings page's **Project** tab now shows each detected project
  as a card with its adapter, manifest path, toolchain status (✅/❌ from Doctor), active
  profile, and a per-chip summary with option counts. Click a card to switch to that project.
- **Docs** — refreshed the README status-bar screenshots for the full six-language line-up
  (added Go and Node.js/TypeScript, updated the hero image).

## [0.7.0] - 2026-08-17

### Added

- **Keyboard shortcuts** — the core actions now have default keybindings: **Build**
  `Ctrl/Cmd+Alt+B`, **Run** `Ctrl/Cmd+Alt+R`, **Stop** `Ctrl/Cmd+Alt+S`, **Debug**
  `Ctrl/Cmd+Alt+D`, **Switch Project** `Ctrl/Cmd+Alt+P`, **Run Groups** `Ctrl/Cmd+Alt+G`,
  **Open Settings** `Ctrl/Cmd+Alt+,`. They are scoped to when a DevSwitcher project is present
  (`when: devSwitcher.hasProjects`), so they stay inert in unrelated workspaces. The settings
  page's **General** tab lists them and links straight to VS Code's Keyboard Shortcuts editor
  (filtered to DevSwitcher) for customization. VS Code's built-in keys (`F5`, `Ctrl+Shift+B`)
  are intentionally left untouched.
- **Stop command** — `DevSwitcher: Stop` (`Ctrl/Cmd+Alt+S`) terminates the active project's
  running task, so a long-lived `run` (a dev server or watcher) can be stopped from the same
  cockpit that started it.

## [0.6.0] - 2026-08-17

### Added

- **Node.js / TypeScript is now supported** — `package.json` projects join the switcher with
  build, run, and debug (the sixth language). The **Script** chip lists the project's npm
  `scripts` (the run target; `start`/`dev`/`serve` preferred by default), and the **Package
  Manager** chip auto-detects npm / pnpm / yarn from the lockfile and lets you override it.
  **Run** executes `<pm> run <script>` and **Build** runs `<pm> run build`; run args are
  forwarded after `--`. **Debug** launches the selected script under VS Code's built-in
  **js-debug** — no extension to install. Compile options live in your `tsconfig.json` (never
  edited); `NODE_ENV`, `NODE_OPTIONS`, and `NODE_PATH` are settings-page options injected as
  env. `DevSwitcher: New Project…` scaffolds a Node project (`package.json` + `index.js`). The
  extension never edits your `package.json`.

## [0.5.0] - 2026-08-17

### Added

- **Go is now supported** — Go modules (`go.mod`) join the switcher with build, run, and
  debug. `go build` / `go run` run through the Task API (no shell, with an owned problem
  matcher), the **Target** chip lists the module's `main` packages (auto-selected when there
  is only one), and debugging launches via **delve** (the `golang.go` extension, installed on
  demand). Build flags — `-ldflags`, `-gcflags`, `-tags`, `-race`, `-trimpath`, and
  `CGO_ENABLED` — are settings-page options injected at build time. `DevSwitcher: New Project…`
  scaffolds a Go module (`go.mod` + `main.go`). The extension never edits your `go.mod`.

## [0.4.0] - 2026-08-17

### Added

- **Run groups** — start several projects together in dependency order (e.g. `auth → api →
  web`). Define a group in the settings page's **Run Groups** tab: check members and give
  each a **Stage** (same stage runs in parallel; a higher stage waits until the previous
  stage's processes have launched). Run or stop from the group's button, the status-bar
  `$(run-all)` launcher, or **`DevSwitcher: Run Groups…`** (with **Stop all**). A member
  already running individually or in another group is treated as ready and skipped.
  Readiness = the member's process has launched; port/health-check readiness is planned.

### Fixed

- Settings page rendered blank because an unescaped apostrophe in the profiles help text was
  swallowed by the webview's surrounding template literal, breaking the whole inline script
  (latent since 0.3.0's profile-text change). A regression test now parses the emitted webview
  script.

## [0.3.0] - 2026-08-17

### Added

- **C#, Python, and C++ (CMake) are now fully implemented** — all four languages share the
  status-bar switcher (switch / build / run / debug), each driven through its own native CLI.
  - **C# (.NET)** — `dotnet` build & run, coreclr debug, `-p:` option injection, and
    Configuration / RID / target-framework chips.
  - **Python** — interpreter run and `debugpy` debugging, with Environment (venv/interpreter)
    and script-target chips (no build step); `PYTHONPATH` / `PYTHONOPTIMIZE` / env injection.
  - **C++ (CMake)** — drives `cmake` directly (configure + build), resolves targets and paths
    from the CMake File API, and auto-selects the debugger from the compiler (MSVC → cppvsdbg,
    GCC → gdb, Clang → lldb), overridable via `devSwitcher.cmake.debugger`.
- **CMake presets** — when a project has `CMakePresets.json`, a **Preset** chip replaces the
  profile/architecture chips and `cmake --preset` drives configure, so you can switch
  compilers (MSVC / Clang-CL / GCC) by picking a preset.
- **`DevSwitcher: Rescan Projects`** — force a re-scan when a folder moved or changed outside
  the editor.
- An **extension icon**, and an "extra rustflags" free-form option for Rust in the settings page.

### Changed

- The extension now activates for C#, Python, and CMake workspaces too (previously Cargo only).
- Debug extensions are auto-selected per toolchain and installed on demand.

### Fixed

- Settings page: the Profile tab is now hidden for CMake projects that use presets (matching
  the status bar), and the profiles section is labeled read-only by design (it no longer
  implies editing is "planned").
- Python: duplicate interpreter entries in the Environment chip are de-duplicated by real path.
- Accessibility: settings-webview form controls now carry aria-labels.

## [0.2.0] - 2026-08-16

### Added

- **Start wizard (F20)** — `DevSwitcher: New Project…` scaffolds a project through a
  folder → language → name flow. Rust (`cargo new`) and C# (`dotnet new console`)
  use their native scaffolders; C++ (CMake) and Python have none, so the extension
  writes a minimal template (`CMakeLists.txt` + `main.cpp` / `pyproject.toml` +
  `main.py`). A new Rust project is auto-selected in the status bar; the other
  languages are created on disk and appear in the switcher once their adapter is
  implemented.

### Fixed

- Features chip: multi-select is now a toggle list with no confirm button — a click
  applies immediately, and the count matches the checked boxes (empty reads `none`,
  distinct from the default-on state). An intentionally empty selection now survives
  a reload instead of resetting to the default.
- Build / run / debug (and native project creation) no longer hang with a stuck
  spinner in an untrusted workspace — they surface a "trust this workspace" prompt,
  and a task that ends without spawning a process can no longer wedge the run lock.

## [0.1.0] - 2026-08-16

First personal release. Rust (Cargo) is fully implemented; C++, C#, and Python
ship as declaration-only adapter stubs.

### Added

- **Status bar UX** — project, profile, architecture (target triple), features,
  and run-target chips plus Build / Debug / Run action buttons and a settings gear,
  all rendered purely from each adapter's `ChipDescriptor[]`.
- **Cargo adapter** — project scan, build/run/debug via the Task API (no shell),
  executable resolution, and a self-contained rustc problem matcher.
- **Debug** — LLDB launch through CodeLLDB, installed on demand when missing.
- **Settings page** (Webview) — option-catalog editor, invocation-config overlay
  (compiler options, linker, output dir, environment) applied without editing
  `Cargo.toml`, live command preview (including env injection), and pre/postBuild
  events.
- **Profile export / import** — save and restore selections and invocation config.
- **Doctor** — environment diagnostics (cargo, rustup, required extensions) with a
  toolchain-warning chip and guided fixes.
- **rustup target auto-install** — add missing cross-compile targets straight from
  the Architecture chip.
- **Status-bar options** — `statusBar.compact` (icon-only chips) and
  `statusBar.selectedOnly` (hide unselected optional chips).
