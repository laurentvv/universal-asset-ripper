import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { BaseEngineAdapter } from "./engine-adapter.js";
import { decodeApk, parseApktoolManifest } from "../utils/apktool.js";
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
 * raw assets/) that only apktool decodes. Detection and listing of the container stay
 * dependency-free; decode requires the apktool executable (APKTOOL_PATH or PATH).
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
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "uar-apk-"));
    try {
      const decoded = path.join(tmpDir, "decoded");
      await decodeApk({ apkPath: targetPath, outputDir: decoded });
      return await this.buildDecodedManifest(targetPath, decoded);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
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
