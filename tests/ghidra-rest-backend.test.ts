import { describe, it, expect, afterEach } from "vitest";
import { GhidraRestBackend } from "../src/decompiler/backends/ghidra-rest-backend.js";
import { checkGhidraMcp, ghidraMcpFetch, resolveGhidraMcpConfig } from "../src/utils/ghidra-rest-client.js";
import { DecompilerRegistry } from "../src/decompiler/decompiler-registry.js";

type Call = { path: string; init?: RequestInit };
type HandlerResult = Record<string, unknown> & { __status?: number };

function makeResponse(body: unknown, status: number): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ "content-type": "application/json" }),
    json: async () => body,
    text: async () => JSON.stringify(body)
  } as unknown as Response;
}

/** Scripted fetch: one handler per call (last repeats); handler may set __status for error responses. */
function scriptedFetch(handlers: Array<(call: Call) => HandlerResult>, calls: Call[] = []) {
  let i = 0;
  return async (input: string, init?: RequestInit): Promise<Response> => {
    const path = input.replace(/^https?:\/\/[^/]+/, "");
    const call: Call = { path, init };
    calls.push(call);
    const handler = handlers[Math.min(i, handlers.length - 1)];
    i++;
    const result = handler(call);
    const { __status, ...body } = result;
    return makeResponse(body, __status ?? 200);
  };
}

const CONFIG_ENV = {
  GHIDRA_MCP_URL: "http://127.0.0.1:8089/",
  GHIDRA_MCP_TOKEN: "secret-token-value"
};

describe("ghidra-rest client config", () => {
  it("returns null config when GHIDRA_MCP_URL is unset (offline-safe)", () => {
    expect(resolveGhidraMcpConfig({})).toBeNull();
  });

  it("normalizes the base URL, reads token and clamps timeout", () => {
    const config = resolveGhidraMcpConfig({ GHIDRA_MCP_URL: "http://127.0.0.1:8089///", GHIDRA_MCP_TOKEN: "t", GHIDRA_MCP_TIMEOUT_MS: "2500" })!;
    expect(config.baseUrl).toBe("http://127.0.0.1:8089");
    expect(config.token).toBe("t");
    expect(config.timeoutMs).toBe(2500);
    const fallback = resolveGhidraMcpConfig({ GHIDRA_MCP_URL: "http://127.0.0.1:8089", GHIDRA_MCP_TIMEOUT_MS: "nope" })!;
    expect(fallback.timeoutMs).toBe(120000);
  });

  it("health probe: ok adds found/version/toolCount; failure returns found=false without throwing", async () => {
    const ok = await checkGhidraMcp(resolveGhidraMcpConfig(CONFIG_ENV)!, scriptedFetch([
      () => ({ status: "ok", server_kind: "headless", version: "7.2.0" }),
      () => ({ count: 208, tools: new Array(208).fill({}) })
    ]));
    expect(ok).toEqual({ found: true, serverKind: "headless", version: "7.2.0", toolCount: 208 });

    const down = await checkGhidraMcp(resolveGhidraMcpConfig(CONFIG_ENV)!, (async () => {
      throw new Error("ECONNREFUSED");
    }) as never);
    expect(down.found).toBe(false);
  });

  it("HTTP 401 surfaces the GHIDRA_MCP_TOKEN remediation and never the token value", async () => {
    await expect(
      ghidraMcpFetch(resolveGhidraMcpConfig(CONFIG_ENV)!, "/mcp/schema", { method: "GET" }, scriptedFetch([
        () => ({ __status: 401 })
      ]) as never)
    ).rejects.toThrow(/GHIDRA_MCP_TOKEN/);

    try {
      await ghidraMcpFetch(resolveGhidraMcpConfig(CONFIG_ENV)!, "/mcp/schema", { method: "GET" }, scriptedFetch([
        () => ({ __status: 401 })
      ]) as never);
      expect.unreachable("should have thrown");
    } catch (error) {
      const message = (error as Error).message;
      expect(message).toContain("GHIDRA_MCP_TOKEN");
      expect(message).not.toContain("secret-token-value");
    }
  });

  it("sends the bearer token as Authorization header", async () => {
    const calls: Call[] = [];
    await checkGhidraMcp(resolveGhidraMcpConfig(CONFIG_ENV)!, scriptedFetch([
      () => ({ status: "ok", version: "7.2.0" })
    ], calls));
    const auth = (calls[0].init?.headers as Headers)?.get("Authorization");
    expect(auth).toBe("Bearer secret-token-value");
  });

  it("connection failure names the remediation without any secret", async () => {
    await expect(
      ghidraMcpFetch(resolveGhidraMcpConfig(CONFIG_ENV)!, "/x", { method: "GET" }, (async () => {
        throw new Error("ECONNREFUSED");
      }) as never)
    ).rejects.toThrow(/headless server is started/);
  });
});

