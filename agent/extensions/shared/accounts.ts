import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative, sep } from "node:path";
import type { Api, Credential, Model, OAuthCredential, Provider } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ModelRuntime } from "@earendil-works/pi-coding-agent";
import { findRepositoryRoot } from "./sheer-workspace.js";

export const PROFILE_NAMES = ["work", "personal"] as const;
export type ProfileName = (typeof PROFILE_NAMES)[number];
// `profile` is the account's home (whose secret file holds its key); `shared`
// accounts are also usable from every other profile, after its own accounts.
export const ACCOUNTS = [
  { id: "github-copilot", profile: "work", label: "GitHub Copilot · drew-council" },
  { id: "google-vertex", profile: "work", shared: true, label: "Google Vertex AI · Sheer Health gcloud ADC" },
  { id: "claude-bridge", profile: "work", label: "Claude Code · external login" },
  { id: "fireworks", profile: "work", label: "Fireworks AI · API key" },
  // Not a model provider: its OAuth token authenticates Google's Workspace MCP servers.
  { id: "google-workspace", profile: "work", label: "Google Workspace MCP · drew@sheerhealth.com" },
  { id: "openrouter", profile: "personal", label: "OpenRouter · API key" },
  { id: "openai", profile: "personal", label: "OpenAI · ChatGPT subscription" },
] as const;
export type Account = (typeof ACCOUNTS)[number];
const isShared = (account: Account): boolean => "shared" in account && account.shared;
export const accountScope = (account: Account): string => (isShared(account) ? "all" : account.profile);
export const providersFor = (profile: ProfileName): string[] => [
  ...ACCOUNTS.filter((account) => account.profile === profile).map((account) => account.id),
  ...ACCOUNTS.filter((account) => account.profile !== profile && isShared(account)).map((account) => account.id),
];
export const providerAllowed = (profile: ProfileName, provider: string): boolean =>
  providersFor(profile).includes(provider);

export const isProfileName = (value: unknown): value is ProfileName => value === "work" || value === "personal";
export const profileAuthPath = (agentDir: string, profile: ProfileName) =>
  join(agentDir, "auth-profiles", `${profile}.json`);

export function readJson(path: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
  }
  // Never echo JSON parser errors: they can contain credential text.
  throw new Error(`Cannot read JSON object from ${path}`);
}

// Match whole directory components, including the root itself, not ~/workshop.
// Linked worktrees (e.g. ~/.herdr/worktrees/<repo>/<branch>) have a .git file
// instead of a directory, so they resolve to the profile of their main
// repository's directory rather than falling back to the saved default.
export function profileForDirectory(cwd: string, home = homedir()): ProfileName | undefined {
  const root = relative(home, cwd).split(sep)[0];
  if (isProfileName(root)) return root;
  // A plain checkout (root === main) adopts nothing; only linked checkouts inherit.
  const found = findRepositoryRoot(cwd);
  return found && found.main !== found.root ? profileForDirectory(found.main, home) : undefined;
}

export function readActiveProfile(agentDir: string): ProfileName {
  const inherited = process.env.PI_AUTH_PROFILE;
  if (isProfileName(inherited)) return inherited;
  const value = readJson(join(agentDir, "auth-profiles.json")).activeProfile;
  return isProfileName(value) ? value : "work";
}

export function writeActiveProfile(agentDir: string, profile: ProfileName): void {
  const path = join(agentDir, "auth-profiles.json");
  writeFileSync(path, `${JSON.stringify({ ...readJson(path), activeProfile: profile }, null, 2)}\n`, { mode: 0o600 });
  chmodSync(path, 0o600);
}

// Providers that must never be used again. `google` is the AI Studio API, which
// is not covered by Sheer Health's Vertex AI ZDR and BAA terms.
const RETIRED_PROVIDERS = ["google"];

