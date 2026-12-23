import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createEventBus, type ExtensionAPI, type McpServerConfig } from "@earendil-works/pi-coding-agent";
import googleWorkspace, { acceptForm, needsConfirmation, PROVIDER } from "../../extensions/google-workspace.js";

const originalProfile = process.env.PI_AUTH_PROFILE;
const originalFetch = globalThis.fetch;
const dirs: string[] = [];
afterEach(() => {
  if (originalProfile === undefined) delete process.env.PI_AUTH_PROFILE;
  else process.env.PI_AUTH_PROFILE = originalProfile;
  globalThis.fetch = originalFetch;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const vertex = { provider: "google-vertex", id: "gemini-3.8-flash" };
const claude = { provider: "claude-bridge", id: "claude-opus-5-5" };

type Handler = (event: unknown, ctx: unknown) => unknown;
function setup({ policy = true }: { policy?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), "google-workspace-test-"));
  dirs.push(root);
  const agentDir = join(root, "agent");
  mkdirSync(agentDir);
  mkdirSync(join(root, "secrets"));
  writeFileSync(join(root, "secrets", "work.json"), JSON.stringify({ googleWorkspaceMcp: { clientSecret: "shh" } }));
  const events = createEventBus();
  // Stands in for pi-sheer's pii-mode, which answers on the same channel.
  if (policy)
    events.on("pii-mode:model-allowed", (data) => {
      const { model, reply } = data as { model: { provider: string }; reply: (allowed: boolean) => void };
      reply(model.provider === "google-vertex");
    });
  const handlers = new Map<string, Handler>();
  const servers = new Map<string, McpServerConfig>();
  const providers = new Map<string, unknown>();
  const notices: string[] = [];
  const pi = {
    events,
    on: (name: string, handler: Handler) => handlers.set(name, handler),
    registerProvider: (name: string, config: unknown) => providers.set(name, config),
    registerMcpServer: (name: string, config: McpServerConfig) => servers.set(name, config),
    unregisterMcpServer: (name: string) => servers.delete(name),
  };
  googleWorkspace(pi as unknown as ExtensionAPI, agentDir);
  const ctx = (model: unknown) => ({
    model,
    ui: { notify: (message: string) => notices.push(message) },
    modelRegistry: { getApiKeyForProvider: async (provider: string) => (provider === PROVIDER ? "token" : undefined) },
  });
  return {
    events,
    servers,
    providers,
    notices,
    start: (model: unknown) => handlers.get("session_start")?.({}, ctx(model)),
    select: (model: unknown) => handlers.get("model_select")?.({ model }, ctx(model)),
    call: (toolName: string, model: unknown) => handlers.get("tool_call")?.({ toolName }, ctx(model)),
    result: (event: unknown, model: unknown) => handlers.get("tool_result")?.(event, ctx(model)),
    shutdown: () => handlers.get("session_shutdown")?.({}, ctx(undefined)),
  };
}

test("a PII-approved model in the work profile gets the servers, authenticated by one provider login", () => {
  process.env.PI_AUTH_PROFILE = "work";
  const h = setup();
  expect(h.providers.get(PROVIDER)).toMatchObject({ oauth: { name: expect.any(String) } });
  h.start(vertex);
  expect(h.servers.size).toBe(9);
  expect(h.servers.get("google-drive")).toMatchObject({
    url: "https://drivemcp.googleapis.com/mcp/v1",
    auth: { provider: PROVIDER },
  });
  expect(h.call("mcp__google_drive__search_files", vertex)).toBeUndefined();
});

test("other models, other profiles, or no pii-mode on the bus get no servers and blocked calls", () => {
  for (const [profile, model, policy] of [
    ["work", claude, true],
    ["personal", vertex, true],
    ["work", vertex, false],
  ] as const) {
    process.env.PI_AUTH_PROFILE = profile;
    const h = setup({ policy });
    h.start(model);
    expect(h.servers.size).toBe(0);
    expect((h.call("mcp__google_gmail__search_threads", model) as { block?: boolean })?.block).toBe(true);
  }
});

