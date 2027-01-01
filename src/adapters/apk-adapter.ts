import * as fs from "node:fs/promises";
import * as path from "node:path";
import { BaseEngineAdapter } from "./engine-adapter.js";
import { decodeApk, parseApktoolManifest } from "../utils/apktool.js";
import { parseAxmlManifest } from "../parsers/android/axml.js";
import { parseArsc, resolveArscReference } from "../parsers/android/arsc.js";
import { listZipEntries, readZipEntry } from "../utils/apk-zip.js";
import { assertSafeOutputPath, isApkFile, listFilesRecursively } from "../utils/file-utils.js";
import type {
  AssetItem,
  AssetManifest,
  EngineType,
  ExtractOptions,
  ExtractionResult,
  InspectOptions
} from "../types/index.js";

const TEXTURE_EXT = new Set([".png", ".webp", ".jpg", ".jpeg", ".ktx", ".astc"]);
const AUDIO_EXT = new Set([".ogg", ".mp3", ".wav", ".flac", ".m4a"]);
const SCRIPT_EXT = new Set([".dex", ".smali", ".java", ".kt"]);
const CONFIG_EXT = new Set([".xml", ".json", ".yml", ".yaml", ".arsc", ".properties"]);

function categorize(relPath: string): AssetItem["category"] {
  const ext = path.extname(relPath).toLowerCase();
  if (SCRIPT_EXT.has(ext)) return "script";
  if (TEXTURE_EXT.has(ext)) return "texture";
  if (AUDIO_EXT.has(ext)) return "audio";
  if (CONFIG_EXT.has(ext)) return "config";
  return "other";
}

/**
 * Android APK adapter: the packaging layer (binary AndroidManifest.xml, resources.arsc,
 * raw assets/). Inspection is dependency-free — the zip central directory is listed
 * directly, the binary AXML manifest is parsed with the tolerant readers ported from
 * Apktool, and resources.arsc is parsed natively too (resource names for res/ files,
 * table summary, application label resolution). The apktool binary stays required
 * only for the fully decoded tree (text resources, smali) that extract() produces.
 */
export class ApkAdapter extends BaseEngineAdapter {
  readonly engine: EngineType = "android";

  async canHandle(targetPath: string): Promise<boolean> {
    try {
      return (await fs.stat(targetPath)).isFile() && (await isApkFile(targetPath));
    } catch {
      return false;
    }
  }

  async inspect(targetPath: string, _options?: InspectOptions): Promise<AssetManifest> {
    // Dependency-free: zip central directory listing + AXML manifest summary
    const dir = await listZipEntries(targetPath);
    const assets: AssetItem[] = dir.entries.map((entry) => ({
      path: entry.name,
      category: categorize(entry.name),
      size: entry.size
    }));
    const manifest = this.createManifest(targetPath, assets);

    const notes: string[] = [];
    if (dir.duplicateNames.length > 0) {
      notes.push(`duplicate zip entries, last one wins: ${dir.duplicateNames.join(", ")}`);
    }
    notes.push("Container listing parsed without external tools; decoded resources/smali need apktool (extract)");
    try {
      const axml = await readZipEntry(targetPath, "AndroidManifest.xml");
      const info = parseAxmlManifest(axml);
      manifest.details = {
        package: info.package,
        versionName: info.versionName,
        versionCode: info.versionCode,
        minSdk: info.minSdk,
        targetSdk: info.targetSdk,
        permissions: info.permissions
      };
      if (info.versionName) manifest.engineVersion = info.versionName;
      if (info.truncated) notes.push(`AXML manifest truncated: ${info.notes.join("; ")}`);
      else for (const note of info.notes) notes.push(`AXML manifest: ${note}`);

      // resources.arsc: enrich res/ file entries with their logical resource names
      // and summarize the table (port of the Apktool BinaryResourceParser tolerances)
      if (dir.entries.some((e) => e.name === "resources.arsc")) {
        try {
          const arscBytes = await readZipEntry(targetPath, "resources.arsc");
          const table = parseArsc(arscBytes);
          for (const asset of assets) {
            const resourceName = table.fileRefPaths.get(asset.path);
            if (resourceName) asset.metadata = { resource: resourceName };
          }
          const stringResources = table.resources.filter((r) => r.type === "string");
          manifest.details.resources = {
            packages: table.packages,
            resourceCount: table.resourceCount,
            entryCount: table.entryCount,
            typeNames: table.typeNames,
            fileRefEntries: table.fileRefEntries,
            stringCount: stringResources.length,
            stringSamples: stringResources.slice(0, 20).map((r) => ({
              name: r.name,
              value: r.values.find((v) => v.config === "")?.value ?? r.values[0]?.value ?? ""
            }))
          };
          if (table.truncated) notes.push(`resources.arsc truncated: ${table.notes.join("; ")}`);
          else for (const note of table.notes.slice(0, 10)) notes.push(`resources.arsc: ${note}`);
          // application label: string literal, or a reference resolved through the table
          if (info.applicationLabel?.startsWith("@ref/0x")) {
            const refId = Number.parseInt(info.applicationLabel.slice("@ref/0x".length), 16);
            const resolved = Number.isFinite(refId) ? resolveArscReference(table, refId) : null;
            if (resolved !== null) manifest.details.applicationLabel = resolved;
            else notes.push(`application label reference ${info.applicationLabel} unresolved in resources.arsc`);
          } else if (info.applicationLabel) {
            manifest.details.applicationLabel = info.applicationLabel;
          }
        } catch (e) {
          notes.push(`resources.arsc present but not parseable: ${e instanceof Error ? e.message : String(e)}`);
        }
      } else {
        notes.push("no resources.arsc in the container: resource table summary unavailable");
      }
    } catch (e) {
      notes.push(`AndroidManifest.xml not readable from the container: ${e instanceof Error ? e.message : String(e)}`);
    }
    manifest.details = { ...manifest.details, notes };
    return manifest;
  }

