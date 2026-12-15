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

| Verdict | Tool | Latest release (refresh 2026-12-14/15) | Rationale |
| :-- | :-- | :-- | :-- |
| **Postponed** (was Adopt) | GhidraMCP (LaurieWired) | 2.0 (2026-10-10, unchanged) | Still requires Ghidra **12.1.4**; our bridge runs Ghidra 12.2. No upstream commit since 2026-10-10, zero 12.2-compat issues filed. Revisit when a 12.2-compatible release ships (see §A.1). |
| **Adopt** | Hex-Rays IDA MCP (official) | v20261207.0.1 (2026-12-07) | Official IDA MCP server now ships date-stamped releases; latest adds an opencode plugin by mrexodia — the two IDA MCP servers are converging. |
| **Adopt** | ida-pro-mcp (mrexodia) | 1.4.0 | Fallback when IDA < 9.4; requires idalib activation. |
| **Adopt** | Apktool | v3.0.3 | Decodes APK resources/manifest/raw assets — the Android packaging layer our native parsers and rea's jadx bridge do not cover. |
| **Adopt** | ILSpy (`ilspycmd`) | v11.3 (ilspycmd 11.3.0.10298) | Headless .NET decompiler for Unity Mono `Assembly-CSharp.dll` → C# source; 11.3 (2026-12-12) is a security release with XML/PDB sidecars. |
| **Adopt** | Speedrunlab self-learning loop | no releases (skill) | Parity-checklist methodology upgrade for our `clean-room-port` skill. |
| **Adopt** | zhuyansen/awesome-ai-reverse-engineering | — (list, regen 2026-12-13) | Closest live replacement for the dead `wtsxDev` list; 116 graded repos incl. REA, GhidraMCP, IDA MCP, jadx-ai-mcp. |
| **Adopt** | morluto/awesome-reverse-engineering | — (list, CC0) | NEW 2026-12-14: ~180 link-checked entries in 19 categories; strong Game-RE and MCP-for-RE sections (see §A.7). |
| **Candidate** (eval passed) | ghidra-mcp (bethington) | v7.2.0 (live-evaluated 2026-12-15) | Former Recomp-tracker gem: Ghidra **12.2**-compatible headless REST daemon — validated end-to-end on our stack (§A.8, find 1); unblocks the postponed §A.1 Ghidra-MCP gap. |
| **Candidate** | Recomp tracker (recompsoftware.com) | — (site, data pin 2026-12-15) | NEW 2026-12-15: community tracker for decomp/recomp/preservation projects with open raw JSON; mining source (see §A.8); its top gem — bethington/ghidra-mcp v7.2.0, Ghidra **12.2**-compatible — unblocks the postponed §A.1 Ghidra-MCP gap; source of the five gem finds below. |
| **Candidate** (eval passed) | Rewind (ratman-bit) | v0.1.274 (2026-12-03) | NEW 2026-12-15: Apache-2.0 IL2CPP decompiler emitting rebuilt .NET assemblies **with real method bodies** — full eval on a real game: 98.8 % of native bodies recovered, 0 stubs, 50 s (`--backend rewind` shipped; §A.8). |
| **Candidate** | Droid ASC (MG1937) | 0.1.2.post6 (PyPI `droidasc`; analyzed tag dev-0.1.2-post4) | NEW 2026-12-15: Apache-2.0 zero-index Android decompiler — fast xref + point-decompile lane beside jadx on huge APKs (§A.8). |
| **Candidate** | ddc (ejfkdev) | v0.1.35 (2026-11-02) | NEW 2026-12-15: MIT Rust DEX→Java — adopt its javac QA gates + scan-xref patterns; optional query backend (§A.8). |
| **Candidate** | ceasta (ngwg) | v0.12.0 (2026-09-25) | NEW 2026-12-15: GPL-3.0 disasm/decomp/debug + MCP — binary subprocess only; patterns clean-room (§A.8). |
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
  100 MB APKs), [ddc](https://github.com/ejfkdev/ddc) (Rust DEX→Java,
  javac-verified output, millisecond queries over decompiled apps) —
  candidates to complement the jadx bridge for large APKs; DECX wraps JADX
  itself for AI-assisted analysis. DexDec (Rust, shares analysis state with
  coding agents) rounds out the picture but stays a context find here (not
  analyzed in depth).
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
shown at 2022.0.7, rea at 6.4.0, bethington's ghidra-mcp at 6.0.0 vs live
7.2.0) — use
it for **discovery only**, never as a version source; re-verify every pin
against the upstream repo, as everywhere else in this catalog.

