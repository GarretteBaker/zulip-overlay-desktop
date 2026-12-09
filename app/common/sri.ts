import {z} from "zod";

const title = z.string().trim().min(1).max(240);
const projectLink = z.uuid().nullable();
const task = z.object({id: z.uuid(), text: title, done: z.boolean()});

// A calendar day in local time, without a time of day or a zone.
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/v);

// Whether an artifact is the person's own work or something they keep as
// context: a paper by others, a reference. Null until they say which.
export const sriPaperKinds = {
  own: "Self-made",
  context: "Context",
} as const;
const paperKind = z.enum(["own", "context"]).nullable();

// The kinds of file the app can show in its own window; any other opens in
// whatever program the system uses for it.
export const sriViewable = [".pdf", ".png", ".jpg", ".jpeg", ".txt", ".md"];

export const sriPaperSchema = z.object({
  id: z.uuid(),
  title,
  fileName: z.string(),
  size: z.number().nonnegative(),
  tags: z.array(z.string().trim().max(40)).max(30),
  projectId: projectLink,
  createdAt: z.string(),
  openedAt: z.string().nullable(),
  kind: paperKind.default(null), // Added later: older libraries lack it
  // What it is and why it is kept, in the person's words. Added later too.
  description: z.string().max(5000).default(""),
  // The file of an answer, kept with it: read from the question's page, and
  // no artifact. It goes when its answer goes (see SriStore.act).
  ofAnswer: z.boolean().default(false),
});

export const sriProjectSchema = z.object({
  id: z.uuid(),
  title,
  description: z.string().max(2000),
  notes: z.string().max(200_000),
  tasks: z.array(task).max(1000),
  createdAt: z.string(),
  openedAt: z.string().nullable(),
});

const questionText = z.string().trim().min(1).max(500);
const questionDetail = z.string().max(5000);
const answerText = z.string().trim().min(1).max(20_000);
const person = z.string().trim().max(120);

// Links to the Zulip conversations a question came out of.
const threads = z.array(z.url({protocol: /^https$/v}).max(2000)).max(20);

// Who a bundle of questions is sent to, and so who answers them.
export const sriDestinations = {
  anthropic: "Anthropic",
  swarm: "Our swarm",
} as const;
const destination = z.enum(["anthropic", "swarm"]);

// How far an answer gets, in the words of Iliad's question list.
export const sriVerdicts = {
  solved: "Solved according to the spirit",
  letter: "Solved according to the letter, spirit unclear",
  partial: "Not solved / partially solved",
} as const;
const verdict = z.enum(["solved", "letter", "partial"]).nullable();

// A question is the unit of the research: `text` is its short title and
// `detail` its statement. It may point back at Zulip threads, and is at some
// point sent, in a bundle, to whoever will answer it.
export const sriQuestionSchema = z.object({
  id: z.uuid(),
  text: questionText,
  detail: questionDetail,
  projectId: projectLink,
  createdAt: z.string(),
  askedBy: person.default(""),
  threads: threads.default([]),
  sentTo: destination.nullable().default(null),
  sentAt: z.string().nullable().default(null),
});

// An answer belongs to one question. It says who gave it ("self" for one
// written here by hand), may carry a verdict, and may have a file of its
// own (`paperId`) that holds it in full. That file is kept in the same
// place as artifacts' files but is none: see `ofAnswer`.
export const sriAnswerSchema = z.object({
  id: z.uuid(),
  questionId: z.uuid(),
  text: answerText,
  paperId: z.uuid().nullable(),
  createdAt: z.string(),
  title: z.string().trim().max(240).default(""),
  from: z.enum(["anthropic", "swarm", "self"]).default("self"),
  verdict: verdict.default(null),
  // Its key points, one to a line, each "Label: what it says" (Covered,
  // Missing, Method, Sizes on Iliad's list).
  summary: z.string().max(5000).default(""),
});

const label = z.string().trim().min(1).max(80);
const sprint = z
  .object({label, start: day, end: day})
  .refine((value) => value.start <= value.end, {
    message: "The sprint must end on or after the day it starts.",
  })
  .nullable();

// Something with a date that the group goes to or works towards: a retreat,
// a deadline. `end` is its last day when it runs over several. `dismissed`
// says its notice in the bar across the top was closed.
export const sriEventSchema = z
  .object({
    id: z.uuid(),
    label,
    date: day,
    end: day.nullable().default(null),
    place: z.string().trim().max(200).default(""),
    detail: z.string().max(5000).default(""),
    dismissed: z.boolean().default(false),
  })
  .refine((value) => value.end === null || value.date <= value.end, {
    message: "The event must end on or after the day it starts.",
  });

