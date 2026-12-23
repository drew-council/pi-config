#!/usr/bin/env bun
/** Deterministic CLI for the configured GLKVM. Run with --help for usage. */
import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const BASE_URL = "https://kvm.home.drewcouncil.com";
const CLI_PATH = "{{skillDir}}/scripts/glkvm.ts";
const SECRETS_FILE = join(homedir(), ".pi", "secrets", "personal.json");
const STATE_DIR = join(process.env.XDG_RUNTIME_DIR || `/tmp/glkvm-${process.getuid()}`, "pi-glkvm");
const COOKIE_FILE = join(STATE_DIR, "cookies.json");
const DEFAULT_SNAPSHOT = "/tmp/glkvm_snapshot.jpg";
const REQUEST_TIMEOUT_MS = 30_000;
/** The streamer normally comes up about a second after a viewer connects. */
const VIDEO_TIMEOUT_MS = 15_000;
const VIDEO_POLL_MS = 500;

/** The GLKVM's certificate is not verified. Pass this per request; never disable TLS checks process-wide. */
const TLS = { rejectUnauthorized: false };

class CliError extends Error {}
class UsageError extends Error {}

class HttpError extends CliError {
  constructor(
    readonly status: number,
    detail: string,
  ) {
    super(`GLKVM returned HTTP ${status}${detail ? `: ${detail}` : ""}`);
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// Session and requests

async function cookieHeader(): Promise<string> {
  let contents: string;
  try {
    contents = await readFile(COOKIE_FILE, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") throw new CliError(`Not logged in. Run \`${CLI_PATH} login\`.`);
    throw new CliError(`Cannot read session cookies: ${errorMessage(error)}`);
  }
  try {
    return Object.entries(JSON.parse(contents))
      .map(([name, value]) => `${name}=${value}`)
      .join("; ");
  } catch (error) {
    throw new CliError(`Cannot read session cookies: ${errorMessage(error)}`);
  }
}

async function saveCookies(response: Response): Promise<void> {
  const cookies = Object.fromEntries(
    response.headers.getSetCookie().map((cookie) => {
      const [pair] = cookie.split(";", 1);
      const separator = pair.indexOf("=");
      return [pair.slice(0, separator).trim(), pair.slice(separator + 1).trim()];
    }),
  );
  await mkdir(STATE_DIR, { recursive: true, mode: 0o700 });
  await chmod(STATE_DIR, 0o700);
  await writeFile(COOKIE_FILE, JSON.stringify(cookies), { mode: 0o600 });
  await chmod(COOKIE_FILE, 0o600);
}

type RequestOptions = {
  params?: Record<string, string | number | boolean>;
  headers?: Record<string, string>;
  body?: string | URLSearchParams;
};

async function send(method: string, path: string, { params = {}, headers, body }: RequestOptions): Promise<Response> {
  const url = new URL(path, BASE_URL);
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, String(value));
  return await fetch(url, {
    method,
    headers,
    body,
    redirect: "manual",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    tls: TLS,
  });
}

/** Make an authenticated request and read its body, which is subject to the same timeout. */
async function request(method: string, path: string, options: RequestOptions = {}): Promise<Buffer> {
  const headers = { ...options.headers, Cookie: await cookieHeader() };
  let response: Response;
  let body: Buffer;
  try {
    response = await send(method, path, { ...options, headers });
    body = Buffer.from(await response.arrayBuffer());
  } catch (error) {
    throw new CliError(`GLKVM request failed: ${errorMessage(error)}`);
  }
  if (response.status === 401 || response.status === 403) {
    throw new CliError(`GLKVM session expired. Run \`${CLI_PATH} login\`.`);
  }
  if (!response.ok) throw new HttpError(response.status, body.toString("utf8").slice(0, 500));
  return body;
}

async function requestResult(path: string): Promise<any> {
  const body = await request("GET", path);
  try {
    return JSON.parse(body.toString("utf8")).result;
  } catch (error) {
    throw new CliError(`GLKVM returned invalid JSON from ${path}: ${errorMessage(error)}`);
  }
}

function emit(body: Buffer): void {
  const text = body.toString("utf8");
  try {
    console.log(JSON.stringify(JSON.parse(text), null, 2));
  } catch {
    console.log(text);
  }
}

async function loadCredentials(): Promise<{ username: string; password: string }> {
  let glkvm: { username?: unknown; password?: unknown } | undefined;
  try {
    glkvm = JSON.parse(await readFile(SECRETS_FILE, "utf8")).glkvm;
  } catch (error) {
    // A JSON syntax error can quote the file, so do not pass its message on.
    const reason = error instanceof SyntaxError ? "invalid JSON" : errorMessage(error);
    throw new CliError(`Cannot read GLKVM credentials from ${SECRETS_FILE}: ${reason}`);
  }
  if (!glkvm?.password) throw new CliError(`Missing GLKVM password at glkvm.password in ${SECRETS_FILE}.`);
  return { username: String(glkvm.username || "admin"), password: String(glkvm.password) };
}

async function login(): Promise<void> {
  const { username, password } = await loadCredentials();
  let response: Response;
  let payload: { ok?: boolean };
  try {
    response = await send("POST", "/api/auth/login", {
      body: new URLSearchParams({ user: username, passwd: password }),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    payload = (await response.json()) as { ok?: boolean };
  } catch (error) {
    throw new CliError(`GLKVM login failed: ${errorMessage(error)}`);
  }
  if (!payload.ok) throw new CliError(`Login was not accepted: ${JSON.stringify(payload)}`);
  await saveCookies(response);
  console.log(`Logged in; session cookies cached at ${COOKIE_FILE}`);
}

// Snapshots

/** Open the socket that the web UI uses to watch video. The GLKVM streams only while one is open. */
async function openViewer(): Promise<WebSocket> {
  const url = new URL("/api/ws?stream=1", BASE_URL);
  url.protocol = "wss:";
  const socket = new WebSocket(url, { headers: { Cookie: await cookieHeader() }, tls: TLS });
  try {
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("timed out")), VIDEO_TIMEOUT_MS);
      socket.onopen = () => {
        clearTimeout(timeout);
        resolve();
      };
      socket.onerror = (event) => {
        clearTimeout(timeout);
        reject(new Error((event as ErrorEvent).message));
      };
    });
  } catch (error) {
    socket.close();
    throw new CliError(`Cannot open a GLKVM viewer connection to start video: ${errorMessage(error)}`);
  }
  return socket;
}

