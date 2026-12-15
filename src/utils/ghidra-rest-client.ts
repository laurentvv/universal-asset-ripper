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
 * messages — only the environment-variable name is mentioned.
 */

export interface GhidraMcpConfig {
  baseUrl: string;
  token?: string;
  timeoutMs: number;
}

export type GhidraMcpFetch = (input: string, init?: RequestInit) => Promise<Response>;

const DEFAULT_TIMEOUT_MS = 120000;

export function resolveGhidraMcpConfig(env: NodeJS.ProcessEnv = process.env): GhidraMcpConfig | null {
  const raw = env.GHIDRA_MCP_URL?.trim();
  if (!raw) return null;
  const baseUrl = raw.replace(/\/+$/, "");
  const token = env.GHIDRA_MCP_TOKEN?.trim() || undefined;
  let timeoutMs = DEFAULT_TIMEOUT_MS;
  const parsedTimeout = Number(env.GHIDRA_MCP_TIMEOUT_MS);
  if (Number.isFinite(parsedTimeout) && parsedTimeout >= 1000) {
    timeoutMs = Math.floor(parsedTimeout);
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

export async function ghidraMcpFetch(
  config: GhidraMcpConfig,
  pathWithQuery: string,
  init: RequestInit = {},
  fetchImpl: GhidraMcpFetch = fetch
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
      signal: AbortSignal.timeout(config.timeoutMs)
    });
  } catch (cause) {
    throw new GhidraMcpHttpError(
      "Connection to the GhidraMCP headless server failed.",
      "Verify GHIDRA_MCP_URL and that the headless server is started (its launch script or docker compose)."
    );
  }
  if (!response.ok) {
    throw new GhidraMcpHttpError(`GhidraMCP request failed with HTTP ${response.status}.`, remediationFor(response.status), response.status);
  }
  const contentType = response.headers.get("content-type") ?? "";
  if (contentType.includes("application/json")) {
    return (await response.json()) as unknown;
  }
  return (await response.text()) as unknown;
}

export interface GhidraMcpServerInfo {
  found: boolean;
  serverKind?: string;
  version?: string;
  toolCount?: number;
}

/** Health probe: /check_connection + /mcp/schema tool count. Never throws. */
export async function checkGhidraMcp(
  config: GhidraMcpConfig,
  fetchImpl: GhidraMcpFetch = fetch
): Promise<GhidraMcpServerInfo> {
  try {
    const health = (await ghidraMcpFetch(config, "/check_connection", { method: "GET" }, fetchImpl)) as {
      status?: string;
      server_kind?: string;
      version?: string;
    };
    if (health?.status !== "ok") return { found: false };
    let toolCount: number | undefined;
    try {
      const schema = (await ghidraMcpFetch(config, "/mcp/schema", { method: "GET" }, fetchImpl)) as {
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
