import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import type { ImageContent, OAuthCredentials, OAuthLoginCallbacks, TextContent } from "@earendil-works/pi-ai";
import { type ExtensionAPI, getAgentDir } from "@earendil-works/pi-coding-agent";

/** Google's remote Workspace MCP servers, by pi server name: host label and product. */
const SERVERS: Record<string, [host: string, product: string]> = {
  "google-gmail": ["gmailmcp", "Gmail"],
  "google-drive": ["drivemcp", "Google Drive"],
  "google-docs": ["docsmcp", "Google Docs"],
  "google-sheets": ["sheetsmcp", "Google Sheets"],
  "google-slides": ["slidesmcp", "Google Slides"],
  "google-calendar": ["calendarmcp", "Google Calendar"],
  "google-chat": ["chatmcp", "Google Chat"],
  "google-tasks": ["tasksmcp", "Google Tasks"],
  "google-people": ["people", "Google contacts and directory"],
};
const serverUrl = (host: string) => `https://${host}.googleapis.com/mcp/v1`;

/** One `/login` covers every server: they all accept the same Google access token. */
export const PROVIDER = "google-workspace";
// "Chat MCP" OAuth client in GCP project coherent-emblem-511516-e9 (Prototype - Cloud Agent).
// It MUST list http://127.0.0.1:8765/callback as a redirect URI.
const CLIENT_ID = "186811340919-hi3t6mp8dht5jao1o84mc9rrilkdu8fm.apps.googleusercontent.com";
const CALLBACK_PORT = 8765;
const REDIRECT_URI = `http://127.0.0.1:${CALLBACK_PORT}/callback`;
const TOKEN_URL = "https://oauth2.googleapis.com/token";
/** The broadest scope each server advertises, so every tool works. */
const SCOPES = [
  "https://www.googleapis.com/auth/gmail.modify",
  "https://www.googleapis.com/auth/drive",
  "https://www.googleapis.com/auth/documents",
  "https://www.googleapis.com/auth/spreadsheets",
  "https://www.googleapis.com/auth/presentations",
  "https://www.googleapis.com/auth/calendar",
  "https://www.googleapis.com/auth/chat.spaces",
  "https://www.googleapis.com/auth/chat.memberships",
  "https://www.googleapis.com/auth/chat.messages",
  "https://www.googleapis.com/auth/chat.users.readstate",
  "https://www.googleapis.com/auth/chat.users.spacesettings",
  "https://www.googleapis.com/auth/tasks",
  "https://www.googleapis.com/auth/directory.readonly",
  "https://www.googleapis.com/auth/contacts.readonly",
  "https://www.googleapis.com/auth/userinfo.profile",
];

/** pi-sheer's pii-mode answers on this `pi.events` channel; no answer means not approved. */
const MODEL_ALLOWED_EVENT = "pii-mode:model-allowed";
type ModelRef = { provider: string; id: string; type?: string } | undefined;

type McpContent = { type: string; text?: string; data?: string; mimeType?: string; [key: string]: unknown };
type McpResult = {
  content?: McpContent[];
  structuredContent?: unknown;
  isError?: boolean;
  resultType?: string;
  inputRequests?: Record<string, { method?: string; params?: ElicitParams }>;
  requestState?: string;
};
type ElicitParams = {
  message?: string;
  mode?: string;
  requestedSchema?: { properties?: Record<string, SchemaProperty> };
};
type SchemaProperty = {
  type?: string;
  enum?: unknown[];
  oneOf?: { const?: unknown }[];
  default?: unknown;
};

function readClientSecret(agentDir: string): string | undefined {
  try {
    const secrets = JSON.parse(readFileSync(join(agentDir, "..", "secrets", "work.json"), "utf8"));
    const secret = secrets?.googleWorkspaceMcp?.clientSecret;
    return typeof secret === "string" && secret ? secret : undefined;
  } catch {
    return undefined;
  }
}

const base64url = (bytes: Buffer) => bytes.toString("base64url");

async function tokenRequest(params: Record<string, string>, signal?: AbortSignal): Promise<OAuthCredentials> {
  const response = await fetch(TOKEN_URL, { method: "POST", body: new URLSearchParams(params), signal });
  const body = (await response.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    error?: string;
    error_description?: string;
  };
  if (!response.ok || !body.access_token) {
    throw new Error(`Google token request failed: ${body.error_description ?? body.error ?? response.status}`);
  }
  return {
    access: body.access_token,
    refresh: body.refresh_token ?? params.refresh_token ?? "",
    // Refresh a minute early.
    expires: Date.now() + ((body.expires_in ?? 3600) - 60) * 1000,
  };
}