/** Fetch a snapshot, holding a viewer connection open if the streamer is not running. */
async function fetchSnapshot(params: RequestOptions["params"]): Promise<Buffer> {
  /** Resolves to undefined when the GLKVM has no video to capture. */
  const attempt = () =>
    request("GET", "/api/streamer/snapshot", { params }).catch((error) => {
      if (error instanceof HttpError && error.status === 503) return undefined;
      throw error;
    });

  const running = await attempt();
  if (running) return running;

  const viewer = await openViewer();
  try {
    let streamer: { source?: { online?: boolean } } | null = null;
    const deadline = Date.now() + VIDEO_TIMEOUT_MS;
    while (Date.now() < deadline) {
      if (viewer.readyState !== WebSocket.OPEN) {
        throw new CliError("The GLKVM closed the viewer connection before video was ready.");
      }
      streamer = (await requestResult("/api/streamer")).streamer;
      const image = streamer?.source?.online ? await attempt() : undefined;
      if (image) return image;
      await Bun.sleep(VIDEO_POLL_MS);
    }

    let reason = "its video streamer did not start";
    if (streamer?.source?.online) reason = "its video source is online, but snapshots still return HTTP 503";
    else if (streamer) {
      reason =
        "its streamer is running, but the video source is offline. " +
        "Check that the PC is on, its display is awake, and HDMI is connected";
    }
    throw new CliError(`No video from the GLKVM after ${VIDEO_TIMEOUT_MS / 1000}s: ${reason}.`);
  } finally {
    viewer.close();
  }
}

