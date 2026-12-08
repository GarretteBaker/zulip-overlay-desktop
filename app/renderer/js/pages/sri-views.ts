// What the SRI panels look like: each function turns the library, and the
// little the page remembers about how it is being looked at, into markup.
// Nothing here changes anything; buttons carry data-act, data-go and
// data-form attributes that the workspace (sri.ts) acts on.

import {type Html, html} from "../../../common/html.ts";
import {
  type SriAnswer,
  type SriLibrary,
  type SriMeeting,
  type SriMeetingNotes,
  type SriMeetingTranscript,
  type SriMeetings,
  type SriPaper,
  type SriQuestion,
  daysBetween,
  eventText,
  splitAtLinks,
  sprintStatus,
  sriDestinations,
  sriPaperKinds,
  sriVerdicts,
  threadLabel,
  toDay,
} from "../../../common/sri.ts";

// A question is open until it is sent off, then sent until an answer is in.
export type Filter = "open" | "sent" | "answered" | "all";

export type View = {
  library: SriLibrary;
  projectId: string | undefined; // The project whose page is open
  filter: Filter; // Which questions the Questions panel lists
  verdict: "all" | keyof typeof sriVerdicts; // Which answers Answers lists
  expanded: ReadonlySet<string>; // Questions shown open in a list
  questionId: string | undefined; // The question whose page is open
  // The artifact being read inside the app, and where its copy is.
  reader: {id: string; title: string; url: string} | undefined;
  editingNotes: boolean; // The open project's notes are being typed
  // Which artifacts My artifacts lists: all, the self-made, or the context.
  paperKind: "all" | keyof typeof sriPaperKinds;
  // The meetings on this computer; undefined while they are being read.
  meetings: SriMeetings | undefined;
  meetingFilter: "waiting" | "all"; // Which meetings the panel lists
  meetingId: string | undefined; // The meeting whose page is open
  meetingTab: "notes" | "transcript"; // Which side of it is shown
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
  ["open", "Open"],
  ["sent", "Sent"],
  ["answered", "Answered"],
  ["all", "All"],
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

function homePanel(view: View): Html {
  const {papers, projects, questions, answers} = view.library;
  const open = questions.filter((item) => !isAnswered(view, item)).length;
  const steps = projects.reduce(
    (sum, project) => sum + project.tasks.filter((task) => !task.done).length,
    0,
  );
  // Posing questions is what a sprint is for, so count them against it.
  const sprint = view.library.schedule?.sprint;
  const inSprint = questions.filter((item) => {
    const day = toDay(new Date(item.createdAt));
    return sprint && day >= sprint.start && day <= sprint.end;
  }).length;
  const asked = sprint
    ? `${inSprint} asked this sprint`
    : `${questions.length} asked`;
  const tile = (
    page: string,
    label: string,
    count: number,
    note: string,
  ): Html =>
    html`<button class="sri-tile" data-go="${page}">
      <span class="sri-tile-label">${label}</span>
      <span class="sri-tile-count">${count}</span>
      <span class="sri-tile-note">${note}</span>
    </button>`;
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
    .slice(0, 6);
  return html`
    <div class="sri-head"><h1 class="sri-title">Command</h1></div>
    <div class="sri-deck">
      ${tile(
        "questions",
        "Questions",
        questions.length,
        questions.length === 0
          ? "What the research is built around"
          : `${open} unanswered · ${asked}`,
      )}
      ${tile(
        "answers",
        "Answers",
        answers.length,
        answers.length === 0
          ? "What came back, with its verdict"
          : `Latest ${ago(answers.at(-1)!.createdAt)}`,
      )}
      ${tile(
        "projects",
        "My projects",
        projects.length,
        projects.length === 0
          ? "Group artifacts, notes and next steps"
          : `${plural(steps, "next step")} open`,
      )}
      ${tile(
        "papers",
        "My artifacts",
        papers.length,
        papers.length === 0
          ? "Papers, notes, data and figures"
          : `Latest added ${ago(papers.at(-1)!.createdAt)}`,
      )}
    </div>
    <div class="sri-quick">
      <button class="sri-button" data-act="ask">Ask a question</button>
      <button class="sri-button" data-act="new-project">New project</button>
      <button class="sri-button" data-act="upload">Upload artifacts</button>
    </div>
    ${timeline(view)}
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

// The sprint as a line from its first day to its last: how far today is
// along it, and where the event falls.
function timeline(view: View): Html {
  const {schedule} = view.library;
  const today = toDay(new Date());
  const sprint = sprintStatus(schedule, today);
  const event = eventText(schedule, today);
  const head = html`<div class="sri-section-head">
    <h2 class="sri-heading">Schedule</h2>
    <button class="sri-link" data-act="schedule">Edit</button>
  </div>`;
  if (!schedule || (!sprint && event === undefined)) {
    return html`<section class="sri-section">
      ${head}
      <p class="sri-empty">No event or sprint is set.</p>
    </section>`;
  }

  let line = none;
  if (sprint && schedule.sprint) {
    const {start, end} = schedule.sprint;
    const length = Math.max(1, daysBetween(start, end));
    const at = schedule.event
      ? daysBetween(start, schedule.event.date) / length
      : -1;
    line = html`<div class="sri-timeline">
      <div class="sri-timeline-track">
        <span
          class="sri-timeline-fill"
          style="width: ${Math.round(sprint.done * 100)}%"
        ></span>
        ${
          at >= 0 && at <= 1 && schedule.event
            ? html`<span
                class="sri-timeline-mark"
                style="left: ${Math.round(at * 100)}%"
                title="${schedule.event.label}, ${shortDay(
                  schedule.event.date,
                )}"
              ></span>`
            : none
        }
      </div>
      <div class="sri-timeline-ends">
        <span>${shortDay(start)}</span><span>${shortDay(end)}</span>
      </div>
    </div>`;
  }

  return html`<section class="sri-section">
    ${head} ${line}
    <p class="sri-timeline-text">
      ${[sprint?.text, event].filter(Boolean).join(" · ")}
    </p>
  </section>`;
}

// `within` is the project whose page the row is on, which it need not name.
function paperRow(view: View, paper: SriPaper, within?: string): Html {
  // An answer that links to it would lose its paper, so removing says so.
  const cited = view.library.answers.some(
    (answer) => answer.paperId === paper.id,
  );
  const meta = [
    fileKind(paper.fileName),
    fileSize(paper.size),
    paper.projectId === within ? undefined : projectName(view, paper.projectId),
    cited ? "paper of an answer" : undefined,
    `added ${ago(paper.createdAt)}`,
  ].filter(Boolean);
  return html`<li class="sri-row">
    <button
      class="sri-row-main"
      data-act="open-paper"
      data-id="${paper.id}"
      title="Open in its default app"
    >
      <span class="sri-row-title">${paper.title}</span>
      <span class="sri-entry-meta">
        <span class="sri-row-meta">${meta.join(" · ")}</span>
        ${
          paper.kind === null
            ? none
            : html`<span class="sri-paper-kind" data-kind="${paper.kind}"
                >${sriPaperKinds[paper.kind]}</span
              >`
        }
      </span>
    </button>
    <span class="sri-tags">
      ${join(paper.tags.map((tag) => html`<span class="sri-tag">${tag}</span>`))}
    </span>
    ${
      paper.kind === null
        ? html`<span class="sri-row-actions">
            <span class="sri-row-meta">Self-made?</span>
            <button class="sri-link" data-act="paper-own" data-id="${paper.id}">
              Yes
            </button>
            <button
              class="sri-link"
              data-act="paper-context"
              data-id="${paper.id}"
              title="Someone else's work that you keep as context"
            >
              No, context
            </button>
          </span>`
        : none
    }
    <span class="sri-row-actions">
      <button class="sri-link" data-act="edit-paper" data-id="${paper.id}">
        Edit
      </button>
      <button
        class="sri-link sri-danger"
        data-act="delete-paper"
        data-id="${paper.id}"
        data-confirm="${
          cited ? "Its answer loses the paper. Remove?" : "Really remove?"
        }"
      >
        Remove
      </button>
    </span>
  </li>`;
}

function paperList(
  view: View,
  papers: SriPaper[],
  empty: string,
  within?: string,
): Html {
  return papers.length === 0
    ? html`<p class="sri-empty">${empty}</p>`
    : html`<ul class="sri-rows">
        ${join(
          papers.toReversed().map((paper) => paperRow(view, paper, within)),
        )}
      </ul>`;
}

// The papers that answers link to are kept apart from the reader's own
// artifacts: they look like clutter among those, and removing one takes the
// paper off its answer.
function papersPanel(view: View): Html {
  const {papers, answers} = view.library;
  const cited = new Set(answers.map((answer) => answer.paperId));
  const wanted = (paper: SriPaper): boolean =>
    view.paperKind === "all" || paper.kind === view.paperKind;
  const ofAnswers = papers.filter(
    (paper) => cited.has(paper.id) && wanted(paper),
  );
  const segment = (kind: View["paperKind"], label: string): Html =>
    html`<button
      class="sri-segment"
      data-act="paper-filter"
      data-id="${kind}"
      aria-pressed="${view.paperKind === kind}"
    >
      ${label}
      <span class="sri-segment-count"
        >${
          papers.filter((paper) => kind === "all" || paper.kind === kind).length
        }</span
      >
    </button>`;
  return html`
    <div class="sri-head">
      <div class="sri-head-text">
        <h1 class="sri-title">My artifacts</h1>
      </div>
      <div class="sri-head-actions">
        <div class="sri-segments" role="group" aria-label="Show artifacts">
          ${segment("all", "All")} ${segment("own", sriPaperKinds.own)}
          ${segment("context", sriPaperKinds.context)}
        </div>
        <button class="sri-button sri-primary" data-act="upload">
          Upload artifacts
        </button>
      </div>
    </div>
    <button class="sri-drop" data-act="upload">
      Drop papers, notes, data or figures anywhere on this page, or click to
      choose them. SRI keeps its own copy.
    </button>
    ${paperList(
      view,
      papers.filter((paper) => !cited.has(paper.id) && wanted(paper)),
      view.paperKind === "all"
        ? ofAnswers.length === 0
          ? "No artifacts yet."
          : "No artifacts of your own yet."
        : `No artifacts marked ${view.paperKind === "own" ? "self-made" : "as context"}.`,
    )}
    ${
      ofAnswers.length === 0
        ? none
        : html`<section class="sri-section">
            <div class="sri-section-head">
              <h2 class="sri-heading">Papers of answers</h2>
            </div>
            <p class="sri-row-meta">
              An answer's "Read the paper" opens one of these. Removing one
              takes it off its answer.
            </p>
            ${paperList(view, ofAnswers, "")}
          </section>`
    }
  `;
}

function projectsPanel(view: View): Html {
  const {projects, papers, questions} = view.library;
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
  const papers = view.library.papers.filter(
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
      ${paperList(
        view,
        papers,
        "No artifacts in this project. Add files here, or file one under it from My artifacts with Edit.",
        project.id,
      )}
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
  const artifact = view.library.papers.find(
    (item) => item.id === answer.paperId,
  );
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
      artifact
        ? html`<p class="sri-files">
            <button
              class="sri-file"
              data-act="open-paper"
              data-id="${artifact.id}"
              title="Read ${artifact.title} here"
            >
              <strong>${model ? "Read the paper" : "Open the artifact"}</strong>
              <small
                >${fileKind(artifact.fileName)},
                ${fileSize(artifact.size)}</small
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

// Where a question stands, in a few words.
function questionStatus(view: View, question: SriQuestion): string {
  const answers = view.library.answers.filter(
    (item) => item.questionId === question.id,
  ).length;
  if (answers > 0) {
    return plural(answers, "answer");
  }

  return question.sentTo === null
    ? "Not sent yet"
    : `Sent to ${sriDestinations[question.sentTo]} ${ago(
        question.sentAt ?? question.createdAt,
      )}`;
}

function questionMeta(view: View, question: SriQuestion): string {
  return [
    questionStatus(view, question),
    question.askedBy === "" ? undefined : `asked by ${question.askedBy}`,
    projectName(view, question.projectId),
    ago(question.createdAt),
  ]
    .filter(Boolean)
    .join(" · ");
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
  const latest = view.library.answers.findLast(
    (item) => item.questionId === question.id,
  );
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

function questionsPanel(view: View): Html {
  const {questions} = view.library;
  const counts: Record<Filter, number> = {
    open: 0,
    sent: 0,
    answered: 0,
    all: questions.length,
  };
  for (const question of questions) {
    counts[questionState(view, question)] += 1;
  }

  const shown = questions
    .filter(
      (item) =>
        view.filter === "all" || questionState(view, item) === view.filter,
    )
    .toReversed();
  const empty: Record<Filter, string> = {
    open:
      questions.length === 0
        ? "No questions yet. Pose one above: a short title now, its statement and the Zulip threads it came out of with Edit."
        : "No open questions. Every one has been sent or answered.",
    sent: "Nothing is out for an answer. Bundle open questions to send them.",
    answered: "No question has an answer yet.",
    all: "No questions yet.",
  };
  return html`
    <div class="sri-head">
      <h1 class="sri-title">Questions</h1>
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

// The answers as a list in the manner of Iliad's question list: counts by
// verdict that also filter, then one line an answer (the question, who
// asked, the verdict) that leads to the question's page.
function answersPanel(view: View): Html {
  const {questions, answers} = view.library;
  const waiting = questions.filter((item) => !isAnswered(view, item));
  const shown = answers
    .filter((item) => view.verdict === "all" || item.verdict === view.verdict)
    .toReversed();
  const row = (answer: SriAnswer): Html => {
    const question = questions.find((item) => item.id === answer.questionId);
    // In the list the answerer's name carries the tone of a model's answer.
    const asker = question?.askedBy ?? "";
    const answerer =
      answer.from === "self"
        ? html`${answerers[answer.from]}`
        : html`<span class="sri-origin">${answerers[answer.from]}</span>`;
    return html`<li class="sri-row">
      <button
        class="sri-row-main"
        data-act="show-question"
        data-id="${answer.questionId}"
      >
        <span class="sri-row-title">${question?.text ?? ""}</span>
        <span class="sri-entry-meta">
          <span class="sri-row-meta"
            >${asker === "" ? "" : `${asker} · `}${answerer} ·
            ${ago(answer.createdAt)}</span
          >
          ${verdictPill(answer)}
        </span>
      </button>
    </li>`;
  };

  return html`
    <div class="sri-head"><h1 class="sri-title">Answers</h1></div>
    <p class="sri-unverified">
      Answers from Anthropic and from our swarm are unverified model output: an
      answer may be labelled solved and still have a gap.
    </p>
    <div class="sri-tally" role="group" aria-label="Show answers by verdict">
      <button
        class="sri-tally-item"
        data-act="verdict"
        data-id="all"
        aria-pressed="${view.verdict === "all"}"
      >
        <strong>${answers.length}</strong> All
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
                  answers.filter((item) => item.verdict === name).length
                }</strong
              >
              ${label}
            </button>`,
        ),
      )}
    </div>
    ${
      shown.length === 0
        ? html`<p class="sri-empty">
            ${
              answers.length === 0
                ? "No answers yet. What comes back from Anthropic or from our swarm is posted under its question and collected here."
                : "No answer has this verdict."
            }
          </p>`
        : html`<ul class="sri-rows">
            ${join(shown.map((answer) => row(answer)))}
          </ul>`
    }
    ${
      waiting.length === 0
        ? none
        : html`<section class="sri-section">
            <div class="sri-section-head">
              <h2 class="sri-heading">Waiting for an answer</h2>
              <span class="sri-count">${waiting.length}</span>
            </div>
            <ul class="sri-rows">
              ${join(
                waiting.toReversed().map(
                  (item) =>
                    html`<li class="sri-row">
                      <button
                        class="sri-row-main sri-row-line"
                        data-act="show-question"
                        data-id="${item.id}"
                      >
                        <span class="sri-row-title">${item.text}</span>
                        <span class="sri-row-meta"
                          >${questionStatus(view, item)}</span
                        >
                      </button>
                    </li>`,
                ),
              )}
            </ul>
          </section>`
    }
  `;
}

// An artifact shown inside the app, in a web view of its own that shares
// nothing with the Zulip side.
function readerPanel(view: View): Html {
  if (!view.reader) {
    return papersPanel(view);
  }

  return html`
    <div class="sri-reader-bar">
      <button class="sri-back" data-act="back">‹ Back</button>
      <strong class="sri-reader-title">${view.reader.title}</strong>
      <button
        class="sri-link"
        data-act="open-outside"
        data-id="${view.reader.id}"
      >
        Open in its default app
      </button>
    </div>
    <webview
      class="sri-reader"
      src="${view.reader.url}"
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
    return html`<span
      class="sri-md-heading"
      data-marks="${quote}${heading.marks} "
      >${boldWords(heading.title!)}</span
    >`;
  }

  return html`<span class="sri-md-line" data-marks="${quote}"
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

// Where the notes stand: the model's draft, approved, or not yet.
export function notesState(notes: SriMeetingNotes | undefined): string {
  if (notes === undefined || notes.summary === "") {
    return "";
  }

  if (!notes.shared) {
    return " · private";
  }

  if (notes.draft) {
    return " · the model's draft, not reviewed yet";
  }

  return notes.approved
    ? ` · approved by ${notes.reviewer}`
    : " · not approved yet";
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
      contenteditable="plaintext-only"
      spellcheck="true"
      role="textbox"
      aria-multiline="true"
      aria-label="Meeting notes"
      >${summaryText(view.meetingTyped ?? notes.summary)}</span
    >
  </div>`;
}

// What the shared version of a research meeting leaves out, each passage
// with the choice to keep it after all.
function censoredBlock(notes: SriMeetingNotes): Html {
  const removed = notes.censored.filter((flag) => flag.removed).length;
  return html`<div class="sri-block">
    <div class="sri-block-label">
      Censored in the shared version · ${plural(removed, "passage")}
    </div>
    <div class="sri-block-body">
      ${
        notes.censored.length === 0
          ? html`<span class="sri-row-meta"
              >Nothing is marked for removal.</span
            >`
          : html`<details class="sri-censored" open>
              <summary>What is removed</summary>
              <ul>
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
              </ul>
            </details>`
      }
      ${
        notes.locked
          ? html`<p class="sri-row-meta">
              This version is saved, so what it censors can no longer change.
            </p>`
          : html`<p class="sri-row-meta">
              To censor more, select the words in the transcript.
            </p>`
      }
    </div>
  </div>`;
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
        >Transcript<span class="sri-notes-where"
          >${
            transcript.shared === null
              ? " · as said, kept on this computer"
              : shared
                ? " · as shared, with the censored passages taken out"
                : " · as said; this version never leaves this computer"
          }</span
        ></span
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

// Approving a research meeting's shared version, and then saving it.
function sharing(view: View, meeting: SriMeeting): Html {
  const notes = view.meetingNotes;
  if (
    notes === undefined ||
    !notes.shared ||
    notes.summary === "" ||
    meeting.research.value !== true
  ) {
    return none;
  }

  const busy = view.meetingBusy;
  if (!notes.approved) {
    return html`<div class="sri-block">
      <div class="sri-block-label">Approve</div>
      <div class="sri-block-body">
        <form class="sri-approve" data-form="approve-meeting">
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
            ${busy === "" && notes.approvable ? "" : "disabled"}
          >
            ${busy === "approve" ? "Approving…" : "Approve this version"}
          </button>
        </form>
        <p class="sri-row-meta">
          ${
            notes.approvable
              ? "Approving records that you have read these notes, the transcript as shared and what is censored. It saves nothing anywhere; a later change needs approving again."
              : notes.reason
          }
        </p>
      </div>
    </div>`;
  }

  return html`<div class="sri-block">
    <div class="sri-block-label">Save the approved version</div>
    <div class="sri-block-body sri-meeting-choice">
      ${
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
      }
    </div>
  </div>`;
}

// Finishing with a meeting.
function meetingActions(meeting: SriMeeting): Html {
  if (!isWaiting(meeting)) {
    return none;
  }

  return html`<div class="sri-quick">
    <button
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
    </button>
  </div>`;
}

const kindMeans = new Map<boolean | null, string>([
  [
    null,
    "Say which it is. A research meeting is censored, and its censored version can be saved or added to SRI; any other stays as your private notes.",
  ],
  [
    true,
    "The shared version is censored, and only that version can be saved or added to SRI.",
  ],
  [false, "Kept as your private notes. Nothing of it is shared."],
]);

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
  const pick = (label: string, act: string, id: string, on: boolean): Html =>
    html`<button
      class="sri-segment"
      data-act="${act}"
      data-id="${id}"
      aria-pressed="${on}"
    >
      ${label}
    </button>`;
  const transcript = view.meetingTab === "transcript";
  return html`
    <button class="sri-back" data-act="back">‹ Back</button>
    <div class="sri-head">
      <div class="sri-head-text">
        <h1 class="sri-title">${meeting.title}</h1>
        <p class="sri-lede">${meetingMeta(meeting)}</p>
      </div>
      <div class="sri-head-actions">
        <div class="sri-segments" role="group" aria-label="Show">
          ${pick("Notes", "meeting-tab", "notes", !transcript)}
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
    <div class="sri-block">
      <div class="sri-block-label">Research meeting?</div>
      <div class="sri-block-body sri-meeting-choice">
        <div class="sri-segments" role="group" aria-label="Research meeting?">
          ${pick("Research", "meeting-research", meeting.id, value === true)}
          ${pick("Not research", "meeting-private", meeting.id, value === false)}
        </div>
        <span>${kindMeans.get(value) ?? ""}</span>
        ${
          by === "model"
            ? html`<span class="sri-row-meta"
                >Suggested by the
                model${reason === "" ? "" : `: ${reason}`}</span
              >`
            : none
        }
      </div>
    </div>
    ${
      transcript
        ? transcriptBlock(view)
        : html`<div class="sri-block">
              <div class="sri-block-label sri-block-bar">
                <span
                  >Notes<span class="sri-notes-where"
                    >${notesState(notes)}</span
                  ></span
                >
                <span class="sri-count sri-notes-saved"
                  >${
                    notes === undefined || notes.summary === ""
                      ? ""
                      : view.meetingSaved === ""
                        ? "Type in the text to change it; it is saved as you go"
                        : view.meetingSaved
                  }</span
                >
              </div>
              ${notesBody(view, meeting)}
            </div>
            ${
              value !== false && notes?.shared && notes.summary !== ""
                ? censoredBlock(notes)
                : none
            }`
    }
    ${sharing(view, meeting)} ${meetingActions(meeting)}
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
  answers: answersPanel,
  artifact: readerPanel,
} satisfies Record<string, (view: View) => Html>;

export type Page = keyof typeof panels;
