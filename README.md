# Universal Asset Ripper

<p align="center">
  <img src="docs/media/banner.png" alt="Universal Asset Ripper Banner" width="100%">
</p>

<p align="center">
  <strong>High-performance multi-engine game asset extractor, native container parser, and AI-assisted reverse engineering orchestrator.</strong>
</p>

<p align="center">
  <a href="#-features"><img src="https://img.shields.io/badge/status-active-brightgreen.svg" alt="Status"></a>
  <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/node-%3E%3D22.0.0-blue.svg" alt="Node Version"></a>
  <a href="https://www.typescriptlang.org/"><img src="https://img.shields.io/badge/typescript-5.x-blue.svg" alt="TypeScript"></a>
  <a href="#-mcp-server"><img src="https://img.shields.io/badge/MCP-compatible-purple.svg" alt="MCP Compatible"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-green.svg" alt="License"></a>
</p>

---

## 📖 Overview

**Universal Asset Ripper** is an engine-agnostic extraction and binary reverse engineering platform designed for game developers, modders, and security researchers. It seamlessly bridges native binary format parsers with AI pair-programming agents via the **Model Context Protocol (MCP)** and integrates into an advanced software reverse engineering (SRE) toolchain.

Whether analyzing **Godot** archives, **Unreal Engine** IoStore/PAK containers, **Unity** IL2CPP metadata, or desktop **Windows PE** executables, Universal Asset Ripper provides lightning-fast heuristic detection, categorized asset inventories, targeted extraction, and deep binary entropy inspection for cryptographic keys.

---

## 🎯 Features

* 🔍 **Automatic Engine & Framework Detection (`ripper detect`) :**
  - Heuristics and signature analysis for **Unity**, **Unreal Engine**, **Godot** and **Electron** (engine `electron` when an `app.asar` / `resources.pak` sits next to an Electron executable).
  - Application framework detection (**Delphi**, **.NET**, **Electron**, **Qt**, **Native C/C++**); the PE framework info is kept in `details.framework`.
  - **Android packages** (`.apk`, `.xapk`, `.apks`) detected as their own `android` engine.
  - **Truncated containers reported honestly** (pattern ported from `morluto/rea`): a file cut inside a known magic — Godot `GDPC`, APK ZIP signature, `UnityFS`, Chromium PAK version header — is returned as recognized-but-truncated (`details.truncated`, `Truncated <format>` container, available/required byte counts and a re-acquire recovery note) instead of a bare `unknown`.
  - PE header architecture analysis (x86, x64, ARM64) and encryption flagging.
* 📦 **100% Native Pure TypeScript Parsers :**
  - **Android APK :** `ripper inspect` lists the container and summarizes the binary `AndroidManifest.xml` **with zero dependencies** (zip central-directory reader + tolerant AXML parser ported from Apktool: package, versions, SDK levels, permissions) and parses `resources.arsc` natively too — logical resource names for `res/` files, table summary with string samples, application-label resolution; `ripper extract` decodes the full tree through **apktool** (`apktool d -s`, optional smali) — `resources.arsc` → `res/`, raw `assets/`; `ripper audit <file.apk>` adds the manifest summary and asset inventory to the audit report (the summary comes from the native parsers even without apktool).
  - **Godot PCK :** Zero-dependency parser for standalone `.pck` packages and embedded executables (`GDPC` magic) supporting format versions 1 through 4.
  - **Unreal `.pak` index (v1-v11) :** lists and extracts stored, Zlib and Gzip entries natively, with AES-256 (ECB) decryption of the index and of entries (`--aes-key`, hex with/without `0x` or base64). Oodle and other codecs, and anything the native reader cannot parse, fall back to the `repak` CLI.
  - **Electron :** `app.asar` (incl. `.unpacked` files) and Chromium `resources.pak` (v3/v4/v5, extracted as `res_<id>.<ext>`, extension guessed from magic numbers - heuristic).
  - **Godot encrypted PCK :** directory and per-file AES-256-CFB decryption with the script encryption key (`--aes-key`, 64 hex chars); `--convert` writes `.ctex`/`.stex` that wrap a plain PNG/WebP as images.
  - **Windows PE (.rsrc) :** Complete multi-resolution `.ico` icon reconstruction, Delphi `.dfm` form extraction, **Win32 dialog template decoding (`RT_DIALOG` → JSON with title + every control label — DLGTEMPLATE and DLGTEMPLATEEX incl. the `01 00 ff ff` compiled header order)**, XML manifests, bitmaps, and raw `RCDATA`.
