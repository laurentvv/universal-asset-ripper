import { BinutilsBackend } from "./backends/binutils-backend.js";
import { CutterBackend } from "./backends/cutter-backend.js";
import { GhidraBackend } from "./backends/ghidra-backend.js";
import { GhidraRestBackend } from "./backends/ghidra-rest-backend.js";
import { HopperBackend } from "./backends/hopper-backend.js";
import { IdaBackend } from "./backends/ida-backend.js";
import { ILSpyBackend } from "./backends/ilspy-backend.js";
import { RewindBackend } from "./backends/rewind-backend.js";
import type {
  DecompileOptions,
  DecompileResult,
  DecompilerBackendInfo,
  DecompilerBackendType,
  DisassemblyOptions,
  DisassemblyResult,
  SymbolDumpResult
} from "./types.js";

export class DecompilerRegistry {
  public static async getAvailableBackends(): Promise<DecompilerBackendInfo[]> {
    return Promise.all([
      GhidraBackend.getInfo(),
      GhidraRestBackend.getInfo(),
      CutterBackend.getInfo(),
      HopperBackend.getInfo(),
      IdaBackend.getInfo(),
      BinutilsBackend.getInfo(),
      ILSpyBackend.getInfo(),
      RewindBackend.getInfo()
    ]);
  }

  public static async resolveBackend(
    preferred?: DecompilerBackendType,
    needDecompilation = false
  ): Promise<DecompilerBackendType> {
    const backends = await this.getAvailableBackends();
    const map = new Map(backends.map((b) => [b.id, b]));

    if (preferred && preferred !== "auto") {
      const b = map.get(preferred);
      if (b && b.found) return preferred;
      if (b && !b.found) {
        throw new Error(
          `Requested decompiler '${preferred}' is not installed or configured on this machine. ${b.hint}`
        );
      }
    }

    // Auto resolution — only backends with a real decompilation driver are offered; ghidra-rest
    // is never auto-selected: it only runs against an explicitly started GhidraMCP headless
    // server (GHIDRA_MCP_URL). IDA/Hopper provide disassembly here: no driver routes to them.
    if (needDecompilation) {
      if (map.get("ghidra")?.found) return "ghidra";
      if (map.get("cutter")?.found) return "cutter";
      throw new Error(
        "No C/C++ decompiler driver found. Install Ghidra ('winget install NSA.Ghidra') or Cutter/Rizin ('winget install Rizin.Cutter'). Binutils provides disassembly only. Managed .NET assemblies decompile with --backend ilspy; an already-running GhidraMCP headless server is reachable with --backend ghidra-rest; IL2CPP managed code with --backend rewind."
      );
    }

    // For disassembly: prefer Ghidra/Cutter if found, else Binutils
    if (map.get("cutter")?.found) return "cutter";
    if (map.get("ghidra")?.found) return "ghidra";
    if (map.get("binutils")?.found) return "binutils";
    if (map.get("hopper")?.found) return "hopper";
    if (map.get("ida")?.found) return "ida";

    throw new Error(
      "No disassembler found. Install GNU binutils (objdump) or Ghidra/Cutter."
    );
  }

  public static async disassemble(
    binaryPath: string,
    options: DisassemblyOptions & { backend?: DecompilerBackendType } = {}
  ): Promise<DisassemblyResult> {
    const backend = await this.resolveBackend(options.backend, false);
    if (backend === "ilspy") {
      throw new Error("ILSpy provides managed C# decompilation only; use Binutils/Cutter/Ghidra for disassembly.");
    }
    if (backend === "ghidra-rest") {
      throw new Error("The ghidra-rest backend provides decompilation only; use Binutils/Cutter/Ghidra for disassembly.");
    }
    if (backend === "rewind") {
      throw new Error("The rewind backend provides managed IL2CPP decompilation only; use Binutils/Cutter/Ghidra for disassembly.");
    }
    if (backend === "binutils") {
      return BinutilsBackend.disassemble(binaryPath, options);
    }
    // For other backends, currently route to binutils as reliable baseline or backend runner
    return BinutilsBackend.disassemble(binaryPath, options);
  }

  public static async decompile(
    binaryPath: string,
    options: DecompileOptions & { backend?: DecompilerBackendType } = {}
  ): Promise<DecompileResult> {
    const backend = await this.resolveBackend(options.backend, true);
    if (backend === "ilspy") {
      return ILSpyBackend.decompile(binaryPath, options);
    }
    if (backend === "ghidra-rest") {
      return GhidraRestBackend.decompile(binaryPath, options);
    }
    if (backend === "rewind") {
      return RewindBackend.decompile(binaryPath, options);
    }
    if (backend === "cutter") {
      return CutterBackend.decompile(binaryPath, options);
    }
    if (backend === "ghidra") {
      return GhidraBackend.decompile(binaryPath, options);
    }
    // IDA/Hopper have no decompilation driver in this registry: announce it instead of a
    // permanent "driver is being initialized" placeholder.
    throw new Error(
      `The '${backend}' backend provides disassembly and symbols only in this registry (no decompilation driver). Use ghidra, cutter, ghidra-rest, rewind or ilspy.`
    );
  }

  public static async listFunctions(
    binaryPath: string
  ): Promise<{ name: string; address: string; size: number }[]> {
    return CutterBackend.listFunctions(binaryPath);
  }

  public static async dumpSymbols(binaryPath: string, filter?: string): Promise<SymbolDumpResult> {
    return BinutilsBackend.dumpSymbols(binaryPath, filter);
  }

  public static async extractStrings(binaryPath: string, minLength = 4): Promise<string[]> {
    return BinutilsBackend.extractStrings(binaryPath, minLength);
  }
}
