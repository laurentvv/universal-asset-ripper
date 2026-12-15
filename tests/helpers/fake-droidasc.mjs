#!/usr/bin/env node
// Fake `droidasc` for offline tests, mirroring the real CLI surface per the
// 2026-12-15 live eval (docs/ecosystem-catalog.md §A.8).
//   droidasc --version            -> 0.1.2.post6
//   droidasc findrefs <apk> <kind> <query> [--threads N]
//     query contains "nothing"    -> empty output
//     otherwise                   -> 3 pipe-delimited lines (dex | cls->method | matched=(...))
//   droidasc getmanifest <apk>    -> XML line
//   droidasc getclass <apk> <cls> -> Java-ish source
//   droidasc listclass <apk>      -> class lines

const args = process.argv.slice(2);
if (args[0] === "--version") {
  console.log("0.1.2.post6");
  process.exit(0);
}
const flags = {};
const positional = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--threads") {
    flags.threads = args[++i];
    continue;
  }
  positional.push(args[i]);
}
const command = positional[0];
if (command === "findrefs") {
  const query = positional[3];
  if (String(query).includes("nothing")) process.exit(0);
  console.log(`classes2.dex | Lorg/app/Repo;->update | matched=(${query};threads=${flags.threads ?? "default"})`);
  console.log(`classes.dex | Lorg/app/Main;->start | matched=(/${query}; ${query})`);
  console.log("classes2.dex | Lorg/app/Nearby;->scan | matched=(" + query + ")");
  process.exit(0);
}
if (command === "getmanifest") {
  console.log('<manifest package="org.app" android:versionCode="1"/>');
  process.exit(0);
}
if (command === "getclass") {
  console.log(`package org.app;\npublic final class ${String(positional[2]).split(".").pop()} { }`);
  process.exit(0);
}
if (command === "listclass") {
  console.log("Lorg/app/Main;\nLorg/app/Repo;");
  process.exit(0);
}
console.error("usage: droidasc {getclass,disassemble,listclass,getmanifest,findrefs}");
process.exit(2);
