import * as path from "node:path";
import type { DecompileOptions, DecompileResult, DecompilerBackendInfo } from "../types.js";
import {
  RewindError,
  decompileWithRewind,
  findRewind,
  listRewindSources,
  parseRecoveryReport,
  rewindVersion
} from "../../utils/rewind.js";

export interface RewindDecompileOptions extends DecompileOptions {
  /** Path to global-metadata.dat when it is not beside the binary (REWIND_METADATA alternative). */
  metadataPath?: string;
  /** Override the discovered executable (tests; production uses REWIND_COMMAND). */
  executable?: string;
}

/**
 * Rewind backend (ratman-bit/Rewind-IL2CPP-Decompiler, Apache-2.0): Unity IL2CPP
 * decompilation with recovered method bodies — beyond the metadata-only Cpp2IL
 * step. Never auto-selected (explicit --backend rewind): it only applies to
 * IL2CPP builds (GameAssembly.dll / libil2cpp.so + global-metadata.dat).
 */
export class RewindBackend {
  static async getInfo(env: NodeJS.ProcessEnv = process.env): Promise<DecompilerBackendInfo> {
    const capabilities = {
      disassembly: false,
      decompilation: true,
      controlFlowGraph: false,
      symbols: false,
      strings: false,
      demangle: false,
      crossReferences: false
    };
    const executable = await findRewind(env);
    if (!executable) {
      return {
        id: "rewind",
        name: "Rewind (IL2CPP)",
        found: false,
        capabilities,
        hint: "Unity IL2CPP method-body recovery: install the Rewind portable release or set REWIND_COMMAND / REWIND_HOME."
      };
    }
    const version = await rewindVersion(executable);
    return {
      id: "rewind",
      name: "Rewind (IL2CPP)",
      found: true,
      executablePath: executable,
      version: version ?? "found",
      capabilities,
      hint: "IL2CPP decompilation with recovered method bodies: rewind decompile <input> -o <dir> (exit 3 = protected build)."
    };
  }

  static async decompile(binaryPath: string, options: RewindDecompileOptions = {}): Promise<DecompileResult> {
    const startTime = Date.now();
    const env = options.executable
      ? { ...process.env, REWIND_COMMAND: options.executable }
      : process.env;
    const executable = await findRewind(env);
    if (!executable) {
      throw new RewindError(
        "rewind is not installed or configured: install the portable release or set REWIND_COMMAND / REWIND_HOME.",
        "not-installed"
      );
    }
    const metadataPath = options.metadataPath ?? (env.REWIND_METADATA?.trim() || undefined);
    const outputDir = path.join(path.dirname(binaryPath), `.${path.basename(binaryPath)}-rewind`);
    const run = await decompileWithRewind(executable, binaryPath, {
      outputDir,
      metadataPath,
      timeoutMs: options.timeoutMs ?? (options.timeoutSeconds !== undefined ? options.timeoutSeconds * 1000 : undefined)
    });

    const warnings: string[] = [];
    const recovery = await parseRecoveryReport(path.join(run.outputDir, "recovery-report.tsv"));
    if (recovery.length > 0) {
      const byCategory = new Map<string, number>();
      for (const row of recovery) byCategory.set(row.category, (byCategory.get(row.category) ?? 0) + 1);
      const summary = [...byCategory.entries()].map(([k, v]) => `${k}=${v}`).join(", ");
      warnings.push(`Recovery: ${recovery.length} member(s) not fully recovered (${summary}) — see ${path.join(run.outputDir, "recovery-report.tsv")}.`);
    }

    const files = await listRewindSources(run.outputDir);
    let codeFile = files[0];
    const typeName = options.functionOrAddress;
    if (typeName && files.length > 0) {
      const needle = typeName.split(".").pop() ?? typeName;
      const matched = files.find((f) => path.basename(f).toLowerCase().includes(needle.toLowerCase()));
      if (!matched) {
        warnings.push(`No recovered source file matches '${typeName}'; showing ${path.basename(codeFile)}.`);
      }
      codeFile = matched ?? codeFile;
    }
    if (files.length === 0) {
      throw new RewindError(
        `Rewind produced no C# sources under ${run.outputDir}${run.stderr.trim() ? `; stderr: ${run.stderr.trim().split(/\r?\n/)[0]}` : ""}.`,
        "error"
      );
    }
    if (files.length > 1) {
      warnings.push(`Recovered ${files.length}+ source files under ${run.outputDir}; showing ${path.basename(codeFile)}.`);
    }

    const { readFile } = await import("node:fs/promises");
    const code = await readFile(codeFile, "utf8");
    return {
      binaryPath,
      backendUsed: "rewind",
      functionTarget: typeName,
      code,
      durationMs: Date.now() - startTime,
      warnings: warnings.length > 0 ? warnings : undefined
    };
  }
}
