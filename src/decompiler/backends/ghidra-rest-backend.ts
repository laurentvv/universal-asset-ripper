import * as path from "node:path";
import type { DecompileOptions, DecompileResult, DecompilerBackendInfo } from "../types.js";
import {
  GhidraMcpHttpError,
  checkGhidraMcp,
  displayBaseUrl,
  ghidraMcpFetch,
  resolveGhidraMcpConfig,
  type GhidraMcpConfig,
  type GhidraMcpFetch
} from "../../utils/ghidra-rest-client.js";

export interface GhidraRestDecompileOptions extends DecompileOptions {
  /** Injectable fetch for offline tests. */
  fetchImpl?: GhidraMcpFetch;
}

interface ImportFileResponse {
  success?: boolean;
  name?: string;
  path?: string;
  auto_analyzed?: boolean;
  function_count?: number;
  error?: string;
}

interface ForceDecompileResponse {
  status?: string;
  decompiled?: string;
  error?: string;
}

interface EntryPointResponse {
  entry_points?: { name?: string; address?: string; kind?: string; symbol_type?: string }[];
}

/**
 * GhidraMCP headless REST backend (bethington/ghidra-mcp, Apache-2.0).
 * Speaks plain HTTP to the long-lived headless daemon inside Ghidra 12.2+
 * (import → auto-analyze → decompile), no Python bridge involved.
 * Never auto-selected: it runs only against an explicitly started server
 * (GHIDRA_MCP_URL), so choose it with --backend ghidra-rest.
 */
export class GhidraRestBackend {
  static async getInfo(fetchImpl?: GhidraMcpFetch): Promise<DecompilerBackendInfo> {
    const capabilities = {
      disassembly: false,
      decompilation: true,
      controlFlowGraph: false,
      symbols: false,
      strings: false,
      demangle: false,
      crossReferences: false
    };
    const config = resolveGhidraMcpConfig();
    if (!config) {
      return {
        id: "ghidra-rest",
        name: "Ghidra MCP (headless REST)",
        found: false,
        capabilities,
        hint: "Set GHIDRA_MCP_URL (e.g. http://127.0.0.1:8089) pointing at a started bethington/ghidra-mcp headless server; add GHIDRA_MCP_TOKEN when the server has one."
      };
    }
    const info = await checkGhidraMcp(config, fetchImpl);
    return {
      id: "ghidra-rest",
      name: `Ghidra MCP (headless REST${info.serverKind ? `, ${info.serverKind}` : ""})`,
      found: info.found,
      executablePath: info.found ? displayBaseUrl(config.baseUrl) : undefined,
      version: info.version,
      capabilities,
      hint: info.found
        ? `Headless REST daemon at ${displayBaseUrl(config.baseUrl)}${info.toolCount !== undefined ? `, ${info.toolCount} tools` : ""}.`
        : "Server unreachable: verify GHIDRA_MCP_URL and that the headless server process is running."
    };
  }

  static async decompile(binaryPath: string, options: GhidraRestDecompileOptions = {}): Promise<DecompileResult> {
    const startTime = Date.now();
    const config: GhidraMcpConfig | null = resolveGhidraMcpConfig();
    if (!config) {
      throw new Error(
        "GHIDRA_MCP_URL is not set: point it at a started bethington/ghidra-mcp headless server (e.g. http://127.0.0.1:8089), then retry with --backend ghidra-rest."
      );
    }
    const doFetch = options.fetchImpl ?? fetch;
    const timeoutOverride =
      options.timeoutMs ?? (options.timeoutSeconds !== undefined ? options.timeoutSeconds * 1000 : undefined);
    const warnings: string[] = [];

    const imported = (await ghidraMcpFetch(config, "/import_file", {
      method: "POST",
      body: JSON.stringify({ file_path: path.resolve(binaryPath) })
    }, doFetch, timeoutOverride)) as ImportFileResponse;
    if (!imported?.success || !imported.path) {
      throw new Error(`GhidraMCP import failed for '${binaryPath}': ${imported?.error ?? "unknown error"}.`);
    }
    if (!imported.auto_analyzed) {
      await this.waitForAnalysis(config, imported.path, doFetch);
      warnings.push(`Auto-analysis was still running at import; polled analysis_status for '${imported.path}'.`);
    }

    let target = options.functionOrAddress;
    if (!target) {
      const entries = (await ghidraMcpFetch(config, `/get_entry_points?program=${encodeURIComponent(imported.path)}`, { method: "GET" }, doFetch, timeoutOverride)) as EntryPointResponse;
      const entry = entries?.entry_points?.find((e) => e.kind === "external_entry" && e.symbol_type !== "Label") ?? entries?.entry_points?.[0];
      if (!entry?.address) {
        throw new Error(`GhidraMCP found no entry point in '${imported.path}'; pass functionOrAddress explicitly.`);
      }
      target = `0x${entry.address.replace(/^0x/i, "")}`;
      warnings.push(`No function given; decompiled entry point '${entry.name ?? target}'. Whole-program export needs the Ghidra script lane.`);
    }

    const decompiled = (await ghidraMcpFetch(
      config,
      `/force_decompile?function=${encodeURIComponent(target)}&program=${encodeURIComponent(imported.path)}`,
      { method: "GET" },
      doFetch,
      timeoutOverride
    )) as ForceDecompileResponse;
    if (decompiled?.status !== "success" || typeof decompiled.decompiled !== "string") {
      throw new Error(`GhidraMCP decompilation did not complete for '${target}' in '${imported.path}': ${decompiled?.error ?? "unknown reason"}.`);
    }

    return {
      binaryPath,
      backendUsed: "ghidra-rest",
      functionTarget: target,
      code: decompiled.decompiled,
      durationMs: Date.now() - startTime,
      warnings: warnings.length > 0 ? warnings : undefined
    };
  }

  /** Best-effort polling after a non-auto-analyzed import; never throws. */
  private static async waitForAnalysis(
    config: GhidraMcpConfig,
    programPath: string,
    doFetch: GhidraMcpFetch,
    attempts = 3,
    intervalMs = 2000
  ): Promise<void> {
    for (let i = 0; i < attempts; i++) {
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
      try {
        const status = await ghidraMcpFetch(
          config,
          `/analysis_status?program=${encodeURIComponent(programPath)}`,
          { method: "GET" },
          doFetch
        );
        const busy = JSON.stringify(status).match(/"(analyzing|in_progress)"\s*:\s*true/i);
        if (!busy) return;
      } catch {
        return; // best effort only
      }
    }
  }
}

export { GhidraMcpHttpError };
