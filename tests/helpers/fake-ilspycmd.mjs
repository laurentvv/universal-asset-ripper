// Stand-in for ilspycmd, run as a node script by the tests.
// Emulates `ilspycmd -p -o <dir> <assembly>`: writes a small fake C# project tree.
// FAKE_ILSPY_LOG: file receiving one JSON line per invocation. FAKE_ILSPY_MODE: ok | fail
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const log = process.env.FAKE_ILSPY_LOG;
const mode = process.env.FAKE_ILSPY_MODE ?? "ok";
const append = (o) => log && fs.appendFileSync(log, JSON.stringify(o) + "\n");

append({ event: "start", args, pid: process.pid });

if (args.includes("--version")) {
  console.log("11.3.0.10298");
  process.exit(0);
}

if (mode === "fail") {
  console.error("ilspycmd exploded");
  process.exit(3);
}

const outIdx = args.indexOf("-o");
const outDir = args[outIdx + 1];
const assembly = args[args.length - 1];
const name = path.basename(assembly, path.extname(assembly));

fs.mkdirSync(path.join(outDir, name), { recursive: true });
fs.writeFileSync(
  path.join(outDir, name, `${name}.csproj`),
  `<Project Sdk="Microsoft.NET.Sdk" />\n`
);
fs.writeFileSync(
  path.join(outDir, name, "App.xaml.cs"),
  "public partial class App : Application { }\n"
);
fs.writeFileSync(
  path.join(outDir, name, "MainWindow.xaml.cs"),
  "public partial class MainWindow { }\n"
);
append({ event: "decompiled", outDir, assembly });
