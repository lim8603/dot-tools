# CMake-generated Visual Studio files (ADR-029 test fixtures)

Real output of CMake 4.4.4's `Visual Studio 18 2026` generator, kept under version control
(the `build/` trees elsewhere in `fixtures/` are git-ignored, so CI would not have them).
The VS adapter must drop these as generated while keeping hand-written solutions beside them.

- `default/` — the `cmake/nested` project configured normally (ALL_BUILD, ZERO_CHECK, three
  targets, CMake's compiler-id projects under `CMakeFiles/`).
- `suppressed/` — a project with `CMAKE_SUPPRESS_REGENERATION ON` and an
  `add_custom_target(empty)`: no ZERO_CHECK, and ALL_BUILD / `empty` carry none of the
  older marks (review R76-02) — only `<VCProjectUpgraderObjectName>NoUpgrade`.
- `*CMakeCache.txt` — trimmed to the generator lines DevSwitcher reads.

Absolute paths inside the files are the machine they were generated on; nothing reads them.
