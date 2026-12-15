# Reverse Engineering Ecosystem Catalog

> Survey of 20 external tools (shared 2026-11-07), triaged against what this
> repository already ships. Upstream READMEs and repo metadata were fetched on
> **2026-11-07** to `.scratch/ecosystem-2026-11-07/` (git-ignored evidence, one
> directory per tool). **Refreshed 2026-12-14** against the same sources
> (evidence: `.scratch/ecosystem-refresh-2026-12-14.md`, git-ignored) — new
> pins in the table at the bottom; verdict changes flagged inline.
> **Extended 2026-12-15** with the Recomp tracker mining (§A.8, evidence
> `.scratch/recomp-2026-12-15/`).
> Companion docs: [decompiler-guide.md](decompiler-guide.md),
> [rea-guide.md](rea-guide.md), [workflow-clean-room-reimplementation.md](workflow-clean-room-reimplementation.md).

---

## Verdict at a glance

| Verdict | Tool | Latest release (refresh 2026-12-14) | Rationale |
| :-- | :-- | :-- | :-- |
| **Postponed** (was Adopt) | GhidraMCP (LaurieWired) | 2.0 (2026-10-10, unchanged) | Still requires Ghidra **12.1.4**; our bridge runs Ghidra 12.2. No upstream commit since 2026-10-10, zero 12.2-compat issues filed. Revisit when a 12.2-compatible release ships (see §A.1). |
| **Adopt** | Hex-Rays IDA MCP (official) | v20261207.0.1 (2026-12-07) | Official IDA MCP server now ships date-stamped releases; latest adds an opencode plugin by mrexodia — the two IDA MCP servers are converging. |
| **Adopt** | ida-pro-mcp (mrexodia) | 1.4.0 | Fallback when IDA < 9.4; requires idalib activation. |
| **Adopt** | Apktool | v3.0.3 | Decodes APK resources/manifest/raw assets — the Android packaging layer our native parsers and rea's jadx bridge do not cover. |
| **Adopt** | ILSpy (`ilspycmd`) | v11.3 (ilspycmd 11.3.0.10298) | Headless .NET decompiler for Unity Mono `Assembly-CSharp.dll` → C# source; 11.3 (2026-12-12) is a security release with XML/PDB sidecars. |
| **Adopt** | Speedrunlab self-learning loop | no releases (skill) | Parity-checklist methodology upgrade for our `clean-room-port` skill. |
| **Adopt** | zhuyansen/awesome-ai-reverse-engineering | — (list, regen 2026-12-13) | Closest live replacement for the dead `wtsxDev` list; 116 graded repos incl. REA, GhidraMCP, IDA MCP, jadx-ai-mcp. |
| **Adopt** | morluto/awesome-reverse-engineering | — (list, CC0) | NEW 2026-12-14: ~180 link-checked entries in 19 categories; strong Game-RE and MCP-for-RE sections (see §A.7). |
| **Candidate** | Recomp tracker (recompsoftware.com) | — (site, data pin 2026-12-15) | NEW 2026-12-15: community tracker for decomp/recomp/preservation projects with open raw JSON; mining source (see §A.8). Its gem — bethington/ghidra-mcp v7.2.0, Ghidra **12.2**-compatible — unblocks the postponed §A.1 Ghidra-MCP gap. |
| Covered | rea (morluto) | rea-agents-7.1.0 (2026-12-09) | Vendored at **7.1.0** (synced 2026-12-15; breaking 7.x line: agent budgets, paged Evidence, .NET/BAML deepening). Sync tracked by `npm run sync:rea:check`. |
| Covered | Ghidra | 12.2 (unchanged) | Bridged via `rea/bridge/ghidra` + native Sleigh engine in `ripper audit`; note GhidraMCP pins 12.1.4. |
| Covered | jadx | v1.5.7 (2026-11-18, security: JDK "Java4Shell" CVE-2026-114938) | `rea/bridge/android/ReaJadxBridge.java`. |
| Covered | Frida | 17.31.1 (2026-12-08) | rea runtime observation + ecosystem table in README. |
| Covered | mitmproxy | v12.3.1 (unchanged) | `rea/bridge/mitmproxy`. |
| Covered | rizin | v0.9.1 (unchanged) | Cutter/rizin backend (decompiler-guide §2.C). |
| Covered | Hopper | — | `rea/bridge/hopper_bridge.py`. |
| Reject | radare2 | 6.2.6 | rizin is its fork and already the integrated engine; duplicate. |
| Reject | x64dbg | 2026.05.27 | GUI-only manual debugger; our pipeline is headless, runtime observation goes through rea (LLDB tracer, pwndbg/pwntools). |
| Reject | ImHex | v1.38.1 | GUI hex editor (GPL-2.0); parsers are prototyped natively in TS against synthetic fixtures, no agent surface. |
| Reject | angr | — | Python symbolic execution, CTF-oriented; no fit with a TypeScript extraction pipeline. |
| Reject | raddebugger | v0.9.29-alpha | Alpha, x64-only, GUI, converts PDB/DWARF for code you build — shipped games carry no symbols; not agent-drivable. |
| Reject | dnSpy | (archived) | Upstream archived 2020-12-20; use the dnSpyex fork for GUI debugging, `ilspycmd` for headless. |
| Reject | wtsxDev/awesome-ai-reverse-engineering | — | Repo deleted (HTTP 404). |
| Reject | alphaSeclab/awesome-reverse-engineering | — | 258 KB general mega-list, no project-specific signal. |
| Reject | cabbitar Substack | — | Profile exposes no posts; nothing assessable. |

