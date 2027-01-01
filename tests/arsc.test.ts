import { describe, it, expect } from "vitest";
import {
  buildArsc,
  TYPE_STRING,
  TYPE_REFERENCE,
  TYPE_INT_DEC,
  TYPE_INT_BOOLEAN,
  type ArscResourceSpec
} from "./helpers/arsc-builder.js";
import { parseArsc } from "../src/parsers/android/arsc.js";

const SPECS: ArscResourceSpec[] = [
  { type: "string", name: "app_name", valueType: TYPE_STRING, value: "Synthetic Game" },
  { type: "string", name: "menu_ok", valueType: TYPE_STRING, value: "OK" },
  { type: "drawable", name: "icon", valueType: TYPE_STRING, value: "res/drawable-hdpi/icon.png" },
  { type: "layout", name: "main", valueType: TYPE_STRING, value: "res/layout/main.xml" },
  { type: "integer", name: "level_count", valueType: TYPE_INT_DEC, data: 42 },
  { type: "bool", name: "debuggable", valueType: TYPE_INT_BOOLEAN, data: 1 }
];

describe("arsc dependency-free resource table parser", () => {
  it("parses a table: packages, types, values and file references", () => {
    const table = parseArsc(buildArsc(SPECS));
    expect(table.packages).toEqual([{ id: 0x7f, name: "com.example.res", resources: 6 }]);
    expect(table.typeNames).toEqual(["bool", "drawable", "integer", "layout", "string"]);
    expect(table.resourceCount).toBe(6);
    expect(table.entryCount).toBe(6);
    expect(table.truncated).toBe(false);

    const iconName = table.resources.find((r) => r.type === "drawable")!;
    expect(iconName.name).toBe("icon");
    expect(iconName.values).toEqual([{ config: "", value: "@file/res/drawable-hdpi/icon.png" }]);
    expect(iconName.fileRefs).toEqual(["res/drawable-hdpi/icon.png"]);

    expect(table.fileRefPaths.get("res/drawable-hdpi/icon.png")).toBe("drawable/icon");
    expect(table.fileRefPaths.get("res/layout/main.xml")).toBe("layout/main");
    expect(table.fileRefEntries).toBe(2);
    // Non-file strings stay strings
    const appName = table.resources.find((r) => r.name === "app_name")!;
    expect(appName.values[0].value).toBe("Synthetic Game");
    expect(table.fileRefPaths.has("Synthetic Game")).toBe(false);
  });

  it("resolves references to other resources as @pkg:type/name", () => {
    // Type ids follow first-appearance order: layout=1, string=2, mipmap=3 —
    // the reference targets the mipmap entry: 0x7f << 24 | 3 << 16 | 0
    const table = parseArsc(
      buildArsc([
        { type: "layout", name: "main", valueType: TYPE_REFERENCE, data: 0x7f030000 },
        { type: "string", name: "app_name", valueType: TYPE_STRING, value: "X" },
        { type: "mipmap", name: "icon", valueType: TYPE_STRING, value: "res/mipmap/icon.png" }
      ])
    );
    const layout = table.resources.find((r) => r.type === "layout")!;
    expect(layout.values[0].value).toBe("@mipmap/icon");
    const mipmap = table.resources.find((r) => r.type === "mipmap")!;
    expect(mipmap.id).toBe(0x7f030000);
    expect(mipmap.values[0].value).toBe("@file/res/mipmap/icon.png");
  });

  it("decodes typed values: ints, booleans, colors, unknown types degrade with notes", () => {
    const table = parseArsc(
      buildArsc([
        { type: "integer", name: "count", valueType: TYPE_INT_DEC, data: 42 },
        { type: "bool", name: "flag", valueType: TYPE_INT_BOOLEAN, data: 0 },
        { type: "color", name: "accent", valueType: 0x1c, data: 0xff336699 }
      ])
    );
    const byName = new Map(table.resources.map((r) => [r.name, r]));
    expect(byName.get("count")!.values[0].value).toBe("42");
    expect(byName.get("flag")!.values[0].value).toBe("false");
    expect(byName.get("accent")!.values[0].value).toBe("#ff336699");
    expect(table.notes.join(" ")).not.toMatch(/invalid value type/);
  });

  it("builds AAPT2-style config qualifiers (density, locale, sdk)", () => {
    const table = parseArsc(
      buildArsc(
        [{ type: "string", name: "app_name", valueType: TYPE_STRING, value: "Hi" }],
        {
          configs: [{}, { density: 480 }, { language: "en", region: "US", sdkVersion: 21 }]
        }
      )
    );
    const resource = table.resources.find((r) => r.name === "app_name")!;
    const configs = resource.values.map((v) => v.config).sort();
    expect(configs).toEqual(["", "en-rUS-v21", "xxhdpi"]);
    expect(table.entryCount).toBe(3);
    expect(table.resourceCount).toBe(1);
  });

  it("parses offset16 and sparse entry encodings identically", () => {
    for (const encoding of ["offset16", "sparse"] as const) {
      const table = parseArsc(buildArsc(SPECS, { encoding }));
      expect(table.resourceCount).toBe(6);
      expect(table.entryCount).toBe(6);
      expect(table.fileRefPaths.get("res/drawable-hdpi/icon.png")).toBe("drawable/icon");
      const count = table.resources.find((r) => r.name === "level_count")!;
      expect(count.values[0].value).toBe("42");
    }
  });

  it("parses a UTF-8 value pool identically", () => {
    const table = parseArsc(buildArsc(SPECS, { utf8Pool: true }));
    const appName = table.resources.find((r) => r.name === "app_name")!;
    expect(appName.values[0].value).toBe("Synthetic Game");
  });

  it("degrades without throwing on a table cut mid-type-chunk", () => {
    const full = buildArsc(SPECS);
    const cut = full.subarray(0, full.length - 12);
    const table = parseArsc(cut);
    expect(table.truncated).toBe(true);
    expect(table.notes.join(" ")).toMatch(
      /extends past enclosing chunk end|invalid chunk header|extends past end of file/
    );
    // Everything parsed before the cut still lands
    expect(table.resourceCount).toBeGreaterThan(0);
    expect(table.resources.find((r) => r.name === "app_name")).toBeDefined();
  });

  it("reports a non-table buffer instead of throwing", () => {
    const table = parseArsc(Buffer.from("definitely not an arsc table", "utf8"));
    expect(table.notes.join(" ")).toMatch(/not a resource table/);
    expect(table.resourceCount).toBe(0);
  });

  it("reports a too-short buffer as truncated", () => {
    const table = parseArsc(Buffer.from([0x02, 0x00]));
    expect(table.truncated).toBe(true);
    expect(table.notes.join(" ")).toMatch(/too short/);
  });
});
