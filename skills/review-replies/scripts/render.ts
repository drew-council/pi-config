#!/usr/bin/env bun
/**
 * Render a review-replies JSON payload into the self-contained HTML template.
 *
 * Usage:
 *   bun scripts/render.ts <data.json | -> <output.html>
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

interface ReplyItem {
  author: string;
  body: string;
  createdAt?: string;
  isBot?: boolean;
}

interface CommentItem {
  id?: string;
  location?: string;
  url?: string;
  author: string;
  isBot?: boolean;
  createdAt?: string;
  body: string;
  replies?: ReplyItem[];
  codeChange?: string | null;
  draftReply: string;
  recommendedAction?: "deny" | "reply" | "resolve";
  canResolve?: boolean;
}

interface PrGroup {
  number?: number | string;
  title?: string;
  branch?: string;
  url?: string;
  comments: CommentItem[];
}

interface OverallChangeItem {
  pr?: string;
  location?: string;
  description: string;
}

interface ReviewPayload {
  title?: string;
  statusNote?: string;
  overallChanges?: {
    summary?: string;
    items?: OverallChangeItem[];
    notes?: string[];
  };
  prs: PrGroup[];
}

const TEMPLATE_TOKEN = "__REVIEW_DATA__";
const ACTIONS = new Set(["deny", "reply", "resolve"]);

function assertObject(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${label} must be a JSON object`);
  }
  return value as Record<string, unknown>;
}

function validatePayload(raw: unknown): ReviewPayload {
  const root = assertObject(raw, "payload");
  if (!Array.isArray(root.prs)) {
    throw new Error("payload.prs must be an array");
  }
  for (let i = 0; i < root.prs.length; i++) {
    const pr = assertObject(root.prs[i], `prs[${i}]`);
    if (!Array.isArray(pr.comments)) {
      throw new Error(`prs[${i}].comments must be an array`);
    }
    for (let j = 0; j < pr.comments.length; j++) {
      const comment = assertObject(pr.comments[j], `prs[${i}].comments[${j}]`);
      if (typeof comment.author !== "string" || !comment.author.trim()) {
        throw new Error(`prs[${i}].comments[${j}].author must be a non-empty string`);
      }
      if (typeof comment.body !== "string") {
        throw new Error(`prs[${i}].comments[${j}].body must be a string`);
      }
      if (typeof comment.draftReply !== "string") {
        throw new Error(`prs[${i}].comments[${j}].draftReply must be a string`);
      }
      if (
        comment.recommendedAction !== undefined &&
        (typeof comment.recommendedAction !== "string" || !ACTIONS.has(comment.recommendedAction))
      ) {
        throw new Error(`prs[${i}].comments[${j}].recommendedAction must be deny, reply, or resolve`);
      }
    }
  }
  return root as unknown as ReviewPayload;
}

function escapeJsonForScript(data: unknown): string {
  // Prevent `</script>` or HTML comment sequences in comment text from closing the script block.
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
function estimateHeight(payload: ReviewPayload): number {
  let total = 16; // T3 outer gutter

  // 1. Planned code changes card
  const overall = payload.overallChanges;
  const changeItems = overall?.items ?? [];
  const changeNotes = overall?.notes ?? [];
  let changesHeight = 64;
  if (overall?.summary) {
    changesHeight += estimateMarkdownHeight(overall.summary, 82) + 10;
  }
  if (changeItems.length > 0) {
    for (const item of changeItems) {
      const combined = [item.pr, item.location, item.description].filter(Boolean).join(" ");
      changesHeight += estimateLines(combined, 76) * 20 + 7;
    }
  } else if (!overall?.summary) {
    changesHeight += 22;
  }
  if (changeNotes.length > 0) {
    changesHeight += 22;
    for (const note of changeNotes) {
      changesHeight += estimateLines(note, 86) * 19 + 4;
    }
  }
  total += changesHeight;

  // 2. PR groups and comment cards
  let totalComments = 0;
  for (const pr of payload.prs) {
    total += 18; // gap between sections
    if (pr.number !== undefined || pr.title || pr.branch) {
      total += 28 + 12;
    }
    if (pr.comments.length === 0) {
      total += 56;
      continue;
    }
    for (let i = 0; i < pr.comments.length; i++) {
      const c = pr.comments[i];
      totalComments++;
      if (i > 0) total += 12;
      let card = 186; // padding, topbar, draft label, feedback box, internal gaps
      card += 22 + estimateMarkdownHeight(c.body, 78);
      if (c.replies && c.replies.length > 0) {
        card += 16;
        for (const r of c.replies) {
          card += 22 + estimateMarkdownHeight(r.body, 74) + 8;
        }
      }
      card += estimateMarkdownHeight(c.draftReply, 76);
      if (c.codeChange) {
        card += 20 + estimateLines(`Code edit: ${c.codeChange}`, 74) * 19;
      }
      total += card;
    }
  }

  // 3. Bottom follow-up prompt card
  total += 18;
  const promptLines = 4 + payload.prs.length * 2 + totalComments * 2;
  const promptAreaHeight = Math.min(Math.max(promptLines * 18 + 28, 110), 440);
  total += 144 + promptAreaHeight;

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

  const title = payload.title ? payload.title.replaceAll("<", "&lt;").replaceAll(">", "&gt;") : "Review replies";
  const html = template
    .replace("<title>Review replies</title>", `<title>${title}</title>`)
    .replace(TEMPLATE_TOKEN, () => escapeJsonForScript(payload));

  const outPath = resolve(outputArg);
  await mkdir(dirname(outPath), { recursive: true });
  await writeFile(outPath, html, "utf8");
  console.log(`path: ${outPath}`);
  console.log(`height: ${estimateHeight(payload)}`);
}

await main();
