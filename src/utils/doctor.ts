import { existsSync } from "node:fs";
import * as path from "node:path";
import { DecompilerRegistry } from "../decompiler/decompiler-registry.js";
import { findAssetRipper } from "./assetripper.js";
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

/**
 * Locate the ilspycmd .NET global tool even when it is not on PATH
 * (default install location: <user>/.dotnet/tools/ilspycmd[.exe]).
 */
function findIlspycmd(env: NodeJS.ProcessEnv): string | null {
  const home = env.USERPROFILE || env.HOME;
  if (!home) return null;
  const exe = process.platform === "win32" ? "ilspycmd.exe" : "ilspycmd";
  const candidate = path.join(home, ".dotnet", "tools", exe);
  try {
    if (existsSync(candidate)) return candidate;
  } catch {
    // ignore
  }
  return null;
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
  const ilspyPath = ilspyVersion === null ? findIlspycmd(env) : undefined;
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

  return { ok: checks.filter((c) => c.required).every((c) => c.found), checks };
}
