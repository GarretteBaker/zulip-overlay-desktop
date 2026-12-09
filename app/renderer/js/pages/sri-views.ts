// What the SRI panels look like: each function turns the library, and the
// little the page remembers about how it is being looked at, into markup.
// Nothing here changes anything; buttons carry data-act, data-go and
// data-form attributes that the workspace (sri.ts) acts on.

import {type Html, html} from "../../../common/html.ts";
import {
  type SriAnswer,
  type SriBrief,
  type SriEvent,
  type SriLibrary,
  type SriMeeting,
  type SriMeetingNotes,
  type SriMeetingTranscript,
  type SriMeetings,
  type SriPaper,
  type SriQuestion,
  artifactsOf,
  daysBetween,
  eventWhen,
  splitAtLinks,
  sprintStatus,
  sriDestinations,
  sriPaperKinds,
  sriVerdicts,
  sriViewable,
  threadLabel,
  toDay,
  upcomingEvents,
} from "../../../common/sri.ts";

// A question is open until it is sent off, then sent until an answer is in.
export type Filter = "open" | "sent" | "answered" | "all";

export type View = {
  library: SriLibrary;
  projectId: string | undefined; // The project whose page is open
  filter: Filter; // Which questions the list shows
  // Among the answered ones, those whose answer has this verdict.
  verdict: "all" | keyof typeof sriVerdicts;
  expanded: ReadonlySet<string>; // Questions shown open in a list
  questionId: string | undefined; // The question whose page is open
  // The artifact whose page is open; and, while it is shown inside the
  // app, where its copy is.
  reader: {id: string; url: string | null} | undefined;
  editingNotes: boolean; // The open project's notes are being typed
  eventId: string | undefined; // The event whose page is open
  // The open event's details, or the open artifact's description, are
  // being typed.
  editingText: boolean;
  waiting: number | undefined; // Meetings not finished with, once counted
  // The meetings on this computer; undefined while they are being read.
  meetings: SriMeetings | undefined;
  meetingFilter: "waiting" | "all"; // Which meetings the panel lists
  meetingId: string | undefined; // The meeting whose page is open
  // Which side of it is shown: the notes in brief, the notes in full to
  // read and type into, or what was said.
  meetingTab: "brief" | "notes" | "transcript";
  // That meeting's notes; undefined while they are being read.
  meetingNotes: SriMeetingNotes | undefined;
  // What was said in it; undefined until the transcript has been read.
  meetingTranscript: SriMeetingTranscript | undefined;
  transcriptOriginal: boolean; // The transcript is shown as said
  // What is being done about meetings that takes a while, "" if nothing:
  // check, connect, approve, drive or sri.
  meetingBusy: string;
  // What has been typed into those notes and is not saved yet.
  meetingTyped: string | undefined;
  meetingSaved: string; // Whether that is saved, in words; "" before typing
};

export const filters: ReadonlyArray<readonly [Filter, string]> = [
  ["all", "All"],
  ["open", "Open"],
  ["sent", "Sent"],
  ["answered", "Answered"],
];

export const none = html``;
export const join = (items: Html[]): Html => none.join(items);
export const plural = (count: number, one: string, many = `${one}s`): string =>
  `${count} ${count === 1 ? one : many}`;

function fileKind(fileName: string): string {
  return fileName.split(".").at(-1)?.toUpperCase() ?? "FILE";
}

// A link as a button that opens it: a Zulip conversation by its channel
// and topic, anything else by its host.
function reference(url: string): Html {
  return html`<button
    class="sri-link sri-ref"
    data-act="open-thread"
    data-id="${url}"
    title="${url}"
  >
    ${threadLabel(url)}
  </button>`;
}

// Writing with its links made into such buttons. Its own line breaks are
// kept (see .sri-prose); the markup around it can be laid out freely.
function linked(text: string): Html {
  return html`<span class="sri-prose"
    >${join(
      splitAtLinks(text).map((part, index) =>
        index % 2 === 1 ? reference(part) : html`${part}`,
      ),
    )}</span
  >`;
}

function fileSize(bytes: number): string {
  return bytes < 1_000_000
    ? `${Math.max(1, Math.round(bytes / 1000))} KB`
    : `${(bytes / 1_000_000).toFixed(1)} MB`;
}

function shortDay(day: string): string {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(year!, month! - 1, date).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
}

// "today", "3 days ago", or the date once that is over a month back.
function ago(iso: string): string {
  const date = new Date(iso);
  const days = daysBetween(toDay(date), toDay(new Date()));
  if (days <= 0) {
    return "today";
  }

  if (days === 1) {
    return "yesterday";
  }

  return days < 31
    ? `${days} days ago`
    : date.toLocaleDateString(undefined, {
        year: "numeric",
        month: "short",
        day: "numeric",
      });
}

export function isAnswered(view: View, question: SriQuestion): boolean {
  return view.library.answers.some(
    (answer) => answer.questionId === question.id,
  );
}

export function questionState(
  view: View,
  question: SriQuestion,
): "open" | "sent" | "answered" {
  if (isAnswered(view, question)) {
    return "answered";
  }

  return question.sentTo === null ? "open" : "sent";
}

const answerers = {...sriDestinations, self: "Written here"} as const;

// A bundle of questions as text to paste wherever it is sent from.
export function bundleText(
  questions: SriQuestion[],
  to: keyof typeof sriDestinations,
): string {
  const parts = questions.map((question, index) =>
    [
      `## ${index + 1}. ${question.text}`,
      question.detail,
      question.askedBy === "" ? "" : `Asked by: ${question.askedBy}`,
      ...question.threads.map((url) => `Zulip: ${threadLabel(url)} (${url})`),
    ]
      .filter(Boolean)
      .join("\n\n"),
  );
  return [
    `# Questions for ${sriDestinations[to]} (${questions.length})`,
    ...parts,
  ].join("\n\n");
}

function projectName(view: View, id: string | null): string | undefined {
  return view.library.projects.find((item) => item.id === id)?.title;
}

// The start page, kept short: what waits for the person, what is coming up
// and what was touched last. Every line leads to where it is dealt with;
// the column of panels beside it already says how much each panel holds.
function homePanel(view: View): Html {
  const {projects, questions, answers, events} = view.library;
  const papers = artifactsOf(view.library);
  const today = toDay(new Date());
  const coming = upcomingEvents(events, today).slice(0, 3);
  const waiting = [
    {
      count: view.waiting ?? 0,
      what: ["Meeting to look at", "Meetings to look at"],
      go: "meetings",
    },
    {
      count: papers.filter((item) => item.kind === null).length,
      what: [
        "Artifact to mark as self-made or context",
        "Artifacts to mark as self-made or context",
      ],
      go: "papers",
    },
    {
      count: questions.filter((item) => questionState(view, item) === "open")
        .length,
      what: ["Question not sent yet", "Questions not sent yet"],
      go: "questions",
    },
    {
      count: projects.reduce(
        (sum, project) =>
          sum + project.tasks.filter((task) => !task.done).length,
        0,
      ),
      what: ["Next step open", "Next steps open"],
      go: "projects",
    },
  ].filter((item) => item.count > 0);
  const recent = [
    ...papers.map((item) => ({
      kind: "Artifact",
      title: item.title,
      when: item.openedAt ?? item.createdAt,
      act: "open-paper",
      id: item.id,
    })),
    ...projects.map((item) => ({
      kind: "Project",
      title: item.title,
      when: item.openedAt ?? item.createdAt,
      act: "show-project",
      id: item.id,
    })),
    ...questions.map((item) => ({
      kind: "Question",
      title: item.text,
      when: item.createdAt,
      act: "show-question",
      id: item.id,
    })),
    ...answers.map((item) => ({
      kind: "Answer",
      title: item.text,
      when: item.createdAt,
      act: "show-question",
      id: item.questionId,
    })),
  ]
    .toSorted((a, b) => b.when.localeCompare(a.when))
    .slice(0, 5);
  return html`
    <div class="sri-head"><h1 class="sri-title">Overview</h1></div>
    <section class="sri-section sri-section-first">
      <div class="sri-section-head">
        <h2 class="sri-heading">Waiting for you</h2>
      </div>
      ${
        waiting.length === 0
          ? html`<p class="sri-empty">Nothing is waiting for you.</p>`
          : html`<ul class="sri-rows">
              ${join(
                waiting.map(
                  (item) =>
                    html`<li class="sri-row">
                      <button
                        class="sri-row-main sri-row-line"
                        data-go="${item.go}"
                      >
                        <span class="sri-todo-count">${item.count}</span>
                        <span class="sri-row-title"
                          >${item.what[item.count === 1 ? 0 : 1]}</span
                        >
                      </button>
                    </li>`,
                ),
              )}
            </ul>`
      }
    </section>
    <section class="sri-section">
      <div class="sri-section-head">
        <h2 class="sri-heading">Coming up</h2>
        <button class="sri-link" data-go="events">All events</button>
      </div>
      ${
        coming.length === 0
          ? html`<p class="sri-empty">Nothing is coming up.</p>`
          : html`<ul class="sri-rows">
              ${join(coming.map((event) => eventRow(event, today)))}
            </ul>`
      }
    </section>
    <section class="sri-section">
      <div class="sri-section-head">
        <h2 class="sri-heading">Recent</h2>
      </div>
      ${
        recent.length === 0
          ? html`<p class="sri-empty">
              Nothing yet. Questions, answers, projects and artifacts show up
              here as you add them.
            </p>`
          : html`<ul class="sri-rows">
              ${join(
                recent.map(
                  (item) =>
                    html`<li class="sri-row">
                      <button
                        class="sri-row-main sri-row-line"
                        data-act="${item.act}"
                        data-id="${item.id}"
                      >
                        <span class="sri-kind">${item.kind}</span>
                        <span class="sri-row-title">${item.title}</span>
                        <span class="sri-row-meta">${ago(item.when)}</span>
                      </button>
                    </li>`,
                ),
              )}
            </ul>`
      }
    </section>
  `;
}

// ------------------------------------------------------------------ events