---

## A. Adopt — integration notes

### A.1 GhidraMCP 2.0 (Apache-2.0, LaurieWired) — **POSTPONED**

> Refresh 2026-12-14: adoption is postponed. GhidraMCP 2.0 (last commit
> 2026-10-10) still targets Ghidra **12.1.4** only, while this repository
> bridges Ghidra 12.2 — no compatible release exists yet and not even a
> 12.2-compat issue has been filed upstream. The integration notes below are
> kept for the day a compatible build ships.
> Update 2026-12-15: a Ghidra 12.2-compatible agent surface now exists —
> see §A.8, find 1 (bethington/ghidra-mcp, different project).

MCP server + Ghidra plugin: decompile, rename methods/data, list
methods/classes/imports/exports — the interactive counterpart to our batch
`ripper audit` (native Sleigh, < 900 ms/function). Requires **Ghidra 12.1.4**
(not 12.2 yet) and the extension zip from its releases.

```json
{
  "mcpServers": {
    "ghidra": {
      "command": "uvx",
      "args": ["--from", "git+https://github.com/LaurieWired/GhidraMCP",
               "ghidra-mcp", "--ghidra-server", "http://127.0.0.1:8080/"]
    }
  }
}
```

Headless (no Ghidra GUI) via PyGhidra, reusable for CI-style runs:

```bash
uvx --python 3.13 --from "ghidra-mcp[headless] @ git+https://github.com/LaurieWired/GhidraMCP" \
    ghidra-mcp --headless --binary /path/to/target   # add --project DIR to persist
```

### A.2 IDA MCP (Hex-Rays official, then mrexodia fallback)

