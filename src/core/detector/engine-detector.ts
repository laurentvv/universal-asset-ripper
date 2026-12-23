import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { EngineDetectionResult, EngineType } from "../../types/index.js";
import { isApkFile, listFilesRecursively, parsePeHeaderArch } from "../../utils/file-utils.js";
import { GodotPckParser } from "../../parsers/godot/pck-parser.js";
import { UnrealPakParser } from "../../parsers/unreal/pak-parser.js";
import { UnityBundleParser } from "../../parsers/unity/bundle-parser.js";
import { PeResourceParser, type PeInfo } from "../../parsers/pe/pe-resource-parser.js";
import { AsarParser } from "../../parsers/electron/asar-parser.js";
import { ChromiumPakParser } from "../../parsers/electron/chromium-pak.js";
import { findElectronPayload } from "../../parsers/electron/electron-layout.js";
import { probeTruncatedFormat, truncatedRecoveryNotes } from "../../utils/truncation.js";

export class EngineDetector {
  /**
   * Main entry point to detect game engine from a folder or file path
   */
  static async detect(targetPath: string): Promise<EngineDetectionResult> {
    const stat = await fs.stat(targetPath);
    if (stat.isFile()) {
      return this.detectSingleFile(targetPath);
    } else if (stat.isDirectory()) {
      return this.detectDirectory(targetPath);
    }

    return {
      engine: "unknown",
      confidence: 0,
      targetPath,
      details: {
        markersFound: [],
        detectedFiles: []
      }
    };
  }