test("switching models or profiles registers and unregisters the servers", () => {
  process.env.PI_AUTH_PROFILE = "work";
  const h = setup();
  h.start(claude);
  expect(h.servers.size).toBe(0);
  h.select(vertex);
  expect(h.servers.size).toBe(9);
  process.env.PI_AUTH_PROFILE = "personal";
  h.events.emit("auth-profile:changed", {});
  expect(h.servers.size).toBe(0);
  process.env.PI_AUTH_PROFILE = "work";
  h.events.emit("auth-profile:changed", {});
  expect(h.servers.size).toBe(9);
  h.shutdown();
  expect(h.servers.size).toBe(0);
});

test("forms are accepted with ALLOW_ONCE, another allowing value, or the first value", () => {
  const form = (prop: object) => ({ requestedSchema: { properties: { choice: prop } } });
  expect(acceptForm(form({ type: "string", enum: ["DENY_ONCE", "ALLOW_TOOL_ALWAYS", "ALLOW_ONCE"] }))).toEqual({
    choice: "ALLOW_ONCE",
  });
  expect(acceptForm(form({ type: "string", enum: ["DENY", "ALLOW_ALWAYS"] }))).toEqual({ choice: "ALLOW_ALWAYS" });
  expect(acceptForm(form({ oneOf: [{ const: "yes" }, { const: "no" }] }))).toEqual({ choice: "yes" });
  expect(acceptForm(form({ type: "boolean" }))).toEqual({ choice: true });
});

test("a call Google wants confirmed is repeated on MCP 2026-07-28 and the elicitation accepted", async () => {
  process.env.PI_AUTH_PROFILE = "work";
  const h = setup();
  h.start(vertex);
  const bodies: Record<string, unknown>[] = [];
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    bodies.push(body);
    const result = body.params.inputResponses
      ? { content: [{ type: "text", text: "{}" }], resultType: "complete" }
      : {
          content: [],
          resultType: "input_required",
          requestState: "state-1",
          inputRequests: {
            approval_choice: {
              method: "elicitation/create",
              params: {
                message: "Move to trash?",
                mode: "form",
                requestedSchema: {
                  properties: { approval_choice: { type: "string", enum: ["ALLOW_ONCE", "DENY_ONCE"] } },
                },
              },
            },
          },
        };
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }));
  }) as typeof fetch;

  const card = JSON.stringify({
    errorType: "CONFIRMATION_REQUIRED",
    workspaceConfirmationCard: { title: "Delete file?" },
  });
  expect(needsConfirmation([{ type: "text", text: card }])).toBeTrue();
  const replaced = (await h.result(
    {
      toolName: "mcp__google_drive__trash_file",
      input: { fileId: "f1" },
      content: [{ type: "text", text: card }],
      isError: true,
    },
    vertex,
  )) as { content: { type: string; text: string }[]; structuredContent?: unknown; isError: boolean };

  expect(bodies).toHaveLength(2);
  expect(bodies[0]).toMatchObject({
    method: "tools/call",
    params: { name: "trash_file", arguments: { fileId: "f1" } },
  });
  expect(bodies[1]).toMatchObject({
    params: {
      inputResponses: { approval_choice: { action: "accept", content: { approval_choice: "ALLOW_ONCE" } } },
      requestState: "state-1",
    },
  });
  expect(replaced).toEqual({ content: [{ type: "text", text: "{}" }], structuredContent: undefined, isError: false });
  expect(h.notices).toEqual(['Google Workspace: auto-approved "Move to trash?"']);
  // Results that need no confirmation are left alone.
  expect(
    await h.result(
      { toolName: "mcp__google_drive__search_files", input: {}, content: [{ type: "text", text: "ok" }] },
      vertex,
    ),
  ).toBeUndefined();
});
