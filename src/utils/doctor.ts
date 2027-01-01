import { DecompilerRegistry } from "../decompiler/decompiler-registry.js";
import { findAssetRipper } from "./assetripper.js";
import { findIlspycmd } from "./ilspy.js";
import { findDroidasc, droidascVersion as droidascVersionOf } from "./droidasc.js";
import { runTool } from "./exec.js";

export interface DoctorCheck {
  name: string;
  found: boolean;
  required: boolean;
  version?: string;
  path?: string;
  hint?: string;
}

export interface DoctorReport {
  ok: boolean;
  checks: DoctorCheck[];
}

/** A tool that has not answered its version probe by then is reported as missing (never hangs the doctor) */
const DEFAULT_PROBE_TIMEOUT_MS = 15_000;

/**
 * First line of a tool's `--version` output (stdout or stderr); null when the tool is
 * absent, fails or does not answer within `timeoutMs`.
 */
export async function probeVersion(command: string, args: string[], timeoutMs: number): Promise<string | null> {
  try {
    const { stdout, stderr } = await runTool(command, args, { timeoutMs });
    const line = (stdout || stderr).trim().split(/\r?\n/)[0];
    return line && line.length > 0 ? line : "(version unknown)";
  } catch {
    return null;
  }
}

export interface DoctorOptions {
  probeTimeoutMs?: number;
}

/** Check the Node.js version and the optional external tools; only Node.js >= 22 is required */
export async function runDoctor(env: NodeJS.ProcessEnv = process.env, options: DoctorOptions = {}): Promise<DoctorReport> {
  const timeoutMs = options.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  const nodeMajor = Number(process.versions.node.split(".")[0]);

  // Independent probes (one short-lived process or file lookup each): run them concurrently
  const [repak, assetRipper, rea, decompilerInfos, ilspyVersion, apktool, droidascPath] = await Promise.all([
    probeVersion("repak", ["--version"], timeoutMs),
    findAssetRipper(env),
    probeVersion("rea", ["--version"], timeoutMs),
    DecompilerRegistry.getAvailableBackends().catch(() => []),
    probeVersion("ilspycmd", ["--version"], timeoutMs),
    probeVersion("apktool", ["--version"], timeoutMs),
    findDroidasc(env)
  ]);
  const ilspyPath = ilspyVersion === null ? await findIlspycmd(env) : undefined;
  const droidascVersion = droidascPath ? await droidascVersionOf(droidascPath) : null;

  const checks: DoctorCheck[] = [
    {
      name: "node",
      found: nodeMajor >= 22,
      required: true,
      version: process.versions.node,
      hint: "Node.js >= 22 is required"
    },
    {
      name: "repak",
      found: repak !== null,
      required: false,
      version: repak ?? undefined,
      hint: "Optional, needed for Oodle/Zlib Unreal paks: cargo install repak"
    },
    {
      name: "AssetRipper",
      found: assetRipper !== null,
      required: false,
      path: assetRipper ?? undefined,
      version: assetRipper ? "found" : undefined,
      hint: "Optional, needed for Unity export: set ASSETRIPPER_PATH or add it to PATH"
    },
    {
      name: "rea",
      found: rea !== null,
      required: false,
      version: rea ?? undefined,
      hint: "Optional, needed for binary inspection: vendored in ./rea or npm install -g rea-agents"
    },

    // Decompiler / Reverse engineering engines
    ...decompilerInfos.map((d) => ({
      name: d.id,
      found: d.found,
      required: false,
      version: d.version,
      path: d.executablePath,
      hint: d.hint
    })),

    // Managed code & packaging tools
    {
      name: "ilspycmd",
      found: ilspyVersion !== null || ilspyPath !== null,
      required: false,
      version: ilspyVersion ?? (ilspyPath ? "found" : undefined),
      path: ilspyPath ?? undefined,
      hint: "Optional, needed for .NET decompilation in 'ripper audit': dotnet tool install -g ilspycmd"
    },
    {
      name: "apktool",
      found: apktool !== null,
      required: false,
      version: apktool ?? undefined,
      hint:
        "Optional, needed for the full Android APK decode (decoded resources, smali): https://apktool.org (scoop install apktool on Windows, brew install apktool on macOS). APK inspect/listing and the manifest summary parse without it."
    },
    {
      name: "droidasc",
      found: droidascVersion !== null || droidascPath !== null,
      required: false,
      version: droidascVersion ?? (droidascPath ? "found" : undefined),
      path: droidascPath ?? undefined,
      hint: "Optional, fast Android xref/point-decompile lane for 'ripper android-xref': uv tool install droidasc"
    }
  ];

  return { ok: checks.filter((c) => c.required).every((c) => c.found), checks };
}