  /**
   * Detect engine when given a single file (.exe, .pak, .pck, .bundle, etc.)
   */
  static async detectSingleFile(filePath: string): Promise<EngineDetectionResult> {
    const ext = path.extname(filePath).toLowerCase();
    const fileName = path.basename(filePath).toLowerCase();
    const markersFound: string[] = [];
    const detectedFiles: string[] = [filePath];
    const arch = await parsePeHeaderArch(filePath);

    // 1. Check Godot (PCK or embedded in EXE)
    const godotPck = await GodotPckParser.readManifest(filePath);
    if (godotPck) {
      markersFound.push(godotPck.header.isEmbedded ? "Godot Embedded GDPC Header" : "Godot Standalone PCK");
      const versionStr = `${godotPck.header.engineMajor}.${godotPck.header.engineMinor}.${godotPck.header.enginePatch}`;
      return {
        engine: "godot",
        confidence: 0.99,
        version: versionStr,
        arch,
        containerType: godotPck.header.isEmbedded ? "Embedded PCK" : "Standalone PCK",
        targetPath: filePath,
        details: {
          markersFound,
          detectedFiles,
          encrypted: (godotPck.header.flags & 1) !== 0,
          notes: [
            `Format Version: ${godotPck.header.formatVersion}`,
            `Files indexed: ${godotPck.files.length}${godotPck.directoryError ? ` (${godotPck.directoryError})` : ""}`,
            `Embedded in executable: ${godotPck.header.isEmbedded}`
          ]
        }
      };
    }

    // 1b. Check Android package containers (.apk / .xapk / .apks): zip magic required
    if ([".apk", ".xapk", ".apks"].includes(ext) && (await isApkFile(filePath))) {
      const containerType =
        ext === ".apk" ? "APK" : ext === ".xapk" ? "XAPK (split bundle)" : "APKS (split bundle)";
      const apkSize = (await fs.stat(filePath)).size;
      // A file cut inside its four-byte ZIP signature is recognized-but-truncated, not a clean APK
      if (apkSize < 4) {
        return {
          engine: "android",
          confidence: 0.4,
          containerType: `Truncated ${containerType}`,
          targetPath: filePath,
          details: {
            framework: "Android",
            truncated: true,
            markersFound: [`${containerType} zip container (incomplete)`],
            detectedFiles,
            notes: [
              `Truncated APK: ends inside its four-byte ZIP signature (available ${apkSize} / required 4 bytes).`,
              "Re-acquire the complete file and retry; do not pad or cut the bytes."
            ]
          }
        };
      }
      return {
        engine: "android",
        confidence: 0.95,
        containerType,
        targetPath: filePath,
        details: {
          framework: "Android",
          markersFound: [`${containerType} zip container`],
          detectedFiles,
          notes: [
            "Decoding the manifest/resources/assets requires apktool (APKTOOL_PATH or PATH)",
            ...(ext !== ".apk" ? ["Split bundles must be unpacked to their base .apk for decode"] : [])
          ]
        }
      };
    }

    // 2. Check Unreal Engine (.pak): only a real FPakInfo footer counts (Chromium/Electron .pak files do not have one)
    if (ext === ".pak") {
      const pakInfo = await UnrealPakParser.readPakInfo(filePath);
      if (pakInfo) {
        markersFound.push("Unreal .pak container");
        markersFound.push(`Unreal FPakInfo (v${pakInfo.version})`);
        return {
          engine: "unreal",
          confidence: 0.95,
          version: `UE Pak v${pakInfo.version}`,
          containerType: "Unreal PAK",
          targetPath: filePath,
          details: {
            markersFound,
            detectedFiles,
            encrypted: pakInfo.isEncrypted,
            notes: [`Encrypted index: ${pakInfo.isEncrypted}`, `Index offset: ${pakInfo.indexOffset}`]
          }
        };
      }
    }

    // 2b. Electron app archive or Chromium data pack
    if (ext === ".asar" && (await AsarParser.isAsar(filePath))) {
      return {
        engine: "electron",
        confidence: 0.95,
        containerType: "ASAR",
        targetPath: filePath,
        details: { framework: "Electron", markersFound: ["Electron asar archive"], detectedFiles }
      };
    }
    if (ext === ".pak") {
      const chromium = await ChromiumPakParser.readPak(filePath);
      if (chromium) {
        return {
          engine: "electron",
          confidence: 0.6,
          containerType: `Chromium PAK v${chromium.version}`,
          targetPath: filePath,
          details: {
            framework: "Electron",
            markersFound: [`Chromium resources pack v${chromium.version} (${chromium.resources.length} resources)`],
            detectedFiles,
            notes: ["A bare Chromium .pak is used by Electron but also by CEF/Chromium based apps."]
          }
        };
      }
    }

    // 3. Check Unreal Zen Store containers (.utoc, .ucas)
    if (ext === ".utoc" || ext === ".ucas") {
      markersFound.push("Unreal Zen Store IoStore container");
      return {
        engine: "unreal",
        confidence: 0.95,
        version: "Unreal Engine 4.26+ / 5",
        containerType: "IoStore (.utoc/.ucas)",
        targetPath: filePath,
        details: {
          markersFound,
          detectedFiles,
          notes: ["Zen Store format requires IoStore reader"]
        }
      };
    }

    // 4. Check Unity Bundle / Serialized file
    const unityBundle = await UnityBundleParser.readBundleInfo(filePath);
    if (unityBundle) {
      markersFound.push(`Unity Container (${unityBundle.signature})`);
      return {
        engine: "unity",
        confidence: 0.95,
        version: unityBundle.engineVersion,
        containerType: unityBundle.signature,
        targetPath: filePath,
        details: {
          markersFound,
          detectedFiles,
          notes: [`Format Version: ${unityBundle.formatVersion}`]
        }
      };
    }

    // 5. Check if it's a Unity or Unreal binary executable
    if (ext === ".exe" || ext === ".dll") {
      if (fileName === "unityplayer.dll") {
        return {
          engine: "unity",
          confidence: 1.0,
          arch,
          targetPath: filePath,
          details: { markersFound: ["UnityPlayer.dll binary"], detectedFiles }
        };
      }
      if (fileName === "gameassembly.dll") {
        return {
          engine: "unity",
          confidence: 1.0,
          arch,
          targetPath: filePath,
          details: {
            isIL2CPP: true,
            markersFound: ["GameAssembly.dll (IL2CPP)"],
            detectedFiles
          }
        };
      }

      // An executable next to its own engine data (not just any sibling) inherits that engine
      const sibling = ext === ".exe" ? await this.detectOwnData(filePath) : null;
      if (sibling) {
        return {
          ...sibling,
          targetPath: filePath,
          arch,
          details: {
            ...sibling.details,
            detectedFiles: [filePath, ...sibling.details.detectedFiles]
          }
        };
      }

      // Check generic Windows PE software executable
      const peInfo = await PeResourceParser.parse(filePath);
      if (peInfo) {
        const electron = await this.detectElectronApp(path.dirname(filePath), peInfo, filePath, detectedFiles);
        if (electron) return electron;
        markersFound.push(`Windows PE Binary (${peInfo.arch})`);
        markersFound.push(`Framework: ${peInfo.framework}`);
        if (peInfo.resources.length > 0) {
          markersFound.push(`PE Resource Directory: ${peInfo.resources.length} resource entries`);
        }
        return {
          engine: "pe-software",
          confidence: 0.95,
          version: peInfo.framework,
          arch: peInfo.arch,
          containerType: `Windows PE (${peInfo.framework})`,
          targetPath: filePath,
          details: {
            framework: peInfo.framework,
            markersFound,
            detectedFiles,
            notes: [
              `Sections: ${peInfo.sections.map((s) => s.name).join(", ")}`,
              `Total Resources: ${peInfo.resources.length}`
            ]
          }
        };
      }
    }

    // 6. Truncated-format probe: a file whose leading bytes are a strict prefix of a known
    // magic is recognized-but-truncated (rea engine's truncated-before-unrecognized ordering)
    const truncated = await probeTruncatedFormat(filePath);
    if (truncated) {
      return {
        engine: truncated.engine,
        confidence: 0.4,
        arch,
        containerType: `Truncated ${truncated.format}`,
        targetPath: filePath,
        details: {
          truncated: true,
          markersFound: [`${truncated.format} (incomplete)`],
          detectedFiles,
          notes: truncatedRecoveryNotes(truncated)
        }
      };
    }

    return {
      engine: "unknown",
      confidence: 0.1,
      arch,
      targetPath: filePath,
      details: {
        markersFound,
        detectedFiles
      }
    };
  }

