/* eslint-disable @typescript-eslint/naming-convention -- the records on disk keep the names they have always had */
// Meetings: Google Meet transcripts brought onto this computer, prepared by
// a model, reviewed by the person, and only then, if they say so, saved
// somewhere else. Everything is kept under ~/.local/share/sri/meetings, one
// folder a meeting, readable by this user only:
//
//   transcript.md           what was said, verbatim; never leaves
//   preparation.json        what the model prepared, and of which files
//   flags.proposed.json     passages the model would censor
//   transcript.proposed.md  the transcript without them
//   summary.draft.md        notes written from that censored transcript
//   summary.edited.md       the person's edit of those notes
//   summary.private.md      notes of a meeting that stays private
//   summary.longer.md       the notes as they were before being shortened
//   brief.json              the notes in brief, and of which notes
//   research.json           the person's word on whether it is research
//   flags.json, transcript.redacted.md, summary.md
//                           the same three once a person has decided
//   review-progress.json    who approved exactly which version
//   drive-publication.json  the receipt of a save to Drive
//
// A research meeting is censored, and only its censored version, approved
// as exactly the text it then is, can be saved to Drive or added to SRI.
// Any other meeting stays as private notes.

import fs from "node:fs";
import path from "node:path";

import {z} from "zod";

import {
  type SriBrief,
  type SriMeeting,
  type SriMeetingNotes,
  type SriMeetingTranscript,
  type SriMeetings,
  sriBriefSchema,
} from "../common/sri.ts";

import type {Google} from "./sri-meetings-google.ts";
import {
  type Model,
  briefOf,
  briefWay,
  censoredDraft,
  inTurn,
  privateNotes,
  researchProposal,
  shorterNotes,
  tidyBrief,
} from "./sri-meetings-prepare.ts";
import {
  type Flag,
  MeetingError,
  localNote,
  pretty,
  privateWrite,
  proposedWrapper,
  publicationText,
  redact,
  renderTranscript,
  reviewedSummary,
  sha,
  slug,
  turnLine,
} from "./sri-meetings-text.ts";

const closed = new Set(["published", "done", "skipped"]);
const decided = ["flags.json", "transcript.redacted.md", "summary.md"] as const;
const maxFile = 8 * 1024 * 1024;
const maxAttempts = 3;
const lookBack = 14 * 24 * 60 * 60 * 1000;

const entrySchema = z.looseObject({
  status: z.string().optional(),
  folder: z.string().optional(),
  title: z.string().optional(),
  start: z.string().optional(),
});
type Entry = z.infer<typeof entrySchema>;
const flagSchema = z.looseObject({
  id: z.union([z.number(), z.string()]),
  quote: z.string(),
  category: z.string(),
  action: z.enum(["remove", "remove-turn", "keep"]),
  proposed: z.enum(["remove", "remove-turn"]).optional(),
});
const loose = z.record(z.string(), z.unknown());

type Research = SriMeeting["research"];

// A meeting's notes as they stand, with what is needed to act on them.
type Snapshot = {
  id: string;
  entry: Entry;
  folder: string;
  title: string;
  start: string;
  research: Research;
  // Which files are shown: those a person decided on, the model's
  // proposals, or the private notes.
  source: "decided" | "proposed" | "private";
  summary: string;
  transcript: string;
  flags: Flag[];
  hashes: {summary: string; transcript: string; flags: string};
  digest: string;
  approvable: boolean;
  approved: boolean;
  reviewer: string;
  reason: string;
  progress: Record<string, unknown>;
  receipt: Record<string, unknown>;
  driveUrl: string | null;
  sriUrl: string | null;
};

// Links read from local files are shown only if they lead where such a
// link should: a Google document, or the SRI repository.
function safeLink(value: unknown, kind: "drive" | "sri"): string | null {
  if (typeof value !== "string" || hasControls(value)) {
    return null;
  }

  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }

  if (
    url.protocol !== "https:" ||
    url.username !== "" ||
    url.password !== "" ||
    url.port !== ""
  ) {
    return null;
  }

  return (kind === "drive" &&
    ["docs.google.com", "drive.google.com"].includes(url.hostname)) ||
    (kind === "sri" &&
      url.hostname === "github.com" &&
      url.pathname.startsWith("/iliad-team/sri/"))
    ? value
    : null;
}

function driveId(url: string): string {
  const parsed = new URL(url);
  const id =
    /\/(?:document\/)?d\/(?<id>[\w\-]+)(?:\/|$)/v.exec(parsed.pathname)?.groups
      ?.id ??
    parsed.searchParams.get("id") ??
    "";
  if (!/^[\w\-]+$/v.test(id)) {
    throw new MeetingError("Drive returned no valid document identifier.");
  }

  return id;
}

// The first of these that is a string with something in it; "" if none is.
const first = (...values: unknown[]): string =>
  values.find(
    (value): value is string => typeof value === "string" && value !== "",
  ) ?? "";

// Whether a text has a control character in it, which a name or a link
// never should.
const hasControls = (value: string): boolean =>
  [...value].some((character) => (character.codePointAt(0) ?? 0) < 32);

// By code point, so that the order is the same on every computer.
const inOrder = (one: string, other: string): number =>
  one < other ? -1 : Number(one > other);

const text = (value: unknown): string =>
  typeof value === "string" ? value : "";

export type MeetingsOptions = {
  home: string;
  settingsFile: string; // Remembers the name approvals are made under
  google: Google;
  model: Model;
  // Puts a document into the SRI library and says which artifact it became.
  addArtifact: (title: string, markdown: string) => string;
  hasArtifact: (id: string) => boolean;
  changed?: () => void; // Something changed without the window asking
  ready?: (meeting: SriMeeting) => void; // A new meeting is ready to review
  now?: () => number;
  // Whether the notes of meetings are written in brief in the background;
  // they are unless this is false.
  briefs?: boolean;
};

export class Meetings {
  private readonly root: string;
  private readonly stateFile: string;
  private readonly seenFile: string;
  private readonly options: MeetingsOptions;
  private queue: Promise<unknown> = Promise.resolve();
  private checking: Promise<void> | undefined;
  private working: Promise<void> | undefined;
  private problem = ""; // Why the last look at Google failed, if it did
  private name: string | undefined; // The name approvals are made under
  // Briefs: the meetings whose brief the window asked for, the one being
  // written, the notes (by their hash) of which the model gave none, and
  // when a meeting's notes were last changed here.
  private readonly briefWanted = new Set<string>();
  private readonly briefAnew = new Set<string>(); // Asked for by a person
  private briefing: string | undefined;
  private readonly briefFailed = new Map<string, string>();
  private readonly edited = new Map<string, number>();

