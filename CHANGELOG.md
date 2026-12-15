# Changelog

## Unreleased (lots 1-4)

### Lot 4 - Ecosystem adoption wave
- **.NET audit pipeline**: `framework === ".NET"` executables take the managed branch — CIL-as-x86 disassembly skipped, C# recovery via `ilspycmd` project mode (new `ilspy` decompiler backend, never auto-selected), WPF BAML → XAML via the new bundled `tools/baml2xaml` companion (ICSharpCode.BamlDecompiler 11.3.0.10298, compile-verified with the .NET 10 SDK), `.NET Managed Assemblies` section in `audit-report.json/md`, honest degradation with install hints; managed DLLs skipped in the native export decompilation loop; binutils-dependent audit steps now degrade to empty inventories instead of failing the audit.
- **Android APK support**: `.apk`/`.xapk`/`.apks` detection (`android` engine), apktool decode bridge (`APKTOOL_PATH`/PATH, `apktool d -s` + optional smali), new `ApkAdapter` (inspect/extract with manifest summary in `details`), `ripper audit`/`ripper_audit_directory` route APK targets to an Android audit (decoded manifest summary + asset inventory in `audit-report.json/md`), zip-slip guard on decode roots.
- Vendored `morluto/rea` upgraded **6.8.0 → 7.1.0** (breaking 7.x line): `sync-rea.mjs` now excludes upstream `.github` CI machinery and purges files removed upstream — 895 stale vendored files removed in this upgrade (849 by the purge step, plus the vendored `rea/.github` CI tree with 34 inherited workflow files, removed by hand this once so the standing no-GitHub-Actions rule holds); 7 agent skills refreshed under `.zcode/skills/` (2 new: `rea-artifact-format`, `rea-bug-fix`; `reverse-engineer-anything` gains `desktop-build.md` — new skill files are force-added past the `.zcode/` ignore rule; the `.agents/skills/` copy is agent-local state, never committed). Note: building the vendored runtime from source requires the Node version pinned in `rea/.nvmrc` (24.22.1); the built runtime admits Node `>= 26.12.1`.
- `ripper doctor` now also probes `ilspycmd` (with `.dotnet/tools` install-location fallback) and `apktool`.
- `docs/ecosystem-catalog.md` refreshed against upstream (2026-12-14 pins): GhidraMCP adoption postponed (Ghidra 12.1.4-only vs our 12.2), new `morluto/awesome-reverse-engineering` entry, ILSpy 11.3 / jadx 1.5.7 / frida 17.31.1 / rea 7.1.0 noted.

### Lot 3 - Hardening and tooling
- Complete vendored `morluto/rea` (v6.8.0, 2026-10-25) integrated into `rea/` with multi-platform bridges (Ghidra, Jadx, Hopper, Cutter, Swift LLDB/UI), docs, and `npm run rea` entrypoint.
- Automated upstream sync tool (`scripts/sync-rea.mjs`, `npm run sync:rea:check`, `npm run sync:rea`) to track upstream releases and refresh vendored sources and agent skills.
- Official REA agent skills attached in `.zcode/skills/`: `reverse-engineer-anything` (with 7 deep domain reference guides for native SRE, Android, runtime observation, environments, evidence), `rea-analysis-optimization`, and `rea-tool-design`.
- `ReaBridge`: native local resolution of `./rea/scripts/rea.mjs` with graceful fallback to global CLI.
- Lean RE skill (`.zcode/skills/leanrea`) and REAP structured prompt catalog (`docs/rea-prompts.md`) integrating zero-MCP reverse engineering and evidence-backed prompt methodology.
- MCP: optional allow-list of root directories (`UAR_ALLOWED_ROOTS`, `ripper mcp --root <dir>`); all path arguments are checked after symlink resolution.
- New `ripper doctor [--json]` command (Node, repak, AssetRipper, rea).
- ESLint flat config (`npm run lint`), coverage (`npm run test:coverage`), `clean` script, `files` whitelist in package.json, `.gitattributes` (LF).
- GitHub Actions CI: Ubuntu and Windows, Node 22 and 24 (lint, build, test).

### Lots 1-2 - Core extraction
- Native Unreal pak reader (index, AES-256 encrypted indexes) with repak fallback for compressed entries.
- Electron `app.asar` and Chromium `resources.pak` support.
- Godot PCK v0-v4 parsing and encrypted PCK decryption.
- Unity extraction through headless AssetRipper (`ASSETRIPPER_PATH` or PATH).
- PE resource decoders (bitmaps, icons, cursors, version info) and detector heuristics.
- REA binary scanner with AES key candidate verification against a pak and evidence bundles.
- Safe process execution (no shell), JSON output for CLI commands, hardened MCP argument validation.