  async extract(targetPath: string, options: ExtractOptions): Promise<ExtractionResult> {
    const startTime = Date.now();
    const fail = (errors: Array<{ file: string; error: string }>): ExtractionResult => ({
      success: false,
      extractedCount: 0,
      outputDir: options.outputDir,
      durationMs: Date.now() - startTime,
      errors
    });

    if (options.categories || options.filter) {
      // apktool decodes the whole package; silently ignoring a selection would be misleading
      return fail([
        {
          file: targetPath,
          error:
            "categories/filter are not supported for APK extraction (apktool decodes everything). Re-run without them, or use 'ripper inspect' to list the decoded tree."
        }
      ]);
    }

    if (options.dryRun) {
      // Nothing lands in the output dir: the preview decodes into a temp dir that inspect() removes
      const manifest = await this.inspect(targetPath);
      return {
        success: true,
        extractedCount: manifest.totalFiles,
        outputDir: options.outputDir,
        durationMs: Date.now() - startTime,
        errors: []
      };
    }

    const decoded = path.join(options.outputDir, "apktool-decoded");
    // Zip-slip guard: the decode root must stay strictly inside the requested output dir
    assertSafeOutputPath(options.outputDir, decoded);

    try {
      await decodeApk({ apkPath: targetPath, outputDir: decoded, smali: options.smali });
    } catch (e) {
      return fail([{ file: targetPath, error: e instanceof Error ? e.message : String(e) }]);
    }

    const files = await listFilesRecursively(decoded, 16);
    const manifest = await this.buildDecodedManifest(targetPath, decoded);
    return {
      success: files.length > 0,
      extractedCount: files.length,
      outputDir: decoded,
      durationMs: Date.now() - startTime,
      errors:
        files.length > 0
          ? []
          : [{ file: targetPath, error: "apktool finished but wrote no files to the output directory." }],
      manifest
    };
  }

  /**
   * Walk the decoded tree into a manifest; details carries the decoded manifest summary
   * (package, versions, SDK levels, permissions) once apktool produced it.
   */
  async buildDecodedManifest(targetPath: string, decodedRoot: string): Promise<AssetManifest> {
    const files = await listFilesRecursively(decodedRoot, 16);
    const assets: AssetItem[] = [];
    for (const file of files) {
      const rel = path.relative(decodedRoot, file).split(path.sep).join("/");
      const stat = await fs.stat(file);
      assets.push({ path: rel, category: categorize(rel), size: stat.size });
    }

    const manifest = this.createManifest(targetPath, assets);
    try {
      const xml = await fs.readFile(path.join(decodedRoot, "AndroidManifest.xml"), "utf8");
      const info = parseApktoolManifest(xml);
      manifest.details = {
        package: info.package,
        versionName: info.versionName,
        versionCode: info.versionCode,
        minSdk: info.minSdk,
        targetSdk: info.targetSdk,
        permissions: info.permissions
      };
      if (info.versionName) manifest.engineVersion = info.versionName;
    } catch {
      // Manifest not decoded (apktool missing or failed): details stay absent, honestly
    }
    return manifest;
  }
}
