import * as fs from "node:fs/promises";
import * as path from "node:path";
import { EngineDetector } from "../core/detector/engine-detector.js";
import { DecompilerRegistry } from "../decompiler/decompiler-registry.js";
import type { DisassembledInstruction } from "../decompiler/types.js";
import { PeResourceParser } from "../parsers/pe/pe-resource-parser.js";
import { authenticodeSummary, readAuthenticodeTable, type AuthenticodeSummary } from "../parsers/pe/authenticode.js";
import { decodeApk, findApktool, parseApktoolManifest } from "../utils/apktool.js";
import { parseAxmlManifest } from "../parsers/android/axml.js";
import { readZipEntry } from "../utils/apk-zip.js";
import { assertSafeOutputPath, isApkFile } from "../utils/file-utils.js";
import { decompileAssembly, decompileBaml, findBamlTool, findIlspycmd } from "../utils/ilspy.js";
import { ApkAdapter } from "../adapters/apk-adapter.js";

export interface ManagedAuditInfo {
  framework: string;
  toolAvailable: boolean;
  decompiled: boolean;
  decompiledTo?: string;
  decompiledFileCount?: number;
  bamlCount?: number;
  xamlCount?: number;
  notes: string[];
}

export interface ExecutableAuditSummary {
  name: string;
  relativePath: string;
  fullPath: string;
  sizeBytes: number;
  architecture?: string;
  isPrimary: boolean;
  cliFlags: string[];
  importedDlls: string[];
  importedFunctionCount: number;
  dialogCount: number;
  iconCount: number;
  hasManifest: boolean;
  version?: Record<string, string>;
  entryPointDisassembly: DisassembledInstruction[];
  decompiledFunctions?: Record<string, string>;
  signature?: AuthenticodeSummary;
  /** Present for .NET assemblies: managed decompilation outcome (ilspycmd, BAML→XAML) */
  managed?: ManagedAuditInfo;
}

export interface SiblingDllAuditSummary {
  name: string;
  relativePath: string;
  fullPath: string;
  sizeBytes: number;
  exportedFunctions: string[];
  importedDlls: string[];
  purposeInferred: string;
  decompiledFunctions?: Record<string, string>;
  /** True when the DLL is a .NET assembly (native export decompilation is skipped) */
  managed?: boolean;
}

export interface ConfigFileSummary {
  relativePath: string;
  category: "syntax-language" | "theme-palette" | "menu-definition" | "autocomplete" | "function-list" | "general-config";
  sizeBytes: number;
  description: string;
}

export interface AndroidAuditSection {
  containerType: string;
  apktoolAvailable: boolean;
  decodedRoot?: string;
  manifest?: {
    package: string;
    versionName?: string;
    versionCode?: string;
    minSdk?: string;
    targetSdk?: string;
    permissions: string[];
  };
  assetsByCategory?: Record<string, { count: number; totalBytes: number }>;
  notes: string[];
}

export interface ApplicationAuditReport {
  targetDirectory: string;
  appName: string;
  engine: string;
  confidence: number;
  timestamp: string;
  totalFiles: number;
  totalSizeBytes: number;
  primaryExecutable?: ExecutableAuditSummary;
  executables: ExecutableAuditSummary[];
  siblingDlls: SiblingDllAuditSummary[];
  assetContainers: string[];
  configurationModels: ConfigFileSummary[];
  /** Android packages only: decoded manifest summary + decoded asset inventory */
  android?: AndroidAuditSection;
  decompilationEngineAvailable: boolean;
  decompilationBackend: string;
  summary: {
    totalDialogs: number;
    totalIcons: number;
    totalCliFlags: number;
    totalPluginExports: number;
    totalDisassembledInstructions: number;
    totalDecompiledFunctions: number;
  };
  recommendations: string[];
}

export interface AuditOptions {
  maxDepth?: number;
  extractResources?: boolean;
  decompile?: boolean;
  disassembleCount?: number;
  outputDir?: string;
}

