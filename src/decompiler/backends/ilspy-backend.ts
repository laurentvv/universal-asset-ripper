import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { DecompileOptions, DecompileResult, DecompilerBackendInfo } from "../types.js";
import { decompileAssembly, findIlspycmd, ilspyVersion } from "../../utils/ilspy.js";

/**
 * ILSpy backend (ilspycmd, MIT): managed C# decompilation for .NET assemblies.
 * Native disassembly/decompilation keep going through the other backends; this one
 * is never auto-selected — it is chosen explicitly (--backend ilspy) or by the
 * auditor's .NET branch.
 */
export class ILSpyBackend {
  static async getInfo(): Promise<DecompilerBackendInfo> {
    const executable = await findIlspycmd();
    const version = executable ? await ilspyVersion(executable) : null;
    return {
      id: "ilspy",
      name: "ILSpy (ilspycmd)",
      found: executable !== null,
      executablePath: executable ?? undefined,
      version: version ?? undefined,
      capabilities: {
        disassembly: false,
        decompilation: true,
        controlFlowGraph: false,
        symbols: false,
        strings: false,
        demangle: false,
        crossReferences: false
      },
      hint: "Managed .NET decompilation (C#): dotnet tool install -g ilspycmd (requires the .NET runtime)"
    };
  }

  /**
   * Decompile the whole assembly (`ilspycmd -p`, project mode). functionOrAddress is
   * interpreted as a type name when provided; single methods are out of ilspycmd's CLI
   * reach, so the whole project is decompiled and the matching type file is returned.
   */
  static async decompile(binaryPath: string, options: DecompileOptions = {}): Promise<DecompileResult> {
    const startTime = Date.now();
    const outputDir = path.join(path.dirname(binaryPath), `.${path.basename(binaryPath)}-ilspy`);
    const timeoutMs =
      options.timeoutMs ?? (options.timeoutSeconds !== undefined ? options.timeoutSeconds * 1000 : undefined);
    const { files } = await decompileAssembly(binaryPath, outputDir, { timeoutMs });

    const typeName = options.functionOrAddress;
    let codeFile = files[0];
    const warnings: string[] = [];
    if (typeName && files.length > 0) {
      const needle = typeName.split(".").pop() ?? typeName;
      const matched = files.find((f) => path.basename(f).toLowerCase().includes(needle.toLowerCase()));
      if (!matched) {
        warnings.push(`No .cs file matches '${typeName}'; showing ${path.basename(codeFile)}.`);
      }
      codeFile = matched ?? codeFile;
    }
    if (files.length > 1) {
      warnings.push(`Project mode produced ${files.length} .cs files under ${outputDir}; showing ${path.basename(codeFile ?? "nothing")}.`);
    }
    const code = codeFile ? await fs.readFile(codeFile, "utf8") : "";

    return {
      binaryPath,
      backendUsed: "ilspy",
      functionTarget: typeName,
      code,
      durationMs: Date.now() - startTime,
      warnings: warnings.length > 0 ? warnings : undefined
    };
  }
}
