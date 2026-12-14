import * as fs from "node:fs/promises";
import * as path from "node:path";
import { runTool } from "./exec.js";

/**
 * Drive Apktool (https://github.com/iBotPeaches/Apktool, Apache-2.0) to decode
 * Android APK packaging layers that raw zip listings cannot read: the binary
 * AndroidManifest.xml, resources.arsc (res/), and raw assets/.
 *
 * The Windows distribution is a `apktool.bat` wrapper (or a scoop shim exe);
 * only real executables can be spawned without a shell, so resolution accepts
 * `apktool.exe` on Windows and `apktool` elsewhere.
 */

const WINDOWS = process.platform === "win32";
export const APKTOOL_EXECUTABLES = WINDOWS ? ["apktool.exe"] : ["apktool"];

export interface ApktoolManifestInfo {
  package: string;
  versionName?: string;
  versionCode?: string;
  minSdk?: string;
  targetSdk?: string;
  permissions: string[];
}

export interface ApktoolDecodeOptions {
  /** Path to the APK container */
  apkPath: string;
  /** Directory the decoded tree is written to (must already exist or will be created) */
  outputDir: string;
  /** Keep smali sources (default false: resources + assets only, matching `apktool d -s`) */
  smali?: boolean;
  /** Executable override (tests); otherwise resolved via findApktool() */
  executable?: string;
  /** Arguments placed before the apktool subcommand (tests: a script path when executable is node) */
  prefixArgs?: string[];
  timeoutMs?: number;
}

function isFile(p: string): Promise<boolean> {
  return fs
    .stat(p)
    .then((s) => s.isFile())
    .catch(() => false);
}

/**
 * Locate the apktool executable: APKTOOL_PATH (a file, or a folder containing it) first,
 * then every PATH entry. Returns null when it is not installed.
 */
export async function findApktool(env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  const configured = env.APKTOOL_PATH?.trim();
  if (configured) {
    try {
      const stat = await fs.stat(configured);
      if (stat.isFile()) return configured;
      if (stat.isDirectory()) {
        for (const name of APKTOOL_EXECUTABLES) {
          const candidate = path.join(configured, name);
          if (await isFile(candidate)) return candidate;
        }
      }
    } catch {
      // Configured path is wrong: fall through to PATH
    }
  }

  const pathVar = env.PATH ?? env.Path ?? "";
  for (const dir of pathVar.split(path.delimiter).filter((d) => d.length > 0)) {
    for (const name of APKTOOL_EXECUTABLES) {
      const candidate = path.join(dir, name);
      if (await isFile(candidate)) return candidate;
    }
  }
  return null;
}

/**
 * Decode an APK with `apktool d` (resources + manifest + assets; smali only when asked).
 * The decoded tree is written under outputDir.
 */
export async function decodeApk(options: ApktoolDecodeOptions): Promise<{ outputDir: string }> {
  const executable = options.executable ?? (await findApktool());
  if (!executable) {
    throw new Error(
      "apktool is not installed or configured. Install it from https://apktool.org (or 'scoop install apktool'), or set APKTOOL_PATH."
    );
  }

  await fs.mkdir(options.outputDir, { recursive: true });
  const args = [
    ...(options.prefixArgs ?? []),
    "d",
    ...(options.smali ? [] : ["-s"]),
    "--force",
    "-o",
    options.outputDir,
    options.apkPath
  ];
  await runTool(executable, args, { timeoutMs: options.timeoutMs });
  return { outputDir: options.outputDir };
}

/**
 * Parse the plain-text AndroidManifest.xml that apktool emits after decoding.
 * Attribute extraction is regex-based on purpose: apktool's output layout is stable
 * and pulling an XML parser in for a handful of attributes is not warranted.
 */
export function parseApktoolManifest(manifestXml: string): ApktoolManifestInfo {
  // `package` is a plain attribute on <manifest>; versionCode/versionName/sdk levels carry
  // the android: namespace — try the namespaced form first, then the bare attribute.
  const attr = (tag: string, name: string): string | undefined => {
    let m = manifestXml.match(new RegExp(`<${tag}\\b[^>]*\\bandroid:${name}="([^"]*)"`, "i"));
    if (!m) m = manifestXml.match(new RegExp(`<${tag}\\b[^>]*\\b${name}="([^"]*)"`, "i"));
    return m?.[1];
  };

  const permissions: string[] = [];
  for (const m of manifestXml.matchAll(/<uses-permission\b[^>]*\bandroid:name="([^"]*)"/gi)) {
    permissions.push(m[1]);
  }

  return {
    package: attr("manifest", "package") ?? "",
    versionName: attr("manifest", "versionName"),
    versionCode: attr("manifest", "versionCode"),
    minSdk: attr("uses-sdk", "minSdkVersion"),
    targetSdk: attr("uses-sdk", "targetSdkVersion"),
    permissions
  };
}
