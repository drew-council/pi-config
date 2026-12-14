#!/usr/bin/env bun
/**
 * Render a grilling JSON payload into the self-contained HTML template.
 *
 * Usage:
 *   bun scripts/render.ts <data.json | -> <output.html>
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

interface OptionItem {
  label: string;
  description?: string;
  recommended?: boolean;
}

interface QuestionItem {
  id?: string;
  branch?: string;
  title: string;
  body: string;
  options?: OptionItem[];
  recommendation: string;
}

interface SettledItem {
  topic: string;
  decision: string;
}

interface GrillingPayload {
  title?: string;
  round?: number | string;
  statusNote?: string;
  summary?: string;
  facts?: string[];
  settled?: SettledItem[];
  questions: QuestionItem[];
}

const TEMPLATE_TOKEN = "__GRILLING_DATA__";

function assertObject(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${label} must be a JSON object`);
  }
  return value as Record<string, unknown>;
}

function normalizeOptions(raw: unknown, label: string): OptionItem[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) {
    throw new Error(`${label} must be an array`);
  }
  return raw.map((item, idx) => {
    if (typeof item === "string") {
      const trimmed = item.trim();
      if (!trimmed) throw new Error(`${label}[${idx}] must be a non-empty string`);
      return { label: trimmed };
    }
    const opt = assertObject(item, `${label}[${idx}]`);
    if (typeof opt.label !== "string" || !opt.label.trim()) {
      throw new Error(`${label}[${idx}].label must be a non-empty string`);
    }
    const description = opt.description;
    if (description !== undefined && typeof description !== "string") {
      throw new Error(`${label}[${idx}].description must be a string`);
    }
    const recommended = opt.recommended;
    if (recommended !== undefined && typeof recommended !== "boolean") {
      throw new Error(`${label}[${idx}].recommended must be a boolean`);
    }
    return {
      label: opt.label,
      description: typeof description === "string" ? description : undefined,
      recommended: typeof recommended === "boolean" ? recommended : undefined,
    };
  });
}

function validatePayload(raw: unknown): GrillingPayload {
  const root = assertObject(raw, "payload");
  if (!Array.isArray(root.questions)) {
    throw new Error("payload.questions must be an array");
  }

  if (root.facts !== undefined) {
    if (!Array.isArray(root.facts) || root.facts.some((f) => typeof f !== "string")) {
      throw new Error("payload.facts must be an array of strings");
    }
  }

  if (root.settled !== undefined) {
    if (!Array.isArray(root.settled)) {
      throw new Error("payload.settled must be an array");
    }
    for (let i = 0; i < root.settled.length; i++) {
      const item = assertObject(root.settled[i], `settled[${i}]`);
      if (typeof item.topic !== "string" || !item.topic.trim()) {
        throw new Error(`settled[${i}].topic must be a non-empty string`);
      }
      if (typeof item.decision !== "string" || !item.decision.trim()) {
        throw new Error(`settled[${i}].decision must be a non-empty string`);
      }
    }
  }

  const questions: QuestionItem[] = [];
  for (let i = 0; i < root.questions.length; i++) {
    const q = assertObject(root.questions[i], `questions[${i}]`);
    if (typeof q.title !== "string" || !q.title.trim()) {
      throw new Error(`questions[${i}].title must be a non-empty string`);
    }
    if (typeof q.body !== "string") {
      throw new Error(`questions[${i}].body must be a string`);
    }
    if (typeof q.recommendation !== "string" || !q.recommendation.trim()) {
      throw new Error(`questions[${i}].recommendation must be a non-empty string`);
    }
    const options = normalizeOptions(q.options, `questions[${i}].options`);
    questions.push({
      id: typeof q.id === "string" && q.id.trim() ? q.id.trim() : undefined,
      branch: typeof q.branch === "string" && q.branch.trim() ? q.branch.trim() : undefined,
      title: q.title,
      body: q.body,
      options,
      recommendation: q.recommendation,
    });
  }

  return {
    title: typeof root.title === "string" ? root.title : undefined,
    round: typeof root.round === "number" || typeof root.round === "string" ? root.round : undefined,
    statusNote: typeof root.statusNote === "string" ? root.statusNote : undefined,
    summary: typeof root.summary === "string" ? root.summary : undefined,
    facts: root.facts as string[] | undefined,
    settled: root.settled as SettledItem[] | undefined,
    questions,
  };
}

function escapeJsonForScript(data: unknown): string {
  // Prevent `</script>` or HTML comment sequences in question text from closing the script block.
  return JSON.stringify(data)
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("&", "\\u0026")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
}

async function readInput(inputArg: string): Promise<string> {
  if (inputArg === "-") {
    return new Response(Bun.stdin.stream()).text();
  }
  return readFile(resolve(inputArg), "utf8");
}

function estimateLines(text: string, charsPerLine: number): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  let lines = 0;
  for (const rawLine of trimmed.split(/\r?\n/)) {
    lines += Math.max(1, Math.ceil(rawLine.length / charsPerLine));
  }
  return lines;
}

function estimateMarkdownHeight(text: string, charsPerLine: number): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  const blocks = trimmed.split(/\n{2,}/);
  let height = 0;
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    if (block.startsWith("```")) {
      // Strip opening/closing fence lines and add pre padding/margin.
      const codeLines = Math.max(1, block.split("\n").length - 2);
      height += codeLines * 18 + 24;
    } else {
      height += estimateLines(block, charsPerLine) * 20;
    }
    if (i > 0) height += 6;
  }
  return height;
}

/**
 * Estimate desktop (728px) content height in CSS pixels, clamped to T3 Code's
 * html_render height range [80, 2000].
 */