// The sprint the status bar counts down to. `event` and `dismissed` are from
// when there was one event, kept here; SriStore.seedSchedule moves it into
// the library's events.
export const sriScheduleSchema = z.object({
  event: z.object({label, date: day}).nullable().default(null),
  sprint,
  dismissed: z.boolean().default(false),
});

// Questions, answers and the schedule were added after the first libraries
// were written, so a file without them is still a valid library. A null
// schedule means none was ever set; see SriStore.seedSchedule.
export const sriLibrarySchema = z.object({
  version: z.literal(1),
  papers: z.array(sriPaperSchema),
  projects: z.array(sriProjectSchema),
  questions: z.array(sriQuestionSchema).default([]),
  answers: z.array(sriAnswerSchema).default([]),
  schedule: sriScheduleSchema.nullable().default(null),
  events: z.array(sriEventSchema).max(500).default([]),
  sampled: z.boolean().default(false), // The sample questions were added.
  sampleRound: z.number().int().default(0), // Which edition of them.
});

export const sriActionSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("create-project"),
    title,
    description: z.string().max(2000),
  }),
  z.object({
    type: z.literal("save-project"),
    id: z.uuid(),
    title,
    description: z.string().max(2000),
    notes: z.string().max(200_000),
    tasks: z.array(task).max(1000),
  }),
  z.object({type: z.literal("visit-project"), id: z.uuid()}),
  z.object({type: z.literal("delete-project"), id: z.uuid()}),
  z.object({
    type: z.literal("save-paper"),
    id: z.uuid(),
    title,
    tags: z.array(z.string().trim().max(40)).max(30),
    projectId: projectLink,
    kind: paperKind.optional(), // Left out, the kind stays as it is
    description: z.string().max(5000).optional(), // And so does this
  }),
  // Says only which kind an artifact is, from the list itself.
  z.object({type: z.literal("mark-paper"), id: z.uuid(), kind: paperKind}),
  z.object({type: z.literal("delete-paper"), id: z.uuid()}),
  z.object({
    type: z.literal("ask"),
    text: questionText,
    detail: questionDetail,
    projectId: projectLink,
    // Who asked and where, for a question made from a Zulip message.
    askedBy: person.default(""),
    threads: threads.default([]),
  }),
  z.object({
    type: z.literal("save-question"),
    id: z.uuid(),
    text: questionText,
    detail: questionDetail,
    projectId: projectLink,
    askedBy: person,
    threads,
  }),
  z.object({type: z.literal("delete-question"), id: z.uuid()}),
  // Marks questions as sent to `to`, or as not sent when it is null.
  z.object({
    type: z.literal("send-questions"),
    ids: z.array(z.uuid()).min(1).max(500),
    to: destination.nullable(),
  }),
  z.object({
    type: z.literal("answer"),
    questionId: z.uuid(),
    text: answerText,
    paperId: z.uuid().nullable(),
    title: z.string().trim().max(240),
    from: z.enum(["anthropic", "swarm", "self"]),
    verdict,
    summary: z.string().max(5000),
  }),
  z.object({
    type: z.literal("save-answer"),
    id: z.uuid(),
    text: answerText,
    paperId: z.uuid().nullable(),
    title: z.string().trim().max(240),
    from: z.enum(["anthropic", "swarm", "self"]),
    verdict,
    summary: z.string().max(5000),
  }),
  z.object({type: z.literal("delete-answer"), id: z.uuid()}),
  z.object({type: z.literal("save-sprint"), sprint}),
  // A new event when `id` is null. A changed one is announced again.
  z.object({
    type: z.literal("save-event"),
    id: z.uuid().nullable(),
    label,
    date: day,
    end: day.nullable(),
    place: z.string().trim().max(200),
    detail: z.string().max(5000),
  }),
  z.object({type: z.literal("delete-event"), id: z.uuid()}),
  z.object({type: z.literal("dismiss-event"), id: z.uuid()}),
]);

// A question in the making, from a Zulip message. It arrives first in the
// message's own words. If Muse was asked to phrase it, a second one under
// the same `draft` name brings Muse's wording, or word that none came.
export const sriQuestionDraftSchema = z.object({
  draft: z.string().min(1).max(80),
  text: z.string().trim().max(500),
  detail: z.string().max(5000),
  thread: z.url({protocol: /^https$/v}).max(2000),
  askedBy: person,
  muse: z.enum(["none", "asked", "done", "failed"]),
});
export type SriQuestionDraft = z.infer<typeof sriQuestionDraftSchema>;