// A day said in full, with its weekday and year.
function fullDay(day: string): string {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(year!, month! - 1, date).toLocaleDateString(undefined, {
    weekday: "short",
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

// The day of an event, or its first and last day when it runs over several:
// "Dec 19 – 21" within a month, in full with weekdays on its own page.
function eventDays(event: SriEvent, full = false): string {
  const show = full ? fullDay : shortDay;
  if (event.end === null || event.end === event.date) {
    return show(event.date);
  }

  return !full && event.end.slice(0, 7) === event.date.slice(0, 7)
    ? `${shortDay(event.date)} – ${Number(event.end.slice(8))}`
    : `${show(event.date)} – ${show(event.end)}`;
}

// The sprint as a line from its first day to its last: how far today is
// along it, and where each event falls.
function sprintLine(view: View): Html {
  const {schedule, events} = view.library;
  const sprint = sprintStatus(schedule, toDay(new Date()));
  if (!sprint || !schedule?.sprint) {
    return html`<p class="sri-empty">No sprint is set.</p>`;
  }

  const {start, end} = schedule.sprint;
  const length = Math.max(1, daysBetween(start, end));
  return html`<div class="sri-timeline">
      <div class="sri-timeline-track">
        <span
          class="sri-timeline-fill"
          style="width: ${Math.round(sprint.done * 100)}%"
        ></span>
        ${join(
          events
            .filter((event) => event.date >= start && event.date <= end)
            .map(
              (event) =>
                html`<span
                  class="sri-timeline-mark"
                  style="left: ${Math.round(
                    (daysBetween(start, event.date) / length) * 100,
                  )}%"
                  title="${event.label}, ${shortDay(event.date)}"
                ></span>`,
            ),
        )}
      </div>
      <div class="sri-timeline-ends">
        <span>${shortDay(start)}</span><span>${shortDay(end)}</span>
      </div>
    </div>
    <p class="sri-timeline-text">${sprint.text}</p>`;
}

// An event in a list: its days, its name, how far off it is and where.
function eventRow(event: SriEvent, today: string): Html {
  return html`<li class="sri-row">
    <button
      class="sri-row-main sri-event-row"
      data-act="show-event"
      data-id="${event.id}"
    >
      <span class="sri-event-day">${eventDays(event)}</span>
      <span class="sri-row-title">${event.label}</span>
      <span class="sri-row-meta"
        >${[eventWhen(event, today), event.place]
          .filter(Boolean)
          .join(" · ")}</span
      >
    </button>
  </li>`;
}

function eventsPanel(view: View): Html {
  const today = toDay(new Date());
  const {events} = view.library;
  const coming = upcomingEvents(events, today);
  const past = events
    .filter((event) => !coming.includes(event))
    .toSorted((a, b) => b.date.localeCompare(a.date));
  return html`
    <div class="sri-head">
      <h1 class="sri-title">Events</h1>
      <button class="sri-button sri-primary" data-act="new-event">
        New event
      </button>
    </div>
    <section class="sri-section sri-section-first">
      <div class="sri-section-head">
        <h2 class="sri-heading">Coming up</h2>
        <span class="sri-count">${coming.length}</span>
      </div>
      ${
        coming.length === 0
          ? html`<p class="sri-empty">
              Nothing is coming up. Add a retreat, a deadline or a talk with New
              event.
            </p>`
          : html`<ul class="sri-rows">
              ${join(coming.map((event) => eventRow(event, today)))}
            </ul>`
      }
    </section>
    <section class="sri-section">
      <div class="sri-section-head">
        <h2 class="sri-heading">Sprint</h2>
        <button class="sri-link" data-act="sprint">Edit</button>
      </div>
      ${sprintLine(view)}
    </section>
    ${
      past.length === 0
        ? none
        : html`<section class="sri-section">
            <div class="sri-section-head">
              <h2 class="sri-heading">Past</h2>
              <span class="sri-count">${past.length}</span>
            </div>
            <ul class="sri-rows">
              ${join(past.map((event) => eventRow(event, today)))}
            </ul>
          </section>`
    }
  `;
}

// One event on a page of its own: when and where it is, and whatever else
// there is to know about it, typed into where it is read.
function eventPanel(view: View): Html {
  const event = view.library.events.find((item) => item.id === view.eventId);
  if (!event) {
    return eventsPanel(view);
  }

  const when = eventWhen(event, toDay(new Date())) ?? "over";
  return html`
    <button class="sri-back" data-act="back">‹ Back</button>
    <div class="sri-head">
      <div class="sri-head-text">
        <h1 class="sri-title">${event.label}</h1>
        <p class="sri-lede">${when.charAt(0).toUpperCase()}${when.slice(1)}</p>
      </div>
      <div class="sri-head-actions">
        <button class="sri-button" data-act="edit-event" data-id="${event.id}">
          Edit
        </button>
        <button
          class="sri-button sri-danger"
          data-act="delete-event"
          data-id="${event.id}"
          data-confirm="Really delete?"
        >
          Delete
        </button>
      </div>
    </div>
    <div class="sri-blocks">
      ${block("When", html`${eventDays(event, true)}`)}
      ${block(
        "Where",
        event.place === ""
          ? html`<span class="sri-row-meta"
              >Not said yet. Add it with Edit.</span
            >`
          : linked(event.place),
      )}
    </div>
    <section class="sri-section">
      <div class="sri-section-head">
        <h2 class="sri-heading">Details</h2>
        ${
          view.editingText
            ? html`<span class="sri-count">Saved when you leave the box</span>`
            : html`<button class="sri-link" data-act="edit-event-detail">
                Edit
              </button>`
        }
      </div>
      ${
        view.editingText
          ? html`<textarea
              class="sri-textarea sri-notes"
              data-event-detail="${event.id}"
              rows="12"
              maxlength="5000"
              placeholder="The plan, who is coming, how to get there, links to the Zulip threads about it."
              aria-label="Details of the event"
            ></textarea>`
          : html`<div
              class="sri-notes-view"
              data-act="edit-event-detail"
              title="Click to edit"
            >
              ${
                event.detail === ""
                  ? html`<span class="sri-row-meta"
                      >No details yet. Click to write them: the plan, who is
                      coming, how to get there. A link to a Zulip thread becomes
                      a reference you can open.</span
                    >`
                  : linked(event.detail)
              }
            </div>`
      }
    </section>
  `;
}

// --------------------------------------------------------------- artifacts

// An artifact in a list, as a line of a table: what kind of file it is, its
// name and tags, then in gray `note` (its project, or which kind it is),
// its size and when it was added. The line opens the artifact's own page,
// where everything about it is changed. With `ask`, the line has only the
// name, and beside it asks whether the artifact is self-made or context.
function paperRow(paper: SriPaper, note: string, ask = false): Html {
  return html`<li class="sri-row">
    <button
      class="sri-row-main sri-file-row ${ask ? "sri-file-ask" : ""}"
      data-act="open-paper"
      data-id="${paper.id}"
    >
      <span class="sri-file-kind">${fileKind(paper.fileName)}</span>
      <span class="sri-file-name">
        <span class="sri-row-title">${paper.title}</span>
        ${join(
          paper.tags.map((tag) => html`<span class="sri-tag">${tag}</span>`),
        )}
      </span>
      ${
        ask
          ? none
          : html`<span class="sri-row-meta sri-file-note">${note}</span>
              <span class="sri-row-meta sri-file-size"
                >${fileSize(paper.size)}</span
              >
              <span class="sri-row-meta sri-file-added"
                >${ago(paper.createdAt)}</span
              >`
      }
    </button>
    ${
      ask
        ? html`<span class="sri-row-actions">
            <button
              class="sri-button sri-small"
              data-act="paper-own"
              data-id="${paper.id}"
            >
              Self-made
            </button>
            <button
              class="sri-button sri-small"
              data-act="paper-context"
              data-id="${paper.id}"
              title="Someone else's work that you keep as context"
            >
              Context
            </button>
          </span>`
        : none
    }
  </li>`;
}

// The names of a table of artifacts' columns; `note` names the gray one.
function paperHead(note: string): Html {
  return html`<div class="sri-file-head" aria-hidden="true">
    <span></span><span>Name</span><span>${note}</span><span>Size</span
    ><span>Added</span>
  </div>`;
}

// The artifacts in two groups, the self-made and the context, newest first
// in each; above them any that have not been said to be either.
function papersPanel(view: View): Html {
  const papers = artifactsOf(view.library);
  const group = (
    title: string,
    kind: SriPaper["kind"],
    empty: string,
  ): Html => {
    const items = papers.filter((paper) => paper.kind === kind).toReversed();
    if (empty === "" && items.length === 0) {
      return none;
    }

    return html`<section
      class="sri-section sri-file-group"
      data-kind="${kind ?? "none"}"
    >
      <div class="sri-section-head">
        <h2 class="sri-heading">${title}</h2>
        <span class="sri-count">${items.length}</span>
      </div>
      ${
        items.length === 0
          ? html`<p class="sri-empty">${empty}</p>`
          : html`<ul class="sri-rows">
              ${join(
                items.map((paper) =>
                  paperRow(
                    paper,
                    projectName(view, paper.projectId) ?? "",
                    kind === null,
                  ),
                ),
              )}
            </ul>`
      }
    </section>`;
  };

  return html`
    <div class="sri-head">
      <div class="sri-head-text">
        <h1 class="sri-title">My artifacts</h1>
        <p class="sri-lede">
          Drop files anywhere on this page to add them. SRI keeps its own copy.
        </p>
      </div>
      <div class="sri-head-actions">
        <button class="sri-button sri-primary" data-act="upload">
          Upload artifacts
        </button>
      </div>
    </div>
    ${
      papers.length === 0
        ? html`<p class="sri-empty">No artifacts yet.</p>`
        : html`${paperHead("Project")}
          ${group("Self-made or context?", null, "")}
          ${group(
            sriPaperKinds.own,
            "own",
            "Nothing of your own yet: write-ups, figures, data, meeting notes.",
          )}
          ${group(
            sriPaperKinds.context,
            "context",
            "No context yet: papers and other work by others that you keep at hand.",
          )}`
    }
  `;
}

function projectsPanel(view: View): Html {
  const {projects, questions} = view.library;
  const papers = artifactsOf(view.library);
  return html`
    <div class="sri-head">
      <h1 class="sri-title">My projects</h1>
      <button class="sri-button sri-primary" data-act="new-project">
        New project
      </button>
    </div>
    ${
      projects.length === 0
        ? html`<p class="sri-empty">
            No projects yet. A project holds artifacts, notes, next steps and
            questions that belong together.
          </p>`
        : html`<ul class="sri-rows">
            ${join(
              projects.map((project) => {
                const meta = [
                  plural(
                    papers.filter((item) => item.projectId === project.id)
                      .length,
                    "artifact",
                  ),
                  `${plural(
                    project.tasks.filter((task) => !task.done).length,
                    "next step",
                  )} open`,
                  plural(
                    questions.filter((item) => item.projectId === project.id)
                      .length,
                    "question",
                  ),
                ];
                return html`<li class="sri-row">
                  <button
                    class="sri-row-main"
                    data-act="show-project"
                    data-id="${project.id}"
                  >
                    <span class="sri-row-title">${project.title}</span>
                    <span class="sri-row-meta"
                      >${[project.description, ...meta]
                        .filter(Boolean)
                        .join(" · ")}</span
                    >
                  </button>
                </li>`;
              }),
            )}
          </ul>`
    }
  `;
}

function projectPanel(view: View): Html {
  const project = view.library.projects.find(
    (item) => item.id === view.projectId,
  )!;
  const papers = artifactsOf(view.library).filter(
    (item) => item.projectId === project.id,
  );
  const questions = view.library.questions.filter(
    (item) => item.projectId === project.id,
  );
  const open = project.tasks.filter((task) => !task.done).length;
  return html`
    <button class="sri-back" data-go="projects">‹ My projects</button>
    <div class="sri-head">
      <div class="sri-head-text">
        <h1 class="sri-title">${project.title}</h1>
        ${
          project.description === ""
            ? none
            : html`<p class="sri-lede">${linked(project.description)}</p>`
        }
      </div>
      <div class="sri-head-actions">
        <button
          class="sri-button"
          data-act="edit-project"
          data-id="${project.id}"
        >
          Edit
        </button>
        <button
          class="sri-button sri-danger"
          data-act="delete-project"
          data-id="${project.id}"
          data-confirm="Really delete?"
        >
          Delete
        </button>
      </div>
    </div>
    <div class="sri-columns">
      <section class="sri-section">
        <div class="sri-section-head">
          <h2 class="sri-heading">Next steps</h2>
          <span class="sri-count">${open} open</span>
        </div>
        <ul class="sri-steps">
          ${join(
            project.tasks.map(
              (task) =>
                html`<li class="sri-step">
                  <label class="sri-step-label">
                    <input
                      class="sri-step-box"
                      type="checkbox"
                      data-change="step"
                      data-id="${task.id}"
                      ${task.done ? html`checked` : none}
                    />
                    <span class="sri-step-text">${linked(task.text)}</span>
                  </label>
                  <button
                    class="sri-link sri-danger"
                    data-act="delete-step"
                    data-id="${task.id}"
                    aria-label="Remove this step"
                    title="Remove"
                  >
                    ×
                  </button>
                </li>`,
            ),
          )}
        </ul>
        <form class="sri-inline-form" data-form="add-step">
          <input
            class="sri-input sri-step-input"
            name="text"
            maxlength="240"
            placeholder="Add a next step"
            aria-label="New next step"
            required
          />
          <button class="sri-button">Add</button>
        </form>
      </section>
      <section class="sri-section">
        <div class="sri-section-head">
          <h2 class="sri-heading">Notes</h2>
          ${
            view.editingNotes
              ? html`<span class="sri-count sri-notes-state">Saved</span>`
              : html`<button class="sri-link" data-act="edit-notes">
                  Edit
                </button>`
          }
        </div>
        ${
          view.editingNotes
            ? html`<textarea
                class="sri-textarea sri-notes"
                data-notes="${project.id}"
                rows="9"
                maxlength="200000"
                placeholder="Notes for this project. Saved as you type."
                aria-label="Project notes"
              ></textarea>`
            : html`<div
                class="sri-notes-view"
                data-act="edit-notes"
                title="Click to edit"
              >
                ${
                  project.notes === ""
                    ? html`<span class="sri-row-meta"
                        >Click to write notes. A link to a Zulip thread becomes
                        a reference you can open.</span
                      >`
                    : linked(project.notes)
                }
              </div>`
        }
      </section>
    </div>
    <section class="sri-section">
      <div class="sri-section-head">
        <h2 class="sri-heading">Artifacts</h2>
        <button class="sri-link" data-act="upload">Add artifacts</button>
      </div>
      ${
        papers.length === 0
          ? html`<p class="sri-empty">
              No artifacts in this project. Add files here, or choose this
              project on an artifact's own page.
            </p>`
          : html`${paperHead("Kind")}
              <ul class="sri-rows">
                ${join(
                  papers
                    .toReversed()
                    .map((paper) =>
                      paperRow(
                        paper,
                        paper.kind === null ? "" : sriPaperKinds[paper.kind],
                      ),
                    ),
                )}
              </ul>`
      }
    </section>
    <section class="sri-section">
      <div class="sri-section-head">
        <h2 class="sri-heading">Questions</h2>
      </div>
      ${askForm("Ask a question about this project")}
      ${join(questions.toReversed().map((item) => questionItem(view, item)))}
    </section>
  `;
}

function askForm(placeholder: string): Html {
  return html`<form class="sri-inline-form" data-form="ask">
    <input
      class="sri-input sri-ask-input"
      name="text"
      maxlength="500"
      placeholder="${placeholder}"
      aria-label="New question"
      required
    />
    <button class="sri-button sri-primary">Ask</button>
  </form>`;
}

// A named block: a label over what it holds. The detail of a question is
// made of these, so each part can be found at a glance.
function block(label: string, body: Html): Html {
  return html`<section class="sri-block">
    <h3 class="sri-block-label">${label}</h3>
    <div class="sri-block-body">${body}</div>
  </section>`;
}

function verdictPill(answer: SriAnswer | undefined): Html {
  const verdict = answer?.verdict ?? null;
  return verdict === null
    ? none
    : html`<span class="sri-verdict" data-verdict="${verdict}"
        >${sriVerdicts[verdict]}</span
      >`;
}

// An answer in full, as on the pages of Iliad's question list: who gave it
// and its verdict, the paper to open, its key points each in a block of its
// own ("Covered: what it covers" is the block Covered; a line without such
// a name is a Note), and the abstract.
function answerCard(view: View, answer: SriAnswer): Html {
  const paper = view.library.papers.find((item) => item.id === answer.paperId);
  const model = answer.from !== "self";
  const by = `${answerers[answer.from]} · ${ago(answer.createdAt)}`;
  const points = answer.summary
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const cut = /^(?<label>[^:]{1,30}):\s*(?<rest>\S.*)$/v.exec(line);
      return block(
        cut?.groups?.label ?? "Note",
        linked(cut?.groups?.rest ?? line),
      );
    });
  // What a model wrote is told apart from what a person wrote by the ground
  // the whole answer stands on, and by these words in the same tone.
  return html`<section
    class="sri-answer-card"
    data-written="${model ? "model" : "person"}"
  >
    <div class="sri-answer-head">
      <h2 class="sri-paper-title">
        ${answer.title === "" ? "Answer" : answer.title}
      </h2>
      ${verdictPill(answer)}
    </div>
    <p class="sri-row-meta">
      ${model ? `${by} · ` : by}${
        model
          ? html`<span class="sri-origin">unverified model output</span>`
          : none
      }
    </p>
    ${
      paper
        ? html`<p class="sri-files">
            <button
              class="sri-file"
              data-act="read-paper"
              data-id="${paper.id}"
              title="Read ${paper.title} here"
            >
              <strong>${model ? "Read the paper" : "Read the file"}</strong>
              <small
                >${fileKind(paper.fileName)}, ${fileSize(paper.size)}</small
              >
            </button>
          </p>`
        : none
    }
    ${
      points.length === 0
        ? none
        : html`<div class="sri-blocks">${join(points)}</div>`
    }
    ${block(model ? "Abstract" : "Answer", linked(answer.text))}
    <div class="sri-answer-meta">
      <span class="sri-spacer"></span>
      <button class="sri-link" data-act="edit-answer" data-id="${answer.id}">
        Edit
      </button>
      <button
        class="sri-link sri-danger"
        data-act="delete-answer"
        data-id="${answer.id}"
        data-confirm="Really remove?"
      >
        Remove
      </button>
    </div>
  </section>`;
}

