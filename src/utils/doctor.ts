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

async function probeVersion(command: string): Promise<string | null> {
  try {
    const { stdout, stderr } = await runTool(command, ["--version"]);
    const line = (stdout || stderr).trim().split(/\r?\n/)[0];
    return line && line.length > 0 ? line : "(version unknown)";
  } catch {
    return null;
  }
}

/** Check the Node.js version and the optional external tools; only Node.js >= 22 is required */
export async function runDoctor(env: NodeJS.ProcessEnv = process.env): Promise<DoctorReport> {
  const nodeMajor = Number(process.versions.node.split(".")[0]);
  const checks: DoctorCheck[] = [
    {
      name: "node",
      found: nodeMajor >= 22,
      required: true,
      version: process.versions.node,
      hint: "Node.js >= 22 is required"
    }
  ];

  const repak = await probeVersion("repak");
  checks.push({
    name: "repak",
    found: repak !== null,
    required: false,
    version: repak ?? undefined,
    hint: "Optional, needed for Oodle/Zlib Unreal paks: cargo install repak"
  });

  const assetRipper = await findAssetRipper(env);
  checks.push({
    name: "AssetRipper",
    found: assetRipper !== null,
    required: false,
    path: assetRipper ?? undefined,
    version: assetRipper ? "found" : undefined,
    hint: "Optional, needed for Unity export: set ASSETRIPPER_PATH or add it to PATH"
  });

  const rea = await probeVersion("rea");
  checks.push({
    name: "rea",
    found: rea !== null,
    required: false,
    version: rea ?? undefined,
    hint: "Optional, needed for binary inspection: vendored in ./rea or npm install -g rea-agents"
  });

  // Decompiler / Reverse engineering engines
  try {
    const decompilerInfos = await DecompilerRegistry.getAvailableBackends();
    for (const d of decompilerInfos) {
      checks.push({
        name: d.id,
        found: d.found,
        required: false,
        version: d.version,
        path: d.executablePath,
        hint: d.hint
      });
    }
  } catch {
    // ignore
  }

  // Managed code & packaging tools
  const ilspyVersion = await probeVersion("ilspycmd");
  const ilspyPath = ilspyVersion === null ? await findIlspycmd(env) : undefined;
  checks.push({
    name: "ilspycmd",
    found: ilspyVersion !== null || ilspyPath !== null,
    required: false,
    version: ilspyVersion ?? (ilspyPath ? "found" : undefined),
    path: ilspyPath ?? undefined,
    hint: "Optional, needed for .NET decompilation in 'ripper audit': dotnet tool install -g ilspycmd"
  });

  const apktool = await probeVersion("apktool");
  checks.push({
    name: "apktool",
    found: apktool !== null,
    required: false,
    version: apktool ?? undefined,
    hint: "Optional, needed for Android APK decode (manifest, resources, assets): https://apktool.org (scoop install apktool on Windows, brew install apktool on macOS)"
  });

  const droidascPath = await findDroidasc(env);
  const droidascVersion = droidascPath ? await droidascVersionOf(droidascPath) : null;
  checks.push({
    name: "droidasc",
    found: droidascVersion !== null || droidascPath !== null,
    required: false,
    version: droidascVersion ?? (droidascPath ? "found" : undefined),
    path: droidascPath ?? undefined,
    hint: "Optional, fast Android xref/point-decompile lane for 'ripper android-xref': uv tool install droidasc"
  });

  return { ok: checks.filter((c) => c.required).every((c) => c.found), checks };
}
