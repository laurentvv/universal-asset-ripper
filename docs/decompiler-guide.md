# Decompiler & Reverse Engineering Backends Guide

`universal-asset-ripper` integrates support for the industry's leading reverse engineering and binary analysis engines: **NSA Ghidra**, **Cutter / Rizin**, **Hopper Disassembler**, **IDA Pro / Hex-Rays**, and **GNU Binutils / LLVM**, plus managed/native specialist lanes (**ILSpy**, **Ghidra MCP REST**, **Rewind**).

This guide covers setup, capabilities, environment variables, CLI commands, and MCP orchestration.

---

## 1. Engine Capabilities Matrix

| Engine | Primary Language / Platform | Disassembly | Decompilation | Symbols & Imports | Control Flow Graph | Zero-Install Baseline |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: |
| **GNU Binutils** (`objdump`, `nm`, `strings`) | Native C/C++ / All platforms | ✔ | ✖ | ✔ | ✖ | **✔ (Default on MSYS2/PATH)** |
| **NSA Ghidra** | Java / Sleigh decompiler | ✔ | ✔ (C) | ✔ | ✔ | ✖ (Requires JDK 17/21 + Ghidra) |
| **Cutter / Rizin** | C++ / Qt / Rizin engine | ✔ | ✔ (Ghidra/rz-ghidra) | ✔ | ✔ | ✖ (Stand-alone app / winget) |
| **Hopper Disassembler** | Objective-C / macOS / Linux / Win | ✔ | ✔ (Pseudo-C) | ✔ | ✔ | ✖ (Commercial) |
| **IDA Pro / Free** | Native C++ / Hex-Rays | ✔ | ✔ (Hex-Rays) | ✔ | ✔ | ✖ (Commercial / Free tier) |
| **ILSpy** (`ilspycmd`) | Managed .NET (CIL → C#) | ✖ | ✔ (C# project) | ✖ | ✖ | ✖ (`dotnet tool install -g ilspycmd`) |
| **Ghidra MCP REST** (`ghidra-rest`) | Native / headless GhidraMCP daemon | ✖ | ✔ (C, one function per call) | ✖ (ripper routes symbols to Binutils; the server exposes its own tools) | ✖ | ✖ (requires a started headless server) |
| **Rewind** (`rewind`) | Managed Unity IL2CPP (native → IL/C#) | ✖ | ✔ (rebuilt assemblies + C#) | ✖ | ✖ | ✖ (portable release or `REWIND_COMMAND`) |

ILSpy is **never auto-selected**: it serves managed .NET assemblies only (explicit `--backend ilspy`, or `ripper audit`'s `.NET` branch). Native binaries keep going through Ghidra/Cutter/IDA.

`ghidra-rest` is **never auto-selected** either: it drives a [bethington/ghidra-mcp](https://github.com/bethington/ghidra-mcp) headless REST daemon (Apache-2.0; Ghidra 12.2+, evaluated live — see `docs/ecosystem-catalog.md` §A.8) over plain HTTP, no Python bridge. Point `GHIDRA_MCP_URL` at the started server (e.g. `http://127.0.0.1:8089`), set `GHIDRA_MCP_TOKEN` when the server has one (`GHIDRA_MCP_TIMEOUT_MS` for per-request timeout, default 120 s), then `ripper decompile target.exe --backend ghidra-rest`. The backend imports + auto-analyzes the binary server-side, picks the entry point when no `--function` is given, and returns the decompiled C function. Bearer tokens are read from the environment only and never logged.

`rewind` is **never auto-selected** too: it decompiles Unity IL2CPP builds only (GameAssembly.dll / libil2cpp.so + global-metadata.dat) and rebuilds .NET assemblies **with recovered method bodies** — beyond the metadata-only Cpp2IL step (ratman-bit/Rewind-IL2CPP-Decompiler, Apache-2.0; CLI evaluated live — §A.8). Discovery: `REWIND_COMMAND` (file or folder), `REWIND_HOME` (portable layout `<REWIND_HOME>/current/rewind.exe`), or `PATH`. Set `REWIND_METADATA` when global-metadata.dat is not beside the binary (passed as `--metadata`). Typed failures: exit 1 with metadata hint (`REWIND_METADATA`), exit 1 "no IL2CPP binary" (Mono builds → `--backend ilspy`), exit 3 non-standard/protected build. Per-method gaps are listed in `recovery-report.tsv` next to the output and surfaced as warnings.

### Android fast lane: `droidasc` commands

For Android APKs, three commands use [Droid ASC](https://github.com/MG1937/ASC) (`droidasc`, Apache-2.0; live-evaluated §A.8) as a **sub-second point lane beside the jadx bridge** (jadx stays the whole-tree export path): `ripper android-xref <apk> <string|type|extends|impl|method|field> <query> [--json] [--threads N] [--timeout-seconds <s>]` (cross-references, pipe-delimited parsing, empty result = empty list; `--threads` defaults to 8, timeouts default to 120 s / 120 s / 60 s), `ripper android-class <apk> <class>` (single class → Java), `ripper android-manifest <apk>` (decoded XML). Discovery: `DROIDASC_COMMAND` or `PATH`; probe visible in `ripper doctor`.

---

## 2. Installation & Configuration

### A. GNU Binutils (Zero-Install Baseline)
Binutils is already available on systems with MSYS2, Git for Windows, MinGW, or Linux/macOS toolchains.
- Checked locations: `C:\msys64\ucrt64\bin`, `C:\msys64\mingw64\bin`, `C:\Program Files\Git\usr\bin`, or system `PATH`.
- Verification: `ripper decompilers`

### B. NSA Ghidra
Ghidra provides headless script execution and automated C decompilation.
- **Windows (via winget)**:
  ```powershell
  winget install NSA.Ghidra
  ```
- **Manual Zip download**:
  Download from [NSA Ghidra Releases](https://github.com/NationalSecurityAgency/ghidra/releases) and extract to `C:\tools\ghidra`.
- **Environment variable**:
  ```powershell
  [Environment]::SetEnvironmentVariable("GHIDRA_INSTALL_DIR", "C:\tools\ghidra_11.x", "User")
  $env:GHIDRA_INSTALL_DIR = "C:\tools\ghidra_11.x"
  ```
- **Prerequisite**: Java JDK 17 or JDK 21 (`JAVA_HOME` set).

### C. Cutter / Rizin with Native NSA Ghidra Engine
Cutter is an open-source reverse engineering framework powered by Rizin and the native NSA Ghidra decompiler plugin (`rz-ghidra`).
- **Portable Standalone Deployment (Zero-Java)**:
  Extract portable `Cutter-v2.5.0-Windows-x86_64.zip` and `rizin-windows-shared64.zip` into `D:\tools\Cutter` and `D:\tools\rizin`.
- **Environment variables**:
  ```powershell
  $env:CUTTER_PATH = "D:\tools\rizin-win-installer-clang_cl-64\bin\rizin.exe"
  $env:SLEIGHHOME = "D:\tools\Cutter\Cutter-v2.5.0-Windows-x86_64\lib\rizin\plugins\rz_ghidra_sleigh"
  ```
- **Performance Benchmark**:
  - Function decompilation: **< 900 ms** per routine.
  - Full multi-binary suite (5 binaries, 27 functions + resource extraction): **1m 31s**.

### D. Hopper Disassembler
Hopper specializes in 32-bit and 64-bit x86 and ARM binaries.
- **Download**: [hopperapp.com](https://www.hopperapp.com/)
- **Environment variable**:
  ```powershell
  [Environment]::SetEnvironmentVariable("HOPPER_PATH", "C:\Program Files\Hopper Disassembler v4\hopper.exe", "User")
  $env:HOPPER_PATH = "C:\Program Files\Hopper Disassembler v4\hopper.exe"
  ```

### E. IDA Pro / Hex-Rays
IDA Pro can be driven in headless/batch mode via `idat64.exe` or `ida64.exe`.
- **Environment variable**:
  ```powershell
  [Environment]::SetEnvironmentVariable("IDA_PATH", "C:\Program Files\IDA Pro 8.4\idat64.exe", "User")
  $env:IDA_PATH = "C:\Program Files\IDA Pro 8.4\idat64.exe"
  ```

---

## 3. CLI Commands

### Inspect Engine Status
```bash
ripper decompilers
# or as JSON:
ripper decompilers --json
```

### Disassemble Binary Code
Disassembles machine instructions with Intel syntax, opcodes, and virtual addresses:
```bash
# Disassemble first 50 instructions
ripper disasm "C:\Program Files\Notepad++\notepad++.exe" -n 50

# Disassemble with specific function target or address
ripper disasm "C:\Program Files\Notepad++\notepad++.exe" -f "140001000" -n 25

# Select explicit backend (binutils, cutter, ghidra, hopper, ida)
ripper disasm "C:\Program Files\Notepad++\notepad++.exe" --backend binutils
```

### Dump Symbols, Functions & Imports
Extracts the symbol table, imported APIs, and addresses:
```bash
# Dump all symbols
ripper symbols "C:\Program Files\Notepad++\notepad++.exe"

# Filter by API or DLL name
ripper symbols "C:\Program Files\Notepad++\notepad++.exe" --filter "Create"
ripper symbols "C:\Program Files\Notepad++\notepad++.exe" --filter "USER32"
```

### Automated Directory Audit & Mandatory Decompilation
Runs end-to-end binary discovery, PE visual resource extraction, and decompiles key routines by default:
```bash
# Automated audit + decompilation of all discovered binaries
ripper audit "C:\Program Files\Notepad++" -o ./audit_output

# Skip decompilation if only performing visual/surface audit:
ripper audit "C:\Program Files\Notepad++" -o ./audit_output --no-decompile
```

### Decompile Function to C
Decompiles binary machine code into high-level C/pseudocode using Ghidra or Cutter:
```bash
# Decompile plugin export with Cutter/Ghidra
ripper decompile "plugins/mimeTools/mimeTools.dll" -f sym.mimeTools.dll_getName --backend cutter

# Decompile executable entrypoint
ripper decompile "notepad++.exe" -f entry0 --backend cutter -o ./decompiled_entry.c
```

### Environment Doctor Check
```bash
ripper doctor
```

---

## 4. MCP Tools for AI Agents

When `universal-asset-ripper` runs as an MCP server (`ripper mcp`), agents have access to:

1. **`ripper_decompiler_status`**: Queries all installed decompiler backends and their readiness.
2. **`ripper_disassemble`**: Disassembles machine code with instruction counts, offsets, and syntax options.
3. **`ripper_dump_symbols`**: Retrieves function and import symbols with optional substring filter.
4. **`ripper_decompile`**: Requests headless decompilation of target procedures.