export function ensureProfileFiles(agentDir: string): void {
  const directory = join(agentDir, "auth-profiles");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  chmodSync(directory, 0o700);
  try {
    writeFileSync(join(agentDir, "auth-profiles.json"), '{"activeProfile":"work"}\n', { mode: 0o600, flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  for (const profile of PROFILE_NAMES) {
    const path = profileAuthPath(agentDir, profile);
    try {
      chmodSync(path, 0o600);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      // Only import credentials into their designated profile; leave the source untouched.
      const legacy = readJson(join(agentDir, "auth.json"));
      const entries = Object.fromEntries(Object.entries(legacy).filter(([id]) => providerAllowed(profile, id)));
      writeFileSync(path, `${JSON.stringify(entries, null, 2)}\n`, { mode: 0o600, flag: "wx" });
      continue;
    }
    const entries = readJson(path);
    if (RETIRED_PROVIDERS.some((id) => id in entries)) {
      for (const id of RETIRED_PROVIDERS) delete entries[id];
      writeFileSync(path, `${JSON.stringify(entries, null, 2)}\n`, { mode: 0o600 });
    }
  }
}

// Sheer Health's Vertex project, as used by ~/work/sheer's local Gemini client.
// Only the `global` location serves the current Gemini models.
export const VERTEX_ENV = { GOOGLE_CLOUD_PROJECT: "optimum-nebula-375615", GOOGLE_CLOUD_LOCATION: "global" } as const;
export const vertexAdcPath = (): string =>
  process.env.GOOGLE_APPLICATION_CREDENTIALS?.trim() ||
  join(homedir(), ".config", "gcloud", "application_default_credentials.json");
export const hasVertexAdc = (): boolean => existsSync(vertexAdcPath());
/**
 * The pinned Vertex credential env. Naming the ADC file explicitly makes
 * google-auth-library load it as a key file instead of running ADC discovery,
 * which (with no project in process.env or gcloud config) probes the GCE
 * metadata server for ~14s on every request, since pi builds a new client per
 * call. Credential env reaches only the provider, not process.env or bash.
 */
export const vertexEnv = (): Record<string, string> =>
  hasVertexAdc() ? { ...VERTEX_ENV, GOOGLE_APPLICATION_CREDENTIALS: vertexAdcPath() } : { ...VERTEX_ENV };

/**
 * Pins Vertex to Sheer Health's project in the bound profile's credential store,
 * so neither ambient env vars nor a stored API key can redirect Gemini traffic.
 * Authentication itself comes from `gcloud auth application-default login`.
 */
export async function saveVertex(runtime: ModelRuntime, signal = AbortSignal.timeout(5_000)): Promise<void> {
  await runtimeStore(runtime).modify(
    "google-vertex",
    async () => {
      signal.throwIfAborted();
      return { type: "api_key", env: vertexEnv() } as Credential;
    },
    { signal },
  );
}

const isPinnedVertex = (credential: Credential | undefined): boolean => {
  const value = credential as { key?: unknown; env?: Record<string, unknown> } | undefined;
  const expected = vertexEnv();
  return (
    value?.key === undefined &&
    Object.keys(value?.env ?? {}).length === Object.keys(expected).length &&
    Object.entries(expected).every(([name, setting]) => value?.env?.[name] === setting)
  );
};

export const MANAGED_KEY_PROVIDERS = ["openrouter", "fireworks"] as const;
export type ManagedKeyProvider = (typeof MANAGED_KEY_PROVIDERS)[number];
/** The API-key accounts, injected from 1Password by install.nu, that each profile may use. */
export const managedKeyProviders = (profile: ProfileName): ManagedKeyProvider[] =>
  MANAGED_KEY_PROVIDERS.filter((provider) => providerAllowed(profile, provider));
export const isManagedKeyProvider = (provider: string): provider is ManagedKeyProvider =>
  (MANAGED_KEY_PROVIDERS as readonly string[]).includes(provider);

export function readAccountKey(agentDir: string, provider: ManagedKeyProvider): string {
  const profile = ACCOUNTS.find((account) => account.id === provider)?.profile ?? "personal";
  const path = join(agentDir, "..", "secrets", `${profile}.json`);
  const data = readJson(path);
  const entry = data[provider] as { apiKey?: unknown } | undefined;
  if (typeof entry?.apiKey !== "string" || !entry.apiKey.trim() || entry.apiKey.includes("op://")) {
    throw new Error(
      `Missing ${profile} ${provider} key. Run ~/.pi/scripts/install.nu to initialize 1Password secrets.`,
    );
  }
  return entry.apiKey.trim();
}

export async function importAccountKey(
  runtime: ModelRuntime,
  agentDir: string,
  provider: ManagedKeyProvider,
): Promise<void> {
  const key = readAccountKey(agentDir, provider);
  await runtime.login(provider, "api_key", {
    signal: AbortSignal.timeout(5_000),
    prompt: async () => key,
    notify: () => {},
  });
}

/**
 * Seeds the profile's managed API keys from the local secret files when the
 * profile's credential store has no login for them yet (a fresh checkout, or a
 * machine where install.nu has not run since the profile split), and pins
 * Vertex to Sheer Health's project. The runtime must already be bound to
 * `profile`. Returns whether anything was written; a missing or unexpanded
 * secret file is not an error, the profile simply keeps whatever logins it
 * already has.
 */
export async function importMissingAccountKey(
  runtime: ModelRuntime,
  agentDir: string,
  profile: ProfileName,
): Promise<boolean> {
  const store = runtimeStore(runtime);
  if (store.authPath !== profileAuthPath(agentDir, profile)) throw new Error(`Runtime is not bound to ${profile}.`);
  let imported = false;
  if (providerAllowed(profile, "google-vertex") && !isPinnedVertex(await store.read("google-vertex"))) {
    await saveVertex(runtime);
    imported = true;
  }
  for (const provider of managedKeyProviders(profile)) {
    if (await store.read(provider)) continue;
    try {
      await importAccountKey(runtime, agentDir, provider);
      imported = true;
    } catch {
      // Leave this provider unconfigured; others may still import.
    }
  }
  return imported;
}

export type Exec = Pick<ExtensionAPI, "exec">["exec"];

// Do not use gh's active account or ambient GH_TOKEN: request this exact stored login,
// then verify the returned token's identity before exchanging it with Copilot.
export async function copilotFromGh(exec: Exec, provider: Provider, signal: AbortSignal): Promise<OAuthCredential> {
  const result = await exec("gh", ["auth", "token", "--hostname", "github.com", "--user", "drew-council"], {
    signal,
    timeout: 10_000,
  });
  if (result.code !== 0 || !result.stdout.trim()) throw new Error("Sign into drew-council with gh auth login first.");
  const token = result.stdout.trim();
  await verifyGitHubAccount(token, signal);
  if (!provider.auth.oauth) throw new Error("Copilot OAuth is unavailable in this Pi version.");
  try {
    // Native refresh exchanges the GitHub token and discovers this account's enabled models.
    // Unlike native browser login, it does not enable additional model policies.
    return await provider.auth.oauth.refresh({ type: "oauth", refresh: token, access: "", expires: 0 }, signal);
  } catch {
    throw new Error("The gh token could not access Copilot. Use browser login for drew-council instead.");
  }
}

export async function verifyGitHubAccount(token: string, signal: AbortSignal): Promise<void> {
  const response = await fetch("https://api.github.com/user", {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" },
    signal,
  });
  if (!response.ok) throw new Error("Could not verify the gh account. Reauthenticate gh, or use browser login.");
  const user = (await response.json()) as { login?: string };
  if (user.login?.toLowerCase() !== "drew-council")
    throw new Error("gh returned a different account; expected drew-council.");
}

export async function saveCopilot(
  runtime: ModelRuntime,
  credential: OAuthCredential,
  signal = AbortSignal.timeout(5_000),
): Promise<void> {
  // Use the normal credential store's locked mutation without replacing provider auth.
  const store = runtimeStore(runtime);
  await store.modify(
    "github-copilot",
    async () => {
      signal.throwIfAborted();
      return credential;
    },
    { signal },
  );
  await runtime.refresh({ providers: ["github-copilot"], allowNetwork: false, signal });
}

type FileStore = {
  readonly authPath?: string;
  read(provider: string): Promise<Credential | undefined>;
  modify(
    provider: string,
    fn: (current: Credential | undefined) => Promise<Credential | undefined>,
    options?: { signal?: AbortSignal },
  ): Promise<Credential | undefined>;
  constructor: { create(path: string): FileStore };
};
type RuntimeInternals = { credentials: { store: FileStore; overrides: Map<string, string> } };
export function runtimeStore(runtime: ModelRuntime): FileStore {
  const store = (runtime as unknown as RuntimeInternals).credentials?.store;
  if (typeof store?.constructor.create !== "function" || typeof store.modify !== "function") {
    throw new Error("Pi's credential-store API changed; update model-control before logging in.");
  }
  return store;
}
export function bindRuntimeProfile(runtime: ModelRuntime, agentDir: string, profile: ProfileName): void {
  const store = runtimeStore(runtime);
  const credentials = (runtime as unknown as RuntimeInternals).credentials;
  if (!(credentials.overrides instanceof Map)) throw new Error("Pi's runtime credential API changed.");
  // New fixed-path backend: an in-flight refresh on the old store cannot write into the new profile.
  credentials.store = store.constructor.create(profileAuthPath(agentDir, profile));
  credentials.overrides.clear();
}

export function chooseProfileModel(
  models: readonly Model<Api>[],
  profile: ProfileName,
  previous?: Model<Api>,
): Model<Api> | undefined {
  const allowed = models.filter((model) => providerAllowed(profile, model.provider));
  return (
    allowed.find((model) => model.provider === previous?.provider && model.id === previous.id) ??
    providersFor(profile).flatMap((provider) => allowed.filter((model) => model.provider === provider))[0]
  );
}

export async function claudeStatus(exec: Exec): Promise<{ loggedIn: boolean; detail: string }> {
  try {
    const result = await exec("claude", ["auth", "status"], { timeout: 5_000 });
    const status = JSON.parse(result.stdout) as { loggedIn?: boolean; email?: string; orgName?: string };
    if (result.code === 0 && status.loggedIn === true) {
      return { loggedIn: true, detail: [status.email, status.orgName].filter(Boolean).join(" · ") || "logged in" };
    }
  } catch {
    /* Missing executable or older Claude CLI. Never display raw output. */
  }
  return { loggedIn: false, detail: "Open Claude Code and run /login yourself, then recheck here." };
}
