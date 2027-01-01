import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { runTool } from "../../utils/exec.js";
import type {
  DecompileOptions,
  DecompileResult,
  DecompilerBackendInfo
} from "../types.js";

/**
 * Ghidra headless post-script: decompile one function and write its C text to a file.
 * Written to a temp scripts dir at runtime (the analyzeHeadless stdout is the import log,
 * never the code). Args: <functionNameOrAddress> <outputPath>.
 */
const DECOMPILE_SCRIPT = String.raw`// Ghidra headless post-script: decompile one function to a C text file.
import ghidra.app.script.GhidraScript;
import ghidra.app.decompiler.DecompInterface;
import ghidra.app.decompiler.DecompileOptions;
import ghidra.app.decompiler.DecompileResults;
import ghidra.program.model.address.Address;
import ghidra.program.model.listing.Function;
import java.io.FileOutputStream;
import java.io.OutputStreamWriter;
import java.io.PrintWriter;
import java.nio.charset.StandardCharsets;

public class DecompileFunction extends GhidraScript {

	@Override
	public void run() throws Exception {
		String[] args = getScriptArgs();
		if (args == null || args.length < 2) {
			printerr("DecompileFunction requires <functionNameOrAddress> <outputPath>");
			System.exit(1);
		}
		String target = args[0];
		String outPath = args[1];

		DecompInterface ifc = new DecompInterface();
		ifc.setOptions(new DecompileOptions());
		ifc.openProgram(currentProgram);

		Function fn = null;
		Address addr = null;
		try {
			addr = currentProgram.getAddressFactory().getAddress(target);
		} catch (Exception e) {
			// not an address: match by name below
		}
		if (addr != null) {
			fn = getFunctionAt(addr);
			if (fn == null) fn = getFunctionContaining(addr);
		}
		if (fn == null) {
			for (Function f : currentProgram.getFunctionManager().getFunctions(true)) {
				if (f.getName().equals(target) || f.getName(true).equals(target)) {
					fn = f;
					break;
				}
			}
		}

		StringBuilder sb = new StringBuilder();
		if (fn == null) {
			sb.append("// function not found in the Ghidra program: ").append(target).append("\n");
			printerr("function not found: " + target);
		} else {
			DecompileResults res = ifc.decompileFunction(fn, 120, monitor);
			if (res != null && res.decompileCompleted() && res.getDecompiledFunction() != null) {
				sb.append(res.getDecompiledFunction().getC());
			} else {
				String why = res == null ? "no result" : String.valueOf(res.getErrorMessage());
				sb.append("// decompilation failed for ").append(fn.getName()).append(": ").append(why).append("\n");
				printerr("decompilation failed: " + why);
			}
		}
		ifc.dispose();

		try (PrintWriter w = new PrintWriter(new OutputStreamWriter(new FileOutputStream(outPath), StandardCharsets.UTF_8))) {
			w.print(sb.toString());
		}
	}
}
`;

export class GhidraBackend {
  public static async findInstallDir(): Promise<string | null> {
    if (process.env.GHIDRA_INSTALL_DIR) {
      try {
        await fs.access(process.env.GHIDRA_INSTALL_DIR);
        return process.env.GHIDRA_INSTALL_DIR;
      } catch {
        // invalid env var
      }
    }

    const candidateRoots = [
      "C:\\tools",
      "C:\\Program Files",
      "D:\\tools",
      "C:\\ghidra"
    ];

    for (const root of candidateRoots) {
      try {
        const entries = await fs.readdir(root, { withFileTypes: true });
        for (const entry of entries) {
          if (entry.isDirectory() && entry.name.toLowerCase().startsWith("ghidra")) {
            const dir = path.join(root, entry.name);
            const supportScript = process.platform === "win32"
              ? path.join(dir, "support", "analyzeHeadless.bat")
              : path.join(dir, "support", "analyzeHeadless");
            try {
              await fs.access(supportScript);
              return dir;
            } catch {
              // continue
            }
          }
        }
      } catch {
        // continue
      }
    }
    return null;
  }

  public static async getHeadlessScript(installDir?: string): Promise<string | null> {
    const dir = installDir ?? (await this.findInstallDir());
    if (!dir) return null;
    const script = process.platform === "win32"
      ? path.join(dir, "support", "analyzeHeadless.bat")
      : path.join(dir, "support", "analyzeHeadless");
    try {
      await fs.access(script);
      return script;
    } catch {
      return null;
    }
  }

  public static async getInfo(): Promise<DecompilerBackendInfo> {
    const installDir = await this.findInstallDir();
    let version: string | undefined;

    if (installDir) {
      const baseName = path.basename(installDir);
      version = baseName;
      try {
        const propPath = path.join(installDir, "Ghidra", "application.properties");
        const content = await fs.readFile(propPath, "utf-8");
        const match = content.match(/application\.version=([^\r\n]+)/);
        if (match) version = `Ghidra v${match[1].trim()}`;
      } catch {
        // ignore
      }
    }

    return {
      id: "ghidra",
      name: "NSA Ghidra (Sleigh Decompiler Engine)",
      found: installDir !== null,
      executablePath: installDir ? (await this.getHeadlessScript(installDir)) ?? installDir : undefined,
      version,
      capabilities: {
        disassembly: true,
        decompilation: true,
        controlFlowGraph: true,
        symbols: true,
        strings: true,
        demangle: true,
        crossReferences: true
      },
      hint: "Set GHIDRA_INSTALL_DIR to your Ghidra folder (e.g. C:\\tools\\ghidra_11.x) or install via 'winget install NSA.Ghidra'"
    };
  }