function estimateHeight(payload: GrillingPayload): number {
  let total = 16; // T3 outer gutter

  // 1. Round overview card
  let overview = 56;
  if (payload.summary) {
    overview += 10 + estimateMarkdownHeight(payload.summary, 82);
  }
  const facts = payload.facts ?? [];
  if (facts.length > 0) {
    overview += 44;
    for (const fact of facts) {
      overview += estimateLines(fact, 80) * 20 + 6;
    }
  }
  const settled = payload.settled ?? [];
  if (settled.length > 0) {
    overview += 42;
    const isExpanded = settled.length <= 4 || payload.questions.length === 0;
    if (isExpanded) {
      for (const item of settled) {
        overview += estimateLines(`${item.topic}: ${item.decision}`, 78) * 20 + 6;
      }
    }
  }
  total += overview;

  // 2. Question cards
  if (payload.questions.length > 0) {
    total += 16;
    for (let i = 0; i < payload.questions.length; i++) {
      const q = payload.questions[i];
      if (i > 0) total += 12;
      let card = 172; // padding, topbar, rec label, inline input, internal gaps
      card += estimateMarkdownHeight(q.body, 80);
      if (q.options && q.options.length > 0) {
        card += 12;
        for (const opt of q.options) {
          let optH = 34;
          if (opt.description) {
            optH += estimateLines(opt.description, 74) * 18 + 2;
          }
          card += optH + 6;
        }
      }
      card += estimateMarkdownHeight(q.recommendation, 76);
      total += card;
    }
  }

  // 3. Bottom follow-up prompt card
  total += 16;
  const promptLines = payload.questions.length > 0 ? 5 + payload.questions.length * 2 : 3;
  const promptAreaHeight = Math.min(Math.max(promptLines * 18 + 28, 110), 440);
  total += 140 + promptAreaHeight;

  return Math.min(Math.max(Math.round(total), 80), 2000);
}

async function main(): Promise<void> {
  const [inputArg, outputArg] = Bun.argv.slice(2);
  if (!inputArg || !outputArg) {
    console.error("Usage: bun scripts/render.ts <data.json | -> <output.html>");
    process.exit(1);
  }

  const rawText = await readInput(inputArg);
  const parsed: unknown = JSON.parse(rawText);
  const payload = validatePayload(parsed);

  const templatePath = join(import.meta.dir, "..", "assets", "template.html");
  const template = await readFile(templatePath, "utf8");
  if (!template.includes(TEMPLATE_TOKEN)) {
    throw new Error(`Template ${templatePath} is missing ${TEMPLATE_TOKEN}`);
  }

  const fallbackTitle =
    payload.round !== undefined && payload.round !== null ? `Grilling — Round ${payload.round}` : "Grilling";
  const rawTitle = payload.title?.trim() || fallbackTitle;
  const title = rawTitle.replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const html = template
    .replace("<title>Grilling</title>", `<title>${title}</title>`)
    .replace(TEMPLATE_TOKEN, () => escapeJsonForScript(payload));

  const outPath = resolve(outputArg);
  await mkdir(dirname(outPath), { recursive: true });
  await writeFile(outPath, html, "utf8");
  console.log(`path: ${outPath}`);
  console.log(`height: ${estimateHeight(payload)}`);
}

await main();