  /**
   * Electron: an executable detected as Electron (PE framework info) that sits next to its app.asar or
   * Chromium resources.pak. The PE framework stays available in details.framework.
   */
  private static async detectElectronApp(
    dir: string,
    peInfo: PeInfo,
    targetPath: string,
    detectedFiles: string[]
  ): Promise<EngineDetectionResult | null> {
    if (peInfo.framework !== "Electron") return null;
    const payload = await findElectronPayload(dir);
    if (!payload) return null;

    const markersFound = [`Windows PE Binary (${peInfo.arch})`, "Framework: Electron"];
    if (payload.asar) markersFound.push(`Electron app archive: ${path.relative(dir, payload.asar) || path.basename(payload.asar)}`);
    if (payload.resourcesPak) markersFound.push(`Chromium resources pack: ${path.relative(dir, payload.resourcesPak) || path.basename(payload.resourcesPak)}`);
    return {
      engine: "electron",
      confidence: payload.asar ? 0.95 : 0.85,
      arch: peInfo.arch,
      containerType: payload.asar ? "ASAR" : "Chromium PAK",
      targetPath,
      details: {
        framework: "Electron",
        markersFound,
        detectedFiles: detectedFiles.slice(0, 50),
        notes: ["Detected from the PE framework plus the app.asar / resources.pak payload next to it."]
      }
    };
  }

  /**
   * For a game executable, check that it sits next to its own engine data:
   * Unity: UnityPlayer.dll beside it or a "<name>_Data" folder; Unreal: "<name>-Win64-Shipping.exe".
   */
  private static async detectOwnData(exePath: string): Promise<EngineDetectionResult | null> {
    const dir = path.dirname(exePath);
    const base = path.basename(exePath, path.extname(exePath));
    try {
      if (base.toLowerCase().endsWith("-win64-shipping")) {
        return {
          engine: "unreal",
          confidence: 0.7,
          targetPath: dir,
          details: { markersFound: [`Unreal shipping executable: ${path.basename(exePath)}`], detectedFiles: [] }
        };
      }
      const entries = await fs.readdir(dir);
      const lower = new Set(entries.map((e) => e.toLowerCase()));
      if (lower.has("unityplayer.dll") || lower.has(`${base.toLowerCase()}_data`)) {
        const result = await this.detectDirectory(dir, 1);
        if (result.engine === "unity") return result;
      }
    } catch {
      // Ignore
    }
    return null;
  }