export class ApplicationAuditor {
  /**
   * Run end-to-end automated reverse engineering audit across an application directory.
   */
  public static async auditDirectory(
    dirPath: string,
    options: AuditOptions = {}
  ): Promise<ApplicationAuditReport> {
    const resolvedDir = path.resolve(dirPath);
    const stat = await fs.stat(resolvedDir);
    if (!stat.isDirectory()) {
      throw new Error(`Target is not a directory: ${resolvedDir}`);
    }

    // 1. Detect Engine & check decompiler availability
    const engineResult = await EngineDetector.detect(resolvedDir);
    const backends = await DecompilerRegistry.getAvailableBackends();
    const decompilerReady = backends.some((b) => b.found && b.capabilities.decompilation);
    // Name the engine that registry.disassemble() will really pick, not the first found
    let activeDisassembler = "none";
    try {
      activeDisassembler = await DecompilerRegistry.resolveBackend(undefined, false);
    } catch {
      // none installed
    }

    // 2. Discover all files
    const allFiles: { fullPath: string; relPath: string; size: number }[] = [];
    await this.collectFiles(resolvedDir, "", allFiles, options.maxDepth ?? 4);

    let totalSizeBytes = 0;
    const exeFiles: { fullPath: string; relPath: string; size: number }[] = [];
    const dllFiles: { fullPath: string; relPath: string; size: number }[] = [];
    const assetContainers: string[] = [];
    const configFiles: { fullPath: string; relPath: string; size: number }[] = [];

    for (const f of allFiles) {
      totalSizeBytes += f.size;
      const lower = f.relPath.toLowerCase();
      if (lower.endsWith(".exe")) {
        exeFiles.push(f);
      } else if (lower.endsWith(".dll") || lower.endsWith(".so") || lower.endsWith(".dylib")) {
        dllFiles.push(f);
      } else if (
        lower.endsWith(".pak") ||
        lower.endsWith(".pck") ||
        lower.endsWith(".asar") ||
        lower.endsWith(".bundle") ||
        lower.endsWith("resources.pak")
      ) {
        assetContainers.push(f.relPath);
      } else if (
        lower.endsWith(".xml") ||
        lower.endsWith(".json") ||
        lower.endsWith(".yaml") ||
        lower.endsWith(".yml") ||
        lower.endsWith(".toml") ||
        lower.endsWith(".ini") ||
        lower.endsWith(".cfg")
      ) {
        configFiles.push(f);
      }
    }

    // 3. Audit Executables & Disassemble EntryPoints
    const executables: ExecutableAuditSummary[] = [];
    for (const exe of exeFiles) {
      const summary = await this.auditExecutable(exe.fullPath, exe.relPath, exe.size, options);
      executables.push(summary);
    }

    // Designate primary executable
    let primary = executables.find((e) => !e.relativePath.includes(path.sep));
    if (!primary && executables.length > 0) {
      primary = executables.toSorted((a, b) => b.sizeBytes - a.sizeBytes)[0];
    }
    if (primary) {
      primary.isPrimary = true;
    }

    // 4. Audit Sibling DLLs & Disassemble Plugin Exports
    const siblingDlls: SiblingDllAuditSummary[] = [];
    for (const dll of dllFiles) {
      const summary = await this.auditDll(dll.fullPath, dll.relPath, dll.size, options);
      siblingDlls.push(summary);
    }

    // 5. Audit Configurations
    const configurationModels: ConfigFileSummary[] = configFiles.map((c) => {
      const lower = c.relPath.toLowerCase();
      let category: ConfigFileSummary["category"] = "general-config";
      let description = "Configuration file";

      if (lower.includes("lang") || lower.endsWith("langs.model.xml")) {
        category = "syntax-language";
        description = "Programming languages & syntax definitions (extensions, comment prefixes, keywords)";
      } else if (lower.includes("styler") || lower.includes("theme")) {
        category = "theme-palette";
        description = "Color schemes & editor style definitions";
      } else if (lower.includes("contextmenu") || lower.includes("menu")) {
        category = "menu-definition";
        description = "Menu hierarchy & command IDs mapping";
      } else if (lower.includes("autocompletion")) {
        category = "autocomplete";
        description = "Language autocompletion definitions and function prototypes";
      } else if (lower.includes("functionlist")) {
        category = "function-list";
        description = "Function and class parser regexes for outline views";
      }

      return {
        relativePath: c.relPath,
        category,
        sizeBytes: c.size,
        description
      };
    });

    // 6. Targeted Decompilation (Phase 4b) — Mandatory & automated by default
    const recommendations: string[] = [];
    const decompileNotes: string[] = [];
    let totalDecompiledFunctions = 0;
    const shouldDecompile = options.decompile !== false;
    if (shouldDecompile) {
      if (decompilerReady) {
        // Decompile primary executable entrypoint/WinMain (managed assemblies were
        // decompiled to C# in auditExecutable — native decompilation would be noise)
        if (primary && !primary.managed) {
          primary.decompiledFunctions = {};
          try {
            const decResult = await DecompilerRegistry.decompile(primary.fullPath, {
              functionOrAddress: "WinMain"
            });
            primary.decompiledFunctions["WinMain"] = decResult.code;
            totalDecompiledFunctions++;
          } catch (err) {
            decompileNotes.push(
              `WinMain decompilation of ${primary.name} failed: ${err instanceof Error ? err.message : String(err)}`
            );
          }
        }
        // Decompile key exported functions of plugins
        for (const dll of siblingDlls) {
          if (dll.managed) continue;
          dll.decompiledFunctions = {};
          for (const fn of dll.exportedFunctions.slice(0, 3)) {
            try {
              const decResult = await DecompilerRegistry.decompile(dll.fullPath, {
                functionOrAddress: fn
              });
              dll.decompiledFunctions[fn] = decResult.code;
              totalDecompiledFunctions++;
            } catch (err) {
              decompileNotes.push(
                `decompilation of ${dll.name}!${fn} failed: ${err instanceof Error ? err.message : String(err)}`
              );
            }
          }
        }
      } else {
        recommendations.push(
          "Decompilation is enabled by default in Phase 4 but no C decompiler engine was detected. Run 'npm run setup:decompilers' to install and configure Ghidra or Cutter."
        );
      }
    }
    // Failed decompilations are part of the report, not silent catches
    recommendations.push(...decompileNotes);

    // 7. Summarize & Generate Recommendations
    let totalDialogs = 0;
    let totalIcons = 0;
    let totalCliFlags = 0;
    let totalPluginExports = 0;
    let totalDisassembledInstructions = 0;

    for (const exe of executables) {
      totalDialogs += exe.dialogCount;
      totalIcons += exe.iconCount;
      totalCliFlags += exe.cliFlags.length;
      totalDisassembledInstructions += exe.entryPointDisassembly.length;
    }
    for (const dll of siblingDlls) {
      totalPluginExports += dll.exportedFunctions.length;
    }

    if (totalDialogs > 0) {
      recommendations.push(
        `Discovered ${totalDialogs} embedded Win32 dialog templates. Extract them to JSON schemas to mirror UI layouts.`
      );
    }
    if (totalCliFlags > 0) {
      recommendations.push(
        `Discovered ${totalCliFlags} CLI parameters. Mirror these switches in the CLI parser for complete drop-in compatibility.`
      );
    }
    if (siblingDlls.length > 0) {
      recommendations.push(
        `Detected ${siblingDlls.length} sibling DLLs / plugins with ${totalPluginExports} exported functions. Reimplement these as native modular sub-crates or plugins.`
      );
    }
    if (totalDisassembledInstructions > 0) {
      recommendations.push(
        `Extracted ${totalDisassembledInstructions} machine instructions from EntryPoint. Use 'ripper decompile' with Ghidra or Cutter to generate high-level C prototypes.`
      );
    }
    const syntaxConfigs = configurationModels.filter((c) => c.category === "syntax-language");
    if (syntaxConfigs.length > 0) {
      recommendations.push(
        `Found language definition models (${syntaxConfigs.map((c) => c.relativePath).join(", ")}). Import extension mappings and comment markers into syntax highlighting.`
      );
    }

    const appName = primary ? path.basename(primary.name, path.extname(primary.name)) : path.basename(resolvedDir);

    const report: ApplicationAuditReport = {
      targetDirectory: resolvedDir,
      appName,
      engine: engineResult.engine,
      confidence: engineResult.confidence,
      timestamp: new Date().toISOString(),
      totalFiles: allFiles.length,
      totalSizeBytes,
      primaryExecutable: primary,
      executables,
      siblingDlls,
      assetContainers,
      configurationModels,
      decompilationEngineAvailable: decompilerReady,
      decompilationBackend: activeDisassembler,
      summary: {
        totalDialogs,
        totalIcons,
        totalCliFlags,
        totalPluginExports,
        totalDisassembledInstructions,
        totalDecompiledFunctions
      },
      recommendations
    };

    // If output dir specified, write JSON, Markdown report and decompiled code
    if (options.outputDir) {
      const outDir = path.resolve(options.outputDir);
      await fs.mkdir(outDir, { recursive: true });
      await fs.writeFile(path.join(outDir, "audit-report.json"), JSON.stringify(report, null, 2), "utf-8");
      await fs.writeFile(path.join(outDir, "audit-report.md"), this.generateMarkdownReport(report), "utf-8");

      if (totalDecompiledFunctions > 0) {
        // Exported symbols can be demangled C++ names (`Ns::Cls::method<int>`): the raw name
        // is not a valid Windows file name, so artifacts get slugged, collision-safe names
        const usedNames = new Set<string>();
        const artifactFileName = (fnName: string): string => {
          const base =
            // eslint-disable-next-line no-control-regex
            fnName.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
              .replace(/^[\s.]+|[\s.]+$/g, "")
              .slice(0, 120) || "function";
          let name = `${base}.c`;
          let n = 2;
          while (usedNames.has(name.toLowerCase())) {
            name = `${base}-${n}.c`;
            n++;
          }
          usedNames.add(name.toLowerCase());
          return name;
        };
        const decBaseDir = path.join(outDir, "decompiled");
        if (primary?.decompiledFunctions) {
          const exeDecDir = path.join(decBaseDir, primary.name);
          await fs.mkdir(exeDecDir, { recursive: true });
          for (const [fnName, code] of Object.entries(primary.decompiledFunctions)) {
            await fs.writeFile(path.join(exeDecDir, artifactFileName(fnName)), code, "utf-8");
          }
        }
        for (const dll of siblingDlls) {
          if (dll.decompiledFunctions && Object.keys(dll.decompiledFunctions).length > 0) {
            const dllDecDir = path.join(decBaseDir, path.basename(dll.name, path.extname(dll.name)));
            await fs.mkdir(dllDecDir, { recursive: true });
            for (const [fnName, code] of Object.entries(dll.decompiledFunctions)) {
              await fs.writeFile(path.join(dllDecDir, artifactFileName(fnName)), code, "utf-8");
            }
          }
        }
      }
    }

    return report;
  }