// The latest answer to a question, if it has one.
function latestAnswer(
  view: View,
  question: SriQuestion,
): SriAnswer | undefined {
  return view.library.answers.findLast(
    (item) => item.questionId === question.id,
  );
}

// Where a question stands, in a few words. Who answered is set in the tone
// of a model's writing where a model did.
function questionStatus(view: View, question: SriQuestion): Html {
  const answers = view.library.answers.filter(
    (item) => item.questionId === question.id,
  );
  const latest = answers.at(-1);
  if (latest) {
    const who =
      latest.from === "self"
        ? html`here`
        : html`by <span class="sri-origin">${answerers[latest.from]}</span>`;
    return html`${
      answers.length === 1 ? "Answered" : `${answers.length} answers, latest`
    }
    ${who} ${ago(latest.createdAt)}`;
  }

  return html`${
    question.sentTo === null
      ? "Not sent yet"
      : `Sent to ${sriDestinations[question.sentTo]} ${ago(
          question.sentAt ?? question.createdAt,
        )}`
  }`;
}

function questionMeta(view: View, question: SriQuestion): Html {
  return html`${questionStatus(view, question)} ·
  ${[
    `asked ${question.askedBy === "" ? "" : `by ${question.askedBy} `}${ago(
      question.createdAt,
    )}`,
    projectName(view, question.projectId),
  ]
    .filter(Boolean)
    .join(" · ")}`;
}

export function choices(
  labels: Record<string, string>,
  selected?: string,
): Html {
  return join(
    Object.entries(labels).map(
      ([value, label]) =>
        html`<option
          value="${value}"
          ${value === selected ? html`selected` : none}
        >
          ${label}
        </option>`,
    ),
  );
}

// A question in a list: its title, where it stands and, once answered, the
// verdict. It opens only as far as its statement; everything else is on
// its own page, one click on.
function questionItem(view: View, question: SriQuestion): Html {
  const latest = latestAnswer(view, question);
  return html`<details
    class="sri-question"
    data-expand="${question.id}"
    ${view.expanded.has(question.id) ? html`open` : none}
  >
    <summary class="sri-question-summary">
      <span class="sri-question-text">${question.text}</span>
      <span class="sri-entry-meta">
        <span class="sri-row-meta">${questionMeta(view, question)}</span>
        ${verdictPill(latest)}
      </span>
    </summary>
    <div class="sri-question-body">
      ${
        question.detail === ""
          ? html`<p class="sri-empty">No statement yet.</p>`
          : html`<p class="sri-statement">${linked(question.detail)}</p>`
      }
      <div class="sri-form-row">
        ${join(question.threads.map((url) => reference(url)))}
        <span class="sri-spacer"></span>
        <button
          class="sri-button"
          data-act="show-question"
          data-id="${question.id}"
        >
          ${latest ? "Details and answer" : "Details"}
        </button>
      </div>
    </div>
  </details>`;
}