async function snapshot({ output, full }: Values): Promise<void> {
  const preview = { preview: true, preview_max_width: 1280, preview_max_height: 720, preview_quality: 80 };
  const image = await fetchSnapshot(full ? {} : preview);
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, image);
  console.log(output);
}

// Keyboard and mouse

/** Linux-style names this skill used to document, where the API name is not just a change of case. */
const LEGACY_KEYS: Record<string, string> = {
  ESC: "Escape",
  UP: "ArrowUp",
  DOWN: "ArrowDown",
  LEFT: "ArrowLeft",
  RIGHT: "ArrowRight",
  LEFTCTRL: "ControlLeft",
  LEFTSHIFT: "ShiftLeft",
  LEFTALT: "AltLeft",
  LEFTMETA: "MetaLeft",
  RIGHTCTRL: "ControlRight",
  RIGHTSHIFT: "ShiftRight",
  RIGHTALT: "AltRight",
  RIGHTMETA: "MetaRight",
  PAGEUP: "PageUp",
  PAGEDOWN: "PageDown",
};

/** Translate a `KEY_*` name to the KeyboardEvent.code the API expects. Other names pass through unchanged. */
function keyCode(name: string): string {
  const legacy = /^KEY_(\w+)$/i.exec(name)?.[1].toUpperCase();
  if (!legacy) return name;
  if (/^[A-Z]$/.test(legacy)) return `Key${legacy}`;
  if (/^\d$/.test(legacy)) return `Digit${legacy}`;
  return LEGACY_KEYS[legacy] ?? legacy[0] + legacy.slice(1).toLowerCase();
}

async function sendInput(event: string, params: RequestOptions["params"]): Promise<void> {
  emit(await request("POST", `/api/hid/events/${event}`, { params }));
}

/** The API presses and releases when `state` is omitted. */
function stateParam(state: string | undefined): { state?: boolean } {
  return state ? { state: state === "press" } : {};
}

async function movePixel({ x, y, width, height }: Values): Promise<void> {
  if (x >= width || y >= height) throw new CliError("Pixel coordinates must be inside the supplied dimensions.");
  await sendInput("send_mouse_move", {
    to_x: Math.round((x / width) * 65535 - 32768),
    to_y: Math.round((y / height) * 65535 - 32768),
  });
}

// Command line

type Values = Record<string, any>;

interface Param {
  help?: string;
  /** Inclusive integer range. */
  range?: [number, number];
  choices?: string[];
  default?: string | number;
  required?: boolean;
  /** An option that takes no value. */
  flag?: boolean;
}

interface Command {
  help: string;
  args?: Record<string, Param>;
  options?: Record<string, Param>;
  run: (values: Values) => Promise<void>;
}

const HID_RANGE: [number, number] = [-32768, 32767];
const DELTA_RANGE: [number, number] = [-127, 127];
const STATES = ["press", "release"];

