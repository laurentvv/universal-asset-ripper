// Stand-in for the baml2xaml BAML→XAML tool, run as a node script by the tests.
// Emulates `baml2xaml <outDir> <assembly>`: writes a baml/ + xaml/ tree with one
// converted entry and an _errors.log with one honest failure.
// FAKE_BAML_LOG: file receiving one JSON line per invocation. FAKE_BAML_MODE: ok | fail | noresources
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const log = process.env.FAKE_BAML_LOG;
const mode = process.env.FAKE_BAML_MODE ?? "ok";
const append = (o) => log && fs.appendFileSync(log, JSON.stringify(o) + "\n");

append({ event: "start", args, pid: process.pid });

if (mode === "fail") {
  console.error("baml2xaml exploded");
  process.exit(4);
}

const outDir = args[0];
void args[1]; // assembly path: the fake ignores the payload

fs.mkdirSync(path.join(outDir, "baml"), { recursive: true });
fs.mkdirSync(path.join(outDir, "xaml"), { recursive: true });

if (mode === "noresources") {
  fs.writeFileSync(path.join(outDir, "_errors.log"), "no .g.resources embedded resource (not a WPF assembly)\n");
  append({ event: "decoded", outDir, baml: 0, xaml: 0 });
} else {
  fs.writeFileSync(path.join(outDir, "baml", "mainwindow.baml"), Buffer.from([0x01, 0x00, 0xff, 0xff]));
  fs.writeFileSync(
    path.join(outDir, "xaml", "mainwindow.xaml"),
    '<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation" Title="Fake"/>\n'
  );
  append({ event: "decoded", outDir, baml: 1, xaml: 1 });
}