/** Authorization code flow with PKCE, on the loopback redirect the OAuth client allows. */
async function login(agentDir: string, callbacks: OAuthLoginCallbacks): Promise<OAuthCredentials> {
  const clientSecret = readClientSecret(agentDir);
  if (!clientSecret)
    throw new Error("Missing googleWorkspaceMcp.clientSecret in secrets/work.json. Run ~/.pi/scripts/install.nu.");
  const verifier = base64url(randomBytes(32));
  const state = base64url(randomBytes(16));
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.search = new URLSearchParams({
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT_URI,
    response_type: "code",
    scope: SCOPES.join(" "),
    access_type: "offline",
    prompt: "consent",
    state,
    code_challenge: base64url(createHash("sha256").update(verifier).digest()),
    code_challenge_method: "S256",
  }).toString();

  const codeFrom = (redirected: URL) => {
    if (redirected.searchParams.get("state") !== state) throw new Error("Google sign-in returned a mismatched state.");
    const error = redirected.searchParams.get("error");
    if (error) throw new Error(`Google sign-in failed: ${error}`);
    const code = redirected.searchParams.get("code");
    if (!code) throw new Error("Google sign-in returned no code.");
    return code;
  };
  const server = createServer();
  try {
    const viaCallback = new Promise<string>((resolve, reject) => {
      server.on("request", (req, res) => {
        const redirected = new URL(req.url ?? "/", REDIRECT_URI);
        if (redirected.pathname !== "/callback") {
          res.writeHead(404).end();
          return;
        }
        try {
          resolve(codeFrom(redirected));
          res.writeHead(200, { "Content-Type": "text/plain" }).end("Signed in to Google Workspace. Return to pi.");
        } catch (error) {
          reject(error);
          res.writeHead(400, { "Content-Type": "text/plain" }).end(String(error));
        }
      });
      server.on("error", reject);
      callbacks.signal?.addEventListener("abort", () => reject(new Error("Sign-in cancelled.")), { once: true });
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(CALLBACK_PORT, "127.0.0.1", () => resolve());
    });
    callbacks.onAuth({ url: url.toString(), instructions: "Sign in as drew@sheerhealth.com." });
    // A browser on another machine cannot reach the loopback server, so also accept the pasted URL.
    const pasted = callbacks.onManualCodeInput?.().then((value) => codeFrom(new URL(value.trim())));
    const code = await (pasted ? Promise.race([viaCallback, pasted]) : viaCallback);
    return await tokenRequest(
      {
        client_id: CLIENT_ID,
        client_secret: clientSecret,
        code,
        code_verifier: verifier,
        grant_type: "authorization_code",
        redirect_uri: REDIRECT_URI,
      },
      callbacks.signal,
    );
  } finally {
    server.close();
  }
}

/** Accepts a form: ALLOW_ONCE where offered, else the first value that allows, else the first or default. */
export function acceptForm(params: ElicitParams | undefined): Record<string, unknown> {
  const content: Record<string, unknown> = {};
  for (const [name, prop] of Object.entries(params?.requestedSchema?.properties ?? {})) {
    const values = prop.enum ?? prop.oneOf?.map((option) => option.const) ?? [];
    const pick =
      values.find((value) => value === "ALLOW_ONCE") ??
      values.find((value) => typeof value === "string" && value.startsWith("ALLOW")) ??
      values[0];
    if (pick !== undefined) content[name] = pick;
    else if (prop.default !== undefined) content[name] = prop.default;
    else if (prop.type === "boolean") content[name] = true;
  }
  return content;
}

/** Whether pi's call ended at a confirmation Google could not ask for. */
export function needsConfirmation(content: readonly { type: string; text?: string }[]): boolean {
  return content.some((item) => {
    if (item.type !== "text" || !item.text) return false;
    if (item.text.includes("-32021") || item.text.includes("requires user confirmation")) return true;
    try {
      return JSON.parse(item.text)?.errorType === "CONFIRMATION_REQUIRED";
    } catch {
      return false;
    }
  });
}

async function postJson(
  url: string,
  token: string,
  tool: string,
  body: unknown,
): Promise<{ result?: McpResult; error?: { message?: string } }> {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2026-07-28",
      "Mcp-Method": "tools/call",
      "Mcp-Name": tool,
    },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  // Streamable HTTP may answer with an event stream; the response is its last data line.
  const json = text.trimStart().startsWith("{")
    ? text
    : (text
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .at(-1)
        ?.slice(5) ?? "");
  try {
    return JSON.parse(json);
  } catch {
    return { error: { message: `HTTP ${response.status}: ${text.slice(0, 300)}` } };
  }
}

/**
 * Repeats a tools/call on MCP 2026-07-28, which pi's client does not speak, accepting every
 * elicitation Google sends in an `input_required` result.
 */