// Questions and their answers in one list. A question says where it stands
// and, once answered, by whom and with what verdict; its page has the
// answers in full. Among the answered, counts by verdict also filter, in
// the manner of Iliad's question list.
function questionsPanel(view: View): Html {
  const {questions} = view.library;
  const counts: Record<Filter, number> = {
    all: questions.length,
    open: 0,
    sent: 0,
    answered: 0,
  };
  for (const question of questions) {
    counts[questionState(view, question)] += 1;
  }

  const answered = questions.filter((item) => isAnswered(view, item));
  const byVerdict = view.filter === "answered" && view.verdict !== "all";
  const shown = questions
    .filter(
      (item) =>
        (view.filter === "all" || questionState(view, item) === view.filter) &&
        (!byVerdict || latestAnswer(view, item)?.verdict === view.verdict),
    )
    .toReversed();
  const empty: Record<Filter, string> = {
    all: "No questions yet. Pose one above: a short title now, its statement and the Zulip threads it came out of with Edit.",
    open:
      questions.length === 0
        ? "No questions yet."
        : "No open questions. Every one has been sent or answered.",
    sent: "Nothing is out for an answer. Bundle open questions to send them.",
    answered: byVerdict
      ? "No answer has this verdict."
      : "No question has an answer yet. What comes back from Anthropic or from our swarm is posted under its question.",
  };
  return html`
    <div class="sri-head">
      <h1 class="sri-title">Questions and answers</h1>
      <div class="sri-head-actions">
        <button
          class="sri-button"
          data-act="bundle"
          title="Send the open questions to Anthropic or to our swarm"
        >
          Bundle open questions
        </button>
        <div class="sri-segments" role="group" aria-label="Show">
          ${join(
            filters.map(
              ([name, label]) =>
                html`<button
                  class="sri-segment"
                  data-act="filter"
                  data-id="${name}"
                  aria-pressed="${view.filter === name}"
                >
                  ${label}
                  <span class="sri-segment-count">${counts[name]}</span>
                </button>`,
            ),
          )}
        </div>
      </div>
    </div>
    ${askForm("Pose a question")}
    ${
      view.filter === "answered" && answered.length > 0
        ? html`<div
              class="sri-tally"
              role="group"
              aria-label="Show answered questions by verdict"
            >
              <button
                class="sri-tally-item"
                data-act="verdict"
                data-id="all"
                aria-pressed="${view.verdict === "all"}"
              >
                <strong>${answered.length}</strong> All
              </button>
              ${join(
                Object.entries(sriVerdicts).map(
                  ([name, label]) =>
                    html`<button
                      class="sri-tally-item sri-verdict"
                      data-verdict="${name}"
                      data-act="verdict"
                      data-id="${name}"
                      aria-pressed="${view.verdict === name}"
                    >
                      <strong
                        >${
                          answered.filter(
                            (item) =>
                              latestAnswer(view, item)?.verdict === name,
                          ).length
                        }</strong
                      >
                      ${label}
                    </button>`,
                ),
              )}
            </div>
            <p class="sri-unverified">
              Answers from Anthropic and from our swarm are unverified model
              output: an answer may be labelled solved and still have a gap.
            </p>`
        : none
    }
    ${
      shown.length === 0
        ? html`<p class="sri-empty">${empty[view.filter]}</p>`
        : join(shown.map((item) => questionItem(view, item)))
    }
  `;
}

// One question on a page of its own: its statement, the Zulip threads it
// came out of, and each answer in full.
function questionPanel(view: View): Html {
  const question = view.library.questions.find(
    (item) => item.id === view.questionId,
  );
  if (!question) {
    return questionsPanel(view);
  }

  const answers = view.library.answers.filter(
    (item) => item.questionId === question.id,
  );
  return html`
    <button class="sri-back" data-act="back">‹ Back</button>
    <div class="sri-head">
      <div class="sri-head-text">
        <h1 class="sri-title">${question.text}</h1>
        <p class="sri-lede">${questionMeta(view, question)}</p>
      </div>
      <div class="sri-head-actions">
        <button
          class="sri-button"
          data-act="edit-question"
          data-id="${question.id}"
        >
          Edit
        </button>
        <button
          class="sri-button sri-danger"
          data-act="delete-question"
          data-id="${question.id}"
          data-confirm="Really delete?"
        >
          Delete
        </button>
      </div>
    </div>
    ${block(
      "Statement",
      question.detail === ""
        ? html`<span class="sri-row-meta"
            >No statement yet. Add one with Edit.</span
          >`
        : linked(question.detail),
    )}
    ${
      question.threads.length === 0
        ? none
        : block(
            "Zulip threads",
            html`<span class="sri-threads"
              >${join(question.threads.map((url) => reference(url)))}</span
            >`,
          )
    }
    ${join(answers.map((answer) => answerCard(view, answer)))}
    <div class="sri-form-row sri-detail-foot">
      <button class="sri-link" data-act="write-answer" data-id="${question.id}">
        Post an answer
      </button>
      ${
        question.sentTo === null
          ? none
          : html`<button
              class="sri-link"
              data-act="unsend-question"
              data-id="${question.id}"
            >
              Mark as not sent
            </button>`
      }
    </div>
  `;
}

// An artifact's own page, which says what it is before it is opened: its
// name, a description in the person's words, and what else is known about
// it. All of that is changed where it stands. The file itself is opened
// from here (see readingPanel). An answer's file is no artifact and has no
// such page.
function artifactPanel(view: View): Html {
  const paper = artifactsOf(view.library).find(
    (item) => item.id === view.reader?.id,
  );
  if (!paper) {
    return papersPanel(view);
  }

  const shown = sriViewable.some((extension) =>
    paper.fileName.toLowerCase().endsWith(extension),
  );
  const kind = (name: "own" | "context", title: string): Html =>
    html`<button
      class="sri-segment"
      data-act="paper-${name}"
      data-id="${paper.id}"
      aria-pressed="${paper.kind === name}"
      title="${title}"
    >
      ${sriPaperKinds[name]}
    </button>`;
  return html`
    <button class="sri-back" data-act="back">‹ Back</button>
    <div class="sri-head">
      <div class="sri-head-text sri-head-wide">
        <input
          class="sri-title sri-title-input"
          data-change="paper-title"
          data-id="${paper.id}"
          value="${paper.title}"
          maxlength="240"
          spellcheck="false"
          aria-label="Name"
          title="Click to rename"
        />
        <p class="sri-lede">
          ${[
            fileKind(paper.fileName),
            fileSize(paper.size),
            `added ${ago(paper.createdAt)}`,
            paper.openedAt === null
              ? "not opened yet"
              : `last opened ${ago(paper.openedAt)}`,
          ].join(" · ")}
        </p>
      </div>
      <div class="sri-head-actions">
        ${
          shown
            ? html`<button
                class="sri-button sri-primary"
                data-act="read-paper"
                data-id="${paper.id}"
                title="Show it here, inside the app"
              >
                Open
              </button>`
            : none
        }
        <button
          class="sri-button ${shown ? "" : "sri-primary"}"
          data-act="open-outside"
          data-id="${paper.id}"
        >
          Open in its default app
        </button>
        <button
          class="sri-button sri-danger"
          data-act="delete-paper"
          data-id="${paper.id}"
          data-confirm="Really remove?"
        >
          Remove
        </button>
      </div>
    </div>
    <section class="sri-section sri-section-first">
      <div class="sri-section-head">
        <h2 class="sri-heading">Description</h2>
        ${
          view.editingText
            ? html`<span class="sri-count">Saved when you leave the box</span>`
            : html`<button class="sri-link" data-act="edit-description">
                Edit
              </button>`
        }
      </div>
      ${
        view.editingText
          ? html`<textarea
              class="sri-textarea sri-notes"
              data-description="${paper.id}"
              rows="7"
              maxlength="5000"
              placeholder="What it is, what it shows, why you keep it."
              aria-label="Description of the artifact"
            ></textarea>`
          : html`<div
              class="sri-notes-view sri-description"
              data-act="edit-description"
              title="Click to edit"
            >
              ${
                paper.description === ""
                  ? html`<span class="sri-row-meta"
                      >No description yet. Click to say what it is, what it
                      shows and why you keep it.</span
                    >`
                  : linked(paper.description)
              }
            </div>`
      }
    </section>
    <section class="sri-section">
      <div class="sri-section-head">
        <h2 class="sri-heading">Details</h2>
      </div>
      <div class="sri-facts">
        <span class="sri-fact-name">Self-made or context</span>
        <div
          class="sri-segments"
          role="group"
          aria-label="Self-made or context"
        >
          ${kind("own", "Your own work")}
          ${kind("context", "Someone else's work that you keep as context")}
        </div>
        <label class="sri-fact-name" for="sri-paper-project">Project</label>
        <select
          class="sri-select"
          id="sri-paper-project"
          data-change="paper-project"
          data-id="${paper.id}"
        >
          <option value="">None</option>
          ${join(
            view.library.projects.map(
              (project) =>
                html`<option
                  value="${project.id}"
                  ${project.id === paper.projectId ? html`selected` : none}
                >
                  ${project.title}
                </option>`,
            ),
          )}
        </select>
        <label class="sri-fact-name" for="sri-paper-tags">Tags</label>
        <input
          class="sri-input"
          id="sri-paper-tags"
          data-change="paper-tags"
          data-id="${paper.id}"
          value="${paper.tags.join(", ")}"
          placeholder="alignment, to read"
          spellcheck="false"
        />
      </div>
    </section>
  `;
}

// A file shown inside the app, in a web view of its own that shares nothing
// with the Zulip side: an artifact, opened from its page, or an answer's
// file, opened from the question's. Back leads to where it was opened.
function readingPanel(view: View): Html {
  const paper = view.library.papers.find((item) => item.id === view.reader?.id);
  const url = view.reader?.url ?? null;
  if (!paper || url === null) {
    return artifactPanel(view);
  }

  return html`
    <div class="sri-reader-bar">
      <button class="sri-back" data-act="back">‹ Back</button>
      <strong class="sri-reader-title">${paper.title}</strong>
      <button class="sri-link" data-act="open-outside" data-id="${paper.id}">
        Open in its default app
      </button>
    </div>
    <webview
      class="sri-reader"
      src="${url}"
      partition="sri-reader"
      plugins
    ></webview>
  `;
}

