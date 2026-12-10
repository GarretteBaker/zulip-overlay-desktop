// The text side of meetings: how a Google Meet transcript is written down,
// how passages are censored out of it, and what the version that may leave
// this computer consists of. Nothing here reads the network or a model.
// The file names and formats are those the meetings have always been kept
// in under ~/.local/share/sri/meetings, so earlier meetings stay readable.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

// Something that went wrong, said in words fit to show: never a transcript,
// a credential or a service's raw reply.
export class MeetingError extends Error {}

export function sha(text: string): string {
  return crypto.createHash("sha256").update(text).digest("hex");
}

// Written whole or not at all, and readable by this user only.
export function privateWrite(file: string, text: string): void {
  const directory = path.dirname(file);
  fs.mkdirSync(directory, {recursive: true, mode: 0o700});
  fs.chmodSync(directory, 0o700);
  const temporary = path.join(
    directory,
    `.${path.basename(file)}.${crypto.randomUUID()}`,
  );
  try {
    const descriptor = fs.openSync(temporary, "wx", 0o600);
    try {
      fs.writeFileSync(descriptor, text);
      fs.fsyncSync(descriptor);
    } finally {
      fs.closeSync(descriptor);
    }

    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, {force: true});
  }
}

export function pretty(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

// Meet names its documents "<event title> - 2026/10/22 11:00 PDT -
// Transcript" (or "- Notes by Gemini").
const titleSuffix =
  / - \d{4}\/\d{2}\/\d{2} \d{1,2}:\d{2} [+\-0-9A-Z]+(?: - (?:Transcript|Notes by Gemini))?$/v;

export function cleanTitle(name: string): string {
  const title = name.replace(titleSuffix, "").trim();
  return title === "" ? "Untitled meeting" : title;
}

export function slug(text: string): string {
  const made = text
    .toLowerCase()
    .replaceAll(/[^0-9a-z]+/gv, "-")
    .replace(/^-/v, "")
    .replace(/-$/v, "")
    .slice(0, 60);
  return made === "" ? "meeting" : made;
}

// Where a line may end: a line feed, a vertical tab, a form feed, a
// carriage return, the three old separator controls, the next-line
// character, and Unicode's line and paragraph separators.
const lineEnds = new Set(
  [10, 11, 12, 13, 28, 29, 30, 133, 8232, 8233].map((code) =>
    String.fromCodePoint(code),
  ),
);

// The lines of a text wherever a line may end, with their endings kept, so
// that joining them gives the text back.
export function linesWithEnds(text: string): string[] {
  const found: string[] = [];
  let start = 0;
  let at = 0;
  while (at < text.length) {
    if (lineEnds.has(text[at]!)) {
      at += text[at] === "\r" && text[at + 1] === "\n" ? 1 : 0;
      found.push(text.slice(start, at + 1));
      start = at + 1;
    }

    at += 1;
  }

  if (start < text.length) {
    found.push(text.slice(start));
  }

  return found;
}

export function lines(text: string): string[] {
  return linesWithEnds(text).map((line) => {
    if (line.endsWith("\r\n")) {
      return line.slice(0, -2);
    }

    return lineEnds.has(line.at(-1) ?? "") ? line.slice(0, -1) : line;
  });
}

// Parts of at most `limit` characters that together are the whole text,
// each ending at the end of a line.
export function chunks(text: string, limit = 24_000): string[] {
  const parts: string[] = [];
  let current = "";
  for (const line of linesWithEnds(text)) {
    if (current !== "" && current.length + line.length > limit) {
      parts.push(current);
      current = "";
    }

    current += line;
  }

  if (current !== "") {
    parts.push(current);
  }

  return parts;
}

// One thing said in a meeting, as Meet reports it.
export type TranscriptEntry = {
  participant?: string | undefined;
  text?: string | undefined;
  startTime: string;
};

// A transcript as Markdown: who was there, then one line for each turn, a
// turn being everything one person said before someone else spoke.
export function renderTranscript(
  meeting: {title: string; start: string; participants: string[]},
  entries: TranscriptEntry[],
  names: ReadonlyMap<string, string>,
): string {
  const start = new Date(meeting.start).getTime();
  const turns: Array<{at: string; who: string; said: string[]}> = [];
  for (const entry of entries) {
    const who = names.get(entry.participant ?? "") ?? "Unknown";
    const said = (entry.text ?? "").trim();
    if (said === "") {
      continue;
    }

    const last = turns.at(-1);

    if (last?.who === who) {
      last.said.push(said);
      continue;
    }

    const offset = Math.max(
      0,
      Math.trunc((new Date(entry.startTime).getTime() - start) / 1000),
    );
    const two = (part: number): string => String(part).padStart(2, "0");
    turns.push({
      at: `${Math.floor(offset / 3600)}:${two(Math.floor(offset / 60) % 60)}:${two(offset % 60)}`,
      who,
      said: [said],
    });
  }

  return [
    `# ${meeting.title}`,
    "",
    `- Date: ${meeting.start.slice(0, 16).replace("T", " ")} UTC`,
    `- Participants: ${meeting.participants.join(", ")}`,
    "- Source: Google Meet transcript (machine transcription, verbatim). Local copy; not for publication.",
    "",
    ...turns.map(
      (turn) => `**${turn.who}** [${turn.at}]: ${turn.said.join(" ")}\n`,
    ),
  ].join("\n");
}

// A passage marked in a transcript, and what is done with it: taken out,
// taken out with the whole turn it is in, or kept after all. `proposed` is
// what was to be done before a person chose to keep it.
export type Flag = {
  id: number | string; // Its name in the record; earlier ones were not numbers
  quote: string;
  category: string;
  action: "remove" | "remove-turn" | "keep";
  proposed?: "remove" | "remove-turn" | undefined;
  by?: string | undefined;
};

// A turn: "**Name** [0:01:02]: " and what was said.
export const turnLine =
  /^(?<head>\*\*[^*]+\*\* \[[0-9:]+\]: )(?<said>[^\n]*)$/v;

// The transcript with every marked passage that is not kept taken out.
// Passages must be in the transcript word for word, so that a misquote
// fails loudly instead of leaving the passage in. Whole turns go first; a
// passage inside a turn already gone is then simply gone.
export function redact(
  transcript: string,
  flags: Flag[],
): {text: string; applied: Array<number | string>} {
  const active = flags.filter((flag) => flag.action !== "keep");
  const missing = active
    .filter((flag) => flag.quote === "" || !transcript.includes(flag.quote))
    .map((flag) => flag.id);
  if (missing.length > 0) {
    throw new MeetingError(
      `Marked passages ${missing.join(", ")} are not in the transcript word for word.`,
    );
  }

  let turns = transcript.split("\n");
  for (const flag of active) {
    if (flag.action === "remove-turn") {
      turns = turns.map((line) =>
        line.includes(flag.quote)
          ? line.replace(
              turnLine,
              (_all, head: string) => `${head}[turn removed: ${flag.category}]`,
            )
          : line,
      );
    }
  }

  let text = turns.join("\n");
  for (const flag of active) {
    if (flag.action === "remove") {
      text = text.replaceAll(flag.quote, () => `[removed: ${flag.category}]`);
    }
  }

  return {text, applied: active.map((flag) => flag.id)};
}

export const localNote = "Local copy; not for publication.";
export const draftBanner = "> **Draft — awaiting human review";
export const proposedWrapper = "> Draft — awaiting human review.\n\n";

// A draft summary as it stands once a person has approved it: without the
// lines that called it a draft, and saying who reviewed it.
export function reviewedSummary(summary: string, reviewer: string): string {
  const kept = lines(summary);
  while (
    kept.length > 0 &&
    (kept[0]!.trim() === "" || kept[0]!.startsWith(draftBanner))
  ) {
    kept.shift();
  }

  while (kept.length > 0 && kept.at(-1)!.trim() === "") {
    kept.pop();
  }

  if (kept.at(-1)?.startsWith("AI-written")) {
    kept.pop();
  }

  const text = kept
    .join("\n")
    .replace(
      "- Status: Draft for SRI; awaiting approval.",
      () => `- Status: Approved for SRI by ${reviewer}.`,
    );
  return `${text.trimEnd()}\n\nAI-written summary of a redacted transcript, reviewed by ${reviewer}.\n`;
}

// The text that may leave this computer: the reviewed summary, then the
// censored transcript without its title line, which the summary carries.
export function publicationText(summary: string, redacted: string): string {
  const cut = redacted.indexOf("\n");
  return `${summary.trimEnd()}\n\n## Transcript (redacted)\n${cut === -1 ? "" : redacted.slice(cut + 1)}`;
}