  private static async collectFiles(
    baseDir: string,
    currentRel: string,
    outList: { fullPath: string; relPath: string; size: number }[],
    maxDepth: number,
    currentDepth = 0,
    visitedReal: Set<string> = new Set()
  ): Promise<void> {
    if (currentDepth > maxDepth) return;
    const dir = path.join(baseDir, currentRel);
    // Junction/symlink loop guard: track the real paths already descended into
    const real = await fs.realpath(dir).catch(() => dir);
    if (visitedReal.has(real.toLowerCase())) return;
    visitedReal.add(real.toLowerCase());
    try {
      const entries = await fs.readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        const rel = currentRel ? path.join(currentRel, entry.name) : entry.name;
        const full = path.join(baseDir, rel);
        if (entry.isDirectory() || entry.isSymbolicLink()) {
          // A symlink/junction to a directory is followed (DLC or Steam-library junctions);
          // a dangling or looping link is caught by the visited-set above
          const target = await fs.stat(full).catch(() => null);
          if (target?.isDirectory()) {
            await this.collectFiles(baseDir, rel, outList, maxDepth, currentDepth + 1, visitedReal);
          } else if (target?.isFile()) {
            outList.push({ fullPath: full, relPath: rel, size: target.size });
          }
        } else if (entry.isFile()) {
          try {
            const s = await fs.stat(full);
            outList.push({ fullPath: full, relPath: rel, size: s.size });
          } catch {
            // ignore
          }
        }
      }
    } catch {
      // directory unreadable
    }
  }

  /**
   * Dispatch an audit by target kind: application directory (PE-centric pipeline) or
   * Android APK file (apktool decode: manifest summary + decoded asset inventory).
   */
  public static async auditTarget(
    targetPath: string,
    options: AuditOptions = {}
  ): Promise<ApplicationAuditReport> {
    const resolved = path.resolve(targetPath);
    const stat = await fs.stat(resolved);
    if (stat.isDirectory()) return this.auditDirectory(resolved, options);
    if (await isApkFile(resolved)) return this.auditApk(resolved, options);
    return this.auditDirectory(resolved, options);
  }

  /**
   * Audit a single Android APK: decode it with apktool (manifest, resources, assets)
   * and summarize the packaging layer. Without apktool the audit degrades honestly:
   * container facts only, no decode, with an install recommendation.
   */
  public static async auditApk(apkPath: string, options: AuditOptions = {}): Promise<ApplicationAuditReport> {
    const resolvedApk = path.resolve(apkPath);
    const stat = await fs.stat(resolvedApk);
    if (!stat.isFile() || !(await isApkFile(resolvedApk))) {
      throw new Error(`Target is not an APK file: ${resolvedApk}`);
    }

    const detection = await EngineDetector.detect(resolvedApk);
    const notes: string[] = [...(detection.details.notes ?? [])];
    const recommendations: string[] = [];
    let decodedRoot: string | undefined;
    let manifestSummary: AndroidAuditSection["manifest"];
    let assetsByCategory: Record<string, { count: number; totalBytes: number }> | undefined;

    if (path.extname(resolvedApk).toLowerCase() !== ".apk") {
      notes.push("Split bundles (.xapk/.apks) carry the base package inside; decode targets .apk containers");
    }

    const apktoolFound = (await findApktool()) !== null;

    if (apktoolFound) {
      const outDir = path.resolve(options.outputDir ?? path.dirname(resolvedApk));
      await fs.mkdir(outDir, { recursive: true });
      const decodeDir = path.join(outDir, "apktool-decoded");
      // Zip-slip guard: decode root stays strictly inside the output directory
      assertSafeOutputPath(outDir, decodeDir);
      try {
        await decodeApk({ apkPath: resolvedApk, outputDir: decodeDir });

        // decodedRoot is only set once the manifest actually came out of the decode: a tool
        // that exits 0 without writing must not be reported as "decoded"
        const xml = await fs.readFile(path.join(decodeDir, "AndroidManifest.xml"), "utf8");
        const info = parseApktoolManifest(xml);
        decodedRoot = decodeDir;
        manifestSummary = {
          package: info.package,
          versionName: info.versionName,
          versionCode: info.versionCode,
          minSdk: info.minSdk,
          targetSdk: info.targetSdk,
          permissions: info.permissions
        };

        const adapter = new ApkAdapter();
        const apkManifest = await adapter.buildDecodedManifest(resolvedApk, decodeDir);
        assetsByCategory = Object.fromEntries(
          Object.entries(apkManifest.byCategory)
            .filter(([, v]) => v.count > 0)
            .map(([k, v]) => [k, v])
        );

        recommendations.push(
          `Decoded tree kept under '${path.basename(decodeDir)}': manifest XML, decoded resources (res/) and raw assets are directly browsable.`
        );
        if (info.permissions.length > 0) {
          recommendations.push(
            `${info.permissions.length} permissions declared (android.permission.*). Review them against the app's advertised behaviour.`
          );
        }
        recommendations.push(
          "Java/Kotlin sources: run the rea jadx bridge on the APK (rea/bridge/android); Unity IL2CPP games additionally expose assets/bin/Data/global-metadata.dat for Cpp2IL."
        );
      } catch (e) {
        notes.push(`apktool decode failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    } else {
      // Dependency-free fallback: read AndroidManifest.xml straight from the zip
      // container and parse the binary AXML (tolerant readers ported from Apktool)
      try {
        const axml = await readZipEntry(resolvedApk, "AndroidManifest.xml");
        const info = parseAxmlManifest(axml);
        manifestSummary = {
          package: info.package,
          versionName: info.versionName,
          versionCode: info.versionCode,
          minSdk: info.minSdk,
          targetSdk: info.targetSdk,
          permissions: info.permissions
        };
        notes.push(
          "apktool not found: manifest summary parsed from the binary AXML without external tools" +
            (info.truncated ? ` (truncated: ${info.notes.join("; ")})` : "") +
            "; resources/assets were not decoded"
        );
        if (info.permissions.length > 0) {
          recommendations.push(
            `${info.permissions.length} permissions declared (android.permission.*). Review them against the app's advertised behaviour.`
          );
        }
      } catch (e) {
        notes.push(
          `apktool not found and the binary manifest was not readable from the container: ${e instanceof Error ? e.message : String(e)}`
        );
      }
      recommendations.push(
        "Install apktool (https://apktool.org or 'scoop install apktool') or set APKTOOL_PATH to decode the resources and assets into a browsable tree."
      );
    }

    const report: ApplicationAuditReport = {
      targetDirectory: path.dirname(resolvedApk),
      appName: path.basename(resolvedApk),
      engine: detection.engine,
      confidence: detection.confidence,
      timestamp: new Date().toISOString(),
      totalFiles: 1,
      totalSizeBytes: stat.size,
      executables: [],
      siblingDlls: [],
      assetContainers: [resolvedApk],
      configurationModels: [],
      android: {
        containerType: detection.containerType ?? "APK",
        apktoolAvailable: apktoolFound,
        ...(decodedRoot ? { decodedRoot } : {}),
        ...(manifestSummary ? { manifest: manifestSummary } : {}),
        ...(assetsByCategory ? { assetsByCategory } : {}),
        notes
      },
      decompilationEngineAvailable: false,
      decompilationBackend: "none",
      summary: {
        totalDialogs: 0,
        totalIcons: 0,
        totalCliFlags: 0,
        totalPluginExports: 0,
        totalDisassembledInstructions: 0,
        totalDecompiledFunctions: 0
      },
      recommendations
    };

    if (options.outputDir) {
      const outDir = path.resolve(options.outputDir);
      await fs.mkdir(outDir, { recursive: true });
      await fs.writeFile(path.join(outDir, "audit-report.json"), JSON.stringify(report, null, 2), "utf-8");
      await fs.writeFile(path.join(outDir, "audit-report.md"), this.generateMarkdownReport(report), "utf-8");
    }

    return report;
  }

  private static async auditExecutable(
    fullPath: string,
    relPath: string,
    size: number,
    options: AuditOptions
  ): Promise<ExecutableAuditSummary> {
    // 1. Strings: discover CLI switches (binutils missing → honest empty inventory)
    const cliFlags: string[] = [];
    try {
      const strings = await DecompilerRegistry.extractStrings(fullPath, 4);
      // $ anchors the match: fragments of binary noise like "-PV$" (ASCII mis-reads of
      // UTF-16LE strings) must not become phantom CLI switches
      const flagRegex = /^-{1,2}[a-zA-Z0-9_-]{2,}$/;
      for (const s of strings) {
        if (flagRegex.test(s) && !cliFlags.includes(s) && s.length < 40) {
          cliFlags.push(s);
          if (cliFlags.length >= 50) break;
        }
      }
    } catch {
      // no binutils on PATH: CLI flag discovery is skipped
    }

    // 2. Imports & Symbols
    let importedFunctionCount = 0;
    const importedDllsSet = new Set<string>();
    try {
      const symbolsResult = await DecompilerRegistry.dumpSymbols(fullPath);
      // Count imports only: totalCount mixes in exports/data/functions (user32.dll reported
      // 2168 "imported functions" of which 1050 were its own exports)
      importedFunctionCount = symbolsResult.symbols.filter((s) => s.kind === "import").length;
      for (const s of symbolsResult.symbols) {
        if (s.section) importedDllsSet.add(s.section);
      }
    } catch {
      // no binutils on PATH: import inventory is skipped
    }

    // 3. PE resources
    let dialogCount = 0;
    let iconCount = 0;
    let hasManifest = false;
    let arch: string | undefined;
    let managed: ManagedAuditInfo | undefined;

    try {
      const peInfo = await PeResourceParser.parse(fullPath);
      if (peInfo) {
        arch = peInfo.arch;
        dialogCount = peInfo.resources.filter((r) => r.typeName === "RT_DIALOG").length;
        iconCount = peInfo.resources.filter((r) => r.typeName === "RT_GROUP_ICON" || r.typeName === "RT_ICON").length;
        hasManifest = peInfo.resources.some((r) => r.typeName === "RT_MANIFEST");
        if (peInfo.framework === ".NET") {
          managed = await this.auditManagedAssembly(fullPath, options);
        }
      }
    } catch {
      // ignore
    }

    // 4. Disassemble EntryPoint (managed assemblies carry CIL, not machine code — skip)
    let entryPointDisassembly: DisassembledInstruction[] = [];
    if (!managed) {
      try {
        const disRes = await DecompilerRegistry.disassemble(fullPath, {
          count: options.disassembleCount ?? 15
        });
        entryPointDisassembly = disRes.instructions;
      } catch {
        // ignore
      }
    }

    // 5. Authenticode signature (certificate table + PKCS#7, digest + signature checks)
    let signature: AuthenticodeSummary | undefined;
    try {
      const table = readAuthenticodeTable(await fs.readFile(fullPath));
      if (table) signature = authenticodeSummary(table);
    } catch {
      // Damaged PE: the signature stays unreported
    }

    return {
      name: path.basename(fullPath),
      relativePath: relPath,
      fullPath,
      sizeBytes: size,
      architecture: arch,
      isPrimary: false,
      cliFlags,
      importedDlls: Array.from(importedDllsSet),
      importedFunctionCount,
      dialogCount,
      iconCount,
      hasManifest,
      entryPointDisassembly,
      signature,
      ...(managed ? { managed } : {})
    };
  }

  /**
   * Managed (.NET) branch: recover C# sources via ilspycmd project mode and WPF XAML
   * via the BAML→XAML companion tool. Every sub-step degrades honestly when its tool
   * is missing; entry-point disassembly is skipped by the caller (CIL, not machine code).
   */
  private static async auditManagedAssembly(
    fullPath: string,
    options: AuditOptions
  ): Promise<ManagedAuditInfo> {
    const notes: string[] = [];
    const info: ManagedAuditInfo = { framework: ".NET", toolAvailable: false, decompiled: false, notes };

    if (options.decompile !== false) {
      const ilspycmd = await findIlspycmd();
      if (ilspycmd) {
        info.toolAvailable = true;
        try {
          const outDir = options.outputDir
            ? path.join(
                path.resolve(options.outputDir),
                "decompiled-dotnet",
                path.basename(fullPath, path.extname(fullPath))
              )
            : path.join(path.dirname(fullPath), `.${path.basename(fullPath)}-ilspy`);
          const { files } = await decompileAssembly(fullPath, outDir);
          info.decompiled = true;
          info.decompiledTo = outDir;
          info.decompiledFileCount = files.length;
        } catch (e) {
          notes.push(`ilspycmd decompilation failed: ${e instanceof Error ? e.message : String(e)}`);
        }
      } else {
        notes.push("ilspycmd not found: C# sources were not recovered (dotnet tool install -g ilspycmd)");
      }
    }

    // BAML→XAML is part of the decompilation phase: honour --no-decompile too
    const bamlTool = options.decompile === false ? null : await findBamlTool(process.cwd());
    if (bamlTool) {
      try {
        const bamlOut = options.outputDir
          ? path.join(
              path.resolve(options.outputDir),
              "baml-xaml",
              path.basename(fullPath, path.extname(fullPath))
            )
          : path.join(path.dirname(fullPath), `.${path.basename(fullPath)}-xaml`);
        const res = await decompileBaml(fullPath, bamlOut, process.cwd());
        info.bamlCount = res.bamlCount;
        info.xamlCount = res.xamlCount;
        if (res.bamlCount > 0) {
          notes.push(`${res.xamlCount}/${res.bamlCount} BAML entries decompiled to XAML`);
        }
      } catch (e) {
        notes.push(`BAML extraction failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    } else {
      notes.push("BAML→XAML tool unavailable (build tools/baml2xaml and set BAMLTOOL_PATH, or install the .NET SDK)");
    }

    return info;
  }

  private static async auditDll(
    fullPath: string,
    relPath: string,
    size: number,
    _options: AuditOptions
  ): Promise<SiblingDllAuditSummary> {
    const exportedFunctions: string[] = [];
    const importedDllsSet = new Set<string>();

    try {
      const symbolsResult = await DecompilerRegistry.dumpSymbols(fullPath);
      for (const s of symbolsResult.symbols) {
        if (s.kind === "function" || s.kind === "export") {
          exportedFunctions.push(s.name);
        }
        if (s.section) importedDllsSet.add(s.section);
      }
    } catch {
      // no binutils on PATH: export/import inventory is skipped
    }

    let purposeInferred = "Dynamic Link Library";
    const lower = relPath.toLowerCase();
    if (lower.includes("plugin")) purposeInferred = "Application Plugin Extension";
    else if (lower.includes("shell") || lower.includes("contextmenu")) purposeInferred = "Windows Explorer Shell Integration";
    else if (lower.includes("export")) purposeInferred = "Document Export Engine";
    else if (lower.includes("convert")) purposeInferred = "Data Conversion Tool";

    // Managed DLLs export no native functions; native decompilation is skipped for them
    let managed = false;
    try {
      const peInfo = await PeResourceParser.parse(fullPath);
      managed = peInfo?.framework === ".NET";
    } catch {
      // assume native
    }

    return {
      name: path.basename(fullPath),
      relativePath: relPath,
      fullPath,
      sizeBytes: size,
      exportedFunctions,
      importedDlls: Array.from(importedDllsSet),
      purposeInferred,
      managed
    };
  }

  public static generateMarkdownReport(report: ApplicationAuditReport): string {
    const lines: string[] = [];
    lines.push(`# Reverse Engineering Audit Report: ${report.appName}`);
    lines.push(`**Generated on:** ${report.timestamp}`);
    lines.push(`**Target Directory:** \`${report.targetDirectory}\``);
    lines.push(`**Engine Detected:** ${report.engine} (Confidence: ${Math.round(report.confidence * 100)}%)`);
    lines.push(`**Total Files:** ${report.totalFiles.toLocaleString()} (${(report.totalSizeBytes / 1024 / 1024).toFixed(2)} MB)`);
    lines.push(`**Active Disassembler Engine:** \`${report.decompilationBackend.toUpperCase()}\` (Decompilation Engine: ${report.decompilationEngineAvailable ? "Ready" : "Standby - install Ghidra/Cutter"})`);
    lines.push("");

    lines.push("## Summary of Discovered Assets & Contracts");
    lines.push(`- **Embedded Dialogs:** ${report.summary.totalDialogs}`);
    lines.push(`- **Embedded Icons:** ${report.summary.totalIcons}`);
    lines.push(`- **Discovered CLI Switches:** ${report.summary.totalCliFlags}`);
    lines.push(`- **Sibling DLLs & Plugins:** ${report.siblingDlls.length} (${report.summary.totalPluginExports} exported functions)`);
    lines.push(`- **EntryPoint Instructions Disassembled:** ${report.summary.totalDisassembledInstructions}`);
    lines.push(`- **Decompiled C Functions:** ${report.summary.totalDecompiledFunctions}`);
    lines.push(`- **Configuration Models:** ${report.configurationModels.length}`);
    lines.push("");

    if (report.android) {
      const a = report.android;
      lines.push("## Android Package");
      lines.push(`- **Container:** ${a.containerType}`);
      lines.push(`- **apktool:** ${a.apktoolAvailable ? (a.decodedRoot ? "decoded" : "present (decode failed — see notes)") : "not available (no decode)"}`);
      if (a.decodedRoot) lines.push(`- **Decoded tree:** \`${a.decodedRoot}\``);
      if (a.manifest) {
        lines.push(`- **Package:** \`${a.manifest.package}\` (versionName ${a.manifest.versionName ?? "?"}, versionCode ${a.manifest.versionCode ?? "?"})`);
        lines.push(`- **SDK:** min ${a.manifest.minSdk ?? "?"} / target ${a.manifest.targetSdk ?? "?"}`);
        lines.push(`- **Permissions (${a.manifest.permissions.length}):** ${a.manifest.permissions.join(", ") || "none"}`);
      }
      if (a.assetsByCategory) {
        const cats = Object.entries(a.assetsByCategory)
          .map(([k, v]) => `${k}: ${v.count}`)
          .join(", ");
        lines.push(`- **Decoded assets:** ${cats}`);
      }
      for (const note of a.notes) lines.push(`- **Note:** ${note}`);
      lines.push("");
    }

    const managedExecutables = report.executables.filter((e) => e.managed);
    if (managedExecutables.length > 0) {
      lines.push("## .NET Managed Assemblies");
      for (const exe of managedExecutables) {
        const m = exe.managed!;
        lines.push(`### ${exe.name}`);
        lines.push(`- **Framework:** ${m.framework}`);
        lines.push(
          `- **C# decompilation:** ${m.decompiled ? `succeeded (${m.decompiledFileCount ?? "?"} files → \`${m.decompiledTo}\`)` : m.toolAvailable ? "attempted but failed" : "ilspycmd not available"}`
        );
        if (m.bamlCount !== undefined) {
          lines.push(`- **BAML → XAML:** ${m.xamlCount ?? 0}/${m.bamlCount} entries`);
        }
        for (const note of m.notes) lines.push(`- **Note:** ${note}`);
        lines.push("");
      }
    }

    if (report.primaryExecutable) {
      lines.push("## Primary Executable");
      lines.push(`- **Binary:** \`${report.primaryExecutable.name}\` (${(report.primaryExecutable.sizeBytes / 1024 / 1024).toFixed(2)} MB)`);
      lines.push(`- **Architecture:** ${report.primaryExecutable.architecture ?? "x64"}`);
      lines.push(`- **Imported DLLs:** ${report.primaryExecutable.importedDlls.join(", ")}`);
      lines.push(`- **Imported Functions:** ${report.primaryExecutable.importedFunctionCount}`);
      if (report.primaryExecutable.cliFlags.length > 0) {
        lines.push(`- **CLI Flags:** \`${report.primaryExecutable.cliFlags.slice(0, 15).join("`, `")}\``);
      }
      lines.push("");

      if (report.primaryExecutable.entryPointDisassembly.length > 0) {
        lines.push("### EntryPoint Disassembly Preview");
        lines.push("```x86asm");
        for (const inst of report.primaryExecutable.entryPointDisassembly.slice(0, 12)) {
          const addr = inst.address.padEnd(16);
          const mnem = inst.mnemonic.padEnd(10);
          const ops = inst.operands ?? "";
          lines.push(`${addr} ${mnem} ${ops}`);
        }
        lines.push("```");
        lines.push("");
      }

      const sig = report.primaryExecutable.signature;
      if (sig) {
        if (sig.signed) {
          lines.push(`- **Authenticode Signature:** signed (${sig.digestAlgorithm ?? "unknown digest"}); file hash ${sig.fileHash === "matches" ? "matches" : sig.fileHash === "differs" ? "**DIFFERS**" : "not checked"}; signature ${sig.signatureCheck}; embedded chain ${sig.chainComplete === null ? "unknown" : sig.chainComplete ? "complete" : "incomplete"}${sig.signer ? ` — ${sig.signer}` : ""}`);
        } else {
          lines.push("- **Authenticode Signature:** unsigned (no certificate table)");
        }
        lines.push("");
      }
    }

    if (report.siblingDlls.length > 0) {
      lines.push("## Sibling DLLs & Plugins");
      for (const dll of report.siblingDlls) {
        lines.push(`- **\`${dll.relativePath}\`** (${dll.purposeInferred})`);
        if (dll.exportedFunctions.length > 0) {
          lines.push(`  - Exports: \`${dll.exportedFunctions.join("`, `")}\``);
        }
      }
      lines.push("");
    }

    if (report.summary.totalDecompiledFunctions > 0) {
      // Four-backtick fences: decompiled code can itself contain ``` sequences, which would
      // otherwise close the block early and inject forged report sections
      lines.push("## Decompiled C Pseudocode (Phase 4b)");
      if (report.primaryExecutable?.decompiledFunctions) {
        for (const [fnName, code] of Object.entries(report.primaryExecutable.decompiledFunctions)) {
          lines.push(`### \`${report.primaryExecutable.name}\` -> \`${fnName}\``);
          lines.push("````c");
          lines.push(code.slice(0, 1000) + (code.length > 1000 ? "\n// ... [truncated for preview]" : ""));
          lines.push("````");
          lines.push("");
        }
      }
      for (const dll of report.siblingDlls) {
        if (dll.decompiledFunctions && Object.keys(dll.decompiledFunctions).length > 0) {
          for (const [fnName, code] of Object.entries(dll.decompiledFunctions)) {
            lines.push(`### Plugin \`${dll.name}\` -> \`${fnName}\``);
            lines.push("````c");
            lines.push(code.slice(0, 1000) + (code.length > 1000 ? "\n// ... [truncated for preview]" : ""));
            lines.push("````");
            lines.push("");
          }
        }
      }
    }

    if (report.configurationModels.length > 0) {
      lines.push("## Configuration Models");
      for (const cfg of report.configurationModels.slice(0, 25)) {
        lines.push(`- **\`${cfg.relativePath}\`** [${cfg.category}]: ${cfg.description}`);
      }
      if (report.configurationModels.length > 25) {
        lines.push(`- *... and ${report.configurationModels.length - 25} more config files*`);
      }
      lines.push("");
    }

    if (report.recommendations.length > 0) {
      lines.push("## Recommendations for Implementation");
      for (const rec of report.recommendations) {
        lines.push(`1. ${rec}`);
      }
      lines.push("");
    }

    return lines.join("\n");
  }
}