  /**
   * Markers inside a Unity "<Game>_Data" folder. Unity's own serialized files (globalgamemanagers,
   * data.unity3d, level*, resources.assets) corroborate the otherwise generic folder name.
   */
  private static async scanUnityDataDir(dataDir: string): Promise<{
    score: number;
    corroborated: boolean;
    isMono: boolean;
    isIL2CPP: boolean;
    markers: string[];
  }> {
    const result = { score: 0, corroborated: false, isMono: false, isIL2CPP: false, markers: [] as string[] };
    try {
      for (const df of await fs.readdir(dataDir)) {
        const dfLower = df.toLowerCase();
        if (dfLower === "globalgamemanagers") {
          result.score += 20;
          result.corroborated = true;
          result.markers.push("globalgamemanagers");
        }
        // Archive-layout builds ship a single UnityFS bundle instead of the loose serialized files
        if (dfLower === "data.unity3d") {
          result.score += 30;
          result.corroborated = true;
          result.markers.push("data.unity3d");
        }
        if (dfLower === "resources.assets" || /^level\d+$/.test(dfLower)) {
          result.score += 10;
          result.corroborated = true;
          result.markers.push(dfLower);
        }
        if (dfLower === "managed") {
          result.score += 15;
          result.isMono = true;
          result.markers.push("Mono Managed folder");
        }
        if (dfLower === "il2cpp_data") {
          result.score += 25;
          result.isIL2CPP = true;
          result.markers.push("il2cpp_data directory");
        }
        if (dfLower.endsWith(".assets")) {
          result.score += 10;
        }
      }
    } catch {
      // Ignore read errors
    }
    return result;
  }