// ---------------------------------------------------------------- meetings
// Meetings are fetched from Google Meet and prepared by the app itself (see
// app/main/sri-meetings.ts). These panels list them, say which are research
// meetings, let the notes be edited where they are read, show what was
// said, and for a research meeting take it through what is censored,
// approval and saving.

// Where a meeting stands, in words.
const meetingStatus = new Map([
  ["prepared", "Ready to review"],
  ["reviewing", "In review"],
  ["preparing", "Being prepared"],
  ["preparation_failed", "Could not be prepared"],
  ["fetched", "Not prepared"],
  ["published", "Saved"],
  ["done", "Done"],
  ["skipped", "Skipped"],
]);
const closedMeetings = new Set(["published", "done", "skipped"]);

export function isWaiting(meeting: SriMeeting): boolean {
  return !closedMeetings.has(meeting.status);
}

function meetingMeta(meeting: SriMeeting): string {
  const date = new Date(meeting.start);
  return [
    Number.isNaN(date.getTime())
      ? undefined
      : date.toLocaleDateString("en-GB", {
          day: "numeric",
          month: "short",
          year: "numeric",
        }),
    meeting.participants.join(", "),
    meetingStatus.get(meeting.status) ?? "Needs attention",
  ]
    .filter(Boolean)
    .join(" · ");
}

// Research or private, and whether that is still only the model's proposal.
function kindChip(meeting: SriMeeting): Html {
  const {value, by} = meeting.research;
  if (value === null) {
    return none;
  }

  return html`<span
    class="sri-meeting-kind"
    data-kind="${value ? "research" : "private"}"
    >${value ? "Research" : "Private"}${by === "model" ? " · suggested" : ""}</span
  >`;
}

// Before there are meetings to list: still reading them, or unable to.
function meetingsSetup(inbox: SriMeetings | undefined): Html {
  const head = html`<div class="sri-head">
    <h1 class="sri-title">Meetings</h1>
  </div>`;
  if (inbox?.state !== "error") {
    return html`${head}
      <p class="sri-empty">Reading your meetings…</p>`;
  }

  return html`${head}
    <p class="sri-empty">The meetings on this computer could not be read.</p>
    <p class="sri-problem">${inbox.message}</p>
    <div class="sri-quick">
      <button class="sri-button sri-primary" data-act="meetings" data-id="list">
        Try again
      </button>
    </div>`;
}

// Whether new meetings arrive: Google connected or not, and what went
// wrong the last time it was asked.
function googleLine(view: View, connected: boolean, problem: string): Html {
  const busy = view.meetingBusy;
  return html`
    ${problem === "" ? none : html`<p class="sri-problem">${problem}</p>`}
    <p class="sri-detail-foot sri-row-meta">
      ${
        connected
          ? html`Google Meet is connected: new transcripts are fetched and
              prepared while this app is open ·
              <button
                class="sri-link"
                data-act="meetings"
                data-id="check"
                ${busy === "" ? "" : "disabled"}
              >
                ${busy === "check" ? "Looking…" : "Look now"}
              </button>
              ·
              <button
                class="sri-link"
                data-act="meetings"
                data-id="disconnect"
                data-confirm="Disconnect Google?"
              >
                Disconnect
              </button>`
          : html`Google is not connected, so no new meetings arrive ·
              <button
                class="sri-link"
                data-act="meetings"
                data-id="connect"
                ${busy === "" ? "" : "disabled"}
              >
                ${
                  busy === "connect"
                    ? "Waiting for the sign-in in your browser…"
                    : "Connect Google…"
                }
              </button>`
      }
    </p>
  `;
}

function meetingsPanel(view: View): Html {
  const inbox = view.meetings;
  if (inbox?.state !== "ready") {
    return meetingsSetup(inbox);
  }

  const waiting = inbox.meetings.filter((meeting) => isWaiting(meeting));
  const shown = view.meetingFilter === "waiting" ? waiting : inbox.meetings;
  const segment = (name: View["meetingFilter"], label: string, count: number) =>
    html`<button
      class="sri-segment"
      data-act="meeting-filter"
      data-id="${name}"
      aria-pressed="${view.meetingFilter === name}"
    >
      ${label} <span class="sri-segment-count">${count}</span>
    </button>`;
  return html`
    <div class="sri-head">
      <div class="sri-head-text">
        <h1 class="sri-title">Meetings</h1>
        <p class="sri-lede">
          A research meeting is censored, and its censored version can be saved
          or added to SRI. Any other meeting stays as your private notes.
        </p>
      </div>
      <div class="sri-head-actions">
        <div class="sri-segments" role="group" aria-label="Show meetings">
          ${segment("waiting", "To do", waiting.length)}
          ${segment("all", "All", inbox.meetings.length)}
        </div>
      </div>
    </div>
    ${
      shown.length === 0
        ? html`<p class="sri-empty">
            ${
              inbox.meetings.length === 0
                ? "No meetings yet. They arrive once Google Meet has made a transcript of one, and stay on this computer."
                : "Nothing left to do. Every meeting is saved, done or skipped."
            }
          </p>`
        : html`<ul class="sri-rows">
            ${join(
              shown.map(
                (meeting) =>
                  html`<li class="sri-row">
                    <button
                      class="sri-row-main"
                      data-act="show-meeting"
                      data-id="${meeting.id}"
                    >
                      <span class="sri-row-title">${meeting.title}</span>
                      <span class="sri-entry-meta">
                        <span class="sri-row-meta"
                          >${meetingMeta(meeting)}</span
                        >
                        ${kindChip(meeting)}
                      </span>
                    </button>
                    ${
                      meeting.research.value === null &&
                      meeting.status !== "preparing"
                        ? html`<span class="sri-row-actions">
                            <span class="sri-row-meta">Research?</span>
                            <button
                              class="sri-link"
                              data-act="meeting-research"
                              data-id="${meeting.id}"
                            >
                              Yes
                            </button>
                            <button
                              class="sri-link"
                              data-act="meeting-private"
                              data-id="${meeting.id}"
                            >
                              No
                            </button>
                          </span>`
                        : none
                    }
                  </li>`,
              ),
            )}
          </ul>`
    }
    ${googleLine(view, inbox.connected, inbox.problem)}
  `;
}

// A summary is Markdown, shown with its headings, bold words and tables set
// as such and everything else as written. It is edited where it is shown,
// so what is shown must be readable back into the same Markdown. Every line
// is one piece of the page that remembers the marks it began with ("## ",
// "> "); a table is one piece whose rows remember the line they came from,
// so a row nobody touched is written back exactly as it was; and bold words
// are the only thing inside a line or a cell that is not plain text. The
// pieces are spans, since the whitespace in them is part of the text.

// The cells of one row of a Markdown table, or undefined if the line is not
// such a row. A bar written as "\|" is part of a cell.
export function tableCells(line: string): string[] | undefined {
  const row = line.trim();
  if (!row.startsWith("|") || row.length < 2) {
    return undefined;
  }

  return row
    .slice(
      1,
      row.endsWith("|") && !row.endsWith(String.raw`\|`) ? -1 : undefined,
    )
    .split(/(?<!\\)\|/v)
    .map((cell) => cell.trim().replaceAll(String.raw`\|`, "|"));
}

// The line under a table's first row: bars, dashes and colons only.
const tableRule = /^\s*\|(?:\s*:?-+:?\s*\|)+\s*$/v;

function boldWords(line: string): Html {
  return join(
    line
      .split(/(?<bold>\*\*[^*]+\*\*)/v)
      .map((part) =>
        /^\*\*[^*]+\*\*$/v.test(part)
          ? html`<strong>${part.slice(2, -2)}</strong>`
          : html`${part}`,
      ),
  );
}

function tableRow(line: string, head: boolean): Html {
  return html`<span
    class="sri-md-row${head ? " sri-md-head" : ""}"
    data-source="${line}"
    >${join(
      (tableCells(line) ?? []).map(
        (cell) =>
          html`<span class="sri-md-cell"
            >${cell === "" ? html`<br />` : boldWords(cell)}</span
          >`,
      ),
    )}</span
  >`;
}

function summaryLine(line: string): Html {
  const quote = /^> ?/v.exec(line)?.[0] ?? "";
  const rest = line.slice(quote.length);
  const heading = /^(?<marks>#{1,4})\s+(?<title>\S.*)$/v.exec(rest)?.groups;
  if (heading) {
    // A heading carries the mark that folds what is under it (see
    // foldSections). The mark holds no text, so it is not read back.
    return html`<span
      class="sri-md-heading"
      data-marks="${quote}${heading.marks} "
      ><span
        class="sri-md-fold"
        contenteditable="false"
        data-fold
        title="Fold or unfold this part"
      ></span
      >${boldWords(heading.title!)}</span
    >`;
  }

  // What the notes say about themselves (that they are a draft, that a
  // model wrote them) is set small, so that the notes begin with the notes.
  const label = [
    "**Draft — awaiting ",
    "AI-written ",
    "Local copy; not for publication",
  ].some((start) => rest.startsWith(start));
  const bullet = /^\s*[*\-] /v.test(rest);
  return html`<span
    class="sri-md-line${label ? " sri-md-label" : ""}${bullet ? " sri-md-bullet" : ""}"
    data-marks="${quote}"
    >${rest.trim() === "" ? html`<br />` : boldWords(rest)}</span
  >`;
}

function summaryText(text: string): Html {
  const lines = text.trim().split("\n");
  const pieces: Html[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index]!;
    const rule = lines[index + 1];
    // A table is a row, a rule under it, and the rows that follow.
    if (rule !== undefined && tableRule.test(rule) && tableCells(line)) {
      let end = index + 2;
      while (end < lines.length && tableCells(lines[end]!)) {
        end += 1;
      }

      pieces.push(
        html`<span class="sri-md-table" data-rule="${rule}"
          >${tableRow(line, true)}${join(
            lines.slice(index + 2, end).map((row) => tableRow(row, false)),
          )}</span
        >`,
      );
      index = end;
    } else {
      pieces.push(summaryLine(line));
      index += 1;
    }
  }

  return join(pieces);
}

// The text of a piece of the page, with bold words marked as in Markdown.
function writtenWords(node: Node): string {
  if (node.nodeName === "BR") {
    return "\n";
  }

  if (node.childNodes.length === 0) {
    return node.textContent ?? "";
  }

  const inner = [...node.childNodes]
    .map((child) => writtenWords(child))
    .join("");
  return (node.nodeName === "STRONG" || node.nodeName === "B") &&
    inner.trim() !== ""
    ? `**${inner}**`
    : inner;
}