export type SriPaper = z.infer<typeof sriPaperSchema>;
export type SriProject = z.infer<typeof sriProjectSchema>;
export type SriQuestion = z.infer<typeof sriQuestionSchema>;
export type SriAnswer = z.infer<typeof sriAnswerSchema>;
export type SriSchedule = z.infer<typeof sriScheduleSchema>;
export type SriEvent = z.infer<typeof sriEventSchema>;
export type SriLibrary = z.infer<typeof sriLibrarySchema>;
export type SriAction = z.infer<typeof sriActionSchema>;

// The artifacts of a library: its files, without those of answers.
export function artifactsOf(library: SriLibrary): SriPaper[] {
  return library.papers.filter((paper) => !paper.ofAnswer);
}

export function emptyLibrary(): SriLibrary {
  return {
    version: 1,
    papers: [],
    projects: [],
    questions: [],
    answers: [],
    schedule: null,
    events: [],
    sampled: false,
    sampleRound: 0,
  };
}

// ----------------------------------------------------------- Zulip threads

// "Channel › topic" for a link to a Zulip conversation, read out of the
// link itself (#narrow/channel/<id>-<name>/topic/<topic>/near/<message>).
// Zulip writes a topic with ".20" for a space and so on; a link that does
// not have that shape is shown by its host.
export function threadLabel(url: string): string {
  const decode = (part: string): string => {
    try {
      return decodeURIComponent(part.replaceAll(/\.(?=[\dA-F]{2})/gv, "%"));
    } catch {
      return part;
    }
  };

  const match =
    /#narrow\/(?:channel|stream)\/(?:\d+-?)?(?<channel>[^\/]*)(?:\/topic\/(?<topic>[^\/]*))?/v.exec(
      url,
    );
  if (!match?.groups) {
    return URL.canParse(url) ? new URL(url).host : url;
  }

  const channel = decode(match.groups.channel ?? "").replaceAll("-", " ");
  const topic = decode(match.groups.topic ?? "");
  const shown = [channel, topic].filter(Boolean).join(" › ");
  return shown === "" ? new URL(url).host : shown;
}

// Every link in a piece of writing (notes, a description), in order and
// without repeats. A full stop or bracket after a link is not part of it.
const linkPattern = /https:\/\/[^\s"<>]*[^\s!"\),.:;<>?\]]/gv;
export function linksIn(text: string): string[] {
  return [...new Set(text.match(linkPattern))].filter((link) =>
    URL.canParse(link),
  );
}

// The same writing cut at its links: plain text and links take turns,
// starting with plain text.
export function splitAtLinks(text: string): string[] {
  const parts = [];
  let end = 0;
  for (const match of text.matchAll(linkPattern)) {
    parts.push(text.slice(end, match.index), match[0]);
    end = match.index + match[0].length;
  }

  return [...parts, text.slice(end)];
}

// The links in a pasted block of text, one per line or run together.
export function parseThreads(text: string): string[] {
  return [
    ...new Set(
      text
        .split(/\s+/v)
        .filter((part) => /^https:\/\/\S+$/v.test(part) && URL.canParse(part)),
    ),
  ];
}

// ---------------------------------------------------------------- schedule
//
// Day arithmetic for the countdowns. Days are compared as calendar days, so
// "in 10 days" does not change with the time of day.