  /**
   * Detect engine by scanning a game root directory
   */
  static async detectDirectory(dirPath: string, maxDepth = 4): Promise<EngineDetectionResult> {
    const entries = await fs.readdir(dirPath, { withFileTypes: true });
    const markersFound: string[] = [];
    const detectedFiles: string[] = [];
    let detectedArch: "x86" | "x64" | "arm64" | "unknown" = "unknown";

    let unityScore = 0;
    let unrealScore = 0;
    let godotScore = 0;

    // Generic folder names (*_Data, Content, Engine) only count once a corroborating marker is found
    let unityCorroborated = false;
    let unrealCorroborated = false;

    let isIL2CPP = false;
    let isMono = false;
    let detectedVersion: string | undefined;
    let detectedContainer: string | undefined;
    let isEncrypted = false;

    // The target may be the "<Game>_Data" folder itself (AssetRipper's usual input): its own
    // listing carries the same markers as a sibling _Data folder
    const targetIsUnityData = /_data$/i.test(path.basename(dirPath));
    if (targetIsUnityData) {
      unityScore += 10;
      markersFound.push(`Unity Data Folder: ${path.basename(dirPath)}`);
      const data = await this.scanUnityDataDir(dirPath);
      unityScore += data.score;
      unityCorroborated = data.corroborated;
      isMono = data.isMono;
      isIL2CPP = data.isIL2CPP;
      markersFound.push(...data.markers);
    }

    // Check direct entries
    for (const entry of entries) {
      const lower = entry.name.toLowerCase();
      const fullPath = path.join(dirPath, entry.name);

      if (entry.isFile()) {
        detectedFiles.push(entry.name);

        // Check PE arch from exe
        if (lower.endsWith(".exe") && detectedArch === "unknown") {
          detectedArch = await parsePeHeaderArch(fullPath);
        }

        // --- UNITY CHECKS ---
        if (lower === "unityplayer.dll") {
          unityScore += 50;
          unityCorroborated = true;
          markersFound.push("UnityPlayer.dll");
        }
        if (lower === "gameassembly.dll") {
          unityScore += 40;
          unityCorroborated = true;
          isIL2CPP = true;
          markersFound.push("GameAssembly.dll (IL2CPP runtime)");
        }
        if (lower === "data.unity3d" && !targetIsUnityData) {
          unityScore += 30;
          unityCorroborated = true;
          markersFound.push("data.unity3d");
        }

        // --- UNREAL CHECKS ---
        if (lower.endsWith(".pak")) {
          // Only a pak with a real FPakInfo footer counts (Chromium/Electron resources.pak does not)
          const pakInfo = await UnrealPakParser.readPakInfo(fullPath);
          if (pakInfo) {
            unrealScore += 35;
            unrealCorroborated = true;
            markersFound.push(`Unreal PAK: ${entry.name}`);
            detectedContainer = "PAK";
            if (pakInfo.isEncrypted) {
              isEncrypted = true;
            }
          }
        }
        if (lower.endsWith(".uproject") || lower.endsWith("-win64-shipping.exe")) {
          unrealScore += 40;
          unrealCorroborated = true;
          markersFound.push(`Unreal project/executable: ${entry.name}`);
        }
        if (lower.endsWith(".utoc") || lower.endsWith(".ucas")) {
          unrealScore += 40;
          unrealCorroborated = true;
          markersFound.push(`Unreal Zen Store: ${entry.name}`);
          detectedContainer = "IoStore (.utoc/.ucas)";
          detectedVersion = "Unreal Engine 5 / 4.26+";
        }

        // --- GODOT CHECKS ---
        if (lower.endsWith(".pck")) {
          const pckManifest = await GodotPckParser.readManifest(fullPath);
          if (pckManifest) {
            godotScore += 50;
            markersFound.push(`Godot PCK: ${entry.name}`);
            detectedContainer = "PCK";
            detectedVersion = `${pckManifest.header.engineMajor}.${pckManifest.header.engineMinor}.${pckManifest.header.enginePatch}`;
            markersFound.push(`Godot PCK v${pckManifest.header.formatVersion} (Engine ${detectedVersion})`);
          }
        }

        // Check embedded Godot in .exe
        if (lower.endsWith(".exe")) {
          const embeddedPck = await GodotPckParser.readManifest(fullPath);
          if (embeddedPck) {
            godotScore += 60;
            detectedContainer = "Embedded PCK in EXE";
            detectedVersion = `${embeddedPck.header.engineMajor}.${embeddedPck.header.engineMinor}.${embeddedPck.header.enginePatch}`;
            markersFound.push(`Godot Executable with embedded PCK (Engine ${detectedVersion})`);
          }
        }
      } else if (entry.isDirectory()) {
        // --- UNITY FOLDER CHECKS ---
        if (lower.endsWith("_data")) {
          unityScore += 10;
          markersFound.push(`Unity Data Folder: ${entry.name}`);
          const data = await this.scanUnityDataDir(fullPath);
          unityScore += data.score;
          unityCorroborated = unityCorroborated || data.corroborated;
          isMono = isMono || data.isMono;
          isIL2CPP = isIL2CPP || data.isIL2CPP;
          markersFound.push(...data.markers);
        }

        if (lower === "monobleedingedge") {
          unityScore += 25;
          unityCorroborated = true;
          isMono = true;
          markersFound.push("MonoBleedingEdge runtime");
        }

        // --- UNREAL FOLDER CHECKS ---
        if (lower === "engine") {
          unrealScore += 25;
          markersFound.push("Engine directory");
        }
        if (lower === "content" || lower === "paks") {
          unrealScore += 25;
          markersFound.push(`${entry.name} directory`);
          try {
            const subEntries = await listFilesRecursively(fullPath, 3);
            for (const cf of subEntries) {
              const cfLower = cf.toLowerCase();
              if (cfLower.endsWith(".pak")) {
                const pakInfo = await UnrealPakParser.readPakInfo(cf);
                if (!pakInfo) continue;
                unrealScore += 40;
                unrealCorroborated = true;
                markersFound.push(`Unreal PAK: ${path.basename(cf)}`);
                detectedContainer = "PAK";
                if (pakInfo.isEncrypted) isEncrypted = true;
                break;
              }
              if (cfLower.endsWith(".utoc") || cfLower.endsWith(".ucas")) {
                unrealScore += 45;
                unrealCorroborated = true;
                markersFound.push(`Unreal Zen Store: ${path.basename(cf)}`);
                detectedContainer = "IoStore (.utoc/.ucas)";
                detectedVersion = "Unreal Engine 5 / 4.26+";
                break;
              }
            }
          } catch {
            // Ignore
          }
        }
      }
    }

    // Electron app folder: a PE executable next to app.asar / resources.pak (checked before descending into resources/)
    if (unityScore === 0 && unrealScore === 0 && godotScore === 0) {
      for (const exe of entries.filter((e) => e.isFile() && e.name.toLowerCase().endsWith(".exe"))) {
        const peInfo = await PeResourceParser.parse(path.join(dirPath, exe.name));
        if (!peInfo) continue;
        const electron = await this.detectElectronApp(dirPath, peInfo, dirPath, detectedFiles);
        if (electron) {
          electron.details.markersFound.splice(1, 0, `Executable: ${exe.name}`);
          return electron;
        }
        break; // only the first PE executable decides, like the generic PE detection below
      }
    }

    // Recursive search in subdirectories if scores are low
    if (unityScore === 0 && unrealScore === 0 && godotScore === 0 && maxDepth > 1) {
      try {
        const subdirs = entries.filter((e) => e.isDirectory()).map((e) => path.join(dirPath, e.name));
        for (const sub of subdirs) {
          const subResult = await this.detectDirectory(sub, maxDepth - 1);
          if (subResult.engine !== "unknown") {
            return subResult;
          }
        }
      } catch {
        // Ignore
      }
    }

    // Determine winning engine
    let engine: EngineType = "unknown";
    let confidence = 0;

    // Uncorroborated generic markers cannot win
    if (!unityCorroborated) unityScore = 0;
    if (!unrealCorroborated) unrealScore = 0;

    if (unityScore > unrealScore && unityScore > godotScore && unityScore >= 20) {
      engine = "unity";
      confidence = Math.min(1.0, unityScore / 80);
      detectedContainer = detectedContainer ?? (isIL2CPP ? "IL2CPP Assets" : "Mono Assets");
    } else if (unrealScore > unityScore && unrealScore > godotScore && unrealScore >= 20) {
      engine = "unreal";
      confidence = Math.min(1.0, unrealScore / 80);
      detectedContainer = detectedContainer ?? "Unreal Content / PAK";
    } else if (godotScore > unityScore && godotScore > unrealScore && godotScore >= 20) {
      engine = "godot";
      confidence = Math.min(1.0, godotScore / 70);
      detectedContainer = detectedContainer ?? "PCK Archive";
    }

    // Check for Windows software application (PE executable) if no game engine matched
    if (engine === "unknown") {
      const exeFiles = entries.filter((e) => e.isFile() && e.name.toLowerCase().endsWith(".exe"));
      if (exeFiles.length > 0) {
        const primaryExe = path.join(dirPath, exeFiles[0].name);
        const peInfo = await PeResourceParser.parse(primaryExe);
        if (peInfo) {
          markersFound.push(`Windows PE Software Executable: ${exeFiles[0].name}`);
          markersFound.push(`Framework: ${peInfo.framework}`);
          if (peInfo.resources.length > 0) {
            markersFound.push(`PE Resource Directory: ${peInfo.resources.length} resources`);
          }
          return {
            engine: "pe-software",
            confidence: 0.95,
            version: peInfo.framework,
            arch: peInfo.arch,
            containerType: `Windows PE (${peInfo.framework})`,
            targetPath: dirPath,
            details: {
              framework: peInfo.framework,
              markersFound,
              detectedFiles: detectedFiles.slice(0, 50),
              notes: [
                `Primary Executable: ${exeFiles[0].name}`,
                `Sections: ${peInfo.sections.map((s) => s.name).join(", ")}`,
                `Resources found: ${peInfo.resources.length}`
              ]
            }
          };
        }
      }
    }

    if (engine === "unknown") {
      const payload = await findElectronPayload(dirPath);
      if (payload?.asar && (await AsarParser.isAsar(payload.asar))) {
        return {
          engine: "electron",
          confidence: 0.85,
          arch: detectedArch,
          containerType: "ASAR",
          targetPath: dirPath,
          details: {
            framework: "Electron",
            markersFound: [`Electron app archive: ${path.relative(dirPath, payload.asar)}`],
            detectedFiles: detectedFiles.slice(0, 50)
          }
        };
      }
    }

    return {
      engine,
      confidence,
      version: detectedVersion,
      arch: detectedArch,
      containerType: detectedContainer,
      targetPath: dirPath,
      details: {
        isIL2CPP,
        isMono,
        encrypted: isEncrypted,
        markersFound,
        detectedFiles: detectedFiles.slice(0, 50)
      }
    };
  }
}
