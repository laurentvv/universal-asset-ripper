import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface RunToolOptions {
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  maxBuffer?: number;
}

/**
 * Run an external tool without a shell: arguments are passed as an argv array,
 * so paths and keys are never interpreted by cmd.exe / sh.
 *
 * Windows .bat/.cmd wrappers (Ghidra analyzeHeadless.bat, npm shims) cannot be spawned
 * directly since Node 18.20/20.12 (CVE-2024-27980): they go through `cmd.exe /d /s /c`
 * with each argument quoted — still no cmd metacharacter interpretation beyond the
 * intended argument boundaries.
 */
export async function runTool(
  file: string,
  args: string[],
  options?: RunToolOptions
): Promise<{ stdout: string; stderr: string }> {
  const execOptions = {
    maxBuffer: options?.maxBuffer ?? 64 * 1024 * 1024,
    windowsHide: true,
    env: options?.env ?? process.env,
    timeout: options?.timeoutMs
  };
  if (process.platform === "win32" && /\.(bat|cmd)$/i.test(file)) {
    // Canonical cmd form: /s strips the OUTER pair, so the tail is `""file" a1 "a two""`;
    // windowsVerbatimArguments keeps node from escaping the inner quotes.
    const quote = (a: string) => (/[\s"]/.test(a) ? `"${a}"` : a);
    const tail = `""${file}" ${args.map(quote).join(" ")}"`;
    const { stdout, stderr } = await execFileAsync("cmd.exe", ["/d", "/s", "/c", tail], {
      ...execOptions,
      windowsVerbatimArguments: true
    });
    return { stdout: String(stdout ?? ""), stderr: String(stderr ?? "") };
  }
  const { stdout, stderr } = await execFileAsync(file, args, execOptions);
  return { stdout: String(stdout ?? ""), stderr: String(stderr ?? "") };
}