describe("GhidraRestBackend", { timeout: 15000 }, () => {
  const HEALTH = { status: "ok", server_kind: "headless", version: "7.2.0" };
  const SCHEMA = { count: 208, tools: [] };

  afterEach(() => {
    delete process.env.GHIDRA_MCP_URL;
    delete process.env.GHIDRA_MCP_TOKEN;
  });

  it("getInfo: not found without GHIDRA_MCP_URL, no network", async () => {
    const info = await GhidraRestBackend.getInfo();
    expect(info.found).toBe(false);
    expect(info.id).toBe("ghidra-rest");
    expect(info.hint).toContain("GHIDRA_MCP_URL");
  });

  it("getInfo: found with version and tool count from mocked server", async () => {
    process.env.GHIDRA_MCP_URL = "http://127.0.0.1:8089";
    const info = await GhidraRestBackend.getInfo(scriptedFetch([() => HEALTH, () => SCHEMA]));
    expect(info.found).toBe(true);
    expect(info.version).toBe("7.2.0");
    expect(info.name).toContain("headless");
    expect(info.hint).toContain("208 tools");
  });

  it("decompile happy path: import -> entry point -> force_decompile", async () => {
    process.env.GHIDRA_MCP_URL = "http://127.0.0.1:8089";
    const calls: Call[] = [];
    const doFetch = scriptedFetch([
      (call) => {
        expect(call.path).toBe("/import_file");
        expect(JSON.parse(String(call.init?.body)).file_path).toMatch(/foo\.bin$/);
        return { success: true, name: "foo.bin", path: "/foo.bin", auto_analyzed: true, function_count: 4 };
      },
      (call) => {
        expect(call.path).toContain("/get_entry_points?program=%2Ffoo.bin");
        return { entry_points: [{ name: "IMAGE_DOS_HEADER", address: "00400000", kind: "program_entry" }, { name: "entry", address: "0040238e", kind: "external_entry" }] };
      },
      (call) => {
        expect(call.path).toContain("/force_decompile?function=0x0040238e");
        expect(call.path).toContain("program=%2Ffoo.bin");
        return { status: "success", decompiled: "void entry(void) { }", address: "0040238e" };
      }
    ], calls);
    const result = await GhidraRestBackend.decompile("foo.bin", { fetchImpl: doFetch as never });
    expect(result.backendUsed).toBe("ghidra-rest");
    expect(result.code).toContain("void entry");
    expect(result.functionTarget).toBe("0x0040238e");
    expect(result.warnings?.some((w) => w.includes("entry point 'entry'"))).toBe(true);
  });

  it("decompile: 401 on import surfaces token remediation", async () => {
    process.env.GHIDRA_MCP_URL = "http://127.0.0.1:8089";
    process.env.GHIDRA_MCP_TOKEN = "secret-token-value";
    await expect(
      GhidraRestBackend.decompile("foo.bin", { fetchImpl: scriptedFetch([() => ({ __status: 401 })]) as never })
    ).rejects.toThrow(/GHIDRA_MCP_TOKEN/);
    // the token value itself must not leak into the error text
    try {
      await GhidraRestBackend.decompile("foo.bin", { fetchImpl: scriptedFetch([() => ({ __status: 401 })]) as never });
    } catch (error) {
      expect((error as Error).message).not.toContain("secret-token-value");
    }
  });

  it("decompile: throws with hint when GHIDRA_MCP_URL unset", async () => {
    await expect(GhidraRestBackend.decompile("foo.bin")).rejects.toThrow(/GHIDRA_MCP_URL/);
  });

  it("registry: ghidra-rest is discoverable but never auto-selected, and explicit choice is honored honestly", async () => {
    delete process.env.GHIDRA_MCP_URL;
    delete process.env.GHIDRA_MCP_TOKEN;
    const backends = await DecompilerRegistry.getAvailableBackends();
    expect(backends.map((b) => b.id)).toContain("ghidra-rest");
    // auto must resolve to a process backend, never the REST one; on machines
    // with no native decompiler at all, auto throws and there is nothing to assert
    let resolved: string | null = null;
    try {
      resolved = await DecompilerRegistry.resolveBackend("auto", true);
    } catch {
      // no native decompiler installed: auto-selection unavailable
    }
    if (resolved !== null) expect(resolved).not.toBe("ghidra-rest");
    // explicit choice without a reachable server fails loudly instead of
    // silently falling back to another backend (offline-safe: URL unset)
    await expect(DecompilerRegistry.resolveBackend("ghidra-rest", true)).rejects.toThrow(
      /ghidra-rest.*not installed or configured[\s\S]*GHIDRA_MCP_URL/
    );
  });
});