* 📊 **Asset Manifest & Inspection (`ripper inspect`) :**
  - Full cataloging across unified categories: textures, 3D meshes, audio, scenes, scripts, shaders, fonts, videos, and manifests.
* 🎁 **Unreal IoStore containers (`.utoc`/`.ucas`, UE 4.26+ / UE 5) :** Native TOC reader (versions 1-8: chunk table with 40-bit offsets, compression blocks, method names, signatures, directory index) with file listing and chunk extraction (stored/Zlib/Gzip). Oodle and custom codecs are reported as unsupported (no game-side decoder). The same `.utoc` support flows through the generic `ripper inspect` / `ripper extract` CLI commands and MCP tools.
* 🖼️ **Unreal texture decoding (`--convert`) :** After extraction, cooked UE 4.26-4.27 packages (`.uasset` + `.uexp` + `.ubulk`/`.uptnl`) are parsed for `Texture2D` exports and their mips are decoded to PNG: uncompressed layouts (BGRA/RGBA/R8/A8/RGB565/4444), DXT1/BC1, DXT5/BC3, BC4, BC5 (normal-map Z rebuilt), BC6H (HDR half-float, tone-mapped to sRGB) and BC7 — all 8 BPTC modes, verified against the Khronos specification's worked examples. Unreal 5 packages and unversioned-properties packages are refused with a clear error.
* ✅ **Authenticode signature report (`ripper audit`) :** Every audited binary gets its certificate table read (security directory, `WIN_CERTIFICATE` entries), its embedded PKCS#7 parsed (signer, certificates, digest and signature algorithms, timestamp / nested-signature attributes listed), the **Authenticode file hash recomputed per spec** (checksum and security directory entry excluded) and compared to the signed digest, and the **signature verified natively** (RSA / ECDSA via `node:crypto`) against the embedded signer certificate. Embedded chain links are checked without any trust store — real-world binaries embed signer + intermediate CA but never the root, so an incomplete embedded chain is the norm, reported as such.
* ⚡ **Targeted & Secure Extraction (`ripper extract`) :**
  - **Zip Slip / Path Traversal Protection :** Strict path resolution validation across all archive extractors (Unreal `.pak`, IoStore `.utoc/.ucas`, Godot `.pck`, Electron `.asar`, Chromium `.pak`, and PE resources). Destination paths are verified to reside strictly inside the target output directory (`isRelativeTo` / `assertSafeOutputPath`), rejecting any traversal attempt with `SecurityError("Tentative de Path Traversal détectée dans l'archive")`.
  - Category filtering (`--categories texture,audio,mesh`) and substring filename filtering (`--filter`).
  - **AES-256** keys (`--aes-key <key>`) for Unreal `.pak` and Godot PCK; `--convert` for Godot textures and Unreal textures; Unity export through AssetRipper headless web mode (`ASSETRIPPER_PATH`).