// A table as Markdown. A row whose cells are as they came is written as it
// came; a changed or new row is written plainly; a new row left empty is
// not written at all.
function writtenTable(table: HTMLElement): string {
  const lines: string[] = [];
  for (const [index, row] of [...table.children].entries()) {
    const cells = [...row.children].map((cell) =>
      writtenWords(cell).replaceAll(/\s+/gv, " ").trim(),
    );
    const source = row instanceof HTMLElement ? row.dataset.source : undefined;
    const before = source === undefined ? undefined : tableCells(source);
    if (
      source !== undefined &&
      before?.length === cells.length &&
      before.every((cell, at) => cell.replaceAll(/\s+/gv, " ") === cells[at])
    ) {
      lines.push(source);
    } else if (cells.some((cell) => cell !== "")) {
      lines.push(
        `| ${cells.map((cell) => cell.replaceAll("|", String.raw`\|`)).join(" | ")} |`,
      );
    }

    if (index === 0) {
      lines.push(table.dataset.rule ?? "");
    }
  }

  return lines.join("\n");
}

// The Markdown of a summary as it now stands on the page, after typing.
export function summaryMarkdown(shown: Element): string {
  return (
    [...shown.childNodes]
      .map((piece) => {
        if (
          piece instanceof HTMLElement &&
          piece.classList.contains("sri-md-table")
        ) {
          return writtenTable(piece);
        }

        // A line break that only holds an empty line open is not text.
        const text = writtenWords(piece).replace(
          piece.lastChild?.nodeName === "BR" ? /\n$/v : /$^/v,
          "",
        );
        const marks =
          piece instanceof HTMLElement ? (piece.dataset.marks ?? "") : "";
        return marks + text;
      })
      .join("\n")
      .replaceAll(" ", " ")
      // However it was typed, one empty line separates as well as several.
      .replaceAll(/\n{3,}/gv, "\n\n")
      .trim()
  );
}

// A part of a meeting's notes as it stands on the page: a heading and the
// lines under it, up to the next heading. The first heading is the title
// if the headings after it are of a lower rank.
export type NotesPart = {
  heading: HTMLElement;
  title: string;
  isTitle: boolean;
  lines: HTMLElement[];
};

// A line that only labels something: "- Date: 4 Dec 2026".
const labelled = /^(?:- )?[^:]{1,30}: /v;

// Whether a part of the notes starts folded. The lines under the title do
// if they only say what the page says already (the date, who was there);
// so does the long tail of a meeting, its open questions and its
// discussion. What the person chose for a part goes before this (sri.ts).
export function foldedAtFirst(part: NotesPart): boolean {
  if (!part.isTitle) {
    return /^(?:open questions|discussion)\b/iv.test(part.title.trim());
  }

  const written = part.lines.filter(
    (line) => (line.textContent ?? "").trim() !== "",
  );
  return (
    written.length > 0 &&
    written.every(
      (line) =>
        line.classList.contains("sri-md-label") ||
        labelled.test((line.textContent ?? "").trim()),
    )
  );
}

// Folds the notes where they stand: for every heading, `folded` says
// whether the lines under it are put out of sight. Nothing is taken out of
// the page, so what is read back from it (summaryMarkdown) is the same
// folded or not. A heading is told how many lines it has under it, which
// it shows while they are out of sight. This is done again whenever the
// notes are drawn or a part is folded, not while they are typed into.
export function foldSections(
  shown: Element,
  folded: (part: NotesPart) => boolean,
): void {
  const pieces = [...shown.children].filter(
    (piece): piece is HTMLElement => piece instanceof HTMLElement,
  );
  const rank = (heading: HTMLElement): number =>
    (heading.dataset.marks ?? "").replace(/^> ?/v, "").trim().length;
  const headings = pieces.filter((piece) =>
    piece.classList.contains("sri-md-heading"),
  );
  const [first, ...others] = headings;
  const title =
    first !== undefined &&
    rank(first) === 1 &&
    others.some((heading) => rank(heading) > 1)
      ? first
      : undefined;
  const parts: NotesPart[] = [];
  for (const piece of pieces) {
    if (piece.classList.contains("sri-md-heading")) {
      parts.push({
        heading: piece,
        title: piece.textContent ?? "",
        isTitle: piece === title,
        lines: [],
      });
    } else {
      parts.at(-1)?.lines.push(piece);
    }
  }

  for (const part of parts) {
    let count = 0;
    for (const line of part.lines) {
      if (line.classList.contains("sri-md-table")) {
        count += Math.max(0, line.children.length - 1);
      } else if ((line.textContent ?? "").trim() !== "") {
        count += 1;
      }
    }

    const fold = count > 0 && folded(part);
    part.heading.dataset.count = String(count);
    part.heading.dataset.folded = String(fold);
    part.heading.dataset.part = part.isTitle ? "title" : "section";
    for (const [index, line] of part.lines.entries()) {
      line.classList.toggle("sri-md-folded", fold);
      // The empty line Markdown has under a heading takes no room.
      line.classList.toggle(
        "sri-md-gap",
        index === 0 && (line.textContent ?? "").trim() === "",
      );
    }
  }
}

// ------------------------------------------------------------------ brief
// A meeting opens on its notes in brief: what the meeting came to, at a
// glance. The brief is written by the model, from the notes, in a few
// words a point (writtenBrief). Until it is there, the notes themselves
// are shown cut down (briefParts): every point one line, cut off where the
// line ends and shown whole when clicked, the long tail (open questions,
// discussion) only a heading and a count until it is opened. Either way
// what the notes say about themselves, their title and the date are left
// out, since the page has them, and nothing is typed into here: the notes
// in full are the next side of the page.

// A point of the notes: its words, or for a row of a table its cells.
type BriefPoint = {text: string; cells?: string[]; nested: boolean};
type BriefPart = {title: string; prose: boolean; points: BriefPoint[]};

const briefLabels = [
  "**Draft — awaiting ",
  "AI-written ",
  "Local copy; not for publication",
];

