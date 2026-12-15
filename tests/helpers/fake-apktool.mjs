// Stand-in for the apktool executable, run as a node script by the tests.
// Emulates `apktool d [-s] --force -o <dir> <apk>`: unpacks the zip entries into
// the output dir (store-only fixtures, byte-identical copy) and synthesizes the
// plain-text AndroidManifest.xml + apktool.yml apktool normally emits.
// FAKE_APKTOOL_LOG: file receiving one JSON line per invocation. FAKE_APKTOOL_MODE: ok | fail
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const args = process.argv.slice(2);
const log = process.env.FAKE_APKTOOL_LOG;
const mode = process.env.FAKE_APKTOOL_MODE ?? "ok";
const append = (o) => log && fs.appendFileSync(log, JSON.stringify(o) + "\n");

append({ event: "start", args, pid: process.pid });

if (mode === "fail") {
  console.error("brut: apktool exploded");
  process.exit(2);
}

const outIdx = args.indexOf("-o");
const outDir = args[outIdx + 1];
const apkPath = args[args.length - 1];
const smali = !args.includes("-s");

// Read the store-only fixture zip: central directory walk + stored payload copy.
const buf = fs.readFileSync(apkPath);
let p = 0;
const entries = [];
while (p + 4 <= buf.length) {
  const sig = buf.readUInt32LE(p);
  if (sig === 0x04034b50) {
    const method = buf.readUInt16LE(p + 8);
    const size = buf.readUInt32LE(p + 18);
    const nameLen = buf.readUInt16LE(p + 26);
    const extraLen = buf.readUInt16LE(p + 28);
    const name = buf.toString("utf8", p + 30, p + 30 + nameLen);
    const dataStart = p + 30 + nameLen + extraLen;
    const raw = buf.subarray(dataStart, dataStart + size);
    entries.push({ name, data: method === 8 ? zlib.inflateRawSync(raw) : Buffer.from(raw) });
    p = dataStart + size;
  } else if (sig === 0x02014b50) {
    break; // central directory reached: all local entries consumed
  } else {
    p += 1;
  }
}

fs.mkdirSync(outDir, { recursive: true });
for (const e of entries) {
  const dest = path.join(outDir, e.name);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, e.data);
}

fs.writeFileSync(
  path.join(outDir, "AndroidManifest.xml"),
  `<?xml version="1.0" encoding="utf-8"?>\n<manifest xmlns:android="http://schemas.android.com/apk/res/android" android:versionCode="7" android:versionName="1.4.2" package="com.example.syntheticgame">\n    <uses-sdk android:minSdkVersion="24" android:targetSdkVersion="34" />\n    <uses-permission android:name="android.permission.INTERNET" />\n    <uses-permission android:name="android.permission.ACCESS_NETWORK_STATE" />\n    <application android:label="Synthetic Game">\n        <activity android:name="com.example.syntheticgame.MainActivity" />\n    </application>\n</manifest>\n`
);
fs.writeFileSync(
  path.join(outDir, "apktool.yml"),
  "!!brut.androlib.apk.ApkInfo\napkFileName: fixture.apk\ncompressionType: false\nisFrameworkApk: false\n"
);
if (smali) {
  fs.mkdirSync(path.join(outDir, "smali", "com", "example"), { recursive: true });
  fs.writeFileSync(path.join(outDir, "smali", "com", "example", "MainActivity.smali"), ".class public Lcom/example/MainActivity;\n");
}
append({ event: "decoded", outDir, entries: entries.length, smali });