* 🤖 **AI-Assisted Binary Analysis (`ripper rea-inspect`) :**
  - Complete vendored **[morluto/rea](https://github.com/morluto/rea)** engine (v7.2.0, breaking 7.x line) under [`rea/`](rea/) with native bridges (Ghidra, Jadx, Hopper, Cutter, Swift LLDB/UI) and direct execution (`npm run rea`).
  - Automated upstream sync tool (`npm run sync:rea:check` and `npm run sync:rea`) to track future releases of `morluto/rea` and keep vendored source and agent skills updated automatically; the check also probes upstream `main` HEAD and flags `[DRIFT]` when unreleased commits sit past the newest release tag.
  - Official agent skills in [`.zcode/skills/`](.zcode/skills/): `reverse-engineer-anything` (37 KB master skill with 8 domain guides for native SRE, Android, runtime observation, environments, desktop builds), `rea-artifact-format`, `rea-bug-fix`, `rea-analysis-optimization`, `rea-tool-design`, `leanrea`, and `clean-room-port`.
  - The whole file is scanned in overlapping chunks; false positives are filtered (hex runs longer than 64, counting tables, low entropy, repeated blocks) and counts are reported honestly (`N candidates, showing M`).
  - `--pak <file>` verifies every candidate against an Unreal pak (verified keys first); `--bundle <file>` saves the evidence bundle; `--json` prints scan + bundle.
  - Sliding-window Shannon entropy scanning to spot 256-bit encryption keys.
  - Proximity search around Rijndael S-Box lookup tables (`0x63, 0x7c, 0x77, 0x7b...`).
  - Header sniffing and version validation for Unity IL2CPP `global-metadata.dat`.
  - Automated generation of structured **Evidence Bundles** formatted for AI agents.
* 🔌 **Integrated Model Context Protocol (MCP) Server (`ripper mcp`) :**
  - Exposes extraction, inspection, and scanning tools over standard I/O for Claude Code, Gemini CLI, Cursor, and Antigravity.
* 🎨 **Downstream Modding Pipeline Ready :**
  - Feeds extracted assets and decrypted structures directly into generative game modding frameworks such as [rehan-remade/universal-modder](https://github.com/rehan-remade/universal-modder) (fal.ai / ComfyUI asset replacement and in-game testing).

---

## 🧬 Clean-Room Reimplementation Workflow

The PE recon capabilities power a proven **inventory → port** pipeline for
installed Windows software (observation only — resources, built-in usage,
embedded help; never decompilation):

1. `ripper detect` / `ripper extract` over the installation → dialog,
   string and help inventories (the feature map)
2. capture the CLI tools' built-in usage text (authoritative)
3. write a precise inventory document (executables, DLL→OSS mapping,
   windows, options, coverage statuses)
4. clean-room port (e.g. Rust) verified against an in-process mock server

Packaged as the **`clean-room-port` skill** (`.zcode/skills/` in this
repository), documented in
[docs/workflow-clean-room-reimplementation.md](docs/workflow-clean-room-reimplementation.md).
Worked examples:
- the **Bitvise SSH Client** port — CLI + egui GUI + Bitvise option compatibility — in [`bitvise-rs/`](bitvise-rs/README.md), with its [precise inventory](bitvise-rs/docs/inventory.md).
- the **Notepad++** port — `npp-core` + `npp-cli` + `npp-gui` (multi-tab editor, line endings, encodings, search) in modern Rust 1.99.1 (`d:\git\notepadpp-rs`), with its [inventory](docs/notepadpp-inventory.md).

## 🏗️ Architecture

```
                                ┌────────────────────────────────┐
                                │   Universal Asset Ripper       │
                                │   (CLI & MCP stdio Server)     │
                                └──────────────┬─────────────────┘
                                               │
                    ┌──────────────────────────┴──────────────────────────┐
                    ▼                                                     ▼
      [ EngineDetector Engine ]                                 [ ReaBridge & AI Hub ]
  (Unity, Unreal, Godot, Electron, PE)                        (BinaryScanner, Shannon Entropy,
                    │                                         AES-256 discovery, Evidence)
       ┌────────────┼────────────┬────────────┐                           │
       ▼            ▼            ▼            ▼              ┌────────────┼────────────┐
  [ Godot ]    [ Unreal ]    [ Unity ]   [ PE Soft. ]        ▼            ▼            ▼
  Adapter       Adapter       Adapter     Adapter       [ Ghidra ]   [ Cpp2IL ]    [ Frida ]
  (Native       (repak /    (AssetRipper (Resource      (Native SRE   (IL2CPP ->   (Runtime
  PCK reader)  CUE4Parse)    CLI bridge)  Extractor)    Decompiler)    C# .NET)     Hooking)
```

---

## 🚀 Installation & Quick Start

### Prerequisites
* **Node.js** >= 22.0.0
* **npm** >= 10.0.0

### Global CLI Installation
Clone and build the repository locally:

```bash
git clone https://github.com/laurentvv/universal-asset-ripper.git
cd universal-asset-ripper
npm install
npm run build
npm link
```

Verify your installation:
```bash
ripper --help
```

---

## 💻 CLI Usage

### 1. Detect Game Engine & Framework
Inspect any folder, game directory, or executable:
```bash
ripper detect "C:/Games/MyGame"
# Or point directly to an executable:
ripper detect "C:/Games/MyGame/MyGame.exe"
```

### 2. Inspect Package Manifest
Display categorized file counts and size breakdowns without writing to disk:
```bash
ripper inspect "C:/Games/MyGame/game.pck"
# Encrypted Unreal pak index / Godot directory: pass the key
ripper inspect "PakChunk0.pak" --aes-key 0x4A6B... --json
```

### 3. Extract Assets
Extract assets/resources to an output directory. **This is extraction only**: files are pulled out of the containers, nothing is decompiled, disassembled or analyzed. The command that does everything (extraction + binary inventory + decompilation + report) is `ripper audit` — see §6, and expect it to be long.
```bash
# Extract every asset of the detected engine (assets only — no decompilation)
ripper extract "C:/Games/MyGame" -o "./extracted"

# Extract only textures and audio files
ripper extract "C:/Games/MyGame" -o "./extracted" --categories texture,audio

# Extract Unreal PAK with AES key
ripper extract "C:/Games/MyGame/Content/Paks/PakChunk0.pak" -o "./extracted" --aes-key 0x4A6B...

# Godot: convert PNG/WebP-backed .ctex/.stex textures to images
ripper extract game.pck -o ./extracted --convert

# Electron app (app.asar and resources.pak)
ripper extract "C:/Apps/MyElectronApp" -o ./extracted

# Unity: needs AssetRipper.GUI.Free; set ASSETRIPPER_PATH (file or folder) or add it to PATH
ripper extract "C:/Games/UnityGame" -o ./extracted
```

### 4. Deep Binary Inspection (AI Evidence Bundle)
Scan an executable for cryptographic keys, S-Box constants, and IL2CPP metadata:
```bash
ripper rea-inspect "C:/Games/MyGame/Game-Win64-Shipping.exe"
# Verify candidates against a pak, save the evidence bundle, machine-readable output
ripper rea-inspect Game-Win64-Shipping.exe --pak Content/Paks/PakChunk0.pak --bundle ./evidence.json
ripper rea-inspect Game-Win64-Shipping.exe --json   # { scan, bundle }
```

### 5. Multi-Engine Disassembly & Decompilation
Drive **GNU Binutils**, **NSA Ghidra**, **Cutter/Rizin**, **Hopper**, **IDA Pro**, and **ILSpy** (managed .NET, `--backend ilspy`):
```bash
# List all 5 decompiler engines and readiness status
ripper decompilers

# Disassemble binary machine code (Intel syntax with opcodes & offsets)
ripper disasm "C:/Program Files/Notepad++/notepad++.exe" -n 50

# Dump symbols, functions, and imported DLL APIs
ripper symbols "C:/Program Files/Notepad++/notepad++.exe" --filter "Create"

# Decompile a function to C pseudocode with Ghidra
ripper decompile "target.exe" -f "MainEntryPoint" --backend ghidra -o ./decompiled.c

# Run setup guide for external engines
npm run setup:decompilers
```
### 6. FULL Pipeline — Automated Directory Audit & Decompilation (`ripper audit`)
This is the **FULL command**: it chains detection, asset extraction, binary inventory, and mandatory decompilation in one run, then writes an actionable report. **It is long** — Ghidra headless costs roughly tens of seconds per binary (fresh ephemeral project: JVM start + import + analysis + decompile), so an application with many executables/DLLs runs for many minutes, sometimes hours; launch it on a quiet machine and check readiness first with `ripper doctor`. Point `ripper audit` (or alias `ripper rea-dir`) to any application or game directory to automatically launch the full end-to-end recovery pipeline:
```bash
# Run full automated audit with mandatory C decompilation (active by default)
ripper audit "C:/Program Files/Notepad++" -o ./audit-results

# Skip decompilation if only performing visual/surface audit
ripper audit "C:/Program Files/Notepad++" -o ./audit-results --no-decompile
```
The automated auditor detects the engine, scans all primary and sibling executables/DLLs, **decompiles entrypoints and exported plugin functions to C** via NSA Ghidra headless (`analyzeHeadless` + a Sleigh post-script; each call is a fresh ephemeral project — expect roughly tens of seconds per binary for import + analysis), extracts Win32 dialogs and visual resources, recovers CLI switches and exported plugin APIs, categorizes all configuration models (syntax, themes, autocomplete, function outlines), and writes actionable clean-room recovery recommendations. **.NET assemblies take the managed branch instead**: `framework === ".NET"` skips the CIL-as-x86 disassembly noise, decompiles to C# via `ilspycmd` (project mode), and recovers WPF XAML from embedded BAML with the bundled [`tools/baml2xaml`](tools/baml2xaml/) companion — all honestly reported in the `audit-report` `.NET Managed Assemblies` section.

See the detailed [Decompiler Guide](docs/decompiler-guide.md) and [Complete Functional REA Workflow](docs/workflow-rea-complete.md).

All commands accept `--json` (pure JSON on stdout).

### Honest limitations
* The native pak reader was written from the UE / repak format and tested against synthetic paks built by a test writer, not against commercial game archives. Pak v12+, Oodle and Zstd are not handled natively (Oodle goes through `repak`, which unpacks whole containers, so it cannot honour `--categories/--filter`).
* The IoStore reader follows the same discipline: TOC versions 1-8 with a 144-byte header, tested against synthetic containers (encrypted directory indexes, AES-keyed chunk streams and Oodle blocks stay out of reach without the game's own decoder). A TOC whose block table disagrees with a chunk's declared length is refused instead of written as a silently truncated file; failed pak extractions leave no partial file at the destination (temp + rename).
* Unreal texture parsing covers UE 4.26-4.27 cooked packages (file version -7, versioned properties). Unreal 5 packages and packages written without property names are refused — reading them needs each game's own type layouts.
* The Authenticode reader checks what the file alone can prove: digest match, signature validity against the signer's embedded certificate, and the messageDigest binding between signature and signed content (signed-attribute signatures are fail-closed: a missing or mismatching messageDigest invalidates the verdict). RSASSA-PSS signatures are reported as unverified rather than checked. Windows trust, revocation (CRL/OCSP) and catalog-signed binaries (no embedded signature, e.g. Windows 11 `notepad.exe`) are out of reach by design.
* Godot encryption (AES-256-CFB, md5|size|iv|data) follows the engine source but is validated only against our own encryptor. `.ctex` conversion lifts plain PNG/WebP payloads only (no WebP-to-PNG re-encoding, no VRAM-compressed textures). Godot 4.3+ patch-pack entries are honoured: removal tombstones are skipped, delta entries are refused with an error instead of being written as wrong files.
* AssetRipper is driven through its headless web API (form field `Path`); the endpoints are tested with a fake server only, and `--categories/--filter` are not supported for Unity.
* Android: `inspect` and the audit manifest summary are dependency-free (zip central-directory reader, tolerant AXML parser, native `resources.arsc` table parse — all ported from Apktool under Apache-2.0; degradations land in `details.notes`). ARSC values are summarized, not exported: text decoding of binary `res/*.xml` and the full decoded tree still require apktool (only real executables are spawnable — scoop shims/`apktool.exe`, not the `.bat` wrapper; `APKTOOL_PATH` or PATH). `.xapk`/`.apks` split bundles are detected but their base `.apk` is the decode target; `--categories/--filter` are not supported for APK extraction (apktool decodes everything). The fixture-based tests exercise synthetic zip/AXML/ARSC builders plus a fake apktool, not the real Java tool.
* .NET audit: C# recovery requires `ilspycmd` (ILSPYCMD_PATH / PATH / `~/.dotnet/tools`, .NET 10 runtime); BAML→XAML requires the `tools/baml2xaml` project plus the .NET SDK on PATH (or a prebuilt binary via `BAMLTOOL_PATH`). ILSpy is never auto-selected for native binaries — explicit `--backend ilspy` or the auditor's `.NET` branch. The ilspy/baml test paths run against fake stubs; the `tools/baml2xaml` C# tool itself is compile-verified only (no WPF assembly in the fixtures). Resource names coming from the audited assembly are contained inside the output folder (a hostile `.g.resources` cannot write outside it).
* Electron: unpacked `resources/app` folders are not listed; Chromium `.pak` extension guessing is heuristic.
* Key verification with a plain (unencrypted) pak index can only probe an encrypted entry; otherwise candidates stay `unverifiable`.
* Decompilation backends: `ghidra` runs a real headless decompile (import + bounded analysis + Sleigh post-script) but pays import/analysis on every call; `cutter`/`rizin` decompile through `pdg` (function targets are restricted to symbol/address characters — rizin `;` chains and `!` shell escapes are refused); `ida` and `hopper` provide disassembly and symbols only (no decompilation driver — auto selection never picks them for decompilation); `ghidra-rest` and `rewind` are decompilation-only. Ghidra's `analyzeHeadless` needs a JVM: `JAVA_HOME` (or `java` on PATH) is required, and a portable JDK in `D:\tools`/`C:\tools`-style roots is picked up automatically.

---

## 🤖 MCP Server Setup (AI Agents)

Universal Asset Ripper runs as a standard **Model Context Protocol (MCP)** server over `stdio`. It connects natively with **Claude Code**, **Gemini CLI**, **Cursor**, and **Antigravity**.

Add the server to your `mcpServers` configuration file:

```json
{
  "mcpServers": {
    "universal-asset-ripper": {
      "command": "node",
      "args": ["C:/git/universal-asset-ripper/dist/cli/index.js", "mcp"]
    }
  }
}
```

### Restricting file access

By default the MCP tools accept any path. To confine an agent to specific folders, pass `--root` (repeatable) or set `UAR_ALLOWED_ROOTS` (path-delimited: `;` on Windows, `:` elsewhere). Every `targetPath`, `binaryPath`, `pakPath` and `outputDir` must then resolve (symlinks followed) inside one of the roots, otherwise the call returns an error.

```json
"args": ["C:/git/universal-asset-ripper/dist/cli/index.js", "mcp", "--root", "D:/Games", "--root", "D:/Extracted"]
```

### Tools Exposed to Agents
| Tool Name | Description |
| :--- | :--- |
| `ripper_detect` | Run heuristic analysis to detect the game engine, architecture, and container type. |
| `ripper_inspect` | Return a complete manifest of files with counts and sizes grouped by category; the asset list is paged under a byte budget and count limit (`offset` + `coverage.nextOffset`/`exhausted`/`byteLimited` to fetch the next page, totals always complete). |
| `ripper_extract` | Extract assets to disk with category filters and optional AES-256 decryption keys. |
| `ripper_scan_binary` | Run Shannon entropy scans, find AES keys (optional `pakPath` verification), and extract IL2CPP metadata headers. |

---

## 🔬 Reverse Engineering Ecosystem

Universal Asset Ripper forms the upstream reconnaissance and extraction hub within a comprehensive SRE toolchain:

| Tool | Category | Specialty & Role in Pipeline |
| :--- | :--- | :--- |
| **[morluto/rea](https://github.com/morluto/rea)** | Agentic SRE | Autonomous LLM agents consuming Evidence Bundles to plan reverse engineering steps. |
| **[Ghidra](https://github.com/NationalSecurityAgency/ghidra)** | Static SRE | Deep native disassembly and C pseudocode decompilation (x86/x64/ARM). |
| **[Cpp2IL](https://github.com/SamboyCoding/Cpp2IL)** | Unity IL2CPP | Reconstructs executable CIL (.NET) bytecode from `GameAssembly.dll` for decompilation in dnSpy/ILSpy. |
| **[JADX](https://github.com/skylot/jadx)** | Android SRE | Dex-to-Java decompiler for unpacking APK/AAB packages, manifests, and JNI bridges. |
| **[Frida](https://github.com/frida/frida)** | Dynamic SRE | Runtime memory hooking to capture live AES keys and dump uncompressed asset buffers. |
| **[universal-modder](https://github.com/rehan-remade/universal-modder)** | Modding Studio | Downstream mod injection, generative AI assets (fal.ai/ComfyUI), and in-game automated testing. |

---

## 📚 Technical Documentation

* 📘 [Detailed Architecture](docs/architecture.md)
* 📗 [Engine Deep Dive & Tooling Guide](docs/engines.md)
* 🧭 [RE Ecosystem Catalog (external tool triage)](docs/ecosystem-catalog.md)
* 📙 [REA & AI Agent Integration Guide](docs/rea-guide.md)
* 📕 [REAP Prompts & Investigation Methodology](docs/rea-prompts.md)
* ⚡ [Lean RE Skill (`leanrea`)](.zcode/skills/leanrea/SKILL.md)
* 🛡️ [Clean-Room Porting Skill](.zcode/skills/clean-room-port/SKILL.md)

---

## 🧪 Testing

The test suite validates parser accuracy against synthetically generated binary containers (PE headers, Godot PCK archives, and AES memory blocks):

```bash
npm test
```

Check your environment (Node.js, repak, AssetRipper, rea, the decompiler engines, `ilspycmd` and `apktool`) with `ripper doctor` (`--json` for machine-readable output).

---

## 🛠️ Development

```bash
npm ci                  # install
npm run lint            # ESLint (flat config, typescript-eslint)
npx tsc --noEmit        # type check
npm run build           # compile to dist/
npm test                # build + vitest
npm run test:coverage   # vitest with v8 coverage
npm run clean           # remove dist/ and coverage/
```

Validation runs locally: `npm run lint` (ESLint, 0 warnings), `npm run build` (tsc) and `npm test` (vitest). This repository carries no CI configuration by policy — never add `.github/workflows/` files or CI badges.

---

## 📄 License

MIT © [laurentvv](https://github.com/laurentvv)