  constructor(options: MeetingsOptions) {
    this.options = options;
    this.root = path.join(options.home, ".local", "share", "sri", "meetings");
    this.stateFile = path.join(this.root, "state.json");
    this.seenFile = path.join(this.root, "seen.json");
  }

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }

  // One change at a time, in the order asked for.
  private async exclusive<Result>(
    change: () => Result | Promise<Result>,
  ): Promise<Result> {
    const result = this.queue.then(change);
    this.queue = result.catch(() => undefined);
    return result;
  }

  private state(): Record<string, unknown> {
    if (!fs.existsSync(this.stateFile)) {
      return {};
    }

    try {
      return loose.parse(JSON.parse(fs.readFileSync(this.stateFile, "utf8")));
    } catch {
      throw new MeetingError("The local record of meetings is unreadable.");
    }
  }

  // Merges changes into one meeting's entry, leaving every other entry,
  // and everything else in this one, as it is.
  private change(
    id: string,
    changes: Record<string, unknown>,
    without: string[] = [],
  ): void {
    const state = this.state();
    const entry = Object.hasOwn(state, id)
      ? entrySchema.safeParse(state[id]).data
      : undefined;
    if (entry === undefined) {
      throw new MeetingError("Meeting not found.");
    }

    const next: Record<string, unknown> = {...entry, ...changes};
    for (const key of without) {
      delete next[key];
    }

    state[id] = next;
    privateWrite(this.stateFile, pretty(state));
  }

  // A path inside the meetings folder, reached without any symbolic link.
  private confined(target: string): string {
    const relative = path.relative(this.root, path.resolve(target));
    if (relative.startsWith("..") || path.isAbsolute(relative)) {
      throw new MeetingError("That is outside the local meetings folder.");
    }

    let cursor = this.root;
    for (const part of ["", ...relative.split(path.sep).filter(Boolean)]) {
      cursor = path.join(cursor, part);
      if (fs.lstatSync(cursor, {throwIfNoEntry: false})?.isSymbolicLink()) {
        throw new MeetingError(
          "Symbolic links are not supported in the meetings folder.",
        );
      }
    }

    return path.join(this.root, relative);
  }

  private has(folder: string, name: string): boolean {
    return (
      fs
        .statSync(this.confined(path.join(folder, name)), {
          throwIfNoEntry: false,
        })
        ?.isFile() ?? false
    );
  }

  // A file's text with its line ends as plain "\n"; "" if there is none.
  private read(folder: string, name: string): string {
    const file = this.confined(path.join(folder, name));
    const stat = fs.statSync(file, {throwIfNoEntry: false});
    if (!stat?.isFile()) {
      return "";
    }

    if (stat.size > maxFile) {
      throw new MeetingError("A meeting file is too large to show.");
    }

    return fs.readFileSync(file, "utf8").replaceAll(/\r\n?/gv, "\n");
  }

  private json(folder: string, name: string): Record<string, unknown> {
    const content = this.read(folder, name);
    if (content === "") {
      return {};
    }

    try {
      return loose.parse(JSON.parse(content));
    } catch {
      throw new MeetingError(
        `The local file ${name} of this meeting is invalid.`,
      );
    }
  }

  private write(folder: string, name: string, content: string): void {
    privateWrite(this.confined(path.join(folder, name)), content);
  }

  private meeting(id: string): {
    entry: Entry;
    folder: string;
    metadata: Record<string, unknown>;
  } {
    const state = this.state();
    const entry = Object.hasOwn(state, id)
      ? entrySchema.safeParse(state[id]).data
      : undefined;
    if (entry === undefined) {
      throw new MeetingError("Meeting not found.");
    }

    const folder = this.confined(path.resolve(this.root, entry.folder ?? ""));
    if (
      folder === this.root ||
      !fs.statSync(folder, {throwIfNoEntry: false})?.isDirectory()
    ) {
      throw new MeetingError("This meeting's local folder is unavailable.");
    }

    return {entry, folder, metadata: this.json(folder, "meeting.json")};
  }

  // Whether this is a research meeting: the person's choice, or failing
  // one the model's proposal, or not known.
  private research(folder: string): Research {
    const unset: Research = {value: null, by: null, reason: ""};
    try {
      const choice = this.json(folder, "research.json").research;
      if (typeof choice === "boolean") {
        return {value: choice, by: "person", reason: ""};
      }

      const manifest = this.json(folder, "preparation.json");
      return typeof manifest.research === "boolean"
        ? {
            value: manifest.research,
            by: "model",
            reason: text(manifest.research_reason).slice(0, 200),
          }
        : unset;
    } catch {
      return unset;
    }
  }

  // Whether the model's censored version is all there, exactly as the
  // model left it.
  private prepared(folder: string): boolean {
    const manifest = this.json(folder, "preparation.json");
    return (
      manifest.version === 1 &&
      manifest.status === "ready" &&
      [
        ["raw_sha256", "transcript.md"],
        ["flags_sha256", "flags.proposed.json"],
        ["summary_sha256", "summary.draft.md"],
        ["proposed_sha256", "transcript.proposed.md"],
      ].every(
        ([key, name]) =>
          this.has(folder, name!) &&
          sha(this.read(folder, name!)) === manifest[key!],
      )
    );
  }

  // Why the files a person decided on cannot be published as they are;
  // undefined if they can. The order they were written in matters: the
  // censored transcript after its passages were chosen, and the notes
  // after the censored transcript they must be written from.
  private unpublishable(folder: string): string | undefined {
    const [flags, redacted, summary] = decided.map((name) =>
      fs.statSync(this.confined(path.join(folder, name)), {
        throwIfNoEntry: false,
        bigint: true,
      }),
    );
    if (!redacted) {
      return "There is no censored transcript yet.";
    }

    if (!flags || flags.mtimeNs > redacted.mtimeNs) {
      return "The censored passages changed after the transcript was censored.";
    }

    return !summary || summary.mtimeNs < redacted.mtimeNs
      ? "The notes are missing or older than the censored transcript."
      : undefined;
  }

  private snapshot(id: string): Snapshot {
    const {entry, folder, metadata} = this.meeting(id);
    const research = this.research(folder);
    const progress = this.json(folder, "review-progress.json");
    const receipt = this.json(folder, "drive-publication.json");
    const common = {
      id,
      entry,
      folder,
      research,
      title: first(entry.title, metadata.title, "Untitled meeting"),
      start: first(entry.start, metadata.start),
      progress,
      receipt,
    };
    const own = this.read(folder, "summary.private.md");
    if (own !== "" && research.value === false) {
      const hashes = {summary: sha(own), transcript: sha(""), flags: sha("")};
      return {
        ...common,
        source: "private",
        summary: own,
        transcript: "",
        flags: [],
        hashes,
        digest: sha(`private ${hashes.summary}`),
        approvable: false,
        approved: false,
        reviewer: "",
        reason: "",
        driveUrl: null,
        sriUrl: null,
      };
    }

    const proposed = decided.every(
      (name) => !fs.existsSync(this.confined(path.join(folder, name))),
    );
    const names = proposed
      ? {
          summary: this.has(folder, "summary.edited.md")
            ? "summary.edited.md"
            : "summary.draft.md",
          transcript: "transcript.proposed.md",
          flags: "flags.proposed.json",
        }
      : {
          summary: "summary.md",
          transcript: "transcript.redacted.md",
          flags: "flags.json",
        };
    const values = {
      summary: this.read(folder, names.summary),
      transcript: this.read(folder, names.transcript),
      flags: this.read(folder, names.flags),
    };
    let flags: Flag[] = [];
    if (values.flags !== "") {
      try {
        flags = z.array(flagSchema).parse(JSON.parse(values.flags));
      } catch {
        throw new MeetingError(
          "This meeting's censored passages are unreadable.",
        );
      }
    }

    const hashes = {
      summary: sha(values.summary),
      transcript: sha(values.transcript),
      flags: sha(values.flags),
    };
    // Exactly the name earlier approvals were recorded under.
    const digest = sha(
      `{"flags": "${hashes.flags}", "source": "${proposed ? "proposed" : "canonical"}", "summary": "${hashes.summary}", "transcript": "${hashes.transcript}", "variant": "redacted"}`,
    );
    let reason = "";
    if (
      values.summary === "" ||
      values.transcript === "" ||
      Object.values(names).some((name) => !this.has(folder, name))
    ) {
      reason =
        "This version needs notes, a censored transcript and its censored passages before it can be approved.";
    } else if (proposed) {
      reason = this.prepared(folder)
        ? ""
        : "The prepared files changed or are incomplete, so this version cannot be approved.";
    } else {
      reason = this.unpublishable(folder) ?? "";
    }

    let approved = false;
    let reviewer = "";
    if (reason === "" && !proposed) {
      const record = loose.safeParse(
        loose.safeParse(progress.dashboard_approvals).data?.redacted,
      ).data;
      const saved = loose.safeParse(progress.approved_sha256).data;
      const {pending} = progress;
      if (record?.digest === digest && text(record.reviewer) !== "") {
        approved = true;
        reviewer = text(record.reviewer);
      } else if (
        saved !== undefined &&
        text(progress.approved_by) !== "" &&
        !(Array.isArray(pending) ? pending.length > 0 : Boolean(pending)) &&
        saved["summary.md"] === hashes.summary &&
        saved["transcript.redacted.md"] === hashes.transcript &&
        (!("flags.json" in saved) || saved["flags.json"] === hashes.flags)
      ) {
        // An approval from before privacy choices were recorded with it.
        approved = true;
        reviewer = text(progress.approved_by);
      }
    }

    return {
      ...common,
      source: proposed ? "proposed" : "decided",
      summary: values.summary,
      transcript: values.transcript,
      flags,
      hashes,
      digest,
      approvable: reason === "" && !approved,
      approved,
      reviewer,
      reason,
      driveUrl: safeLink(
        receipt.url ?? progress.drive_url ?? entry.drive_url,
        "drive",
      ),
      sriUrl: safeLink(progress.sri_url ?? entry.sri_url, "sri"),
    };
  }

  // The snapshot, if it is still the version the window showed.
  private current(id: string, digest: string): Snapshot {
    const snapshot = this.snapshot(id);
    if (snapshot.digest !== digest) {
      throw new MeetingError("This version changed. Open the meeting again.");
    }

    return snapshot;
  }

  // Writes notes in place of those of `snapshot`, in the file its kind of
  // version keeps them in, and gives them as they then are.
  private saveNotesNow(snapshot: Snapshot, summary: string): SriMeetingNotes {
    if (snapshot.source === "proposed" && !this.prepared(snapshot.folder)) {
      throw new MeetingError(
        "The prepared files changed or are incomplete, so the notes were not saved.",
      );
    }

    this.write(
      snapshot.folder,
      {
        private: "summary.private.md",
        proposed: "summary.edited.md",
        decided: "summary.md",
      }[snapshot.source],
      `${summary.trimEnd()}\n`,
    );
    this.edited.set(snapshot.id, this.now());
    return this.notes(snapshot.id);
  }

  // The artifact this meeting was added to SRI as, if it is still there.
  private artifact(folder: string): {id: string; payload: string} | undefined {
    const record = this.json(folder, "artifact-publication.json");
    const id = text(record.artifact);
    return id !== "" && this.options.hasArtifact(id)
      ? {id, payload: text(record.payload_sha256)}
      : undefined;
  }

  // Whether a version has been saved somewhere, or may have been, after
  // which what it censors can no longer be changed here. A save that
  // failed before anything was sent does not count.
  private saved(snapshot: Snapshot): boolean {
    return (
      (Object.keys(snapshot.receipt).length > 0 &&
        snapshot.receipt.status !== "not_uploaded") ||
      this.artifact(snapshot.folder) !== undefined
    );
  }

  // The name approvals are made under: the one last used, or failing
  // that the one on the latest approval found.
  private reviewer(): string {
    this.name ??= this.lastReviewer();
    return this.name;
  }

  private lastReviewer(): string {
    try {
      const saved = text(
        loose.parse(
          JSON.parse(fs.readFileSync(this.options.settingsFile, "utf8")),
        ).reviewer,
      );
      if (saved !== "") {
        return saved;
      }
    } catch {
      // No name remembered yet.
    }

    let latest = {at: "", by: ""};
    for (const entry of Object.values(this.state())) {
      try {
        const folder = this.confined(
          path.resolve(this.root, text(entrySchema.parse(entry).folder)),
        );
        const progress = this.json(folder, "review-progress.json");
        const at = text(progress.approved_at);
        if (text(progress.approved_by) !== "" && at > latest.at) {
          latest = {at, by: text(progress.approved_by)};
        }
      } catch {
        // A meeting that cannot be read has no approval to offer.
      }
    }

    return latest.by;
  }

  private shown(snapshot: Snapshot): SriMeetingNotes {
    const shared = snapshot.source !== "private";
    return {
      id: snapshot.id,
      summary: snapshot.summary,
      digest: snapshot.digest,
      shared: shared && snapshot.research.value !== false,
      draft: snapshot.source === "proposed",
      approved: snapshot.approved,
      approvable: snapshot.approvable,
      reason: snapshot.reason,
      reviewer: snapshot.approved ? snapshot.reviewer : this.reviewer(),
      locked: this.saved(snapshot),
      censored: snapshot.flags.map((flag, index) => ({
        // Which one it is, by its place: the first is 1.
        id: index + 1,
        // A whole turn is shown as who said it and what, without the marks.
        quote: flag.quote.replace(
          /^\*\*(?<who>[^*]+)\*\* /v,
          (_all, who: string) => `${who} `,
        ),
        category: flag.category,
        whole:
          (flag.action === "keep" ? flag.proposed : flag.action) ===
          "remove-turn",
        removed: flag.action !== "keep",
      })),
      driveUrl: snapshot.driveUrl,
      sriUrl: snapshot.sriUrl,
      artifactId: this.artifact(snapshot.folder)?.id ?? null,
      longer: this.has(snapshot.folder, "summary.longer.md"),
      ...this.briefOf(snapshot),
    };
  }

  // The brief kept for a meeting, whether it is of the notes as they now
  // are, and whether one is being written or about to be.
  private briefOf(
    snapshot: Snapshot,
  ): Pick<
    SriMeetingNotes,
    "brief" | "briefStale" | "briefing" | "briefEdited"
  > {
    const record = this.json(snapshot.folder, "brief.json");
    const brief = sriBriefSchema.safeParse(record.brief).data ?? null;
    return {
      brief,
      briefEdited: brief !== null && record.edited === true,
      briefStale:
        brief !== null && record.summary_sha256 !== snapshot.hashes.summary,
      briefing:
        this.briefing === snapshot.id ||
        this.briefWanted.has(snapshot.id) ||
        (this.options.briefs !== false &&
          !closed.has(text(snapshot.entry.status)) &&
          this.needsBrief(snapshot, false)),
    };
  }

  // Whether the model should write this meeting's brief: it has notes and
  // no brief of them, or one written in an earlier way (see briefWay). A
  // brief of earlier notes is written anew by itself
  // only once the notes have been left alone for ten minutes, so that
  // notes being typed into are not written in brief over and over; when
  // asked for, at once.
  private needsBrief(snapshot: Snapshot, asked: boolean): boolean {
    if (
      snapshot.summary === "" ||
      this.briefFailed.get(snapshot.id) === snapshot.hashes.summary
    ) {
      return false;
    }

    // A brief a person changed is theirs: only they have it written anew.
    if (this.briefAnew.has(snapshot.id)) {
      return true;
    }

    const record = this.json(snapshot.folder, "brief.json");
    const ours = record.way === briefWay;

    if (
      (record.edited === true &&
        sriBriefSchema.safeParse(record.brief).success) ||
      (ours && record.summary_sha256 === snapshot.hashes.summary)
    ) {
      return false;
    }

    return (
      asked ||
      !ours ||
      !sriBriefSchema.safeParse(record.brief).success ||
      this.now() - (this.edited.get(snapshot.id) ?? 0) > 10 * 60 * 1000
    );
  }

  // The meeting whose brief is to be written next: one the window asked
  // for, then those still to be dealt with, the latest first.
  private nextToBrief(): string | undefined {
    const needs = (id: string, asked: boolean): boolean => {
      try {
        return this.needsBrief(this.snapshot(id), asked);
      } catch {
        return false;
      }
    };

    for (const id of this.briefWanted) {
      if (needs(id, true)) {
        return id;
      }

      this.briefWanted.delete(id);
    }

    if (this.options.briefs === false) {
      return undefined;
    }

    return Object.entries(this.state())
      .map(([id, entry]) => ({
        id,
        entry: entrySchema.safeParse(entry).data ?? {},
      }))
      .filter(({entry}) => !closed.has(text(entry.status)))
      .toSorted((one, other) =>
        text(other.entry.start).localeCompare(text(one.entry.start)),
      )
      .find(({id}) => needs(id, false))?.id;
  }

  // Has the model write a meeting's notes in brief, from the notes alone.
  // The brief is kept with the hash of the notes it is of. Notes the model
  // gives no brief of are not tried again until they change.
  private async writeBrief(id: string): Promise<void> {
    this.briefWanted.delete(id);
    let snapshot: Snapshot;
    try {
      snapshot = this.snapshot(id);
    } catch {
      return;
    }

    const anew = this.briefAnew.delete(id);
    this.briefing = id;
    try {
      const brief = await briefOf(snapshot.summary, this.options.model);
      await this.exclusive(() => {
        // Changed by a person while the model was writing: theirs stays.
        if (!anew && this.json(snapshot.folder, "brief.json").edited === true) {
          return;
        }

        this.write(
          snapshot.folder,
          "brief.json",
          pretty({
            summary_sha256: snapshot.hashes.summary,
            written_at: new Date(this.now()).toISOString(),
            way: briefWay,
            brief,
          }),
        );
      });
    } catch {
      this.briefFailed.set(id, snapshot.hashes.summary);
    } finally {
      this.briefing = undefined;
    }

    this.options.changed?.();
  }

  // The text that may leave: read from the files themselves and checked
  // against what was approved.
  private payload(snapshot: Snapshot): string {
    if (snapshot.source !== "decided" || !snapshot.approved) {
      throw new MeetingError("Approve this exact version before saving it.");
    }

    if (snapshot.research.value !== true) {
      throw new MeetingError(
        "Only a research meeting's censored version can be saved elsewhere.",
      );
    }

    const made = publicationText(
      this.read(snapshot.folder, "summary.md"),
      this.read(snapshot.folder, "transcript.redacted.md"),
    );
    if (made !== publicationText(snapshot.summary, snapshot.transcript)) {
      throw new MeetingError("This version changed while it was being read.");
    }

    return made;
  }

  private listed(id: string, entry: unknown): SriMeeting {
    const known = entrySchema.safeParse(entry).data ?? {};
    const base = {
      id,
      title: first(known.title, "Untitled meeting"),
      start: text(known.start),
      status: first(known.status, "fetched"),
      problem:
        known.status === "preparation_failed"
          ? first(known.preparation_error, "Preparation failed.")
          : "",
    };
    try {
      const {folder, metadata} = this.meeting(id);
      return {
        ...base,
        title:
          base.title === "Untitled meeting" && text(metadata.title) !== ""
            ? text(metadata.title)
            : base.title,
        start: first(base.start, metadata.start),
        participants: z
          .array(z.string())
          .catch([])
          .parse(metadata.participants),
        research: this.research(folder),
      };
    } catch {
      return {
        ...base,
        participants: [],
        research: {value: null, by: null, reason: ""},
      };
    }
  }

  // --------------------------------------------------- fetching, preparing

  private seen(): Set<string> | undefined {
    try {
      return new Set(
        z
          .array(z.string())
          .parse(JSON.parse(fs.readFileSync(this.seenFile, "utf8"))),
      );
    } catch {
      return undefined;
    }
  }

  // Brings in transcripts Meet has finished since the last look. The very
  // first look only notes what is there already: meetings from before the
  // app took this over are not fetched or sent to a model unasked.
  private async fetchNew(): Promise<void> {
    const {google} = this.options;
    if (!google.connected()) {
      return;
    }

    const found = await google.transcripts(new Date(this.now() - lookBack));
    const seen = this.seen();
    if (seen === undefined) {
      privateWrite(
        this.seenFile,
        pretty([
          ...new Set([
            ...Object.keys(this.state()),
            ...found.map((one) => one.id),
          ]),
        ]),
      );
      return;
    }

    const fresh = found.filter(
      (one) => !seen.has(one.id) && !Object.hasOwn(this.state(), one.id),
    );
    await inTurn(fresh, async (one) => {
      const [title, {names, entries}] = await Promise.all([
        google.title(one.document),
        google.said(one),
      ]);
      const name = `${one.start.slice(0, 10)}-${slug(title)}-${one.id.split("/").at(-1)!.slice(0, 6)}`;
      const meeting = {
        id: one.id,
        record: one.record,
        title,
        start: one.start,
        folder: name,
        participants: [
          ...new Set(Array.from(names, ([, speaker]) => speaker)),
        ].toSorted(inOrder),
      };
      const folder = this.confined(path.join(this.root, name));
      this.write(
        folder,
        "transcript.md",
        renderTranscript(meeting, entries, names),
      );
      this.write(folder, "meeting.json", pretty(meeting));
      const state = this.state();
      state[one.id] = {
        status: "preparing",
        folder,
        title,
        start: one.start,
        automatic_preparation: true,
        transcript_start: one.transcriptStart,
      };
      privateWrite(this.stateFile, pretty(state));
      seen.add(one.id);
      privateWrite(this.seenFile, pretty([...seen]));
      this.options.changed?.();
    });
  }

  // The meeting to prepare next, the oldest first: one waiting to be
  // prepared, or one whose preparation failed and may be tried again.
  private nextToPrepare(): string | undefined {
    const seconds = this.now() / 1000;
    return Object.entries(this.state())
      .map(([id, entry]) => ({
        id,
        entry: entrySchema.safeParse(entry).data ?? {},
      }))
      .filter(
        ({entry}) =>
          entry.automatic_preparation === true &&
          (entry.status === "preparing" ||
            (entry.status === "preparation_failed" &&
              entry.preparation_exhausted !== true)) &&
          (typeof entry.preparation_retry_at === "number"
            ? entry.preparation_retry_at
            : 0) <= seconds,
      )
      .toSorted((one, other) =>
        text(one.entry.start).localeCompare(text(other.entry.start)),
      )[0]?.id;
  }

  // What the model has to do, one thing after another: meetings to
  // prepare first, then notes to write in brief.
  private async drain(): Promise<void> {
    const id = this.nextToPrepare();
    if (id !== undefined) {
      await this.prepare(id);
      await this.drain();
      return;
    }

    const brief = this.nextToBrief();
    if (brief !== undefined) {
      await this.writeBrief(brief);
      await this.drain();
    }
  }

  // Has the model prepare what this meeting still lacks for the kind of
  // meeting it is: the censored version of a research meeting, or the
  // notes of a private one. What a person has decided is never replaced.
  private async prepare(id: string): Promise<void> {
    let attempts = maxAttempts;
    try {
      const {entry, folder} = this.meeting(id);
      attempts = z.number().catch(0).parse(entry.preparation_attempts) + 1;
      const raw = this.read(folder, "transcript.md");
      if (raw === "") {
        throw new MeetingError(
          "The local transcript of this meeting is missing.",
        );
      }

      if (decided.some((name) => this.has(folder, name))) {
        this.change(id, {status: "reviewing"});
        return;
      }

      if (attempts > maxAttempts) {
        throw new MeetingError(
          "Preparation was interrupted too often. Try again when you want to.",
        );
      }

      this.change(id, {
        status: "preparing",
        preparation_attempts: attempts,
        preparation_exhausted: false,
      });
      const {model} = this.options;
      const proposal =
        this.research(folder).value === null
          ? await researchProposal(raw, model)
          : undefined;
      if (proposal !== undefined) {
        this.write(
          folder,
          "preparation.json",
          pretty({
            ...this.json(folder, "preparation.json"),
            research: proposal.research,
            research_reason: proposal.reason,
          }),
        );
        this.options.changed?.();
      }

      const research = this.research(folder).value;
      const censored =
        research !== false && !this.prepared(folder)
          ? await censoredDraft(raw, model)
          : undefined;
      const own =
        research === false && !this.has(folder, "summary.private.md")
          ? await privateNotes(raw, model)
          : undefined;

      // Minutes have passed: write only if nothing was decided meanwhile.
      if (
        this.read(folder, "transcript.md") !== raw ||
        decided.some((name) => this.has(folder, name))
      ) {
        this.change(id, {status: "reviewing"});
        return;
      }

      const manifest: Record<string, unknown> = {
        ...this.json(folder, "preparation.json"),
        version: 1,
        status: "ready",
        created_at: this.now() / 1000,
        raw_sha256: sha(raw),
      };
      if (censored !== undefined) {
        const proposed = proposedWrapper + censored.redacted;
        const flags = pretty(censored.flags);
        this.write(folder, "flags.proposed.json", flags);
        this.write(folder, "transcript.proposed.md", proposed);
        this.write(folder, "summary.draft.md", censored.summary);
        // An edit of an earlier draft does not belong to this one.
        if (this.has(folder, "summary.edited.md")) {
          fs.renameSync(
            this.confined(path.join(folder, "summary.edited.md")),
            this.confined(path.join(folder, "summary.edited.earlier.md")),
          );
        }

        Object.assign(manifest, {
          redacted_sha256: sha(censored.redacted),
          proposed_sha256: sha(proposed),
          flags_sha256: sha(flags),
          summary_sha256: sha(censored.summary),
        });
      }

      if (own !== undefined) {
        this.write(folder, "summary.private.md", own);
        manifest.private_sha256 = sha(own);
      }

      this.write(folder, "preparation.json", pretty(manifest));
      // A choice made while the model was working may want the other kind.
      const wanted = this.research(folder).value;
      const lacking =
        wanted === false
          ? !this.has(folder, "summary.private.md") && !this.prepared(folder)
          : !this.prepared(folder);
      const neverReady = typeof entry.prepared_at !== "number";
      this.change(
        id,
        lacking
          ? {status: "preparing", preparation_attempts: 0}
          : {
              status: "prepared",
              prepared_at: this.now() / 1000,
              preparation_attempts: 0,
              preparation_exhausted: false,
            },
        ["preparation_error", "preparation_retry_at"],
      );
      this.options.changed?.();
      if (!lacking && neverReady) {
        this.options.ready?.(this.listed(id, this.state()[id]));
      }
    } catch (error) {
      this.change(id, {
        status: "preparation_failed",
        preparation_attempts: attempts,
        preparation_error:
          error instanceof MeetingError
            ? error.message
            : "Preparation failed. Nothing of the meeting was logged.",
        preparation_exhausted: attempts >= maxAttempts,
        preparation_retry_at: this.now() / 1000 + 600 * attempts,
      });
      this.options.changed?.();
    }
  }

  // Sets a meeting to be prepared if it lacks what its kind needs.
  private want(id: string): void {
    const {entry, folder} = this.meeting(id);
    const research = this.research(folder).value;
    const censored =
      decided.some((name) => this.has(folder, name)) || this.prepared(folder);
    if (
      entry.status !== "preparing" &&
      ((research === true && !censored) ||
        (research === false &&
          !censored &&
          !this.has(folder, "summary.private.md")))
    ) {
      this.change(
        id,
        {
          status: "preparing",
          automatic_preparation: true,
          preparation_attempts: 0,
          preparation_exhausted: false,
        },
        ["preparation_error", "preparation_retry_at"],
      );
    }
  }

  // ------------------------------------------------------- for the window

  list(): SriMeeting[] {
    return Object.entries(this.state())
      .map(([id, entry]) => this.listed(id, entry))
      .toSorted((one, other) => {
        const later = other.start.localeCompare(one.start);
        return later === 0 ? other.id.localeCompare(one.id) : later;
      });
  }

  open(): SriMeetings {
    try {
      return {
        state: "ready",
        connected: this.options.google.connected(),
        meetings: this.list(),
        problem: this.problem,
      };
    } catch (error) {
      return {
        state: "error",
        message: error instanceof Error ? error.message : "Could not be read.",
      };
    }
  }

  // How many meetings are not finished with; undefined if none are kept.
  waiting(): number | undefined {
    try {
      const entries = Object.values(this.state());
      return entries.length === 0
        ? undefined
        : entries.filter(
            (entry) =>
              !closed.has(text(entrySchema.safeParse(entry).data?.status)),
          ).length;
    } catch {
      return undefined;
    }
  }

  // Looks at Google for new transcripts, then has what is waiting prepared
  // without waiting for that itself. One look at a time; a second asked
  // for meanwhile is the same look.
  async check(): Promise<void> {
    this.checking ??= (async () => {
      try {
        await this.fetchNew();
        this.problem = "";
      } catch (error) {
        this.problem =
          error instanceof MeetingError
            ? error.message
            : "New meetings could not be fetched.";
      } finally {
        this.checking = undefined;
      }
    })();
    await this.checking;
    void this.prepareWaiting();
  }

  // Prepares every meeting that is waiting for it, one after another.
  // Resolves when none is left; asked again meanwhile, it is the same run.
  async prepareWaiting(): Promise<void> {
    this.working ??= (async () => {
      try {
        await this.drain();
      } catch {
        // What could not be prepared is tried at the next look.
      } finally {
        this.working = undefined;
      }
    })();
    await this.working;
  }

  async connect(open: (url: string) => void | Promise<void>): Promise<void> {
    await this.options.google.connect(open);
    this.problem = "";
  }

  async disconnect(): Promise<void> {
    await this.options.google.disconnect();
  }

  notes(id: string): SriMeetingNotes {
    return this.shown(this.snapshot(id));
  }

  // The notes for the window that opened the meeting: a brief that is
  // wanting is written next. With `again`, one the model gave none of
  // before is tried once more.
  notesWithBrief(id: string, again = false): SriMeetingNotes {
    const snapshot = this.snapshot(id);
    if (again) {
      this.briefFailed.delete(id);
      this.briefAnew.add(id);
    }

    if (this.needsBrief(snapshot, true)) {
      this.briefWanted.add(id);
      void this.prepareWaiting();
    }

    return this.shown(snapshot);
  }

  // The transcript as said, and for a research meeting as it is shared.
  transcript(id: string): SriMeetingTranscript {
    const snapshot = this.snapshot(id);
    const shared =
      snapshot.source === "private" || snapshot.research.value === false
        ? ""
        : snapshot.transcript;
    return {
      id,
      original: this.read(snapshot.folder, "transcript.md"),
      shared:
        shared === ""
          ? null
          : shared.startsWith(proposedWrapper)
            ? shared.slice(proposedWrapper.length)
            : shared,
    };
  }

  // Saves an edit of the notes that were shown under `digest`. An edit is
  // a new version: an approval of the earlier text does not cover it, and
  // copies already saved elsewhere are not changed.
  async saveNotes(
    id: string,
    digest: string,
    summary: string,
  ): Promise<SriMeetingNotes> {
    return this.exclusive(() => {
      const snapshot = this.current(id, digest);
      if (snapshot.summary === "") {
        throw new MeetingError("This meeting has no notes to edit yet.");
      }

      if (summary.trim() === "" || summary.includes("\u{0}")) {
        throw new MeetingError("Enter the notes.");
      }

      return this.saveNotesNow(snapshot, summary);
    });
  }

  // Keeps the brief as a person changed it on the page. It stays the brief
  // of the notes it was written of, and is theirs from then on: it is not
  // written anew unless they ask.
  async saveBrief(id: string, brief: SriBrief): Promise<SriMeetingNotes> {
    return this.exclusive(() => {
      const snapshot = this.snapshot(id);
      const record = this.json(snapshot.folder, "brief.json");
      if (!sriBriefSchema.safeParse(record.brief).success) {
        throw new MeetingError("This meeting has no brief to change yet.");
      }

      this.write(
        snapshot.folder,
        "brief.json",
        pretty({
          ...record,
          brief: tidyBrief(brief),
          edited: true,
          edited_at: new Date(this.now()).toISOString(),
        }),
      );
      return this.shown(snapshot);
    });
  }

  // Has the model write the notes shown under `digest` again, shorter. That
  // is an edit like any other: a new version, which no approval covers.
  // The notes as they were are kept beside it, to be put back with
  // `longer`. The model is given the notes only, never the transcript.
  async shorten(id: string, digest: string): Promise<SriMeetingNotes> {
    const {summary} = await this.exclusive(() => {
      const snapshot = this.current(id, digest);
      if (snapshot.summary === "") {
        throw new MeetingError("This meeting has no notes to shorten yet.");
      }

      return snapshot;
    });
    // The model takes a while; nothing else waits for it.
    const shorter = await shorterNotes(summary, this.options.model);
    return this.exclusive(async () => {
      const snapshot = this.current(id, digest);
      // The first long version is the one to go back to.
      if (!this.has(snapshot.folder, "summary.longer.md")) {
        this.write(snapshot.folder, "summary.longer.md", summary);
      }

      return this.saveNotesNow(snapshot, shorter);
    });
  }

  // Puts back the notes as they were before they were shortened.
  async longer(id: string, digest: string): Promise<SriMeetingNotes> {
    return this.exclusive(() => {
      const snapshot = this.current(id, digest);
      const before = this.read(snapshot.folder, "summary.longer.md");
      if (before === "") {
        throw new MeetingError("No longer notes are kept for this meeting.");
      }

      const notes = this.saveNotesNow(snapshot, before);
      fs.rmSync(
        this.confined(path.join(snapshot.folder, "summary.longer.md")),
        {force: true},
      );
      return {...notes, longer: false};
    });
  }

  // True for a research meeting, false for any other, null to go back to
  // what the model proposed. A meeting that lacks what its kind needs is
  // then prepared for it.
  async setResearch(id: string, research: boolean | null): Promise<void> {
    await this.exclusive(() => {
      const {folder} = this.meeting(id);
      if (research === null) {
        fs.rmSync(this.confined(path.join(folder, "research.json")), {
          force: true,
        });
      } else {
        this.write(
          folder,
          "research.json",
          pretty({
            research,
            by: "person",
            at: new Date(this.now()).toISOString(),
          }),
        );
      }

      this.want(id);
    });
    void this.prepareWaiting();
  }

  async setStatus(id: string, status: "done" | "skipped"): Promise<void> {
    await this.exclusive(() => {
      this.meeting(id);
      this.change(id, {status});
    });
  }

  // Has a meeting whose preparation failed prepared again.
  async retry(id: string): Promise<void> {
    await this.exclusive(() => {
      this.meeting(id);
      this.change(
        id,
        {
          status: "preparing",
          automatic_preparation: true,
          preparation_attempts: 0,
          preparation_exhausted: false,
        },
        ["preparation_error", "preparation_retry_at"],
      );
    });
    void this.prepareWaiting();
  }

  // Changes what the shared version leaves out: keeps or removes a marked
  // passage, or marks new words, every occurrence of which is then
  // removed. From then on the passages are the person's own decision, and
  // any approval of the earlier version no longer holds.
  async censor(
    id: string,
    digest: string,
    change: {flag: number; removed: boolean} | {quote: string},
  ): Promise<SriMeetingNotes> {
    return this.exclusive(() => {
      const snapshot = this.current(id, digest);
      const {folder} = snapshot;
      const raw = this.read(folder, "transcript.md");
      if (
        raw === "" ||
        snapshot.summary === "" ||
        snapshot.source === "private"
      ) {
        throw new MeetingError(
          "This meeting has no censored version to change.",
        );
      }

      if (this.saved(snapshot)) {
        throw new MeetingError(
          "This version is already saved elsewhere, so what it censors can no longer be changed here.",
        );
      }

      if (snapshot.source === "proposed" && !this.prepared(folder)) {
        throw new MeetingError(
          "The prepared files changed or are incomplete, so nothing was changed.",
        );
      }

      const flags = snapshot.flags.map((flag) => ({...flag}));
      if ("quote" in change) {
        const quote = change.quote.trim();
        if (quote.replaceAll(/\s/gv, "").length < 4 || /[\n\r]/v.test(quote)) {
          throw new MeetingError(
            "Select a few words within one turn of the transcript.",
          );
        }

        if (!raw.includes(quote)) {
          throw new MeetingError(
            "Those words are not in the transcript as selected. Select within what one person said.",
          );
        }

        if (
          flags.every((flag) => flag.quote !== quote || flag.action === "keep")
        ) {
          flags.push({
            id:
              Math.max(
                flags.length,
                ...flags.map((flag) =>
                  typeof flag.id === "number" ? flag.id : 0,
                ),
              ) + 1,
            quote,
            category: "other-sensitive",
            action: "remove",
            by: "person",
          });
        }
      } else {
        const flag = flags[change.flag - 1];
        if (flag === undefined) {
          throw new MeetingError("That passage is no longer marked.");
        }

        if (!change.removed && flag.action !== "keep") {
          flag.proposed = flag.action;
          flag.action = "keep";
        } else if (change.removed && flag.action === "keep") {
          flag.action =
            flag.proposed ??
            (turnLine.test(flag.quote) ? "remove-turn" : "remove");
        }
      }

      const {text: redacted, applied} = redact(raw, flags);
      const today = new Date(this.now());
      const day = [
        today.getFullYear(),
        String(today.getMonth() + 1).padStart(2, "0"),
        String(today.getDate()).padStart(2, "0"),
      ].join("-");
      // In this order: what is censored, then the transcript censored so,
      // then the notes that go with it.
      this.write(folder, "flags.json", pretty(flags));
      this.write(
        folder,
        "transcript.redacted.md",
        redacted.replace(
          localNote,
          () =>
            `Redacted by the recipient on ${day}: ${applied.length} of ${flags.length} flagged passages removed.`,
        ),
      );
      this.write(folder, "summary.md", `${snapshot.summary.trimEnd()}\n`);
      if (!closed.has(text(snapshot.entry.status))) {
        this.change(id, {status: "reviewing"});
      }

      return this.notes(id);
    });
  }

  // Records that a person has reviewed exactly this version: its notes,
  // its censored transcript and what was censored. Approval alone saves
  // nothing anywhere.
  async approve(
    id: string,
    digest: string,
    name: string,
  ): Promise<SriMeetingNotes> {
    return this.exclusive(() => {
      const snapshot = this.current(id, digest);
      const {folder} = snapshot;
      if (snapshot.approved) {
        return this.shown(snapshot);
      }

      if (snapshot.research.value !== true) {
        throw new MeetingError("Say first that this is a research meeting.");
      }

      if (!snapshot.approvable || snapshot.source === "private") {
        throw new MeetingError(
          first(snapshot.reason, "This cannot be approved."),
        );
      }

      const reviewer = name.trim();
      if (reviewer === "" || reviewer.length > 120 || hasControls(reviewer)) {
        throw new MeetingError("Enter your name to record this review.");
      }

      if (snapshot.source === "proposed") {
        // The model's proposal becomes the person's decision as it stands,
        // censored afresh from the transcript rather than taken on trust.
        const redacted = redact(
          this.read(folder, "transcript.md"),
          snapshot.flags,
        ).text;
        const manifest = this.json(folder, "preparation.json");
        if (
          (snapshot.transcript.startsWith(proposedWrapper)
            ? snapshot.transcript.slice(proposedWrapper.length)
            : snapshot.transcript) !== redacted ||
          (manifest.redacted_sha256 !== undefined &&
            manifest.redacted_sha256 !== sha(redacted))
        ) {
          throw new MeetingError(
            "The prepared transcript does not match the passages marked for it, so it was not approved.",
          );
        }

        this.write(folder, "flags.json", pretty(snapshot.flags));
        this.write(
          folder,
          "transcript.redacted.md",
          redacted.replace(
            localNote,
            () => `Redactions reviewed by ${reviewer}.`,
          ),
        );
      }

      this.write(
        folder,
        "summary.md",
        reviewedSummary(snapshot.summary, reviewer),
      );
      const now = this.snapshot(id);
      const at = new Date(this.now()).toISOString();
      this.write(
        folder,
        "review-progress.json",
        pretty({
          ...now.progress,
          approved_sha256: {
            ...loose.safeParse(now.progress.approved_sha256).data,
            "summary.md": now.hashes.summary,
            "transcript.redacted.md": now.hashes.transcript,
            "flags.json": now.hashes.flags,
          },
          dashboard_approvals: {
            ...loose.safeParse(now.progress.dashboard_approvals).data,
            redacted: {digest: now.digest, reviewer, approved_at: at},
          },
          approved_by: reviewer,
          approved_at: at,
          pending: [],
        }),
      );
      if (!closed.has(text(snapshot.entry.status))) {
        this.change(id, {status: "reviewing"});
      }

      privateWrite(this.options.settingsFile, pretty({reviewer}));
      this.name = reviewer;
      return this.notes(id);
    });
  }

  // Saves the approved version as a Google Doc only its owner can open.
  // A receipt is kept from before the upload, so that a failure half way
  // never leads to a second copy unnoticed.
  async saveToDrive(id: string, digest: string): Promise<SriMeetingNotes> {
    return this.exclusive(async () => {
      const snapshot = this.current(id, digest);
      const {folder} = snapshot;
      const payload = this.payload(snapshot);
      // A save that failed before anything was sent starts afresh.
      const receipt =
        snapshot.receipt.status === "not_uploaded" ? {} : {...snapshot.receipt};
      const stamp = (): string => new Date(this.now()).toISOString();
      const keep = (): void => {
        this.write(folder, "drive-publication.json", pretty(receipt));
      };

      if (Object.keys(receipt).length === 0) {
        if (snapshot.driveUrl !== null) {
          throw new MeetingError(
            "This meeting already has a Drive link, but no receipt of the save. Nothing was uploaded again.",
          );
        }

        Object.assign(receipt, {
          variant: "redacted",
          payload_sha256: sha(payload),
          digest: snapshot.digest,
          status: "uploading",
          started_at: stamp(),
        });
      } else if (receipt.payload_sha256 !== sha(payload)) {
        throw new MeetingError(
          "A different version of this meeting is already saved to Drive. Nothing was uploaded again.",
        );
      } else if (text(receipt.file_id) === "") {
        throw new MeetingError(
          "An earlier save may have reached Drive. Look in your Drive folder “SRI meeting summaries” before trying again.",
        );
      }

      keep();
      let started = false;
      try {
        const {google} = this.options;
        if (text(receipt.file_id) === "") {
          await google.saveDocument(
            payload,
            `${snapshot.title} — redacted`,
            () => {
              started = true;
            },
            (document) => {
              Object.assign(receipt, {
                file_id: document.id,
                url:
                  safeLink(document.url, "drive") ??
                  `https://docs.google.com/document/d/${document.id}/edit`,
                status: "verification_pending",
                uploaded_at: stamp(),
              });
              keep();
            },
          );
        } else {
          // Saved before: the document is checked, and nothing is sent.
          const url = safeLink(receipt.url, "drive");
          if (url === null || driveId(url) !== receipt.file_id) {
            throw new MeetingError(
              "The receipt of the earlier save has an invalid address.",
            );
          }

          await google.stillPrivate(text(receipt.file_id));
        }

        Object.assign(receipt, {
          status: "published",
          permission_verification: "owner_only",
          verified_at: stamp(),
        });
        keep();
        const links = {
          drive_url: receipt.url,
          drive_file_id: receipt.file_id,
          drive_private: true,
        };
        this.write(
          folder,
          "review-progress.json",
          pretty({...this.json(folder, "review-progress.json"), ...links}),
        );
        this.change(id, {...links, status: "published"});
        return this.notes(id);
      } catch (error) {
        if (receipt.status === "uploading") {
          receipt.status = started ? "upload_uncertain" : "not_uploaded";
          keep();
        }

        throw error;
      }
    });
  }

  // Adds the approved version to the SRI library as an artifact.
  async addToSri(id: string, digest: string): Promise<SriMeetingNotes> {
    return this.exclusive(() => {
      const snapshot = this.current(id, digest);
      const payload = this.payload(snapshot);
      const there = this.artifact(snapshot.folder);
      if (there?.payload !== sha(payload)) {
        const artifact = this.options.addArtifact(
          `${snapshot.title}, ${snapshot.start.slice(0, 10)}`,
          payload,
        );
        this.write(
          snapshot.folder,
          "artifact-publication.json",
          pretty({
            status: "added",
            artifact,
            payload_sha256: sha(payload),
            digest: snapshot.digest,
            written_at: new Date(this.now()).toISOString(),
          }),
        );
        this.change(id, {sri_artifact: artifact, status: "published"});
      }

      return this.notes(id);
    });
  }
}