- **Primary — [HexRaysSA/ida-mcp](https://github.com/HexRaysSA/ida-mcp)**:
  IDA 9.4+, headless worker on idalib, GUI bridging via plugin.
  Refresh 2026-12-14: now ships date-stamped releases (series
  `v2026xxxx.x.x`, latest `v20261207.0.1` adding an opencode plugin by
  mrexodia — the two IDA MCP servers are converging).
  ```bash
  uvx ida-hcli mcp install          # installs GUI plugin + agent plugins
  ```
- **Fallback — [mrexodia/ida-pro-mcp](https://github.com/mrexodia/ida-pro-mcp) 1.4.0**:
  IDA 8.3+/9 (IDA Free not supported); activate idalib first:
  ```bash
  uv run "C:\Program Files\IDA Professional 9.3\idalib\python\py-activate-idalib.py"
  ```
  Its README also ships battle-tested RE prompt discipline (never convert
  number bases by hand — use the `int_convert` tool; rename → retype →
  comment loop) worth reusing in our REAP prompts.

The ripper keeps its `IDA_PATH` headless bridge (`ripper decompile --backend
ida`); the MCP servers add interactive agent sessions on top.

### A.3 Apktool 3.0.3 (Apache-2.0, iBotPeaches)

`main` is now the 3.x line (2.x in maintenance). Fills our Android packaging
gap — rea's jadx bridge recovers Java sources, Apktool decodes what jadx does
not: `AndroidManifest.xml`, `resources.arsc` → res/, raw `assets/` (where
Unity `bin/Data`, IL2CPP `global-metadata.dat` and obb payload hints live).

```bash
apktool d game.apk -o apk-out -s      # -s = skip smali, resources + assets only
```

Natural pre-step for `ripper detect`/`inspect` on extracted
`assets/bin/Data/...` content.

### A.4 ILSpy 11.2 / `ilspycmd` (MIT, icsharpcode)

Scriptable, cross-platform .NET decompiler — the headless replacement for the
GUI dnSpy step of the Unity flow (Mono backend → `Assembly-CSharp.dll`;
IL2CPP keeps going through Cpp2IL first, then ILSpy for readable C#).

```bash
dotnet tool install -g ilspycmd
ilspycmd -p -o ./decompiled ./Assembly-CSharp.dll    # -p = whole project mode
```

Refresh 2026-12-14: ILSpy v11.3 (ilspycmd NuGet 11.3.0.10298) is a
security-focused release (malformed-metadata hardening) that adds package
XML + PDB sidecars and requires the .NET 10 runtime. Its guidance for
untrusted assemblies: do not whole-project-decompile on Windows — prefer a
disposable non-Windows VM.

Also ships PowerShell cmdlets and an Avalonia GUI. dnSpy upstream is
**archived since 2020-12-20** — use the dnSpyex fork when a debugging GUI is
really needed.

### A.5 Speedrunlab self-learning loop (MIT, skill)

Not a tool but a methodology upgrade directly applicable to
[`workflow-clean-room-reimplementation.md`](workflow-clean-room-reimplementation.md)
and the `clean-room-port` skill: the examination inventory becomes a **signed
parity checklist** (one testable behaviour per item, tiered must/should/out,
concrete input + expected output), the build is scored
must-haves-passing/total each iteration, and "done" means every must-have
passing in **two consecutive reviews** — with stop rules (stalled score,
protected material needed, budget spent) and a learning loop that stages
fix-recipes for approval. Install as a companion skill next to
`clean-room-port` in `.zcode/skills/` if adopted.

### A.6 zhuyansen/awesome-ai-reverse-engineering

The linked `wtsxDev` list is gone (404). This is the closest live equivalent:
agent-RE repos individually read and security-graded (Ghidra MCP, IDA Pro
MCP, jadx, Frida, skills, REA) — a mining source for future tool evaluations.
Refresh 2026-12-14: 116 repos / 5 categories, data regenerated 2026-12-13;
notable: reverse-skill (46k★), jadx-ai-mcp (3.1k★, JADX plugin with embedded
MCP server).

### A.7 morluto/awesome-reverse-engineering (added 2026-12-14)

Curated CC0 awesome-list (~180 entries, 19 categories, weekly automated link
checks) from the REA author — effectively a vetted, link-checked index of the
same ecosystem this catalog covers. Kept as a mining source; the directly
relevant finds:

- **Game-RE section** (aligned with our adapters): AssetRipper, FModel,
  UModel, GDRE Tools, Il2CppDumper/Cpp2IL, Source 2 Viewer, vgmstream — plus
  a pointer to a companion list, "Awesome Game File Format Reversing".
- **MCP-for-RE section**: official WinDbg MCP (built into WinDbg
  1.2610.1001.0+), radare2 MCP, JADX-AI-MCP, Chrome DevTools MCP, Binary
  Ninja MCP (headless needs a paid license).
- **Agent-oriented patterns to watch**: Fission (decompiler exposing a
  versioned JSON output contract for agents — a pattern reference for our
  MCP orchestrator), hexvero (Electron triage CLI + MCP server), WhatsABI
  (TypeScript ABI inference from bytecode).

### A.8 Recomp tracker — recompsoftware.com (added 2026-12-15)

Community tracker for decompilation, recompilation, clean-room and
preservation projects: **2,704 entries** (games 1,686 / RE tooling 564 /
preservation 220 / OS & system 157 / clean-room app rewrites 77), daily
updates, per-project progress %, RSS (`/releases.xml`). Not affiliated with
any publisher. Site: [recompsoftware.com](https://recompsoftware.com/); no
API, but the whole dataset is open on
[andrewnakas/recompsoftware](https://github.com/andrewnakas/recompsoftware)
— `data/projects/<category>.json`, one JSON array per category, fields
documented in `data/SCHEMA.md` (method, status, progress %, licence, repo,
release dates, `provenance`: human-led / ai-assisted / ai-generated).

Mined 2026-12-15 against our stack (data pin commit `c638819`, evidence in
`.scratch/recomp-2026-12-15/`, git-ignored):

- **[bethington/ghidra-mcp](https://github.com/bethington/ghidra-mcp) v7.2.0
  (6.5k★, active)** — the gem. Unrelated to the postponed LaurieWired
  GhidraMCP (§A.1): a Ghidra GUI plugin **and headless server** exposing
  **227 MCP tools** (batch operations, lazy tool loading, Docker/CI mode),
  with **Ghidra 12.2 as its stated prerequisite** — exactly our installed
  version. This unblocks the Ghidra-MCP agent surface §A.1 was waiting for,
  in headless mode fitting our pipeline. Script endpoints
  (`/run_script_inline`, arbitrary Java) are off by default since v5.4.1.
- **[Rewind](https://github.com/ratman-bit/Rewind-IL2CPP-Decompiler)
  v0.1.274 (Apache-2.0, active 2026-12)** — Unity IL2CPP decompiler that
  **lifts native x64/ARM64 method bodies back** and writes .NET assemblies
  + C# source, beyond the metadata-only Cpp2IL step our IL2CPP flow uses
  (Cpp2IL → ilspycmd). Adoption would close our known IL2CPP "no method
  bodies" gap; sibling project `il2csharp` pursues the same idea (wip).
- **Agent-facing Android decompilers** — [Droid
  ASC](https://github.com/MG1937/ASC) (2.7k★, "fast, lightweight Android
  decompiler designed for Agents", global cross-reference search over
  hundred-MB APKs), [ddc](https://github.com/ejfkdev/ddc) (Rust DEX→Java,
  javac-verified output, millisecond queries over decompiled apps) and
  DexDec (Rust, shares analysis state with coding agents) — candidates to
  complement the jadx bridge for large APKs; DECX wraps JADX itself for
  AI-assisted analysis.
- **[ceasta](https://github.com/ngwg/ceasta) v0.12.0** — disassembler +
  decompiler + debugger (x64dbg-style) in one, PE/ELF/Mach-O, Lua plugins,
  with a **built-in MCP server** so an agent can debug, not just read.
- Context finds, no action: `UndertaleModTool` (GameMaker: unpack/decompile
  — a format family we do not parse yet), `xbox-reversing` (Xbox 360
  STFS/GDFX/XEX parsers + 010 templates), `QuickBMS` mirror (universal
  scripted archive extractor, reference for archive-format coverage),
  `UELib` (UE1–3 package parser, UnrealScript decompiler), `jd-mcp-duo`
  (JD-Core/CFR/Procyon/Vineflower/JADX behind one MCP server), and the
  recomp-runtime landscape (ReXGlue SDK powers 67 Xbox 360 ports;
  N64: Recompiled powers 47; splat/m2c/objdiff/decomp.me form the matching
  decomp toolchain).

**Caveat**: the tracker's own release pins lag upstream for tools (Cpp2IL
shown at 2022.0.7, rea at 6.4.0, ghidra-mcp at 6.0.0 vs live 7.2.0) — use
it for **discovery only**, never as a version source; re-verify every pin
against the upstream repo, as everywhere else in this catalog.

---

## B. Already covered — where

| Capability | In-repo home |
| :-- | :-- |
| rea engine (v6.8.0, = latest upstream `rea-agents-6.8.0` of 2026-10-25) | `rea/`, sync via `npm run sync:rea:check` |
| Ghidra headless + native Sleigh decompilation | `rea/bridge/ghidra`, `src/` audit pipeline, [decompiler-guide.md](decompiler-guide.md) |
| jadx (Android Java layer) | `rea/bridge/android/ReaJadxBridge.java` |
| mitmproxy (traffic capture) | `rea/bridge/mitmproxy` |
| Cutter/rizin, Hopper, IDA headless, Binutils | `rea/bridge/cutter`, `rea/bridge/hopper_bridge.py`, decompiler-guide |
| Frida (runtime hooking) | rea skills + README ecosystem table |

---

## C. Rejected — evidence

Each verdict is backed by the fetched upstream README under
`.scratch/ecosystem-2026-11-07/`:

- **radare2 6.2.6** — rizin forked from it; Cutter/rizin is already the
  integrated engine. Adding r2 would duplicate the disassembly backend.
- **x64dbg 2026.05.27** — interactive GUI debugger for manual analysis;
  no headless/agent surface. Runtime observation is already covered by rea
  (`rea_lldb_tracer.py`, pwndbg/pwntools bridges, process bridge).
- **ImHex v1.38.1** — GUI hex editor + pattern language (GPL-2.0). Our
  container parsers are developed natively in TypeScript against synthetic
  fixtures with round-trip tests; no place in the automated pipeline.
- **angr** — symbolic execution framework (Python, BSD-2), CTF/crackme
  oriented; nothing in the extraction pipeline needs SMT solving.
- **raddebugger v0.9.29-alpha** — Epic's native debugger is alpha, x64-only,
  GUI-first, and converts PDB/DWARF for software you build. Shipped game
  binaries ship no debug info; would not attach usefully.
- **dnSpy** — upstream archived 2020-12-20 (metadata: `archived: true`).
- **alphaSeclab/awesome-reverse-engineering** — 258 KB general-purpose
  mega-list; no signal specific to this stack.
- **cabbitar Substack** — profile page exposes zero posts; nothing to assess.

---

## Version pins at survey time (2026-11-07)

| Repo | Latest release | Published |
| :-- | :-- | :-- |
| morluto/rea | rea-agents-6.8.0 | 2026-10-25 |
| NationalSecurityAgency/ghidra | Ghidra_12.2_build | 2026-10-22 |
| LaurieWired/GhidraMCP | 2.0 | 2026-10-10 |
| mrexodia/ida-pro-mcp | 1.4.0 | 2025-10-06 |
| HexRaysSA/ida-mcp | (no releases, repo) | — |
| iBotPeaches/Apktool | v3.0.3 | 2026-07-20 |
| icsharpcode/ILSpy | v11.2 | 2026-10-27 |
| skylot/jadx | v1.5.6 | 2026-07-10 |
| frida/frida | 17.26.2 | 2026-11-07 |
| mitmproxy/mitmproxy | v12.3.1 | 2026-10-25 |
| radareorg/radare2 | 6.2.6 | 2026-11-05 |
| rizinorg/rizin | v0.9.1 | 2026-06-29 |
| WerWolv/ImHex | v1.38.1 | 2025-12-21 |
| EpicGames/raddebugger | v0.9.29-alpha | 2026-09-30 |
| x64dbg/x64dbg | 2026.05.27 | 2026-05-27 |

## Version pins at refresh time (2026-12-14)

Evidence: `.scratch/ecosystem-refresh-2026-12-14.md` (git-ignored; GitHub REST
API + NuGet flat-container + frida.re/news, captured 2026-12-14). Note: the
`rea-agents-6.8.0` release object disappeared from the upstream releases API —
only 6.10.1 / 7.0.0 / 7.1.0 are listed now.

| Repo | Latest release | Published | Changed since survey |
| :-- | :-- | :-- | :-- |
| morluto/rea | rea-agents-7.1.0 | 2026-12-09 | yes — breaking 7.x line (agent budgets, paged Evidence, firmware + .NET/BAML deepening, new readers SWF/EVTX/PyTorch…) |
| NationalSecurityAgency/ghidra | Ghidra_12.2_build | 2026-10-22 | no |
| LaurieWired/GhidraMCP | 2.0 | 2026-10-10 | no — still Ghidra 12.1.4 only, zero commits since 2026-10-10 |
| mrexodia/ida-pro-mcp | 1.4.0 | 2025-10-06 | no (master active, releases lag) |
| HexRaysSA/ida-mcp | v20261207.0.1 | 2026-12-07 | yes — date-stamped release series; opencode plugin by mrexodia |
| iBotPeaches/Apktool | v3.0.3 | 2026-07-20 | no |
| icsharpcode/ILSpy | v11.3 (ilspycmd 11.3.0.10298) | 2026-12-12 | yes — security release, XML/PDB sidecars, .NET 10 runtime |
| skylot/jadx | v1.5.7 | 2026-11-18 | yes — security (JDK "Java4Shell" CVE-2026-114938), Windows MSI |
| frida/frida | 17.31.1 | 2026-12-08 | yes — 17 point releases (non-rooted Android attach, hooks live on attach, Windows sandboxed processes) |
| mitmproxy/mitmproxy | v12.3.1 | 2026-10-25 | no |
| rizinorg/rizin | v0.9.1 | 2026-06-29 | no |

Watch item: GhidraMCP has no Ghidra 12.2-compatible build (§A.1) — if a
future Ghidra upgrade lands, re-check its releases before any adoption.