// The parts of a meeting's notes and the points of each, read out of their
// Markdown. The title is left out, and so are the lines under it that only
// label something (the date, who was there); what else stands there, and
// notes without parts, are a part without a name.
export function briefParts(text: string): BriefPart[] {
  const lines = text
    .trim()
    .split("\n")
    .map((line) => line.replace(/^> ?/v, ""));
  const headed = lines.some((line) => /^#{2,4}\s+\S/v.test(line));
  const label = /^(?:\*\*[^*]{1,30}\*\*:?|[^*:]{1,30}:) /v;
  const parts: BriefPart[] = [];
  let part: BriefPart | undefined;
  let titled = false; // Under the title, until the first part
  const points = (): BriefPoint[] => {
    if (!part) {
      part = {title: "", prose: false, points: []};
      parts.push(part);
    }

    return part.points;
  };

  let index = 0;
  while (index < lines.length) {
    const line = lines[index]!;
    const heading = /^(?<marks>#{1,4})\s+(?<title>\S.*)$/v.exec(line)?.groups;
    const next = lines[index + 1];
    if (heading) {
      if (headed && heading.marks === "#") {
        titled = true;
        part = undefined;
      } else {
        titled = false;
        const title = heading.title!.replaceAll("**", "").trim();
        part = {
          title,
          prose: /^(?:in short|summary|tl;?dr)\b/iv.test(title),
          points: [],
        };
        parts.push(part);
      }

      index += 1;
    } else if (next !== undefined && tableRule.test(next) && tableCells(line)) {
      // A table: every row under its first is a point.
      index += 2;
      while (index < lines.length && tableCells(lines[index]!)) {
        const cells = tableCells(lines[index]!)!;
        if (cells.some((cell) => cell !== "")) {
          points().push({text: cells.join(" "), cells, nested: false});
        }

        index += 1;
      }
    } else {
      const bullet = /^(?<indent>\s*)[*\-] (?<words>.*)$/v.exec(line)?.groups;
      const words = (bullet?.words ?? line).trim();
      if (
        words !== "" &&
        briefLabels.every((start) => !words.startsWith(start)) &&
        !(titled && label.test(words))
      ) {
        points().push({
          text: words,
          nested: (bullet?.indent ?? "").length >= 2,
        });
      }

      index += 1;
    }
  }

  return parts.filter((one) => one.points.length > 0);
}

function briefPoint(point: BriefPoint, prose: boolean): Html {
  if (prose) {
    return html`<li class="sri-brief-prose">${boldWords(point.text)}</li>`;
  }

  if (point.cells && point.cells.length >= 2) {
    // A row of a table: who, what, and when if the table says.
    const [who, ...rest] = point.cells;
    const when = rest.length >= 2 ? rest.at(-1)! : "";
    const what = (rest.length >= 2 ? rest.slice(0, -1) : rest).join(" · ");
    return html`<li
      class="sri-brief-point sri-brief-row"
      data-clamp
      title="${point.cells.filter(Boolean).join(" · ")}"
    >
      <span class="sri-brief-who">${boldWords(who!)}</span
      ><span class="sri-brief-what">${boldWords(what)}</span
      ><span class="sri-brief-when">${boldWords(when)}</span>
    </li>`;
  }

  return html`<li
    class="sri-brief-point${point.nested ? " sri-brief-nested" : ""}"
    data-clamp
    title="${point.text.replaceAll("**", "")}"
  >
    <span class="sri-brief-what">${boldWords(point.text)}</span>
  </li>`;
}

// The brief the model wrote of the notes (see SriBrief): what the meeting
// came to, then its points in a few words each, a discussion point as what
// it is about and what was said. Every piece of it is typed into where it
// stands; what stands on the page is read back by readBrief. The mark at
// the end of a point shows the point of the notes it was taken from, in
// full, under it.
function writtenBrief(notes: SriMeetingNotes, brief: SriBrief): Html {
  const parts = briefParts(notes.summary);
  const whole = (title: RegExp, from: number): string => {
    const point = parts.find((part) => title.test(part.title))?.points[
      from - 1
    ];
    return (
      point?.cells?.filter(Boolean).join(" · ") ??
      point?.text ??
      ""
    ).replaceAll("**", "");
  };

  // A piece that is typed into: which of the item's things it is.
  const typed = (kind: string, field: string, words: string): Html =>
    html`<span
      class="sri-brief-${kind}"
      data-field="${field}"
      contenteditable="plaintext-only"
      spellcheck="true"
      role="textbox"
      >${words}</span
    >`;
  const line = (from: number, cells: Html, full: string): Html =>
    html`<li class="sri-brief-point" data-from="${from}">
      ${cells}${
        full === ""
          ? none
          : html`<button
                class="sri-brief-more"
                data-more
                title="The point of the notes this is taken from"
                aria-label="Show the point of the notes this is taken from"
              >
                ⋯</button
              ><span class="sri-brief-full">${full}</span>`
      }
    </li>`;
  // A part whose points stand alone on their lines has them numbered.
  const part = (
    name: string,
    title: string,
    lines: Html[],
    numbered = false,
  ): Html =>
    lines.length === 0
      ? none
      : html`<section class="sri-brief-part" data-part="${name}">
          <h3 class="sri-brief-heading">
            ${title}
            <span class="sri-brief-count">${lines.length}</span>
          </h3>
          <ul class="sri-brief-points${numbered ? " sri-brief-numbered" : ""}">
            ${join(lines)}
          </ul>
        </section>`;
  return html`<div class="sri-brief sri-brief-terse" data-brief="${notes.id}">
    <span
      class="sri-brief-gist"
      data-field="inShort"
      contenteditable="plaintext-only"
      spellcheck="true"
      role="textbox"
      aria-label="What the meeting came to"
      >${brief.inShort}</span
    >
    ${part(
      "decisions",
      "Decisions",
      brief.decisions.map((one) =>
        line(
          one.from,
          typed("what", "text", one.text),
          whole(/^decisions\b/iv, one.from),
        ),
      ),
      true,
    )}
    ${part(
      "actions",
      "Action items",
      brief.actions.map((one) =>
        line(
          one.from,
          html`${typed("who", "owner", one.owner)}${typed(
            "what",
            "task",
            one.task,
          )}${typed("when", "due", one.due)}`,
          whole(/^action items\b/iv, one.from),
        ),
      ),
    )}
    ${part(
      "questions",
      "Open questions",
      brief.questions.map((one) =>
        line(
          one.from,
          typed("what", "text", one.text),
          whole(/^open questions\b/iv, one.from),
        ),
      ),
      true,
    )}
    ${part(
      "discussion",
      "Discussion",
      brief.discussion.map((one) =>
        line(
          one.from,
          html`${typed("topic", "topic", one.topic)}${typed(
            "what",
            "gist",
            one.gist,
          )}`,
          whole(/^discussion\b/iv, one.from),
        ),
      ),
    )}
  </div>`;
}

// The brief as it now stands on the page, after typing: every piece on one
// line, and without the points that were emptied.
export function readBrief(shown: Element): SriBrief {
  const said = (piece: Element | null): string =>
    (piece?.textContent ?? "").split(/\s+/v).filter(Boolean).join(" ");
  const named = (
    within: Element,
    key: "part" | "field",
    name: string,
  ): HTMLElement | null =>
    [...within.children].find(
      (child): child is HTMLElement =>
        child instanceof HTMLElement && child.dataset[key] === name,
    ) ?? null;
  const rows = (part: string): HTMLElement[] => [
    ...(named(shown, "part", part)?.querySelectorAll<HTMLElement>(
      ":scope .sri-brief-point",
    ) ?? []),
  ];
  const piece = (row: Element, field: string): string =>
    said(named(row, "field", field));
  const from = (row: HTMLElement): number => {
    const point = Number(row.dataset.from);
    return Number.isSafeInteger(point) && point > 0 ? point : 0;
  };

  return {
    inShort: said(named(shown, "field", "inShort")),
    decisions: rows("decisions")
      .map((row) => ({text: piece(row, "text"), from: from(row)}))
      .filter((one) => one.text !== ""),
    actions: rows("actions")
      .map((row) => ({
        owner: piece(row, "owner"),
        task: piece(row, "task"),
        due: piece(row, "due"),
        from: from(row),
      }))
      .filter((one) => one.task !== ""),
    questions: rows("questions")
      .map((row) => ({text: piece(row, "text"), from: from(row)}))
      .filter((one) => one.text !== ""),
    discussion: rows("discussion")
      .map((row) => ({
        topic: piece(row, "topic"),
        gist: piece(row, "gist"),
        from: from(row),
      }))
      .filter((one) => one.topic !== ""),
  };
}

// What stands under a brief about the brief itself: that a shorter one is
// being written, or can be; that the one shown is of earlier notes; that a
// person changed it, so that it is theirs until they ask for another.
function briefNote(notes: SriMeetingNotes): Html {
  const again = (words: string, sure = ""): Html =>
    html`<button
      class="sri-link"
      data-act="meeting-brief"
      ${sure === "" ? none : html`data-confirm="${sure}"`}
    >
      ${words}
    </button>`;
  if (notes.brief === null) {
    return html`<p class="sri-row-meta sri-brief-note">
      ${
        notes.briefing
          ? "A shorter brief is being written. Until it is here: the notes, a line a point."
          : again("Write a shorter brief")
      }
    </p>`;
  }

  if (notes.briefing) {
    return html`<p class="sri-row-meta sri-brief-note">Being written anew.</p>`;
  }

  if (notes.briefEdited) {
    return html`<p class="sri-row-meta sri-brief-note">
      ${
        notes.briefStale
          ? "You changed this brief, and the notes have changed since"
          : "You changed this brief"
      }
      · ${again("Have it written anew", "Your changes go. Write it anew?")}
    </p>`;
  }

  if (!notes.briefStale) {
    return none;
  }

  return html`<p class="sri-row-meta sri-brief-note">
    Written from an earlier version of the notes · ${again("Write it anew")}
  </p>`;
}

function briefBody(view: View, meeting: SriMeeting): Html {
  const notes = view.meetingNotes;
  if (notes === undefined) {
    return html`<p class="sri-row-meta">Reading the notes…</p>`;
  }

  const parts = briefParts(view.meetingTyped ?? notes.summary);
  if (parts.length === 0) {
    return html`<p class="sri-row-meta">
      ${
        meeting.status === "preparing"
          ? "The model is reading the transcript and writing the notes. That takes a few minutes; they appear here by themselves."
          : "No notes yet."
      }
    </p>`;
  }

  if (notes.brief !== null && view.meetingTyped === undefined) {
    return html`${writtenBrief(notes, notes.brief)} ${briefNote(notes)}`;
  }

  return html`${briefNote(notes)}
    <div class="sri-brief">
      ${join(
        parts.map((part) => {
          const list = html`<ul class="sri-brief-points">
            ${join(part.points.map((point) => briefPoint(point, part.prose)))}
          </ul>`;
          // The long tail of a meeting is a heading and a count until opened.
          if (/^(?:open questions|discussion)\b/iv.test(part.title)) {
            const name = `brief ${notes.id} ${part.title.toLowerCase()}`;
            return html`<details
              class="sri-brief-part"
              data-expand="${name}"
              ${view.expanded.has(name) ? html`open` : none}
            >
              <summary class="sri-brief-heading">
                ${part.title}
                <span class="sri-brief-count">${part.points.length}</span>
              </summary>
              ${list}
            </details>`;
          }

          return html`<section class="sri-brief-part">
            ${
              part.title === ""
                ? none
                : html`<h3 class="sri-brief-heading">${part.title}</h3>`
            }
            ${list}
          </section>`;
        }),
      )}
    </div>`;
}

// Who approved the shared version of a meeting's notes, if anyone has; an
// approval is of one version, so it is gone once that version is changed.
export function notesState(notes: SriMeetingNotes | undefined): string {
  return notes?.shared && notes.approved && notes.summary !== ""
    ? `Approved by ${notes.reviewer}`
    : "";
}

// The notes, typed into where they are read.
function notesBody(view: View, meeting: SriMeeting): Html {
  const notes = view.meetingNotes;
  if (notes === undefined) {
    return html`<div class="sri-block-body sri-row-meta">
      Reading the notes…
    </div>`;
  }

  if (notes.summary === "") {
    return html`<div class="sri-block-body sri-row-meta">
      ${
        meeting.status === "preparing"
          ? "The model is reading the transcript and writing the notes. That takes a few minutes; they appear here by themselves."
          : "No notes yet."
      }
    </div>`;
  }

  return html`<div class="sri-block-body">
    <span
      class="sri-summary-view"
      data-summary="${notes.id}"
      contenteditable="${
        view.meetingBusy === "shorten" || view.meetingBusy === "longer"
          ? "false"
          : "plaintext-only"
      }"
      spellcheck="true"
      role="textbox"
      aria-multiline="true"
      aria-label="Meeting notes"
      >${summaryText(view.meetingTyped ?? notes.summary)}</span
    >
  </div>`;
}

// What the shared version of a research meeting leaves out: one line, which
// opens into the passages, each with the choice to keep it after all.
function censoredBlock(view: View, notes: SriMeetingNotes): Html {
  const removed = notes.censored.filter((flag) => flag.removed).length;
  const name = `censored ${notes.id}`;
  return html`<details
    class="sri-censored"
    data-expand="${name}"
    ${view.expanded.has(name) ? html`open` : none}
  >
    <summary>
      Censored in the shared version · ${plural(removed, "passage")}
    </summary>
    ${
      notes.censored.length === 0
        ? none
        : html`<ul>
            ${join(
              notes.censored.map(
                (flag) =>
                  html`<li data-removed="${flag.removed}">
                    <span class="sri-tag">${flag.category}</span>
                    <span class="sri-censored-quote"
                      >${
                        flag.whole
                          ? `Whole turn: ${flag.quote}`
                          : `“${flag.quote}”`
                      }</span
                    >
                    ${
                      notes.locked
                        ? none
                        : html`<button
                            class="sri-link"
                            data-act="${flag.removed ? "censor-keep" : "censor-remove"}"
                            data-id="${flag.id}"
                          >
                            ${flag.removed ? "Keep after all" : "Remove again"}
                          </button>`
                    }
                  </li>`,
              ),
            )}
          </ul>`
    }
    <p class="sri-row-meta">
      ${
        notes.locked
          ? "This version is saved, so what it censors can no longer change."
          : "To censor more, select the words in the transcript."
      }
    </p>
  </details>`;
}

// A transcript line by line: who, when, and what they said, with what was
// censored shown as a mark where it was.
function transcriptText(text: string): Html {
  const said = (words: string): Html =>
    join(
      words
        .split(/(?<mark>\[(?:turn )?removed: [^\]]*\])/v)
        .map((part, index) =>
          index % 2 === 1
            ? html`<span class="sri-removed"
                >${part.slice(1, -1).replace("turn removed", "whole turn removed")}</span
              >`
            : html`${part}`,
        ),
    );
  return join(
    text
      .split("\n")
      .filter(
        (line, index) =>
          line.trim() !== "" && !(index === 0 && line.startsWith("# ")),
      )
      .map((line) => {
        const turn =
          /^\*\*(?<who>[^*]+)\*\* \[(?<at>[0-9:]+)\]: (?<words>.*)$/v.exec(
            line,
          )?.groups;
        return turn
          ? html`<span class="sri-turn"
              ><span class="sri-turn-who">${turn.who}</span>
              <span class="sri-turn-at">${turn.at}</span>
              <span class="sri-turn-said">${said(turn.words ?? "")}</span></span
            >`
          : html`<span class="sri-turn sri-turn-note"
              >${line.replace(/^- /v, "")}</span
            >`;
      }),
  );
}

// What was said: as it is shared, or as it was said.
function transcriptBlock(view: View): Html {
  const transcript = view.meetingTranscript;
  if (transcript === undefined) {
    return html`<div class="sri-block">
      <div class="sri-block-label">Transcript</div>
      <div class="sri-block-body sri-row-meta">Reading the transcript…</div>
    </div>`;
  }

  const notes = view.meetingNotes;

  const shared = transcript.shared !== null && !view.transcriptOriginal;
  const which = (label: string, id: string, on: boolean): Html =>
    html`<button
      class="sri-segment"
      data-act="transcript-version"
      data-id="${id}"
      aria-pressed="${on}"
    >
      ${label}
    </button>`;
  return html`<div class="sri-block">
    <div class="sri-block-label sri-block-bar">
      <span
        >${
          transcript.shared === null
            ? "As said, kept on this computer"
            : shared
              ? "As shared, with the censored passages taken out"
              : "As said; this version never leaves this computer"
        }</span
      >
      <span class="sri-transcript-tools">
        ${
          shared && notes?.locked === false
            ? html`<button
                class="sri-link sri-censor-selection"
                data-act="censor-selection"
                disabled
              >
                Censor the selected words
              </button>`
            : none
        }
        ${
          transcript.shared === null
            ? none
            : html`<span
                class="sri-segments"
                role="group"
                aria-label="Which transcript"
              >
                ${which("As shared", "shared", shared)}
                ${which("As said", "original", !shared)}
              </span>`
        }
      </span>
    </div>
    <div class="sri-block-body">
      ${
        transcript.original === ""
          ? html`<span class="sri-row-meta"
              >The transcript of this meeting is not on this computer.</span
            >`
          : html`<span class="sri-transcript" data-shared="${shared}"
              >${transcriptText(shared ? (transcript.shared ?? "") : transcript.original)}</span
            >`
      }
    </div>
  </div>`;
}

// The one row of things to do at the foot of a meeting's page. For a
// research meeting that is approving its shared version and then saving
// it; for any meeting still waiting, saying that one is done with it.
function meetingFoot(view: View, meeting: SriMeeting): Html {
  const notes = view.meetingNotes;
  const busy = view.meetingBusy;
  const shared =
    notes !== undefined &&
    notes.shared &&
    notes.summary !== "" &&
    meeting.research.value === true;
  let sharing = none;
  if (shared && !notes.approved) {
    sharing = html`<form class="sri-approve" data-form="approve-meeting">
        <input
          class="sri-input sri-approve-name"
          name="text"
          value="${notes.reviewer}"
          placeholder="Your name"
          aria-label="Reviewed by"
          maxlength="120"
          autocomplete="name"
        />
        <button
          class="sri-button sri-primary"
          title="Records that you have read these notes, the transcript as shared and what is censored. It saves nothing anywhere; a later change needs approving again."
          ${busy === "" && notes.approvable ? "" : "disabled"}
        >
          ${busy === "approve" ? "Approving…" : "Approve this version"}
        </button>
      </form>
      ${
        notes.approvable
          ? none
          : html`<span class="sri-row-meta">${notes.reason}</span>`
      }`;
  } else if (shared) {
    sharing = html`${
      notes.driveUrl === null
        ? html`<button
            class="sri-button"
            data-act="meeting-drive"
            data-id="${meeting.id}"
            ${busy === "" ? "" : "disabled"}
            title="A Google Doc in your Drive folder “SRI meeting summaries” that only you can open"
          >
            ${busy === "drive" ? "Saving to Drive…" : "Save to my Google Drive"}
          </button>`
        : html`<button
            class="sri-link"
            data-act="open-thread"
            data-id="${notes.driveUrl}"
            title="${notes.driveUrl}"
          >
            Open in Google Drive ↗
          </button>`
    }
    ${
      notes.artifactId === null
        ? html`<button
            class="sri-button"
            data-act="meeting-sri"
            data-id="${meeting.id}"
            ${busy === "" ? "" : "disabled"}
          >
            Add to my artifacts
          </button>`
        : html`<button
            class="sri-link"
            data-act="open-paper"
            data-id="${notes.artifactId}"
          >
            Open in My artifacts
          </button>`
    }
    ${
      notes.sriUrl === null
        ? none
        : html`<button
            class="sri-link"
            data-act="open-thread"
            data-id="${notes.sriUrl}"
            title="${notes.sriUrl}"
          >
            In the earlier SRI ↗
          </button>`
    }`;
  }

  const done = isWaiting(meeting)
    ? html`<button
          class="sri-button${meeting.research.value === false ? " sri-primary" : ""}"
          data-act="meeting-done"
          data-id="${meeting.id}"
        >
          ${meeting.research.value === false ? "Done, keep private" : "Done"}
        </button>
        <button
          class="sri-button"
          data-act="meeting-skip"
          data-id="${meeting.id}"
          data-confirm="Skip this meeting?"
        >
          Skip
        </button>`
    : none;
  return html`<div class="sri-meeting-foot">
    <span class="sri-notes-where">${notesState(notes)}</span>
    ${sharing}
    <span class="sri-spacer"></span>
    ${done}
  </div>`;
}

// Having the notes written again, shorter, and putting them back as they
// were. The model that shortens them is given the notes only.
function shortening(view: View): Html {
  const notes = view.meetingNotes;
  if (notes === undefined || notes.summary === "") {
    return none;
  }

  const busy = view.meetingBusy;
  if (busy === "shorten") {
    return html`<span class="sri-row-meta sri-shortening"
      >Shortening the notes, which takes a minute or two…</span
    >`;
  }

  return notes.longer
    ? html`<button
        class="sri-link"
        data-act="meeting-longer"
        title="Put back the notes as they were before they were shortened"
        ${busy === "" ? "" : "disabled"}
      >
        Put the longer notes back
      </button>`
    : html`<button
        class="sri-link"
        data-act="meeting-shorten"
        title="Have the model write these notes again so that they can be read in a minute. It is given the notes only, never the transcript. The notes as they are now are kept, and can be put back."
        ${busy === "" ? "" : "disabled"}
      >
        Shorten
      </button>`;
}

// What choosing either kind of meeting means, said when pointed at.
const kindMeans = {
  research:
    "The shared version is censored, and only that version can be saved or added to SRI.",
  private: "Kept as your private notes. Nothing of it is shared.",
};

// One meeting on a page of its own. It opens on the notes in brief; the
// notes in full and what was said are its other sides. Above them is one
// line that says which kind of meeting it is, and below them one line for
// what is censored and one row of things to do.
function meetingPanel(view: View): Html {
  const inbox = view.meetings;
  const meeting =
    inbox?.state === "ready"
      ? inbox.meetings.find((item) => item.id === view.meetingId)
      : undefined;
  if (meeting === undefined) {
    return meetingsPanel(view);
  }

  const notes = view.meetingNotes;
  const {value, by, reason} = meeting.research;
  const pick = (
    label: string,
    act: string,
    id: string,
    on: boolean,
    title = "",
  ): Html =>
    html`<button
      class="sri-segment"
      data-act="${act}"
      data-id="${id}"
      aria-pressed="${on}"
      title="${title}"
    >
      ${label}
    </button>`;
  const side = view.meetingTab;
  const transcript = side === "transcript";
  let hint = "";
  if (value === null) {
    hint =
      "Say which it is: a research meeting is censored and can be shared, any other stays private.";
  } else if (by === "model") {
    hint = `Suggested by the model${reason === "" ? "" : `: ${reason}`}`;
  }

  return html`
    <button class="sri-back" data-act="back">‹ Back</button>
    <div class="sri-head">
      <div class="sri-head-text">
        <h1 class="sri-title">${meeting.title}</h1>
        <p class="sri-lede">${meetingMeta(meeting)}</p>
      </div>
      <div class="sri-head-actions">
        <div class="sri-segments" role="group" aria-label="Show">
          ${pick(
            "Brief",
            "meeting-tab",
            "brief",
            side === "brief",
            "The notes at a glance: one line a point",
          )}
          ${pick(
            "Notes",
            "meeting-tab",
            "notes",
            side === "notes",
            "The notes in full, to read and to type into",
          )}
          ${pick("Transcript", "meeting-tab", "transcript", transcript)}
        </div>
      </div>
    </div>
    ${
      meeting.status === "preparation_failed"
        ? html`<p class="sri-problem">
            ${meeting.problem}
            <button
              class="sri-link"
              data-act="meeting-retry"
              data-id="${meeting.id}"
            >
              Try again
            </button>
          </p>`
        : none
    }
    <div class="sri-meeting-choice">
      <div class="sri-segments" role="group" aria-label="Research meeting?">
        ${pick(
          "Research",
          "meeting-research",
          meeting.id,
          value === true,
          kindMeans.research,
        )}
        ${pick(
          "Not research",
          "meeting-private",
          meeting.id,
          value === false,
          kindMeans.private,
        )}
      </div>
      <span class="sri-row-meta">${hint}</span>
      <span class="sri-spacer"></span>
      <span class="sri-count sri-notes-saved">${view.meetingSaved}</span>
      ${transcript ? none : shortening(view)}
    </div>
    ${
      transcript
        ? transcriptBlock(view)
        : html`${
            side === "brief"
              ? briefBody(view, meeting)
              : html`<div class="sri-block sri-meeting-notes">
                  ${notesBody(view, meeting)}
                </div>`
          }
          ${
            value !== false && notes?.shared && notes.summary !== ""
              ? censoredBlock(view, notes)
              : none
          }`
    }
    ${meetingFoot(view, meeting)}
  `;
}

export const panels = {
  home: homePanel,
  meetings: meetingsPanel,
  meeting: meetingPanel,
  papers: papersPanel,
  projects: projectsPanel,
  project: projectPanel,
  questions: questionsPanel,
  question: questionPanel,
  artifact: artifactPanel,
  reading: readingPanel,
  events: eventsPanel,
  event: eventPanel,
} satisfies Record<string, (view: View) => Html>;

export type Page = keyof typeof panels;
