#!/usr/bin/env node
// Fake `rewind` for offline tests: mimics the real CLI surface per the
// 2026-12-15 live eval (see docs/ecosystem-catalog.md §A.8).
//   rewind --version                      -> "Rewind 0.1.274"
//   rewind decompile <input> -o <dir> [--metadata <p>]
//     input contains "protected"  -> exit 3 (non-standard format)
//     input contains "nometa"     -> exit 1, "Could not find global-metadata.dat near ..."
//     input contains "notil2cpp"  -> exit 1, "... contains no IL2CPP binary ..."
//     otherwise                   -> exit 0, writes assemblies/, src/, recovery-report.tsv, dump.cs
//       (input contains "partial" -> recovery-report.tsv holds 4 rows)
import * as fs from "node:fs";
import * as path from "node:path";

const args = process.argv.slice(2);
if (args[0] === "--version") {
  console.log("Rewind 0.1.274");
  process.exit(0);
}
if (args[0] !== "decompile") {
  console.error("usage: rewind decompile <input> [-o <dir>]");
  process.exit(2);
}
const input = args[1];
const outDir = args.includes("-o") ? args[args.indexOf("-o") + 1] : ".";
if (args.includes("--metadata")) {
  console.log(`metadata: ${args[args.indexOf("--metadata") + 1]}`);
}
if (process.env.REWIND_UTF8_OUTPUT !== "1") {
  console.error("REWIND_UTF8_OUTPUT not set");
  process.exit(9);
}
if (input.includes("protected")) {
  console.error("MetadataFormatException.NotStandardFormat: the metadata is not standard format");
  process.exit(3);
}
if (input.includes("nometa") && !args.includes("--metadata")) {
  console.error("error: Could not find global-metadata.dat near the input. Pass it with --metadata.");
  process.exit(1);
}
if (input.includes("notil2cpp")) {
  console.error("error: the APK contains no IL2CPP binary (lib/<abi>/libil2cpp.so or UnityFramework).");
  process.exit(1);
}

fs.mkdirSync(path.join(outDir, "assemblies"), { recursive: true });
fs.mkdirSync(path.join(outDir, "src"), { recursive: true });
fs.writeFileSync(path.join(outDir, "assemblies", "Assembly-CSharp.dll"), "MZ-fake");
fs.writeFileSync(path.join(outDir, "src", "PlayerController.cs"), "public class PlayerController { }");
fs.writeFileSync(path.join(outDir, "src", "GameManager.cs"), "public class GameManager { }");
fs.mkdirSync(path.join(outDir, "src", "Nested"), { recursive: true });
fs.writeFileSync(path.join(outDir, "src", "Nested", "NestedType.cs"), "public class NestedType { }");
fs.writeFileSync(path.join(outDir, "dump.cs"), "// dump");
const rows = input.includes("partial")
  ? ["gaps\tPlayerController::Move\tstack struct copy not recovered", "gaps\tPlayerController::Jump\tgeneric call with unknown instantiation", "failed\tGameManager::Tick\tunsupported instruction sequence", "generic\tGameManager::Cache\tshared body"]
  : [];
if (rows.length > 0) fs.writeFileSync(path.join(outDir, "recovery-report.tsv"), rows.join("\n") + "\n");
console.log(`binary: ${input}`);
console.log("method bodies: done");
process.exit(0);
