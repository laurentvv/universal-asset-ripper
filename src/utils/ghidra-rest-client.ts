/**
 * HTTP client for the GhidraMCP headless server (bethington/ghidra-mcp, Apache-2.0),
 * a long-lived REST daemon inside Ghidra 12.2+ (evaluated live 2026-12-15, see
 * docs/ecosystem-catalog.md §A.8).
 *
 * Configuration comes exclusively from the environment:
 *   GHIDRA_MCP_URL       base URL of the headless server, e.g. http://127.0.0.1:8089
 *   GHIDRA_MCP_TOKEN     optional bearer token (the server refuses non-loopback binds
 *                        without one; health endpoints are exempt by design)
 *   GHIDRA_MCP_TIMEOUT_MS optional per-request timeout (default 120000)
 *
 * The token value is never logged, never echoed and never embedded in error
 * messages — only the environment-variable name is mentioned. Displayed URLs
 * have any userinfo (credentials) stripped.
 */

export interface GhidraMcpConfig {
  baseUrl: string;
  token?: string;
  timeoutMs: number;
}

export type GhidraMcpFetch = (input: string, init?: RequestInit) => Promise<Response>;

const DEFAULT_TIMEOUT_MS = 120000;
const PROBE_TIMEOUT_MS = 5000;

/** Credentials-free form of a base URL, safe to display or persist. */
export function displayBaseUrl(baseUrl: string): string {
  try {
    const url = new URL(baseUrl);
    if (url.username || url.password) {
      url.username = "";
      url.password = "";
    }
    return url.toString().replace(/\/+$/, "");
  } catch {
    return baseUrl;
  }
}

export function resolveGhidraMcpConfig(env: NodeJS.ProcessEnv = process.env): GhidraMcpConfig | null {
  const raw = env.GHIDRA_MCP_URL?.trim();
  if (!raw) return null;
  const baseUrl = raw.replace(/\/+$/, "");
  const token = env.GHIDRA_MCP_TOKEN?.trim() || undefined;
  let timeoutMs = DEFAULT_TIMEOUT_MS;
  const parsedTimeout = Number(env.GHIDRA_MCP_TIMEOUT_MS);
  if (Number.isInteger(parsedTimeout) && parsedTimeout >= 1000) {
    timeoutMs = parsedTimeout;
  }
  return { baseUrl, token, timeoutMs };
}

export class GhidraMcpHttpError extends Error {
  readonly status?: number;
  readonly remediation: string;

  constructor(message: string, remediation: string, status?: number) {
    super(`${message} ${remediation}`);
    this.name = "GhidraMcpHttpError";
    this.status = status;
    this.remediation = remediation;
  }
}

function remediationFor(status: number): string {
  if (status === 401 || status === 403) {
    return "Set GHIDRA_MCP_TOKEN to the server's bearer token (GHIDRA_MCP_AUTH_TOKEN on the server side).";
  }
  if (status === 404) {
    return "This endpoint is not served by that server (GUI-only tools do not exist on the headless server and vice versa).";
  }
  if (status >= 500) {
    return "The GhidraMCP server failed internally; check its log and retry.";
  }
  return "Check the request parameters against GET /mcp/schema.";
}

async function readErrorDetail(response: Response): Promise<string> {
  try {
    const text = await response.text();
    if (!text.trim()) return "";
    try {
      const body = JSON.parse(text) as { error?: string; message?: string };
      const detail = body?.error ?? body?.message;
      return detail ? ` Server said: ${String(detail).slice(0, 300)}` : "";
    } catch {
      return ` Server said: ${text.trim().slice(0, 300)}`;
    }
  } catch {
    return "";
  }
}

export async function ghidraMcpFetch(
  config: GhidraMcpConfig,
  pathWithQuery: string,
  init: RequestInit = {},
  fetchImpl: GhidraMcpFetch = fetch,
  timeoutMsOverride?: number
): Promise<unknown> {
  const headers = new Headers(init.headers);
  if (config.token) headers.set("Authorization", `Bearer ${config.token}`);
  if (init.body !== undefined && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  let response: Response;
  try {
    response = await fetchImpl(`${config.baseUrl}${pathWithQuery}`, {
      ...init,
      headers,
      signal: AbortSignal.timeout(timeoutMsOverride ?? config.timeoutMs)
    });
  } catch (cause) {
    if (cause instanceof Error && cause.name === "TimeoutError") {
      throw new GhidraMcpHttpError(
        "The GhidraMCP server did not answer within the selected timeout.",
        "Raise GHIDRA_MCP_TIMEOUT_MS or pass timeoutMs; large analyses can take minutes."
      );
    }
    throw new GhidraMcpHttpError(
      "Connection to the GhidraMCP headless server failed.",
      "Verify GHIDRA_MCP_URL and that the headless server is started (its launch script or docker compose)."
    );
  }
  if (!response.ok) {
    const detail = await readErrorDetail(response);
    throw new GhidraMcpHttpError(
      `GhidraMCP request failed with HTTP ${response.status}.${detail}`,
      remediationFor(response.status),
      response.status
    );
  }
  const contentType = response.headers.get("content-type") ?? "";
  if (contentType.includes("application/json")) {
    try {
      return (await response.json()) as unknown;
    } catch {
      throw new GhidraMcpHttpError(
        `GhidraMCP returned malformed JSON for ${pathWithQuery}.`,
        "Check the server version against the client expectations."
      );
    }
  }
  return (await response.text()) as unknown;
}

export interface GhidraMcpServerInfo {
  found: boolean;
  serverKind?: string;
  version?: string;
  toolCount?: number;
}

/**
 * Health probe: /check_connection + /mcp/schema tool count. Never throws.
 * Uses a short dedicated timeout: this probe runs on every registry sweep
 * (doctor, decompiler status), so a black-holed server must not stall it.
 */
export async function checkGhidraMcp(
  config: GhidraMcpConfig,
  fetchImpl: GhidraMcpFetch = fetch
): Promise<GhidraMcpServerInfo> {
  try {
    const health = (await ghidraMcpFetch(config, "/check_connection", { method: "GET" }, fetchImpl, PROBE_TIMEOUT_MS)) as {
      status?: string;
      server_kind?: string;
      version?: string;
    };
    if (health?.status !== "ok") return { found: false };
    let toolCount: number | undefined;
    try {
      const schema = (await ghidraMcpFetch(config, "/mcp/schema", { method: "GET" }, fetchImpl, PROBE_TIMEOUT_MS)) as {
        count?: number;
        tools?: unknown[];
      };
      toolCount = schema.count ?? (Array.isArray(schema.tools) ? schema.tools.length : undefined);
    } catch {
      // schema is supplementary; health alone proves the server
    }
    return { found: true, serverKind: health.server_kind, version: health.version, toolCount };
  } catch {
    return { found: false };
  }
}