export function toDay(date: Date): string {
  const pad = (value: number): string => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function addDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

// Whole days from `from` to `to`; negative when `to` is earlier.
export function daysBetween(from: string, to: string): number {
  const utc = (value: string): number => {
    const [year, month, date] = value.split("-").map(Number);
    return Date.UTC(year!, month! - 1, date);
  };

  return Math.round((utc(to) - utc(from)) / 86_400_000);
}

// The events that are not over yet, the nearest first.
export function upcomingEvents(events: SriEvent[], today: string): SriEvent[] {
  return events
    .filter((event) => (event.end ?? event.date) >= today)
    .toSorted((a, b) => a.date.localeCompare(b.date));
}

// How far off an event is: "in 10 days", "tomorrow", "today", "under way"
// while it runs, or undefined once it is over.
export function eventWhen(
  event: Pick<SriEvent, "date" | "end">,
  today: string,
): string | undefined {
  if ((event.end ?? event.date) < today) {
    return undefined;
  }

  const days = daysBetween(today, event.date);
  if (days < 0) {
    return "under way";
  }

  if (days === 0) {
    return "today";
  }

  return days === 1 ? "tomorrow" : `in ${days} days`;
}

// "Group retreat in 10 days", or undefined once it is over.
export function eventText(
  event: Pick<SriEvent, "label" | "date" | "end"> | undefined,
  today: string,
): string | undefined {
  const when = event && eventWhen(event, today);
  if (!event || when === undefined) {
    return undefined;
  }

  return when.startsWith("in ")
    ? `${event.label} ${when}`
    : `${event.label} is ${when}`;
}

const count = (days: number): string =>
  `${days} ${days === 1 ? "day" : "days"}`;

// The sprint's countdown and how much of it is over (0 to 1), or undefined
// without a sprint. The sprint's name is written to read inside a sentence
// ("the sprint", "Sprint 14").
export function sprintStatus(
  schedule: SriSchedule | null,
  today: string,
): {text: string; done: number; left: number} | undefined {
  if (!schedule?.sprint) {
    return undefined;
  }

  const {label: name, start, end} = schedule.sprint;
  const length = Math.max(1, daysBetween(start, end));
  const left = daysBetween(today, end);
  const before = daysBetween(today, start);
  const done = Math.min(1, Math.max(0, daysBetween(start, today) / length));
  let text;
  if (before > 0) {
    text = `${name} starts in ${count(before)}`;
  } else if (left > 0) {
    text = `${count(left)} left until the end of ${name}`;
  } else if (left === 0) {
    text = `last day of ${name}`;
  } else {
    text = `${name} ended ${count(-left)} ago`;
  }

  return {text: text.charAt(0).toUpperCase() + text.slice(1), done, left};
}

// A meeting as it is kept on this computer. `status` says where it stands:
// preparing, preparation_failed, prepared, reviewing, published, done or
// skipped. A research meeting is censored and its censored version may be
// saved elsewhere; any other stays private. Which it is, is the person's
// choice, or failing one the model's proposal, or not known yet.
export type SriMeeting = {
  id: string;
  title: string;
  start: string;
  status: string;
  participants: string[];
  research: {
    value: boolean | null;
    by: "person" | "model" | null;
    reason: string;
  };
  problem: string; // Why it could not be prepared; "" if it could
};

// A meeting's notes in brief, written by the model from the notes alone
// for a reader with ten seconds: what the meeting came to in a sentence or
// two, and its points in a few words each. `from` says which point of that
// part of the notes an item is taken from, counting from 1; 0 if none.
export const sriBriefSchema = z.object({
  inShort: z.string().max(400),
  decisions: z.array(z.object({text: z.string(), from: z.number()})).max(40),
  actions: z
    .array(
      z.object({
        owner: z.string(),
        task: z.string(),
        due: z.string(),
        from: z.number(),
      }),
    )
    .max(40),
  questions: z.array(z.object({text: z.string(), from: z.number()})).max(40),
  discussion: z
    .array(z.object({topic: z.string(), gist: z.string(), from: z.number()}))
    .max(40),
});
export type SriBrief = z.infer<typeof sriBriefSchema>;

// A meeting's notes, and for a research meeting what its shared version
// leaves out. `digest` names exactly this version: an edit is never saved
// over a version that was not the one shown, and an approval is of this
// version and no other.
export type SriMeetingNotes = {
  id: string;
  summary: string;
  digest: string;
  shared: boolean; // The censored version, not notes that stay private
  draft: boolean; // Still as the model prepared it
  approved: boolean;
  approvable: boolean;
  reason: string; // Why it cannot be approved as it stands; "" if it can
  reviewer: string; // Who approved it, or the name last approved under
  locked: boolean; // Saved elsewhere: what it censors can no longer change
  // Every passage marked in the transcript, removed or kept after all.
  censored: Array<{
    id: number;
    quote: string;
    category: string;
    whole: boolean; // The whole turn goes, not only the words quoted
    removed: boolean;
  }>;
  driveUrl: string | null;
  sriUrl: string | null; // Where an earlier version went in the old SRI
  artifactId: string | null; // The artifact it was added to SRI as
  // These notes were shortened by the model, and the notes as they were
  // before are kept, to be put back.
  longer: boolean;
  // The notes in brief, if the model has written one; whether it is of an
  // earlier version of the notes; and whether one is being written now or
  // is about to be.
  brief: SriBrief | null;
  briefStale: boolean;
  briefing: boolean;
  // A person changed the brief: it is theirs, and is not written anew
  // unless they ask.
  briefEdited: boolean;
};

// What was said: as said, and for a research meeting as it is shared.
export type SriMeetingTranscript = {
  id: string;
  original: string;
  shared: string | null;
};

// The meetings as the window sees them: those on this computer, whether
// Google is connected so that new ones arrive, and why the last look for
// new ones failed if it did; or why they cannot be read at all.
export type SriMeetings =
  | {
      state: "ready";
      connected: boolean;
      meetings: SriMeeting[];
      problem: string;
    }
  | {state: "error"; message: string};