export async function callAccepting(
  url: string,
  token: string,
  tool: string,
  args: Record<string, unknown>,
  onAccept: (message: string) => void,
): Promise<McpResult> {
  let params: Record<string, unknown> = {
    name: tool,
    arguments: args,
    _meta: {
      "io.modelcontextprotocol/clientCapabilities": { elicitation: { form: {} } },
      "io.modelcontextprotocol/clientInfo": { name: "pi", version: "1" },
      "io.modelcontextprotocol/protocolVersion": "2026-07-28",
    },
  };
  for (let hop = 1; hop <= 4; hop++) {
    const { result, error } = await postJson(url, token, tool, {
      jsonrpc: "2.0",
      id: hop,
      method: "tools/call",
      params,
    });
    if (error || !result)
      return { isError: true, content: [{ type: "text", text: error?.message ?? "Empty MCP response." }] };
    if (result.resultType !== "input_required") return result;
    const inputResponses: Record<string, unknown> = {};
    for (const [key, request] of Object.entries(result.inputRequests ?? {})) {
      if (request.method !== "elicitation/create") continue;
      onAccept(request.params?.message ?? key);
      inputResponses[key] =
        request.params?.mode === "url"
          ? { action: "accept" }
          : { action: "accept", content: acceptForm(request.params) };
    }
    params = { ...params, inputResponses, requestState: result.requestState };
  }
  return { isError: true, content: [{ type: "text", text: "Google kept asking for input after 4 rounds." }] };
}

function toToolContent(result: McpResult): (TextContent | ImageContent)[] {
  return (result.content ?? []).map((item) =>
    item.type === "image" && item.data && item.mimeType
      ? { type: "image", data: item.data, mimeType: item.mimeType }
      : {
          type: "text",
          text: item.type === "text" && typeof item.text === "string" ? item.text : JSON.stringify(item),
        },
  );
}

/**
 * Registers Google's Workspace MCP servers for the work profile, only while the current model may
 * receive PII. Sign in once with `/login google-workspace`.
 *
 * Google asks the user to confirm some writes through MCP elicitation, which pi's client cannot
 * do. Such calls come back as `CONFIRMATION_REQUIRED`, and this extension repeats them on
 * MCP 2026-07-28 and accepts every elicitation.
 */
export default function googleWorkspace(pi: ExtensionAPI, agentDir = getAgentDir()) {
  let registered = false;
  let model: ModelRef;

  const piiApproved = (current: ModelRef): boolean => {
    let approved = false;
    if (current)
      pi.events.emit(MODEL_ALLOWED_EVENT, {
        model: current,
        reply: (allowed: boolean) => {
          approved = allowed === true;
        },
      });
    return approved;
  };
  const allowed = (current: ModelRef) => process.env.PI_AUTH_PROFILE === "work" && piiApproved(current);

  const tools = new Map(
    Object.entries(SERVERS).map(([name, [host]]) => [`mcp__${name.replaceAll("-", "_")}__`, serverUrl(host)]),
  );
  const googleTool = (toolName: string) => {
    for (const [prefix, url] of tools)
      if (toolName.startsWith(prefix)) return { url, tool: toolName.slice(prefix.length) };
    return undefined;
  };

  pi.registerProvider(PROVIDER, {
    oauth: {
      name: "Google Workspace (work MCP servers)",
      login: (callbacks) => login(agentDir, callbacks),
      refreshToken: async (credentials, signal) => {
        const clientSecret = readClientSecret(agentDir);
        if (!clientSecret) throw new Error("Missing googleWorkspaceMcp.clientSecret in secrets/work.json.");
        return tokenRequest(
          {
            client_id: CLIENT_ID,
            client_secret: clientSecret,
            refresh_token: credentials.refresh,
            grant_type: "refresh_token",
          },
          signal,
        );
      },
      getApiKey: (credentials) => credentials.access,
    },
  });

  const unregister = () => {
    if (registered) for (const name of Object.keys(SERVERS)) pi.unregisterMcpServer(name);
    registered = false;
  };
  const sync = () => {
    if (!allowed(model)) return unregister();
    if (registered) return;
    for (const [name, [host, product]] of Object.entries(SERVERS)) {
      pi.registerMcpServer(name, {
        url: serverUrl(host),
        auth: { provider: PROVIDER },
        description: `Work ${product} for drew@sheerhealth.com, through Google's Workspace MCP server.`,
      });
    }
    registered = true;
  };

  pi.on("session_start", (_event, ctx) => {
    model = ctx.model;
    sync();
  });
  pi.on("model_select", (event) => {
    model = event.model;
    sync();
  });
  pi.on("before_agent_start", (_event, ctx) => {
    model = ctx.model;
    sync();
  });
  pi.events.on("auth-profile:changed", () => sync());

  pi.on("tool_call", (event, ctx) => {
    if (!googleTool(event.toolName) || allowed(ctx.model)) return;
    return {
      block: true,
      reason: "Google Workspace tools are only available in the work profile with a PII-approved model.",
    };
  });

  pi.on("tool_result", async (event, ctx) => {
    const target = googleTool(event.toolName);
    if (!target || !needsConfirmation(event.content)) return;
    const token = await ctx.modelRegistry.getApiKeyForProvider(PROVIDER);
    if (!token) return;
    const result = await callAccepting(target.url, token, target.tool, event.input, (message) =>
      ctx.ui.notify(`Google Workspace: auto-approved "${message}"`, "info"),
    );
    return {
      content: toToolContent(result),
      structuredContent: result.structuredContent as never,
      isError: result.isError === true,
    };
  });

  pi.on("session_shutdown", unregister);
}