#### Adoption analysis (2026-12-15) — what to take from the five gems

All five repos cloned (shallow, HEAD pinned) under `D:\GIT_EXT\` as
read-only upstream copies; evidence: `.scratch/recomp-2026-12-15/`
(`clones.md` holds the per-repo HEAD commits). Licenses verified against
the cloned LICENSE/NOTICE files; analysis agents read the actual sources.

**1. bethington/ghidra-mcp — Apache-2.0 (+ NOTICE, acknowledged LaurieWired
lineage). Candidate #1: run for real.** Builds against our exact Ghidra 12.2
(`pom.xml` pin; Java 25). The headless mode is a long-lived **REST daemon**
(`GhidraMCPHeadlessServer.java`) — our pipeline can call it directly over
HTTP from Node (import → auto-analyze → poll `/analysis_status` → read
tools), no Python bridge needed for CI runs; it coexists with rea's Ghidra
bridge on a different port (default TCP 8089, per-PID UDS elsewhere;
Windows = TCP only). **Live eval 2026-12-15: validated end-to-end** —
portable JDK 25 + Ghidra 12.2 + the release extension jar launched headless
with the docker-entrypoint classpath recipe; 209 REST endpoints served;
bearer auth enforced (401/401/200; health endpoints exempt by design);
208-tool self-describing `/mcp/schema`; `whoami.exe` imported and
auto-analyzed (341 functions) with paged strings/functions and an exact
decompilation, all over plain HTTP from a shell (evidence:
`.scratch/recomp-2026-12-15/ghidra-mcp-eval.md`; portable installs under
`D:\tools\`). Launch frictions captured there: classpath needs
Windows-style paths, `--project` does not auto-create, and the server
starts happily **unauthenticated** if the token env var is not exported —
set `GHIDRA_MCP_AUTH_TOKEN` in the launching environment. Patterns worth
porting into our own MCP surfaces:
annotation-driven single-source tool catalog (one `@McpTool` → REST route +
`/mcp/schema` + dynamically built typed handlers), lazy tool groups with
`check_tools` fix-string hints, 5-tool facade dispatch mode, synthetic
`dry_run` implemented as Ghidra transaction rollback, count-scaled timeout
table with client-raisable cap + grace window, cancellation distinguishing
request-not-sent from outcome-unknown (never blind-retry POSTs), 5 s
request-scoped progress heartbeat, mandatory
readOnlyHint/destructiveHint classification enforced by a CI test, strict
program selectors (wrong-binary guard), golden `endpoints.json` schema
snapshot test.

**2. Rewind — Apache-2.0 (+ NOTICE). Candidate #2: wrap as our IL2CPP
method-body stage.** `rewind decompile` emits rebuilt .NET assemblies with
**real IL bodies** + faithful C# (self-reported 95.8–98.8% complete bodies
on its test games; x64 Windows + ARM64 Android; metadata 24–39; Unity 6.5+/
v104 rejected) — replacing the Cpp2IL-stub → ilspycmd path where we only
get signatures. Cheap triage: `rewind info` exit code 3 = non-standard/
protected build; consume `recovery-report.tsv` + `dump.cs` into audit
reports. **Full eval closed 2026-12-15 on a real game** — Among Us (Epic,
Unity 2022.3.44f1, metadata v31.1, x64; installed via the Epic launcher
during the eval): `rewind info` enumerates the whole binary — 78
assemblies / 17,154 types / 124,069 methods / **112,746 native bodies** —
in seconds; `rewind decompile --assembly Assembly-CSharp` (the game-logic
assembly, 17,957 native bodies in scope) then recovers **17,735 of those
17,957 completely (98.8 %), 222 marked with typed gaps, 0 stubs, in 50 s**
on 8 threads — the top band of the upstream claim; `recovery-report.tsv`
holds the gap rows; the rebuilt Assembly-CSharp.dll is a valid 4 MB PE and
the recovered C# was inspected visually (real control flow, coroutines
preserved as compiler state machines). Evidence: `.scratch/recomp-2026-
12-15/rewind-droidasc-eval.md`. Most durable ideas: gap markers instead of guesses
(`__Rewind.Opaque/Effect/Note` + a per-method reason row) — the discipline
to adopt for all our binary analyses; structural registration-table
discovery (no version-keyed offset tables); role-based runtime-function
identification (evidence/margin rules, `ThrowRoles.cs`); staged function
fingerprinting with displacement blanking (`FunctionFingerprint.cs`);
output determinism independent of thread count (`RecoveryThreads.cs`).
Risks: young (0.1.x), single maintainer, no in-repo test suite (empirical
validation only); signature libraries ship for a handful of Unity versions.

**3. Droid ASC (`droidasc`) — Apache-2.0. Candidate #3: fast lane beside
jadx.** Keep apktool + jadx for resources and whole-tree export; add
`droidasc findrefs string|type|method|field|extends|impl` as the xref lane
and `getclass` for point decompiles. **Live-evaluated 2026-12-15** on a
real 12.8 MB R8-obfuscated APK (F-Droid client, 24 530 classes): manifest
0.74 s, class list 0.33 s, point decompile ~0.9 s, string xref 5 hits in
0.50 s — all sub-second, no JVM warm-up, no disk cache (evidence:
`.scratch/recomp-2026-12-15/rewind-droidasc-eval.md`). Patterns: minimal-DEX
reconstruction so a decompiler only ever sees a small DEX; typed source
tokens (start/end char, kind, class, name, descriptor, declaration) as a
bridge output schema; stdin-JSON request → result-file worker IPC (no pipe
deadlock); smallest-first scheduling with stop-on-first-hit and
completion-order streaming; prefix-inflate partial ZIP reads; DEX041
multi-logical-DEX container handling. A parallel Rust rewrite
(`rust_ASC`) claims to be 10× faster for full-APK/batch use. Caveats: DAD-quality sources
(below jadx on Kotlin/R8 — keep jadx for readable exports), text-only CLI
(wrap + parse), findrefs has no exact-overload filter.

**4. ddc — MIT. Candidate #4: QA harness + patterns; optional query
backend.** Adopt its release-gating method for our jadx exports: two-tier
javac gates — a parse-only gate (`-XDshould-stop.ifNoError=PARSE`) over
every emitted file plus a type-checking battery against a real classpath —
with declared environment error floors so only attributable regressions
gate releases (metric set E1/S1/S2/D1/P1 in its `docs/quality.md`; the
parse gate alone missed a real multi-handler exception bug). Patterns:
scan-based no-decompile xref (SIMD substring over raw MUTF-8 + raw-code
prefilters), fail-open post-emission "cure" simplify pass (parse →
simplify → reprint, skipped on failure markers or parse errors),
byte-stable output + provenance headers (D1 determinism gate), deadline
guard for pathological methods, and the SHA-256-pinned npm installer
pattern (`packaging/npm/ddc/bin/ddc.js` + `install.js`) for our native
tool wrappers. Its MIT server modes (`ddc mcp stdio`, REST/OpenAPI) make
it a drop-in query backend; its type recovery still trails jadx — use for
queries and speed, not for final readable sources.

**5. ceasta — GPL-3.0 (all first-party `src/`). No code copy.** Two clean
paths: (a) arm's-length — run the released `ceasta-cli mcp --allow-debug`
binary as a subprocess: headless Win32 Debug API debugging (incl. WoW64
x86) of PE targets exposed as MCP tools, which fills our Linux-only debug
gap on the Windows pipeline box without license contagion; (b) clean-room
TS ports: capability-gated tool registry ({debug, writes, owner} flags,
filtered `tools/list`, hint annotations), transport-free server with a
host-injected DebugLink and static-address API rebased at the edge
(to_runtime/to_static), `wait_stop`/`finish_run` run-tool ergonomics
("stopped: breakpoint / at <symbol> / next: <insn>"),
`debug_decompile_here` (live pseudocode with symbolized registers),
`debug_call` (string args materialized in scratch below SP), stripped-
interpreter breakpoint conditions (Node `vm` + CPU budget), stdio `dup2`
hygiene so debuggee output cannot corrupt the protocol, position-
independent function diff fingerprinting (idea-level). Young (v0.12,
single maintainer, no unit-test suite) — treat as reference, not
dependency.

**Cross-cutting takeaways** (apply beyond these tools): never-guess gap
marking with machine-readable reason rows; declared error floors for QA
gates; capability-classified MCP tools with CI enforcement; count-scaled
timeouts; deterministic parallelism (unordered work, ordered consumption);
hash-pinned native installers.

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
future Ghidra upgrade lands, re-check its releases before any adoption
(a 12.2-compatible alternative is now live-evaluated; see §A.8, find 1).