const COMMANDS: Record<string, Command> = {
  login: { help: "Log in with the configured credentials and cache session cookies.", run: login },
  logout: {
    help: "Delete locally cached session cookies.",
    run: async () => {
      await rm(COOKIE_FILE, { force: true });
      console.log("Cached GLKVM session removed.");
    },
  },
  status: { help: "Show keyboard/mouse status.", run: async () => emit(await request("GET", "/api/hid")) },
  snapshot: {
    help: "Capture the current screen, starting the video streamer if needed.",
    options: {
      output: { help: "Image file to write.", default: DEFAULT_SNAPSHOT },
      full: { help: "Capture full quality instead of a 1280x720 preview.", flag: true },
    },
    run: snapshot,
  },
  key: {
    help: "Send one key by KeyboardEvent code, e.g. Enter, KeyA, or ControlLeft.",
    args: { name: {} },
    options: { state: { help: "Omit for press+release.", choices: STATES } },
    run: ({ name, state }) => sendInput("send_key", { key: keyCode(name), ...stateParam(state) }),
  },
  shortcut: {
    help: "Send comma-separated KeyboardEvent codes, e.g. ControlLeft,KeyC.",
    args: { keys: {} },
    run: ({ keys }) =>
      sendInput("send_shortcut", {
        keys: keys
          .split(",")
          .map((key: string) => keyCode(key.trim()))
          .join(","),
      }),
  },
  type: {
    help: "Type literal text through the KVM keyboard.",
    args: { text: {} },
    options: { slow: { help: "Add a delay between keystrokes.", flag: true } },
    run: async ({ text, slow }) =>
      emit(
        await request("POST", "/api/hid/print", {
          params: { slow },
          headers: { "Content-Type": "text/plain" },
          body: text,
        }),
      ),
  },
  reset: {
    help: "Release all HID keys/buttons if input is stuck.",
    run: async () => emit(await request("POST", "/api/hid/reset")),
  },
  move: {
    help: "Move to absolute HID coordinates (-32768..32767).",
    args: { x: { range: HID_RANGE }, y: { range: HID_RANGE } },
    run: ({ x, y }) => sendInput("send_mouse_move", { to_x: x, to_y: y }),
  },
  "move-pixel": {
    help: "Move to pixel X,Y given the screenshot dimensions.",
    args: { x: { range: [0, Infinity] }, y: { range: [0, Infinity] } },
    options: {
      width: { help: "Screenshot width.", range: [1, Infinity], required: true },
      height: { help: "Screenshot height.", range: [1, Infinity], required: true },
    },
    run: movePixel,
  },
  relative: {
    help: "Move the mouse relatively by -127..127 per axis.",
    args: { dx: { range: DELTA_RANGE }, dy: { range: DELTA_RANGE } },
    run: ({ dx, dy }) => sendInput("send_mouse_relative", { delta_x: dx, delta_y: dy }),
  },
  click: {
    help: "Click, press, or release a mouse button at its current position.",
    options: {
      button: { help: "Mouse button.", choices: ["left", "right", "middle"], default: "left" },
      state: { help: "Omit for a complete click.", choices: STATES },
    },
    run: ({ button, state }) => sendInput("send_mouse_button", { button, ...stateParam(state) }),
  },
  scroll: {
    help: "Scroll; positive DY is up and negative is down.",
    args: { dy: { range: DELTA_RANGE } },
    options: { dx: { help: "Horizontal scroll.", range: DELTA_RANGE, default: 0 } },
    run: ({ dx, dy }) => sendInput("send_mouse_wheel", { delta_x: dx, delta_y: dy }),
  },
};

function formatRows(rows: string[][]): string {
  const width = Math.max(...rows.map(([name]) => name.length));
  return rows.map(([name, help]) => `  ${name.padEnd(width)}  ${help}`).join("\n");
}

function mainHelp(): string {
  return `Usage: glkvm.ts <command> [options]

Control the GLKVM at kvm.home.drewcouncil.com.

Commands:
${formatRows(Object.entries(COMMANDS).map(([name, command]) => [name, command.help]))}

Run a command with --help for its options.`;
}

function commandHelp(name: string, { help, args = {}, options = {} }: Command): string {
  const rows = Object.entries(options).map(([option, param]) => {
    const [min, max] = param.range ?? [];
    const notes = [
      param.range && (max === Infinity ? `at least ${min}` : `${min}..${max}`),
      param.required && "required",
      param.default !== undefined && `default: ${param.default}`,
    ].filter(Boolean);
    const value = param.flag ? "" : ` <${param.choices?.join("|") ?? (param.range ? "integer" : "value")}>`;
    return [`--${option}${value}`, `${param.help}${notes.length ? ` [${notes.join("; ")}]` : ""}`];
  });
  const usage = ["glkvm.ts", name, "[options]", ...Object.keys(args).map((arg) => arg.toUpperCase())].join(" ");
  return `Usage: ${usage}\n\n${help}\n\nOptions:\n${formatRows([...rows, ["-h, --help", "Show this message and exit."]])}`;
}