  /**
   * A JDK for analyzeHeadless: it needs `java` on PATH or JAVA_HOME set. When neither is
   * configured, common portable-JDK install roots are probed so the backend still works.
   */
  public static async findJavaHome(): Promise<string | null> {
    if (process.env.JAVA_HOME) {
      try {
        await fs.access(path.join(process.env.JAVA_HOME, "bin", process.platform === "win32" ? "java.exe" : "java"));
        return process.env.JAVA_HOME;
      } catch {
        // broken JAVA_HOME: keep probing
      }
    }
    try {
      await runTool("java", ["-version"], { timeoutMs: 10_000 });
      return null; // java is already on PATH
    } catch {
      // not on PATH: probe portable installs
    }
    const candidateRoots = ["D:\\tools", "C:\\tools", "C:\\Program Files\\Java", "C:\\Program Files\\Eclipse Adoptium"];
    for (const root of candidateRoots) {
      try {
        for (const entry of await fs.readdir(root, { withFileTypes: true })) {
          if (!entry.isDirectory() || !/^(jdk|java|temurin|zulu|corretto)/i.test(entry.name)) continue;
          const home = path.join(root, entry.name);
          try {
            await fs.access(path.join(home, "bin", process.platform === "win32" ? "java.exe" : "java"));
            return home;
          } catch {
            // continue
          }
        }
      } catch {
        // continue
      }
    }
    return null;
  }

  /**
   * Decompile one function with a real Ghidra headless run: import + bounded analysis + a
   * post-script that runs the Sleigh decompiler on the requested function and writes the C
   * text to a temp file. Each call is a fresh ephemeral project (deleted afterwards), so
   * concurrent or repeated calls never share state.
   */
  public static async decompile(binaryPath: string, options: DecompileOptions = {}): Promise<DecompileResult> {
    const startTime = Date.now();
    const installDir = await this.findInstallDir();
    const headless = await this.getHeadlessScript(installDir ?? undefined);

    if (!headless || !installDir) {
      throw new Error(
        "Ghidra is not installed or GHIDRA_INSTALL_DIR is not set. Install Ghidra and set GHIDRA_INSTALL_DIR to run deep decompilation."
      );
    }

    // analyzeHeadless aborts without a JVM: put a located JDK on the child's PATH
    const env: NodeJS.ProcessEnv = { ...process.env };
    const javaHome = await this.findJavaHome();
    if (javaHome) {
      env.JAVA_HOME = javaHome;
      env.PATH = path.join(javaHome, "bin") + path.delimiter + (env.PATH ?? "");
    }

    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), "uar-ghidra-"));
    try {
      const scriptsDir = path.join(workDir, "scripts");
      const projDir = path.join(workDir, "project");
      const outPath = path.join(workDir, "decompiled.c");
      await fs.mkdir(scriptsDir);
      await fs.mkdir(projDir);
      await fs.writeFile(path.join(scriptsDir, "DecompileFunction.java"), DECOMPILE_SCRIPT, "utf-8");

      const target = options.functionOrAddress ?? "entry";
      const analysisTimeoutMs = options.timeoutMs ?? 120_000;
      const args = [
        projDir,
        "uar",
        "-import",
        binaryPath,
        "-overwrite",
        "-analysisTimeoutPerFile",
        String(Math.ceil(analysisTimeoutMs / 1000)),
        "-scriptPath",
        scriptsDir,
        "-postScript",
        "DecompileFunction.java",
        target,
        outPath,
        "-deleteProject"
      ];

      try {
        // The process budget must exceed the analysis budget: JVM startup, import, save
        // and script execution add tens of seconds on top of -analysisTimeoutPerFile.
        // With both budgets equal, any binary that uses its full analysis window (e.g.
        // 5-7 MB Qt DLLs at ~114 s) is killed right before the postScript writes its
        // output, and every decompilation fails with "Ghidra decompilation failed".
        await runTool(headless, args, { timeoutMs: analysisTimeoutMs + 90_000, env });
      } catch (err: unknown) {
        throw new Error(`Ghidra decompilation failed: ${err instanceof Error ? err.message : String(err)}`, {
          cause: err
        });
      }

      let code: string | null = null;
      try {
        code = await fs.readFile(outPath, "utf-8");
      } catch {
        // the script never produced the file
      }
      if (!code || code.trim().length === 0) {
        throw new Error(`Ghidra decompilation produced no output for '${target}' (function not found or analysis failed).`);
      }

      return {
        binaryPath,
        backendUsed: "ghidra",
        functionTarget: options.functionOrAddress,
        code,
        durationMs: Date.now() - startTime
      };
    } finally {
      await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}