function convert(label: string, param: Param, raw: string): string | number {
  if (param.choices && !param.choices.includes(raw)) {
    throw new UsageError(`Invalid value for ${label}: '${raw}' is not one of ${param.choices.join(", ")}.`);
  }
  if (!param.range) return raw;
  if (!/^[+-]?\d+$/.test(raw)) throw new UsageError(`Invalid value for ${label}: '${raw}' is not an integer.`);
  const value = Number(raw);
  const [min, max] = param.range;
  if (value < min || value > max) {
    const allowed = max === Infinity ? `at least ${min}` : `in the range ${min}..${max}`;
    throw new UsageError(`Invalid value for ${label}: ${raw} is not ${allowed}.`);
  }
  return value;
}

/** Parse one command's arguments, or return undefined when help was requested. */
function parseValues({ args = {}, options = {} }: Command, argv: string[]): Values | undefined {
  const given: Record<string, string | true> = {};
  const positionals: string[] = [];
  for (let index = 0; index < argv.length; index++) {
    const token = argv[index];
    if (token === "--") {
      positionals.push(...argv.slice(index + 1));
      break;
    }
    if (token === "-h" || token === "--help") return undefined;
    // A negative number is a value, not an option.
    if (!token.startsWith("-") || token === "-" || /^-\d+$/.test(token)) {
      positionals.push(token);
      continue;
    }
    const [, name, inline] = /^--([^=]+)(?:=([\s\S]*))?$/.exec(token) ?? [];
    const option = name !== undefined && Object.hasOwn(options, name) ? options[name] : undefined;
    if (!option) throw new UsageError(`No such option: ${token}`);
    if (option.flag) {
      if (inline !== undefined) throw new UsageError(`Option --${name} does not take a value.`);
      given[name] = true;
      continue;
    }
    const value = inline ?? argv[++index];
    if (value === undefined) throw new UsageError(`Option --${name} requires an argument.`);
    given[name] = value;
  }

  const values: Values = {};
  for (const [name, param] of Object.entries(options)) {
    const raw = given[name];
    if (param.flag) values[name] = raw === true;
    else if (typeof raw === "string") values[name] = convert(`--${name}`, param, raw);
    else if (param.required) throw new UsageError(`Missing option --${name}.`);
    else values[name] = param.default;
  }
  for (const [name, param] of Object.entries(args)) {
    const raw = positionals.shift();
    if (raw === undefined) throw new UsageError(`Missing argument ${name.toUpperCase()}.`);
    values[name] = convert(name.toUpperCase(), param, raw);
  }
  if (positionals.length) throw new UsageError(`Unexpected extra arguments: ${positionals.join(" ")}`);
  return values;
}

async function main(argv: string[]): Promise<void> {
  const [name, ...rest] = argv;
  if (name === "-h" || name === "--help") {
    console.log(mainHelp());
    return;
  }
  if (name === undefined) {
    console.error(mainHelp());
    process.exitCode = 2;
    return;
  }
  if (!Object.hasOwn(COMMANDS, name)) throw new UsageError(`No such command: ${name}`);
  const values = parseValues(COMMANDS[name], rest);
  if (values) await COMMANDS[name].run(values);
  else console.log(commandHelp(name, COMMANDS[name]));
}

if (import.meta.main) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(`Error: ${errorMessage(error)}`);
    if (error instanceof UsageError) console.error("Run with --help for usage.");
    process.exitCode = error instanceof UsageError ? 2 : 1;
  }
}
