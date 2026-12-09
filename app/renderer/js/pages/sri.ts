// SRI: a research workspace beside Zulip, kept on this computer. The page is
// a command line over a column of panels (an overview, questions and their
// answers, meetings, projects, artifacts, events), and a status bar across
// the top of the window that counts down to the next event and to the end
// of the sprint.
//
// Everything is stored by the main process (app/main/sri-store.ts); this file
// only draws the library it is handed back after each change. Two looks share
// one page structure: the plain one, and a console look switched on with the
// "Command panel style" box (see sri.css).

import {webUtils} from "electron/renderer";
import process from "node:process";

import {type Html, html} from "../../../common/html.ts";
import {
  type SriAction,
  type SriEvent,
  type SriLibrary,
  type SriMeeting,
  type SriProject,
  type SriQuestionDraft,
  type SriSchedule,
  artifactsOf,
  emptyLibrary,
  eventText,
  parseThreads,
  sprintStatus,
  sriDestinations,
  sriVerdicts,
  toDay,
  upcomingEvents,
} from "../../../common/sri.ts";
import {ipcRenderer} from "../typed-ipc-renderer.ts";

import {SriFind, findBar} from "./sri-find.ts";
import {
  type Filter,
  type Page,
  type View,
  bundleText,
  choices,
  filters,
  foldSections,
  foldedAtFirst,
  join,
  none,
  notesState,
  panels,
  plural,
  questionState,
  readBrief,
  summaryMarkdown,
} from "./sri-views.ts";

// Artifacts are "papers" inside the code and the library file, from when
// that was all they were.
const pages = [
  ["home", "Overview"],
  ["questions", "Questions & answers"],
  ["meetings", "Meetings"],
  ["projects", "My projects"],
  ["papers", "My artifacts"],
  ["events", "Events"],
] as const;

// What the page asks of the window around it.
type Hooks = {
  onChange: () => void; // The library changed.
  // Shows a Zulip conversation; false if no tab is open on its organization.
  openThread: (url: string) => Promise<boolean>;
};

type Command = {title: string; detail: string; run: () => void};

// Somewhere in SRI that can be gone back to.
type Place = {
  page: Page;
  projectId: string | undefined;
  questionId: string | undefined;
  meetingId: string | undefined;
  eventId: string | undefined;
  reader: View["reader"];
};
type Values = Record<string, string>;

function field(data: FormData, name: string): string {
  const value = data.get(name);
  return typeof value === "string" ? value.trim() : "";
}

// Who gave an answer and how far it gets, as chosen in a form.
function answerSource(
  data: FormData,
): Pick<Extract<SriAction, {type: "answer"}>, "from" | "verdict"> {
  const from = field(data, "from");
  const verdict = field(data, "verdict");
  return {
    from:
      (["anthropic", "swarm"] as const).find((who) => who === from) ?? "self",
    verdict:
      (["solved", "letter", "partial"] as const).find(
        (kind) => kind === verdict,
      ) ?? null,
  };
}

// Electron wraps what the main process threw; show only what it said.
function reason(error: unknown): string {
  return error instanceof Error
    ? error.message.replace(
        /^Error invoking remote method '[^']+': (?:Error: )?/v,
        "",
      )
    : "Something went wrong. Please try again.";
}

// What the dialog of a question made from a Zulip message says about its
// wording, by how far Muse has got with it.
const draftNotes = {
  none: "These are the message's own words. Shape them into a question before adding it.",
  asked:
    "These are the message's own words. Muse is phrasing them as a question; its wording replaces what you have not changed, usually within a minute or two.",
  done: "Phrased by Muse from the message. Check it against the message before adding it.",
  failed: "Muse gave no wording, so these are the message's own words.",
} as const;

function readSkin(): boolean {
  try {
    return localStorage.getItem("sri-console") === "1";
  } catch {
    return false;
  }
}

export class SriWorkspace {
  private library: SriLibrary = emptyLibrary();
  private page: Page = "home";
  private projectId: string | undefined;
  private filter: Filter = "all";
  private verdict: View["verdict"] = "all";
  // The question being made from a Zulip message: its dialog, and what its
  // fields were given, so that only untouched ones are filled in again.
  private drafting:
    | {
        id: string;
        dialog: HTMLDialogElement;
        given: {text: string; detail: string; askedBy: string};
      }
    | undefined;

  private commands: Command[] = [];
  private offering = false; // The command line's list is showing
  private queue: Promise<unknown> = Promise.resolve();
  // Notes typed but not yet sent, and the timer that will send them.
  private notes:
    | {id: string; text: string; timer: ReturnType<typeof setTimeout>}
    | undefined;

  private readonly expanded = new Set<string>(); // Questions shown open
  private questionId: string | undefined; // The question whose page is open
  private reader: View["reader"]; // The artifact whose page is open
  private editingNotes = false;
  private eventId: string | undefined; // The event whose page is open
  // The open event's details, or the open artifact's description, are
  // being typed.
  private editingText = false;
  private meetings: View["meetings"]; // The meetings, once read
  private waiting: number | undefined; // Meetings not finished with
  private meetingFilter: View["meetingFilter"] = "waiting";
  private meetingId: string | undefined; // The meeting whose page is open
  private meetingNotes: View["meetingNotes"]; // Its notes, once read
  private meetingTab: View["meetingTab"] = "brief";
  private meetingTranscript: View["meetingTranscript"];
  private transcriptOriginal = false; // The transcript is shown as said
  private meetingBusy = ""; // What is being done that takes a while
  private selected = ""; // Words selected in the transcript, to censor
  // Notes typed into a meeting's page and not saved yet, and the timer that
  // will save them. `summaryShown` is those notes as they are saved, so that
  // only a real change is sent; `digests` holds each meeting's latest
  // version, which a save must name.
  private summaryTyped: {id: string; text: string} | undefined;
  private summaryTimer: ReturnType<typeof setTimeout> | undefined;
  private summaryShown = "";
  private summaryState = ""; // Whether what was typed is saved, in words
  private readonly digests = new Map<string, string>();
  // The parts of meetings' notes that the person folded or unfolded, by
  // meeting and heading; any other part is as foldedAtFirst says.
  private readonly folds = new Map<string, boolean>();
  private saving: Promise<void> = Promise.resolve();
  // Where "Back" leads: the places looked at before this one, latest last.
  private readonly trail: Place[] = [];

  // What a button does, by its data-act, given its data-id.
  private readonly actions: Record<string, (id: string) => void> = {
    upload: () => {
      void this.upload();
    },
    // An artifact's own page, which says what it is.
    "open-paper": (id) => {
      this.leave();
      this.reader = {id, url: null};
      this.page = "artifact";
      this.notify("");
      this.render();
      this.main.scrollTop = 0;
    },
    // The artifact itself, shown here if it is of a kind the app can show.
    "read-paper": (id) => {
      void this.run(async () => {
        const url = await ipcRenderer.invoke("sri-view", id);
        if (url === null) {
          this.library = await ipcRenderer.invoke("sri-open", id);
          this.notify("Opened in its default app.");
          return;
        }

        this.leave();
        this.reader = {id, url};
        this.page = "reading";
        this.notify("");
        this.render();
      });
    },
    "open-outside": (id) => {
      void this.run(async () => {
        this.library = await ipcRenderer.invoke("sri-open", id);
        this.notify("Opened in its default app.");
      });
    },
    back: () => {
      this.back();
    },
    // Reads the meetings, after looking at Google, connecting it or
    // disconnecting it if that is what was asked.
    meetings: (id) => {
      void this.openMeetings(
        (["check", "connect", "disconnect"] as const).find(
          (first) => first === id,
        ) ?? "list",
      );
    },
    "meeting-tab": (id) => {
      void this.flushSummary();
      this.meetingTab =
        (["notes", "transcript"] as const).find((side) => side === id) ??
        "brief";
      this.render();
      if (
        this.meetingTab === "transcript" &&
        this.meetingId !== undefined &&
        this.meetingTranscript?.id !== this.meetingId
      ) {
        void this.loadTranscript(this.meetingId);
      }
    },
    "transcript-version": (id) => {
      this.transcriptOriginal = id === "original";
      this.selected = "";
      this.render();
    },
    "censor-keep": (id) => {
      void this.censor({flag: Number(id), removed: false});
    },
    "censor-remove": (id) => {
      void this.censor({flag: Number(id), removed: true});
    },
    "censor-selection": () => {
      if (this.selected !== "") {
        void this.censor({quote: this.selected});
      }
    },
    // Asks for the open meeting's brief to be written (anew).
    "meeting-brief": () => {
      const id = this.meetingId;
      if (id !== undefined) {
        void this.run(async () => {
          this.took(id, await ipcRenderer.invoke("sri-meeting-brief", id));
          this.render();
        });
      }
    },
    "meeting-shorten": () => {
      void this.review(
        "shorten",
        "Shortened. The notes as they were are kept, and can be put back.",
        async (id, digest) =>
          ipcRenderer.invoke("sri-meeting-shorten", id, digest, false),
      );
    },
    "meeting-longer": () => {
      void this.review(
        "longer",
        "The longer notes are back.",
        async (id, digest) =>
          ipcRenderer.invoke("sri-meeting-shorten", id, digest, true),
      );
    },
    "meeting-drive": (id) => {
      void this.publish(id, "drive");
    },
    "meeting-sri": (id) => {
      void this.publish(id, "sri");
    },
    "meeting-retry": (id) => {
      void this.run(async () => {
        this.listed(await ipcRenderer.invoke("sri-meeting-retry", id));
        this.notify("Being prepared again.");
      });
    },
    "meeting-filter": (id) => {
      this.meetingFilter = id === "all" ? "all" : "waiting";
      this.render();
    },
    "show-meeting": (id) => {
      this.navigate("meeting", id);
    },
    "meeting-research": (id) => {
      void this.chooseResearch(id, true);
    },
    "meeting-private": (id) => {
      void this.chooseResearch(id, false);
    },
    "meeting-done": (id) => {
      void this.closeMeeting(id, "done");
    },
    "meeting-skip": (id) => {
      void this.closeMeeting(id, "skipped");
    },
    "edit-notes": () => {
      this.editingNotes = true;
      this.render();
      this.main.querySelector<HTMLElement>(".sri-notes")?.focus();
    },
    "paper-own": (id) => {
      void this.markPaper(id, "own");
    },
    "paper-context": (id) => {
      void this.markPaper(id, "context");
    },
    "delete-paper": (id) => {
      if (this.page === "artifact") {
        this.restore(this.trail.pop());
      }

      void this.send({type: "delete-paper", id}, "Artifact removed.");
    },
    "show-event": (id) => {
      this.navigate("event", id);
    },
    "new-event": () => {
      this.eventDialog();
    },
    "edit-event": (id) => {
      this.eventDialog(this.library.events.find((item) => item.id === id));
    },
    "delete-event": (id) => {
      this.page = "events";
      void this.send({type: "delete-event", id}, "Event deleted.");
    },
    "edit-event-detail": () => {
      this.editingText = true;
      this.render();
      this.main.querySelector<HTMLElement>("[data-event-detail]")?.focus();
    },
    "edit-description": () => {
      this.editingText = true;
      this.render();
      this.main.querySelector<HTMLElement>("[data-description]")?.focus();
    },
    sprint: () => {
      this.editSprint();
    },
    "new-project": () => {
      this.projectDialog();
    },
    "show-project": (id) => {
      this.navigate("project", id);
    },
    "edit-project": (id) => {
      this.projectDialog(this.library.projects.find((item) => item.id === id));
    },
    "delete-project": (id) => {
      this.page = "projects";
      void this.send({type: "delete-project", id}, "Project deleted.");
    },
    "delete-step": (id) => {
      void this.saveProject(this.projectId, (project) => ({
        tasks: project.tasks.filter((task) => task.id !== id),
      }));
    },
    filter: (id) => {
      this.filter = filters.find(([name]) => name === id)?.[0] ?? "all";
      this.render();
    },
    "show-question": (id) => {
      this.navigate("question", id);
    },
    "write-answer": (id) => {
      this.answerDialog(undefined, id);
    },
    "edit-question": (id) => {
      this.questionDialog(id);
    },
    "delete-question": (id) => {
      this.expanded.delete(id);
      void this.send({type: "delete-question", id}, "Question deleted.");
    },
    "edit-answer": (id) => {
      this.answerDialog(id);
    },
    "delete-answer": (id) => {
      void this.send({type: "delete-answer", id}, "Answer removed.");
    },
    bundle: () => {
      this.bundleDialog();
    },
    verdict: (id) => {
      this.verdict =
        (["solved", "letter", "partial"] as const).find(
          (kind) => kind === id,
        ) ?? "all";
      this.render();
    },
    "unsend-question": (id) => {
      void this.send({type: "send-questions", ids: [id], to: null});
    },
    // The button's id is the conversation's address.
    "open-thread": (url) => {
      void this.hooks.openThread(url).then((shown) => {
        if (!shown) {
          ipcRenderer.send("copy-text", url);
          this.notify(
            "No Zulip tab is open on that organization, so the link was copied instead.",
          );
        }
      });
    },
  };

  private readonly root: HTMLElement;
  private readonly hooks: Hooks;
  private readonly nav: HTMLElement;
  private readonly main: HTMLElement;
  private readonly status: HTMLElement;
  private readonly command: HTMLInputElement;
  private readonly results: HTMLElement;
  private readonly finder: SriFind; // Finds words on the page that is open

  constructor(root: HTMLElement, hooks: Hooks) {
    this.root = root;
    this.hooks = hooks;
    root.innerHTML = html`
      <aside class="sri-rail">
        <div class="sri-rail-head"></div>
        <nav class="sri-nav" aria-label="SRI panels"></nav>
        <div class="sri-rail-fill"></div>
        <label class="sri-skin" title="A starship-console look for this page">
          <input class="sri-skin-box" type="checkbox" data-change="skin" />
          <span class="sri-skin-label">Command panel style</span>
        </label>
        <p class="sri-local">Kept on this computer only</p>
      </aside>
      <div class="sri-body">
        <header class="sri-top">
          <div class="sri-command">
            <label class="sri-command-field">
              <span class="sri-prompt" aria-hidden="true">›</span>
              <input
                class="sri-command-input"
                id="sri-command"
                type="text"
                autocomplete="off"
                spellcheck="false"
                placeholder="Type a command or search: upload, new project, ask…"
                aria-label="Command"
                aria-controls="sri-command-results"
                aria-expanded="false"
              />
              <kbd class="sri-kbd"
                >${process.platform === "darwin" ? "⌘K" : "Ctrl K"}</kbd
              >
            </label>
            <div class="sri-results" id="sri-command-results" hidden></div>
          </div>
          ${findBar}
        </header>
        <main class="sri-main" tabindex="-1"></main>
        <p class="sri-status" role="status" aria-live="polite"></p>
      </div>
      <div class="sri-drop-overlay" aria-hidden="true"></div>
    `.html;
    this.nav = root.querySelector(".sri-nav")!;
    this.main = root.querySelector(".sri-main")!;
    this.status = root.querySelector(".sri-status")!;
    this.command = root.querySelector(".sri-command-input")!;
    this.results = root.querySelector(".sri-results")!;
    this.finder = new SriFind(
      root.querySelector(".sri-find")!,
      this.main,
      (words, step) => {
        void ipcRenderer.invoke("sri-reader-find", words, step);
      },
    );
    const skin = readSkin();
    document.body.classList.toggle("sri-console", skin);
    root.querySelector<HTMLInputElement>(".sri-skin-box")!.checked = skin;
    this.listen();
    this.render();
    void this.countMeetings();
  }

  // ------------------------------------------------------------ plumbing

  // One change at a time, in the order asked for, so none is dropped or
  // built on a library that is about to be replaced.
  private async enqueue<Result>(
    operation: () => Promise<Result>,
  ): Promise<Result> {
    const result = this.queue.then(operation);
    this.queue = result.catch(() => undefined);
    return result;
  }

  // Like enqueue, but a failure is said in the status line. True if it ran.
  private async run(operation: () => Promise<void>): Promise<boolean> {
    try {
      await this.enqueue(operation);
      return true;
    } catch (error) {
      this.notify(reason(error), true);
      return false;
    }
  }

  private async apply(action: SriAction): Promise<void> {
    this.library = await ipcRenderer.invoke("sri-action", action);
  }

  private async send(action: SriAction, message = ""): Promise<boolean> {
    return this.run(async () => {
      await this.apply(action);
      this.changed();
      this.notify(message);
    });
  }

  private changed(): void {
    this.render();
    this.hooks.onChange();
  }

  private notify(message: string, error = false): void {
    this.status.textContent = message;
    this.status.classList.toggle("sri-error", error);
  }

  private listen(): void {
    const {root} = this;
    ipcRenderer.on("sri-meetings-changed", () => {
      void this.meetingsChanged();
    });
    // Words selected in the shared transcript can be censored. They are
    // remembered while the button that does it is being pressed.
    document.addEventListener("selectionchange", () => {
      const button = this.main.querySelector<HTMLButtonElement>(
        ".sri-censor-selection",
      );
      const selection = document.getSelection();
      const transcript = this.main.querySelector(".sri-transcript");
      if (!button || !selection || !transcript) {
        return;
      }

      const within =
        !selection.isCollapsed &&
        transcript.contains(selection.anchorNode) &&
        transcript.contains(selection.focusNode);
      if (within) {
        this.selected = selection.toString().trim();
      } else if (document.activeElement !== button) {
        this.selected = "";
      }

      button.disabled = this.selected === "";
    });
    root.addEventListener("mousedown", (event) => {
      if (
        event.target instanceof Element &&
        event.target.closest(".sri-censor-selection, [data-fold]")
      ) {
        // Pressing the button must not take the selection away, nor the
        // mark that folds a part of the notes take the caret out of them.
        event.preventDefault();
      }
    });
    root.addEventListener("click", (event) => {
      if (!(event.target instanceof Element)) {
        return;
      }

      const more = event.target.closest<HTMLElement>("[data-more]");
      if (more) {
        // The point of the notes a point of the brief was taken from.
        more.parentElement?.classList.toggle("sri-open");
        return;
      }

      const clamp = event.target.closest<HTMLElement>("[data-clamp]");
      if (clamp) {
        // A point of the brief, cut off at the end of its line: shown
        // whole, or cut off again.
        clamp.classList.toggle("sri-open");
        return;
      }

      const fold = event.target.closest<HTMLElement>("[data-fold]");
      const go = event.target.closest<HTMLElement>("[data-go]");
      const act = event.target.closest<HTMLElement>("[data-act]");
      const command = event.target.closest<HTMLElement>("[data-command]");
      if (fold) {
        this.toggleFold(fold);
      } else if (go) {
        const page = pages.find(([name]) => name === go.dataset.go)?.[0];
        this.navigate(page ?? "home");
      } else if (act) {
        this.act(act);
      } else if (command) {
        this.runCommand(Number(command.dataset.command));
      }
    });
    root.addEventListener("submit", (event) => {
      if (
        event.target instanceof HTMLFormElement &&
        event.target.dataset.form !== undefined
      ) {
        event.preventDefault();
        this.submit(event.target);
      }
    });
    root.addEventListener("change", (event) => {
      const {target} = event;
      if (
        !(target instanceof HTMLInputElement) &&
        !(target instanceof HTMLSelectElement)
      ) {
        return;
      }

      const {change, id} = target.dataset;
      if (change === "skin" && target instanceof HTMLInputElement) {
        this.setSkin(target.checked);
      } else if (change === "step" && target instanceof HTMLInputElement) {
        const done = target.checked;
        void this.saveProject(this.projectId, (project) => ({
          tasks: project.tasks.map((task) =>
            task.id === id ? {...task, done} : task,
          ),
        }));
      } else if (id !== undefined && change?.startsWith("paper-")) {
        void this.changePaper(id, change, target);
      }
    });
    root.addEventListener("input", (event) => {
      const {target} = event;
      const summary =
        target instanceof Element
          ? target.closest<HTMLElement>("[data-summary]")
          : null;
      if (summary) {
        this.typedSummary(summary);
      } else if (target === this.command) {
        this.renderCommands();
      } else if (!(target instanceof HTMLTextAreaElement)) {
        // Only the notes and the answer boxes are kept as they are typed.
      } else if (target.dataset.notes !== undefined) {
        this.typedNotes(target.dataset.notes, target.value);
      }
    });
    root.addEventListener("focusout", (event) => {
      if (
        event.target instanceof Element &&
        event.target.closest(".sri-brief-terse [data-field]")
      ) {
        // Leaving a piece of the brief keeps the brief as it now stands.
        event.target
          .closest(".sri-brief-point")
          ?.classList.remove("sri-brief-fresh");
        void this.saveBrief();
        return;
      }

      if (
        event.target instanceof Element &&
        event.target.closest("[data-summary]")
      ) {
        // Leaving a meeting's notes saves them. They are drawn afresh, so
        // that new headings and bold words show as such, unless the click
        // that took the focus is on something that would be drawn over.
        const control =
          event.relatedTarget instanceof Element &&
          event.relatedTarget.closest("button, a, input, select, summary") !==
            null;
        void this.flushSummary();
        if (!control && this.page === "meeting") {
          this.render();
        }

        return;
      }

      if (
        event.target instanceof HTMLTextAreaElement &&
        event.target.dataset.eventDetail !== undefined
      ) {
        // Leaving an event's details saves them and shows them as text.
        void this.saveEventDetail(
          event.target.dataset.eventDetail,
          event.target.value,
        );
        return;
      }

      if (
        event.target instanceof HTMLTextAreaElement &&
        event.target.dataset.description !== undefined
      ) {
        // And so does leaving an artifact's description.
        void this.saveDescription(
          event.target.dataset.description,
          event.target.value,
        );
        return;
      }

      if (
        event.target instanceof HTMLTextAreaElement &&
        event.target.dataset.notes !== undefined
      ) {
        // Leaving the notes saves them and shows them as text again, with
        // their links as references.
        void this.flushNotes().then(() => {
          if (this.editingNotes) {
            this.editingNotes = false;
            this.render();
          }
        });
      }
    });
    // A details element's toggle does not bubble; capture it on the way down.
    root.addEventListener(
      "toggle",
      (event) => {
        const {target} = event;
        if (
          target instanceof HTMLDetailsElement &&
          target.dataset.expand !== undefined
        ) {
          if (target.open) {
            this.expanded.add(target.dataset.expand);
          } else {
            this.expanded.delete(target.dataset.expand);
          }
        }
      },
      {capture: true},
    );

    root.addEventListener("dragover", (event) => {
      if (event.dataTransfer?.types.includes("Files")) {
        event.preventDefault();
        root.classList.add("sri-dragging");
      }
    });
    root.addEventListener("dragleave", (event) => {
      if (
        !(event.relatedTarget instanceof Node) ||
        !root.contains(event.relatedTarget)
      ) {
        root.classList.remove("sri-dragging");
      }
    });
    root.addEventListener("drop", (event) => {
      event.preventDefault();
      root.classList.remove("sri-dragging");
      const files = Array.from(event.dataTransfer?.files ?? [], (file) =>
        webUtils.getPathForFile(file),
      );
      if (files.length > 0) {
        void this.upload(files);
      }
    });

    this.command.addEventListener("click", () => {
      this.renderCommands();
    });
    this.command.addEventListener("keydown", (event) => {
      switch (event.key) {
        case "Escape": {
          this.command.value = "";
          this.closeCommands();
          break;
        }

        // The first Enter lists what is offered; the next runs the first.
        case "Enter": {
          event.preventDefault();
          if (this.offering) {
            this.runCommand(0);
          } else {
            this.renderCommands();
          }

          break;
        }

        case "ArrowDown": {
          event.preventDefault();
          if (!this.offering) {
            this.renderCommands();
          }

          this.results.querySelector<HTMLElement>(".sri-result")?.focus();
          break;
        }

        default: {
          break;
        }
      }
    });
    this.main.addEventListener("keydown", (event) => {
      if (
        event.target instanceof HTMLElement &&
        event.target.closest(".sri-brief-terse [data-field]") &&
        (event.key === "Enter" || event.key === "Backspace")
      ) {
        this.briefKey(event, event.target);
        return;
      }

      if (
        event.key === "Enter" &&
        event.target instanceof HTMLInputElement &&
        event.target.dataset.change !== undefined
      ) {
        // Enter in a box that is saved when left: leave it.
        event.target.blur();
      } else if (event.key === "Enter" || event.key === "Tab") {
        this.tableKey(event);
      }
    });
    this.results.addEventListener("keydown", (event) => {
      const buttons = [
        ...this.results.querySelectorAll<HTMLElement>("[data-command]"),
      ];
      const active = document.activeElement;
      const index =
        active instanceof HTMLElement ? buttons.indexOf(active) : -1;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const step = event.key === "ArrowDown" ? 1 : -1;
        buttons[(index + step + buttons.length) % buttons.length]?.focus();
      } else if (event.key === "Escape") {
        this.closeCommands();
        this.command.focus();
      }
    });
    root
      .querySelector(".sri-command")!
      .addEventListener("focusout", (event) => {
        if (
          !(event instanceof FocusEvent) ||
          !(event.relatedTarget instanceof Node) ||
          !root.querySelector(".sri-command")!.contains(event.relatedTarget)
        ) {
          this.closeCommands();
        }
      });
  }

  private setSkin(on: boolean): void {
    document.body.classList.toggle("sri-console", on);
    this.root.querySelector<HTMLInputElement>(".sri-skin-box")!.checked = on;
    try {
      localStorage.setItem("sri-console", on ? "1" : "0");
    } catch {
      // The look still changes; it is just not remembered.
    }
  }

  // Remembers the place being left, so Back can return to it.
  private leave(): void {
    void this.flushNotes();
    this.closeCommands();
    this.editingNotes = false;
    this.editingText = false;
    void this.flushSummary();
    // Notes left empty were not saved; what is saved shows again.
    if (this.summaryTyped?.text === "") {
      this.summaryTyped = undefined;
    }

    this.trail.push({
      page: this.page,
      projectId: this.projectId,
      questionId: this.questionId,
      meetingId: this.meetingId,
      eventId: this.eventId,
      reader: this.reader,
    });
    if (this.trail.length > 50) {
      this.trail.shift();
    }
  }

  // Reads the meetings, first doing what was asked: nothing, a look at
  // Google for new ones, or connecting or disconnecting Google.
  private async openMeetings(
    first: "list" | "check" | "connect" | "disconnect" = "list",
  ): Promise<void> {
    const listed = (): boolean =>
      this.page === "meetings" || this.page === "meeting";
    if (first !== "list") {
      this.meetingBusy = first;
      if (listed()) {
        this.render();
      }
    }

    try {
      this.meetings = await ipcRenderer.invoke("sri-meetings-open", first);
    } catch (error) {
      this.meetings = {state: "error", message: reason(error)};
    }

    if (first !== "list") {
      this.meetingBusy = "";
    }

    if (listed() && !this.typingNotes()) {
      this.render();
    }

    void this.countMeetings();
  }

  // Whether the caret is in a meeting's notes, which must then not be
  // drawn afresh under the person typing.
  private typingNotes(): boolean {
    const active = document.activeElement;
    return (
      active !== null &&
      this.main.contains(active) &&
      active.closest("[data-summary], .sri-brief-terse") !== null
    );
  }

  // A meeting was fetched or prepared without this window asking.
  private async meetingsChanged(): Promise<void> {
    await this.openMeetings();
    if (
      this.page === "meeting" &&
      this.meetingId !== undefined &&
      this.summaryTyped === undefined &&
      !this.typingNotes()
    ) {
      await this.loadNotes(this.meetingId);
    }
  }

  // Notes as the main process gives them, kept as the open meeting's.
  private took(id: string, notes: NonNullable<View["meetingNotes"]>): void {
    this.digests.set(id, notes.digest);
    if (this.meetingId === id) {
      this.meetingNotes = notes;
    }
  }

  private async loadNotes(id: string): Promise<void> {
    try {
      this.took(id, await ipcRenderer.invoke("sri-meeting-notes", id));
    } catch (error) {
      this.notify(reason(error), true);
      this.took(id, {
        id,
        summary: "",
        digest: "",
        shared: false,
        draft: false,
        approved: false,
        approvable: false,
        reason: "",
        reviewer: "",
        locked: true,
        censored: [],
        driveUrl: null,
        sriUrl: null,
        artifactId: null,
        longer: false,
        brief: null,
        briefStale: false,
        briefing: false,
        briefEdited: false,
      });
    }

    if (this.meetingId === id && this.page === "meeting") {
      this.render();
      if (this.meetingTab === "transcript") {
        await this.loadTranscript(id);
      }
    }
  }

  private async loadTranscript(id: string): Promise<void> {
    try {
      const transcript = await ipcRenderer.invoke("sri-meeting-transcript", id);
      if (this.meetingId === id) {
        this.meetingTranscript = transcript;
        if (this.page === "meeting") {
          this.render();
        }
      }
    } catch (error) {
      this.notify(reason(error), true);
    }
  }

  // Changes what a research meeting's shared version leaves out: one
  // marked passage kept or removed, or the selected words censored.
  private async censor(
    change: {flag: number; removed: boolean} | {quote: string},
  ): Promise<void> {
    const id = this.meetingId;
    if (id === undefined) {
      return;
    }

    await this.flushSummary();
    try {
      this.took(
        id,
        await ipcRenderer.invoke(
          "sri-meeting-censor",
          id,
          this.digests.get(id) ?? "",
          change,
        ),
      );
      this.selected = "";
      this.meetingTranscript = undefined;
      await this.openMeetings();
      if (this.meetingTab === "transcript") {
        await this.loadTranscript(id);
      }

      this.notify(
        "quote" in change
          ? "Censored wherever it occurs. Check that the notes do not mention it."
          : change.removed
            ? "Removed again."
            : "Kept after all.",
      );
    } catch (error) {
      this.notify(reason(error), true);
    }
  }

  // Something about the open meeting that takes a moment and then gives
  // its notes as they are afterwards.
  private async review(
    busy: string,
    done: string,
    change: (id: string, digest: string) => Promise<View["meetingNotes"]>,
  ): Promise<boolean> {
    const id = this.meetingId;
    if (id === undefined || this.meetingBusy !== "") {
      return false;
    }

    await this.flushSummary();
    this.meetingBusy = busy;
    this.render();
    let worked = false;
    try {
      const notes = await change(id, this.digests.get(id) ?? "");
      if (notes !== undefined) {
        this.took(id, notes);
      }

      worked = true;
    } catch (error) {
      this.notify(reason(error), true);
    }

    this.meetingBusy = "";
    await this.openMeetings();
    if (worked) {
      this.notify(done);
    }

    return worked;
  }

  private async approve(name: string): Promise<void> {
    await this.review(
      "approve",
      "Approved. Nothing has been saved anywhere yet.",
      async (id, digest) =>
        ipcRenderer.invoke("sri-meeting-approve", id, digest, name),
    );
  }

  private async publish(id: string, to: "drive" | "sri"): Promise<void> {
    if (id !== this.meetingId) {
      return;
    }

    const worked = await this.review(
      to,
      to === "drive"
        ? "Saved to your Google Drive, where only you can open it."
        : "Added to My artifacts.",
      async (meeting, digest) =>
        ipcRenderer.invoke("sri-meeting-publish", meeting, digest, to),
    );
    if (worked && to === "sri") {
      await this.run(async () => {
        this.library = await ipcRenderer.invoke("sri-read");
        this.changed();
      });
    }
  }

  // The meetings as they are after a change, drawn where listed.
  private listed(meetings: SriMeeting[]): void {
    if (this.meetings?.state === "ready") {
      this.meetings = {...this.meetings, meetings};
    }

    if (this.page === "meetings" || this.page === "meeting") {
      this.render();
    }

    void this.countMeetings();
  }

  // Says whether a meeting is a research meeting. Choosing again what was
  // already chosen takes the choice back.
  private async chooseResearch(id: string, research: boolean): Promise<void> {
    const now =
      this.meetings?.state === "ready"
        ? this.meetings.meetings.find((meeting) => meeting.id === id)?.research
        : undefined;
    const undo = now?.by === "person" && now.value === research;
    try {
      this.listed(
        await ipcRenderer.invoke(
          "sri-meeting-research",
          id,
          undo ? null : research,
        ),
      );
      this.notify(
        undo
          ? "Choice taken back."
          : research
            ? "Research meeting: its shared version is censored."
            : "Not a research meeting: kept as your private notes.",
      );
      if (this.page === "meeting" && this.meetingId === id) {
        this.meetingTranscript = undefined;
        this.transcriptOriginal = false;
        await this.loadNotes(id);
      }
    } catch (error) {
      this.notify(reason(error), true);
    }
  }

  private async closeMeeting(
    id: string,
    status: "done" | "skipped",
  ): Promise<void> {
    try {
      const meetings = await ipcRenderer.invoke(
        "sri-meeting-status",
        id,
        status,
      );
      if (this.page === "meeting") {
        this.page = "meetings";
        this.trail.pop();
      }

      this.listed(meetings);
      this.notify(
        status === "done" ? "Kept private and done." : "Meeting skipped.",
      );
    } catch (error) {
      this.notify(reason(error), true);
    }
  }

  // Notes are typed into the page itself. What stands there is read back as
  // Markdown and, if it differs from what is saved, sent a moment later.
  private typedSummary(box: HTMLElement): void {
    const text = summaryMarkdown(box);
    clearTimeout(this.summaryTimer);
    if (text === this.summaryShown) {
      this.summaryTyped = undefined;
      return;
    }

    this.summaryTyped = {id: box.dataset.summary ?? "", text};
    this.summaryTimer = setTimeout(() => {
      void this.flushSummary();
    }, 900);
  }

  // Saves typed notes: one save after another, each naming the version it
  // follows, and none for text that has since been typed over.
  private async flushSummary(): Promise<void> {
    clearTimeout(this.summaryTimer);
    const typed = this.summaryTyped;
    if (typed === undefined) {
      return;
    }

    if (typed.text === "") {
      this.noteSaved("Not saved: notes cannot be empty");
      return;
    }

    this.noteSaved("Saving…");
    this.saving = this.saving.then(async () => {
      if (this.summaryTyped !== typed) {
        return;
      }

      try {
        const notes = await ipcRenderer.invoke(
          "sri-meeting-save",
          typed.id,
          this.digests.get(typed.id) ?? "",
          typed.text,
        );
        this.digests.set(typed.id, notes.digest);
        if (this.summaryTyped === typed) {
          this.summaryTyped = undefined;
        }

        if (this.meetingId === typed.id) {
          this.meetingNotes = notes;
          this.summaryShown = typed.text;
          this.noteSaved("Saved");
        }
      } catch (error) {
        this.notify(reason(error), true);
        this.noteSaved("Not saved");
      }
    });
    await this.saving;
  }

  // Inside a table in a meeting's notes the keys do what they do in a
  // table: Enter starts a row below, Tab goes to the next cell and after
  // the last one starts a row, Shift+Tab goes back. A row left empty is
  // not kept.
  private tableKey(event: KeyboardEvent): void {
    const at = document.getSelection()?.anchorNode;
    const cell = (
      at instanceof Element ? at : at?.parentElement
    )?.closest<HTMLElement>("[data-summary] .sri-md-cell");
    const row = cell?.parentElement;
    const table = row?.parentElement;
    if (!cell || !row || !table || event.isComposing) {
      return;
    }

    event.preventDefault();
    const cells = [...table.querySelectorAll<HTMLElement>(".sri-md-cell")];
    const back = event.key === "Tab" && event.shiftKey;
    let target =
      event.key === "Tab"
        ? cells[cells.indexOf(cell) + (back ? -1 : 1)]
        : undefined;
    if (target === undefined && !back) {
      const added = document.createElement("span");
      added.className = "sri-md-row";
      added.append(
        ...Array.from(row.children, () => {
          const empty = document.createElement("span");
          empty.className = "sri-md-cell";
          empty.append(document.createElement("br"));
          return empty;
        }),
      );
      row.after(added);
      target = added.querySelector<HTMLElement>(".sri-md-cell") ?? undefined;
    }

    if (target) {
      const range = document.createRange();
      range.selectNodeContents(target);
      range.collapse(target.textContent === "");
      const selection = document.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    }
  }

  // Keeps the brief as it stands on the page, if typing changed it.
  private async saveBrief(): Promise<void> {
    const id = this.meetingId;
    const shown = this.main.querySelector(":scope > .sri-brief-terse");
    const before = this.meetingNotes?.brief;
    if (id === undefined || !shown || !before) {
      return;
    }

    const brief = readBrief(shown);
    if (JSON.stringify(brief) === JSON.stringify(before)) {
      return;
    }

    try {
      this.took(
        id,
        await ipcRenderer.invoke("sri-meeting-brief-save", id, brief),
      );
      this.notify("Brief saved.");
    } catch (error) {
      this.notify(reason(error), true);
      return;
    }

    // The page must show what was kept, or the next change would be read
    // off a page that lacks this one: it may have been drawn afresh, from
    // what was known before, while the brief was on its way. It is not
    // drawn under a caret that is still in the brief, where the page is
    // the later of the two; nor under one in some other box, unless the
    // page is behind.
    const now = this.main.querySelector(":scope > .sri-brief-terse");
    const behind =
      now !== null &&
      JSON.stringify(readBrief(now)) !==
        JSON.stringify(this.meetingNotes?.brief);
    if (
      this.meetingId === id &&
      !this.typingNotes() &&
      (behind || !this.main.contains(document.activeElement))
    ) {
      this.render();
    }
  }

  // Enter in a point of the brief starts a point under it, and in what
  // the meeting came to it ends the typing; Backspace in a point with
  // nothing in it takes the point away.
  private briefKey(event: KeyboardEvent, piece: HTMLElement): void {
    const row = piece.closest<HTMLElement>(".sri-brief-point");
    if (event.key === "Enter") {
      event.preventDefault();
      if (!row) {
        piece.blur();
        return;
      }

      const next = row.cloneNode(true);
      if (next instanceof HTMLElement) {
        next.dataset.from = "0";
        next.classList.remove("sri-open");
        for (const part of next.querySelectorAll(
          ":scope > :not([data-field])",
        )) {
          part.remove();
        }

        for (const part of next.querySelectorAll(":scope > [data-field]")) {
          part.textContent = "";
        }

        // A point without words is not shown; this one is, until it is
        // left, or the caret could not be put in it.
        next.classList.add("sri-brief-fresh");
        row.after(next);
        next.querySelector<HTMLElement>(":scope > [data-field]")?.focus();
      }

      return;
    }

    const empty =
      row !== null &&
      [...row.querySelectorAll(":scope > [data-field]")].every(
        (one) => (one.textContent ?? "").trim() === "",
      );
    if (row && empty) {
      event.preventDefault();
      const before = row.previousElementSibling;
      row.remove();
      const last = before
        ? [
            ...before.querySelectorAll<HTMLElement>(":scope > [data-field]"),
          ].findLast((one) => (one.textContent ?? "") !== "")
        : undefined;
      if (last) {
        last.focus();
        document.getSelection()?.selectAllChildren(last);
        document.getSelection()?.collapseToEnd();
      } else {
        void this.saveBrief();
      }
    }
  }

  // The name a part of a meeting's notes is remembered under.
  private foldName(part: {title: string; isTitle: boolean}): string {
    return `${this.meetingId}\n${part.isTitle ? "" : part.title.trim().toLowerCase()}`;
  }

  // Folds the open meeting's notes as the person left them, where they
  // stand: nothing is drawn afresh, so typing is not disturbed.
  private foldNotes(): void {
    const shown = this.main.querySelector("[data-summary]");
    if (shown) {
      foldSections(
        shown,
        (part) => this.folds.get(this.foldName(part)) ?? foldedAtFirst(part),
      );
    }
  }

  // The mark beside a heading of the notes was clicked.
  private toggleFold(mark: HTMLElement): void {
    const heading = mark.parentElement;
    if (heading) {
      this.folds.set(
        this.foldName({
          title: heading.textContent ?? "",
          isTitle: heading.dataset.part === "title",
        }),
        heading.dataset.folded !== "true",
      );
      this.foldNotes();
    }
  }

  // Unfolds every part of the open meeting's notes, for words to be found
  // in them.
  private unfoldNotes(): void {
    for (const heading of this.main.querySelectorAll<HTMLElement>(
      ":scope [data-summary] > .sri-md-heading",
    )) {
      this.folds.set(
        this.foldName({
          title: heading.textContent ?? "",
          isTitle: heading.dataset.part === "title",
        }),
        false,
      );
    }

    this.foldNotes();
  }

  // Says beside "Notes" whether what was typed is saved, and where the
  // notes now stand, without drawing the page under the person typing.
  private noteSaved(state: string): void {
    this.summaryState = state;
    const saved = this.main.querySelector(".sri-notes-saved");
    const where = this.main.querySelector(".sri-notes-where");
    if (saved && where) {
      saved.textContent = state;
      where.textContent = notesState(this.meetingNotes);
    }
  }

  // The count beside "Meetings", put in place without drawing the page.
  private async countMeetings(): Promise<void> {
    const before = this.waiting;
    try {
      this.waiting =
        (await ipcRenderer.invoke("sri-meetings-waiting")) ?? undefined;
    } catch {
      this.waiting = undefined;
    }

    const count = this.nav.querySelector(
      ':scope > [data-go="meetings"] > .sri-nav-count',
    );
    if (count) {
      count.textContent = String(this.waiting ?? "");
    }

    // The overview says how many meetings wait; draw it with the new count.
    if (this.page === "home" && this.waiting !== before) {
      this.render();
    }
  }

  private navigate(page: Page, id?: string): void {
    this.leave();
    if (page === "meetings") {
      void this.openMeetings();
    } else if (page === "meeting" && id !== undefined) {
      this.meetingId = id;
      this.meetingNotes = undefined;
      this.meetingTranscript = undefined;
      this.meetingTab = "brief";
      this.transcriptOriginal = false;
      this.selected = "";
      this.summaryState = "";
      void this.loadNotes(id);
    }

    if (page === "project" && id !== undefined) {
      this.projectId = id;
      void this.run(async () => this.apply({type: "visit-project", id}));
    } else if (page === "question") {
      this.questionId = id;
    } else if (page === "event") {
      this.eventId = id;
    }

    this.page = page;
    this.notify("");
    this.render();
    this.main.scrollTop = 0;
  }

  // Makes a place looked at earlier the one in view, without drawing it.
  private restore(place: Place | undefined): void {
    void this.flushNotes();
    this.editingNotes = false;
    this.editingText = false;
    void this.flushSummary();
    this.page = place?.page ?? "home";
    this.projectId = place?.projectId ?? this.projectId;
    this.questionId = place?.questionId;
    this.meetingId = place?.meetingId ?? this.meetingId;
    this.eventId = place?.eventId ?? this.eventId;
    this.reader = place?.reader;
  }

  private back(): void {
    this.restore(this.trail.pop());
    this.notify("");
    this.render();
  }

  // A destructive button asks once more before it acts: the first click
  // changes its label, the second goes ahead.
  private confirmed(button: HTMLElement): boolean {
    if (button.dataset.confirm === undefined || "armed" in button.dataset) {
      return true;
    }

    const label = button.textContent;
    const disarm = (): void => {
      delete button.dataset.armed;
      button.textContent = label;
    };

    button.dataset.armed = "";
    button.textContent = button.dataset.confirm;
    button.addEventListener("blur", disarm, {once: true});
    button.addEventListener("pointerleave", disarm, {once: true});
    return false;
  }

  private act(button: HTMLElement): void {
    if (this.confirmed(button)) {
      this.actions[button.dataset.act ?? ""]?.(button.dataset.id ?? "");
    }
  }

  private submit(form: HTMLFormElement): void {
    const data = new FormData(form);
    const text = field(data, "text");
    if (text === "") {
      return;
    }

    switch (form.dataset.form) {
      case "ask": {
        void this.ask(text);
        break;
      }

      case "approve-meeting": {
        void this.approve(text);
        break;
      }

      case "add-step": {
        void this.saveProject(this.projectId, (project) => ({
          tasks: [
            ...project.tasks,
            {id: crypto.randomUUID(), text, done: false},
          ],
        })).then(() => {
          this.main.querySelector<HTMLElement>(".sri-step-input")?.focus();
        });
        break;
      }

      default: {
        break;
      }
    }
  }

  // Asked from the Questions panel, a project page, or the command line.
  private async ask(text: string): Promise<void> {
    const projectId = this.page === "project" ? (this.projectId ?? null) : null;
    if (this.page !== "project") {
      this.page = "questions";
      this.showNewQuestions();
    }

    await this.send(
      {type: "ask", text, detail: "", projectId, askedBy: "", threads: []},
      "Question added.",
    );
    this.main.querySelector<HTMLElement>(".sri-ask-input")?.focus();
  }

  // A question just added is neither sent nor answered: list those that
  // are not, if the list shows only ones that are.
  private showNewQuestions(): void {
    if (this.filter === "sent" || this.filter === "answered") {
      this.filter = "all";
    }
  }

  private async upload(paths: string[] = []): Promise<void> {
    const projectId = this.page === "project" ? (this.projectId ?? null) : null;
    await this.run(async () => {
      const before = artifactsOf(this.library).length;
      this.library = await ipcRenderer.invoke("sri-import", paths, projectId);
      const added = artifactsOf(this.library).length - before;
      if (added > 0 && this.page !== "project") {
        this.page = "papers";
      }

      this.changed();
      this.notify(added > 0 ? `${plural(added, "artifact")} added.` : "");
    });
  }

  // ------------------------------------------------------- project edits

  private project(): SriProject | undefined {
    return this.library.projects.find((item) => item.id === this.projectId);
  }

  private hasNotes(): boolean {
    return this.notes !== undefined;
  }

  // Notes typed for this project and not yet sent, taken off the waiting
  // list: whoever calls this is about to save them.
  private takeNotes(id: string): string | undefined {
    if (this.notes?.id !== id) {
      return undefined;
    }

    const {text, timer} = this.notes;
    clearTimeout(timer);
    this.notes = undefined;
    return text;
  }

  // Saves a project with `change` applied. The change is worked out when
  // its turn comes, from the library as it is then, and carries any notes
  // still waiting to be sent, so quick edits never undo one another.
  private async saveProject(
    id: string | undefined,
    change: (project: SriProject) => Partial<SriProject>,
    redraw = true,
  ): Promise<boolean> {
    return this.run(async () => {
      const project = this.library.projects.find((item) => item.id === id);
      if (!project) {
        return;
      }

      const next = {
        ...project,
        notes: this.takeNotes(project.id) ?? project.notes,
        ...change(project),
      };
      await this.apply({
        type: "save-project",
        id: next.id,
        title: next.title,
        description: next.description,
        notes: next.notes,
        tasks: next.tasks,
      });
      if (redraw) {
        this.changed();
      }
    });
  }

  private typedNotes(id: string, text: string): void {
    if (this.notes) {
      clearTimeout(this.notes.timer);
    }

    this.notes = {
      id,
      text,
      timer: setTimeout(() => {
        void this.flushNotes();
      }, 700),
    };
    this.notesState("Saving…");
  }

  // Sends typed notes now. The page is left as it is: a redraw would take
  // the caret out of the notes.
  private async flushNotes(): Promise<void> {
    if (!this.notes) {
      return;
    }

    const saved = await this.saveProject(this.notes.id, () => ({}), false);
    // More may have been typed while that was on its way.
    if (!this.hasNotes()) {
      this.notesState(saved ? "Saved" : "Not saved");
    }
  }

  private notesState(text: string): void {
    const state = this.main.querySelector(".sri-notes-state");
    if (state) {
      state.textContent = text;
    }
  }

  // ------------------------------------------------------------- drawing

  private render(): void {
    if (this.page === "project" && !this.project()) {
      this.page = "projects";
    }

    const view = this.view();
    this.main.innerHTML = panels[this.page](view).html;
    const summary = this.main.querySelector<HTMLElement>("[data-summary]");
    if (summary && this.summaryTyped?.id !== summary.dataset.summary) {
      this.summaryShown = summaryMarkdown(summary);
    }

    this.foldNotes();

    this.root.dataset.page = this.page;
    this.main.classList.toggle("sri-main-reader", this.page === "reading");

    // Text that must survive exactly as typed is put in after the markup.
    for (const box of this.main.querySelectorAll<HTMLTextAreaElement>(
      "[data-notes]",
    )) {
      const typed = this.notes;
      box.value =
        typed && typed.id === box.dataset.notes
          ? typed.text
          : (this.project()?.notes ?? "");
    }

    for (const box of this.main.querySelectorAll<HTMLTextAreaElement>(
      "[data-description]",
    )) {
      box.value =
        this.library.papers.find((item) => item.id === box.dataset.description)
          ?.description ?? "";
    }

    for (const box of this.main.querySelectorAll<HTMLTextAreaElement>(
      "[data-event-detail]",
    )) {
      box.value =
        this.library.events.find((item) => item.id === box.dataset.eventDetail)
          ?.detail ?? "";
    }

    this.renderNav();
    this.root.querySelector(".sri-drop-overlay")!.textContent =
      `Drop files to add them to ${
        this.page === "project" ? "this project" : "My artifacts"
      }`;
  }

  // The column of panels, with what each holds.
  private renderNav(): void {
    // The panel a page belongs to, for marking it in the column.
    const owners: Partial<Record<Page, string>> = {
      project: "projects",
      question: "questions",
      artifact: "papers",
      reading: "papers",
      meeting: "meetings",
      event: "events",
    };
    const current = owners[this.page] ?? this.page;
    const {projects, questions, events} = this.library;
    const papers = artifactsOf(this.library);
    const counts: Record<string, number | string> = {
      home: "",
      papers: papers.length,
      projects: projects.length,
      questions: questions.length,
      meetings: this.waiting ?? "",
      events: upcomingEvents(events, toDay(new Date())).length,
    };
    const focused =
      document.activeElement instanceof HTMLElement &&
      this.nav.contains(document.activeElement)
        ? document.activeElement.dataset.go
        : undefined;
    this.nav.innerHTML = join(
      pages.map(
        ([page, label]) =>
          html`<button
            class="sri-nav-item"
            data-go="${page}"
            aria-current="${current === page ? "page" : "false"}"
          >
            <span class="sri-nav-label">${label}</span>
            <span class="sri-nav-count">${counts[page]}</span>
          </button>`,
      ),
    ).html;
    if (focused !== undefined) {
      [...this.nav.querySelectorAll<HTMLElement>(".sri-nav-item")]
        .find((item) => item.dataset.go === focused)
        ?.focus();
    }
  }

  private view(): View {
    const typed = this.summaryTyped;
    return {
      library: this.library,
      projectId: this.projectId,
      filter: this.filter,
      verdict: this.verdict,
      expanded: this.expanded,
      questionId: this.questionId,
      reader: this.reader,
      editingNotes: this.editingNotes,
      eventId: this.eventId,
      editingText: this.editingText,
      waiting: this.waiting,
      meetings: this.meetings,
      meetingFilter: this.meetingFilter,
      meetingId: this.meetingId,
      meetingTab: this.meetingTab,
      meetingNotes: this.meetingNotes,
      meetingTranscript:
        this.meetingTranscript?.id === this.meetingId
          ? this.meetingTranscript
          : undefined,
      transcriptOriginal: this.transcriptOriginal,
      meetingBusy: this.meetingBusy,
      meetingTyped: typed?.id === this.meetingId ? typed?.text : undefined,
      meetingSaved: this.summaryState,
    };
  }

  // -------------------------------------------------------- command line

  // What the command line offers for what has been typed: places, actions,
  // and everything in the library, then two ways to make something new out
  // of the typed words themselves.
  private renderCommands(): void {
    const typed = this.command.value.trim();
    const words = typed.toLowerCase().split(/\s+/v).filter(Boolean);
    const consoleOn = document.body.classList.contains("sri-console");
    const {projects, questions, events} = this.library;
    const papers = artifactsOf(this.library);
    const offered: Command[] = [
      ...pages.map(([page, label]) => ({
        title: label,
        detail: "Go to",
        run: () => {
          this.navigate(page);
        },
      })),
      {
        title: "Upload artifacts",
        detail: "Add papers, notes, data or figures",
        run: () => {
          void this.upload();
        },
      },
      {
        title: "New project",
        detail: "Create",
        run: () => {
          this.projectDialog();
        },
      },
      {
        title: "Ask a question",
        detail: "Go to Questions & answers",
        run: () => {
          this.navigate("questions");
          this.main.querySelector<HTMLElement>(".sri-ask-input")?.focus();
        },
      },
      {
        title: "Bundle open questions",
        detail: "Send to Anthropic or our swarm",
        run: () => {
          this.bundleDialog();
        },
      },
      {
        title: "New event",
        detail: "A retreat, a deadline, a talk",
        run: () => {
          this.eventDialog();
        },
      },
      {
        title: "Edit sprint",
        detail: "Its name and dates",
        run: () => {
          this.editSprint();
        },
      },
      {
        title: "Command panel style",
        detail: consoleOn ? "Turn off" : "Turn on",
        run: () => {
          this.setSkin(!consoleOn);
        },
      },
      ...papers.map((item) => ({
        title: item.title,
        detail: ["Artifact", ...item.tags].join(" · "),
        run: () => {
          this.actions["open-paper"]?.(item.id);
        },
      })),
      ...projects.map((item) => ({
        title: item.title,
        detail: "Project",
        run: () => {
          this.navigate("project", item.id);
        },
      })),
      ...questions.map((item) => ({
        title: item.text,
        detail: "Question",
        run: () => {
          this.navigate("question", item.id);
        },
      })),
      ...events.map((item) => ({
        title: item.label,
        detail: "Event",
        run: () => {
          this.navigate("event", item.id);
        },
      })),
    ]
      .filter((item) => {
        const text = `${item.title} ${item.detail}`.toLowerCase();
        return words.every((word) => text.includes(word));
      })
      .slice(0, 8);
    if (typed !== "") {
      offered.push(
        {
          title: `Ask “${typed}”`,
          detail: "New question",
          run: () => {
            void this.ask(typed.slice(0, 500));
          },
        },
        {
          title: `New project “${typed}”`,
          detail: "Create",
          run: () => {
            void this.send({
              type: "create-project",
              title: typed.slice(0, 240),
              description: "",
            }).then((created) => {
              if (created) {
                this.navigate("project", this.library.projects.at(-1)?.id);
              }
            });
          },
        },
      );
    }

    this.commands = offered;
    this.offering = true;
    this.results.hidden = false;
    this.command.setAttribute("aria-expanded", "true");
    this.results.innerHTML = join(
      offered.map(
        (item, index) =>
          html`<button class="sri-result" data-command="${index}">
            <span class="sri-result-title">${item.title}</span>
            <span class="sri-result-detail">${item.detail}</span>
          </button>`,
      ),
    ).html;
  }

  private runCommand(index: number): void {
    const command = this.commands[index];
    if (!command) {
      return;
    }

    this.command.value = "";
    this.closeCommands();
    command.run();
  }

  private closeCommands(): void {
    this.offering = false;
    this.results.hidden = true;
    this.command.setAttribute("aria-expanded", "false");
  }

  // -------------------------------------------------------------- dialogs

  private showDialog(options: {
    title: string;
    submit: string;
    body: Html;
    values: Values;
    onSubmit: (data: FormData) => Promise<void>;
  }): HTMLDialogElement {
    this.root.querySelector("dialog")?.remove();
    const dialog = document.createElement("dialog");
    dialog.className = "sri-dialog";
    dialog.innerHTML = html`<form class="sri-dialog-form">
      <h2 class="sri-dialog-title">${options.title}</h2>
      ${options.body}
      <p class="sri-dialog-error" role="alert"></p>
      <div class="sri-dialog-actions">
        <button type="button" class="sri-button" data-cancel>Cancel</button>
        <button type="submit" class="sri-button sri-primary">
          ${options.submit}
        </button>
      </div>
    </form>`.html;
    const form = dialog.querySelector("form")!;
    for (const [name, value] of Object.entries(options.values)) {
      const control = form.elements.namedItem(name);
      if (
        control instanceof HTMLInputElement ||
        control instanceof HTMLTextAreaElement ||
        control instanceof HTMLSelectElement
      ) {
        control.value = value;
      }
    }

    this.root.append(dialog);
    dialog.querySelector("[data-cancel]")!.addEventListener("click", () => {
      dialog.close();
    });
    dialog.addEventListener("close", () => {
      dialog.remove();
    });
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const button = dialog.querySelector<HTMLButtonElement>("[type=submit]")!;
      button.disabled = true;
      void this.enqueue(async () => options.onSubmit(new FormData(form)))
        .then(() => {
          dialog.close();
          this.changed();
        })
        .catch((error: unknown) => {
          dialog.querySelector(".sri-dialog-error")!.textContent =
            reason(error);
          button.disabled = false;
        });
    });
    dialog.showModal();
    return dialog;
  }

  private projectOptions(): Html {
    return html`<option value="">No project</option>
      ${join(
        this.library.projects.map(
          (project) =>
            html`<option value="${project.id}">${project.title}</option>`,
        ),
      )}`;
  }

  private projectDialog(project?: SriProject): void {
    this.showDialog({
      title: project ? "Edit project" : "New project",
      submit: project ? "Save" : "Create",
      body: html`
        <label class="sri-field"
          >Name
          <input
            class="sri-input"
            name="title"
            required
            maxlength="240"
            autofocus
        /></label>
        <label class="sri-field"
          >What it is about
          <textarea
            class="sri-textarea"
            name="description"
            maxlength="2000"
            rows="3"
          ></textarea>
        </label>
      `,
      values: {
        title: project?.title ?? "",
        description: project?.description ?? "",
      },
      onSubmit: async (data) => {
        const title = field(data, "title");
        const description = field(data, "description");
        if (project) {
          // By now any earlier change to this project has been applied.
          const current =
            this.library.projects.find((item) => item.id === project.id) ??
            project;
          await this.apply({
            type: "save-project",
            id: project.id,
            title,
            description,
            notes: this.takeNotes(project.id) ?? current.notes,
            tasks: current.tasks,
          });
        } else {
          await this.apply({type: "create-project", title, description});
          this.projectId = this.library.projects.at(-1)!.id;
          this.page = "project";
        }
      },
    });
  }

  // Says whether an artifact is self-made or context. Saying again what it
  // already is takes that back.
  private async markPaper(id: string, kind: "own" | "context"): Promise<void> {
    const paper = this.library.papers.find((item) => item.id === id);
    if (!paper) {
      return;
    }

    const next = paper.kind === kind ? null : kind;
    await this.changeArtifact(
      {type: "mark-paper", id, kind: next},
      next === null
        ? "No longer marked."
        : next === "own"
          ? "Marked self-made."
          : "Marked as context.",
    );
  }

  // A box on an artifact's page was changed: its name, project or tags.
  private async changePaper(
    id: string,
    change: string,
    box: HTMLInputElement | HTMLSelectElement,
  ): Promise<void> {
    const paper = this.library.papers.find((item) => item.id === id);
    if (!paper) {
      return;
    }

    const {title, tags, projectId} = paper;
    const value = box.value.trim();
    if (change === "paper-title" && value === "") {
      box.value = title; // A name cannot be empty; the old one stays.
      return;
    }

    await this.changeArtifact(
      {
        type: "save-paper",
        id,
        title: change === "paper-title" ? value : title,
        tags:
          change === "paper-tags"
            ? [
                ...new Set(
                  value
                    .split(",")
                    .map((tag) => tag.trim())
                    .filter(Boolean),
                ),
              ]
            : tags,
        projectId:
          change === "paper-project"
            ? value === ""
              ? null
              : value
            : projectId,
      },
      "Saved.",
    );
  }

  // A change to an artifact. On its own page the page is left as it is,
  // because drawing it afresh would take the caret out of the box that was
  // clicked into next; only what the change shows itself in is brought up
  // to date.
  private async changeArtifact(
    action: SriAction,
    message: string,
  ): Promise<void> {
    if (this.page !== "artifact") {
      await this.send(action, message);
      return;
    }

    await this.run(async () => {
      await this.apply(action);
      const paper = this.library.papers.find(
        (item) => item.id === this.reader?.id,
      );
      for (const button of this.main.querySelectorAll<HTMLElement>(
        ":scope .sri-facts .sri-segment",
      )) {
        button.setAttribute(
          "aria-pressed",
          String(button.dataset.act === `paper-${paper?.kind}`),
        );
      }

      this.renderNav();
      this.hooks.onChange();
      this.notify(message);
    });
  }

  private async saveDescription(id: string, text: string): Promise<void> {
    const paper = this.library.papers.find((item) => item.id === id);
    this.editingText = false;
    if (!paper || paper.description === text) {
      this.render();
      return;
    }

    const {title, tags, projectId} = paper;
    await this.send(
      {type: "save-paper", id, title, tags, projectId, description: text},
      "Saved.",
    );
  }

  private async saveEventDetail(id: string, detail: string): Promise<void> {
    const event = this.library.events.find((item) => item.id === id);
    this.editingText = false;
    if (!event || event.detail === detail) {
      this.render();
      return;
    }

    const {label, date, end, place} = event;
    await this.send(
      {type: "save-event", id, label, date, end, place, detail},
      "Saved.",
    );
  }

  private questionDialog(id: string): void {
    const question = this.library.questions.find((item) => item.id === id);
    if (!question) {
      return;
    }

    this.showDialog({
      title: "Edit question",
      submit: "Save",
      body: html`
        <label class="sri-field"
          >Title <input class="sri-input" name="text" required maxlength="500"
        /></label>
        <label class="sri-field"
          >Statement
          <textarea
            class="sri-textarea"
            name="detail"
            maxlength="5000"
            rows="6"
            placeholder="The question, posed so that an answer can be checked against it"
          ></textarea>
        </label>
        <label class="sri-field"
          >Zulip threads it came out of, one link per line
          <textarea
            class="sri-textarea"
            name="threads"
            rows="2"
            placeholder="https://…zulipchat.com/#narrow/channel/…/topic/…"
          ></textarea>
        </label>
        <div class="sri-field-pair">
          <label class="sri-field"
            >Asked by <input class="sri-input" name="askedBy" maxlength="120"
          /></label>
          <label class="sri-field"
            >Project
            <select class="sri-select" name="projectId">
              ${this.projectOptions()}
            </select>
          </label>
        </div>
      `,
      values: {
        text: question.text,
        detail: question.detail,
        threads: question.threads.join("\n"),
        askedBy: question.askedBy,
        projectId: question.projectId ?? "",
      },
      onSubmit: async (data) => {
        const projectId = field(data, "projectId");
        const typed = field(data, "threads");
        const threads = parseThreads(typed);
        if (threads.length !== typed.split(/\s+/v).filter(Boolean).length) {
          throw new Error("Each Zulip thread must be a link starting https://");
        }

        await this.apply({
          type: "save-question",
          id,
          text: field(data, "text"),
          detail: field(data, "detail"),
          projectId: projectId === "" ? null : projectId,
          askedBy: field(data, "askedBy"),
          threads,
        });
      },
    });
  }

  // Edits the answer `id`, or with no id posts a new one to `questionId`.
  private answerDialog(id: string | undefined, questionId = ""): void {
    const answer = this.library.answers.find((item) => item.id === id);
    const question = this.library.questions.find(
      (item) => item.id === (answer?.questionId ?? questionId),
    );
    if (!question) {
      return;
    }

    const dialog = this.showDialog({
      title: answer ? "Edit answer" : "Post an answer",
      submit: answer ? "Save" : "Post",
      body: html`
        <label class="sri-field"
          >Title <input class="sri-input" name="title" maxlength="240"
        /></label>
        <label class="sri-field"
          >Answer
          <textarea
            class="sri-textarea"
            name="text"
            required
            maxlength="20000"
            rows="7"
          ></textarea>
        </label>
        <label class="sri-field"
          >Key points, one to a line, such as “Covered: …”, “Missing: …”,
          “Method: …”
          <textarea
            class="sri-textarea"
            name="summary"
            maxlength="5000"
            rows="4"
          ></textarea>
        </label>
        <div class="sri-field-pair">
          <label class="sri-field"
            >Answered by
            <select class="sri-select" name="from">
              ${choices({...sriDestinations, self: "Written here"})}
            </select>
          </label>
          <label class="sri-field"
            >Verdict
            <select class="sri-select" name="verdict">
              <option value="">No verdict</option>
              ${choices(sriVerdicts)}
            </select>
          </label>
        </div>
        <div class="sri-field">
          File that holds it in full
          <div class="sri-attach">
            <span class="sri-attach-name"></span>
            <button type="button" class="sri-button sri-small" data-attach>
              Attach a file…
            </button>
            <button type="button" class="sri-link" data-detach>
              Remove it
            </button>
          </div>
          <input type="hidden" name="paperId" />
        </div>
      `,
      // A new answer is, unless said otherwise, from whoever got the
      // question.
      values: {
        title: answer?.title ?? "",
        text: answer?.text ?? "",
        summary: answer?.summary ?? "",
        from: answer?.from ?? question.sentTo ?? "self",
        verdict: answer?.verdict ?? "",
        paperId: answer?.paperId ?? "",
      },
      onSubmit: async (data) => {
        const paperId = field(data, "paperId");
        const written = {
          text: field(data, "text"),
          paperId: paperId === "" ? null : paperId,
          title: field(data, "title"),
          summary: field(data, "summary"),
          ...answerSource(data),
        };
        await this.apply(
          answer
            ? {type: "save-answer", id: answer.id, ...written}
            : {type: "answer", questionId: question.id, ...written},
        );
      },
    });
    // The answer's own file. One attached here is copied into the library
    // at once and becomes the answer's when the answer is saved; it is no
    // artifact, before or after.
    const input = dialog.querySelector<HTMLInputElement>('[name="paperId"]')!;
    const detach = dialog.querySelector<HTMLElement>("[data-detach]")!;
    const show = (): void => {
      const paper = this.library.papers.find((item) => item.id === input.value);
      dialog.querySelector(".sri-attach-name")!.textContent =
        paper?.title ?? "No file";
      detach.hidden = paper === undefined;
    };

    dialog.querySelector("[data-attach]")!.addEventListener("click", () => {
      const before = new Set(this.library.papers.map((item) => item.id));
      void this.enqueue(async () => {
        this.library = await ipcRenderer.invoke("sri-import", [], null, true);
      })
        .then(() => {
          const added = this.library.papers.find(
            (item) => !before.has(item.id),
          );
          if (added) {
            input.value = added.id;
            show();
          }
        })
        .catch((error: unknown) => {
          dialog.querySelector(".sri-dialog-error")!.textContent =
            reason(error);
        });
    });
    detach.addEventListener("click", () => {
      input.value = "";
      show();
    });
    show();
  }

  // Open questions go out in a bundle: pick them and who gets them, copy
  // the bundle as text to send it by whatever road it travels, and mark
  // them sent. Nothing is sent from here.
  private bundleDialog(): void {
    const view = this.view();
    const open = this.library.questions.filter(
      (item) => questionState(view, item) === "open",
    );
    if (open.length === 0) {
      this.notify("There are no open questions to bundle.");
      return;
    }

    const dialog = this.showDialog({
      title: "Bundle open questions",
      submit: "Mark as sent",
      body: html`
        <p class="sri-dialog-note">
          Copy the bundle to send it; SRI itself sends nothing. Marking the
          questions as sent moves them to Sent until an answer is posted.
        </p>
        <label class="sri-field"
          >Send to
          <select class="sri-select" name="to">
            ${choices(sriDestinations)}
          </select>
        </label>
        <ul class="sri-picks">
          ${join(
            open.map(
              (question) =>
                html`<li>
                  <label class="sri-pick">
                    <input
                      class="sri-step-box"
                      type="checkbox"
                      name="question"
                      value="${question.id}"
                      checked
                    />
                    <span>${question.text}</span>
                  </label>
                </li>`,
            ),
          )}
        </ul>
        <button type="button" class="sri-link sri-copy">
          Copy the bundle as text
        </button>
      `,
      values: {},
      onSubmit: async (data) => {
        const ids = data.getAll("question").map(String);
        if (ids.length === 0) {
          throw new Error("Choose at least one question.");
        }

        await this.apply({
          type: "send-questions",
          ids,
          to: field(data, "to") === "swarm" ? "swarm" : "anthropic",
        });
        this.filter = "sent";
      },
    });
    const copy = dialog.querySelector<HTMLElement>(".sri-copy")!;
    copy.addEventListener("click", () => {
      const data = new FormData(dialog.querySelector("form")!);
      const ids = new Set(data.getAll("question").map(String));
      ipcRenderer.send(
        "copy-text",
        bundleText(
          open.filter((question) => ids.has(question.id)),
          field(data, "to") === "swarm" ? "swarm" : "anthropic",
        ),
      );
      copy.textContent = `Copied ${plural(ids.size, "question")}`;
    });
  }

  // A new event, or one whose name, days or place are changed. What else
  // there is to say about it is typed on its page.
  private eventDialog(event?: SriEvent): void {
    this.showDialog({
      title: event ? "Edit event" : "New event",
      submit: event ? "Save" : "Add event",
      body: html`
        <label class="sri-field"
          >Name
          <input
            class="sri-input"
            name="label"
            required
            maxlength="80"
            placeholder="Group retreat"
            autofocus
        /></label>
        <div class="sri-field-pair">
          <label class="sri-field"
            >Starts <input class="sri-input" name="date" type="date" required
          /></label>
          <label class="sri-field"
            >Ends, if it runs over several days
            <input class="sri-input" name="end" type="date"
          /></label>
        </div>
        <label class="sri-field"
          >Where
          <input
            class="sri-input"
            name="place"
            maxlength="200"
            placeholder="A place, or a link to a call"
        /></label>
      `,
      values: {
        label: event?.label ?? "",
        date: event?.date ?? "",
        end: event?.end ?? "",
        place: event?.place ?? "",
      },
      onSubmit: async (data) => {
        const date = field(data, "date");
        const end = field(data, "end");
        if (end !== "" && end < date) {
          throw new Error("The event must end on or after the day it starts.");
        }

        await this.apply({
          type: "save-event",
          id: event?.id ?? null,
          label: field(data, "label"),
          date,
          end: end === "" || end === date ? null : end,
          place: field(data, "place"),
          detail:
            this.library.events.find((item) => item.id === event?.id)?.detail ??
            "",
        });
        if (!event) {
          this.leave();
          this.eventId = this.library.events.at(-1)!.id;
          this.page = "event";
        }
      },
    });
  }

  // ---------------------------------------------- what the top bar uses

  get calendar(): {schedule: SriSchedule | null; events: SriEvent[]} {
    return {schedule: this.library.schedule, events: this.library.events};
  }

  async load(): Promise<void> {
    await this.run(async () => {
      this.library = await ipcRenderer.invoke("sri-read");
      this.changed();
    });
  }

  // Puts the caret in the command line; `open` also lists what it offers.
  focusCommand(open = false): void {
    this.command.focus();
    this.command.select();
    if (open) {
      this.renderCommands();
    }
  }

  // Sends anything typed but not yet saved; called before leaving SRI.
  async flush(): Promise<void> {
    await this.flushNotes();
  }

  // A question in the making from a Zulip message, shown to be looked over
  // before it is added. Muse's wording, when it comes under the same name,
  // replaces only what has not been changed meanwhile.
  draftQuestion(draft: SriQuestionDraft): void {
    const open = this.drafting;
    if (open?.id === draft.draft && open.dialog.isConnected) {
      const form = open.dialog.querySelector("form")!;
      if (draft.muse === "done") {
        for (const name of ["text", "detail", "askedBy"] as const) {
          const control = form.elements.namedItem(name);
          if (
            (control instanceof HTMLInputElement ||
              control instanceof HTMLTextAreaElement) &&
            control.value === open.given[name]
          ) {
            control.value = draft[name];
          }
        }
      }

      open.dialog.querySelector(".sri-draft-note")!.textContent =
        draftNotes[draft.muse];
      return;
    }

    // Wording for a dialog that was closed meanwhile is of no use.
    if (draft.muse === "done" || draft.muse === "failed") {
      return;
    }

    this.navigate("questions");
    const dialog = this.showDialog({
      title: "Question from a Zulip message",
      submit: "Add question",
      body: html`
        <p class="sri-draft-note" role="status">${draftNotes[draft.muse]}</p>
        <label class="sri-field"
          >Title <input class="sri-input" name="text" required maxlength="500"
        /></label>
        <label class="sri-field"
          >Statement
          <textarea
            class="sri-textarea"
            name="detail"
            maxlength="5000"
            rows="8"
            placeholder="The question, posed so that an answer can be checked against it"
          ></textarea>
        </label>
        <label class="sri-field"
          >The Zulip message it came out of
          <input class="sri-input" name="thread" readonly
        /></label>
        <div class="sri-field-pair">
          <label class="sri-field"
            >Asked by <input class="sri-input" name="askedBy" maxlength="120"
          /></label>
          <label class="sri-field"
            >Project
            <select class="sri-select" name="projectId">
              ${this.projectOptions()}
            </select>
          </label>
        </div>
      `,
      values: {
        text: draft.text,
        detail: draft.detail,
        thread: draft.thread,
        askedBy: draft.askedBy,
        projectId: "",
      },
      onSubmit: async (data) => {
        const projectId = field(data, "projectId");
        await this.apply({
          type: "ask",
          text: field(data, "text"),
          detail: field(data, "detail"),
          projectId: projectId === "" ? null : projectId,
          askedBy: field(data, "askedBy"),
          threads: parseThreads(draft.thread),
        });
        this.showNewQuestions();
        this.notify("Question added.");
      },
    });
    this.drafting = {
      id: draft.draft,
      dialog,
      given: {text: draft.text, detail: draft.detail, askedBy: draft.askedBy},
    };
  }

  // Opens the bar that finds words on the page; with it open, "next" and
  // "previous" go from match to match. True if that did anything.
  find(step: "open" | "next" | "previous" = "open"): boolean {
    if (step === "open") {
      // Words in a folded part of a meeting's notes are found too.
      this.unfoldNotes();
      this.finder.show();
    } else if (this.finder.open) {
      this.finder.step(step === "next" ? 1 : -1);
    }

    return this.finder.open;
  }

  endFind(): void {
    this.finder.hide();
  }

  // What the page an artifact is read in found.
  found(matches: number, at: number): void {
    this.finder.found(matches, at);
  }

  dismissEvent(id: string): void {
    void this.send({type: "dismiss-event", id});
  }

  // Shows an event's page.
  showEvent(id: string): void {
    this.navigate("event", id);
  }

  editSprint(): void {
    const sprint = this.library.schedule?.sprint;
    this.showDialog({
      title: "Sprint",
      submit: "Save",
      body: html`
        <p class="sri-dialog-note">
          Shown in the bar across the top of the window. Leave the name empty to
          show nothing.
        </p>
        <label class="sri-field"
          >Name, as it reads in “days left until the end of …”
          <input
            class="sri-input"
            name="sprintLabel"
            maxlength="80"
            placeholder="the sprint"
        /></label>
        <div class="sri-field-pair">
          <label class="sri-field"
            >Starts <input class="sri-input" name="sprintStart" type="date"
          /></label>
          <label class="sri-field"
            >Ends <input class="sri-input" name="sprintEnd" type="date"
          /></label>
        </div>
      `,
      values: {
        sprintLabel: sprint?.label ?? "",
        sprintStart: sprint?.start ?? "",
        sprintEnd: sprint?.end ?? "",
      },
      onSubmit: async (data) => {
        const sprintLabel = field(data, "sprintLabel");
        const start = field(data, "sprintStart");
        const end = field(data, "sprintEnd");
        if (sprintLabel !== "" && (start === "" || end === "")) {
          throw new Error("Give the sprint a start and an end date.");
        }

        if (sprintLabel !== "" && start > end) {
          throw new Error("The sprint must end on or after the day it starts.");
        }

        await this.apply({
          type: "save-sprint",
          sprint: sprintLabel === "" ? null : {label: sprintLabel, start, end},
        });
      },
    });
  }
}

// Adds the bar across the top of the window (the Zulip / SRI switch, the
// event notice and the sprint's timebar) and the SRI page itself. SRI is
// drawn over the Zulip side, which is made inert meanwhile but never taken
// out of the layout: a web view that loses its box may load its page again.
export function mountSri(
  openThread: (url: string) => Promise<boolean> = async () => false,
): void {
  const content = document.querySelector("#content")!;
  const bar = document.createElement("header");
  bar.className = "app-bar";
  bar.innerHTML = html`
    <nav class="app-tabs" aria-label="Workspace">
      <button class="app-tab" data-workspace="zulip" aria-pressed="true">
        Zulip
      </button>
      <button class="app-tab" data-workspace="sri" aria-pressed="false">
        SRI
      </button>
    </nav>
    <div class="app-status"></div>
  `.html;
  const status = bar.querySelector<HTMLElement>(".app-status")!;
  const root = document.createElement("section");
  root.id = "sri";
  root.className = "sri";
  root.hidden = true;
  root.setAttribute("aria-label", "SRI research workspace");

  // The nearest event whose notice was not closed, and the sprint.
  const drawStatus = ({
    schedule,
    events,
  }: {
    schedule: SriSchedule | null;
    events: SriEvent[];
  }): void => {
    const today = toDay(new Date());
    const next = upcomingEvents(events, today).find((item) => !item.dismissed);
    const event = eventText(next, today);
    const sprint = sprintStatus(schedule, today);
    status.innerHTML = html`
      ${
        next === undefined || event === undefined
          ? none
          : html`<div class="app-notice" role="status">
              <button
                class="app-notice-text"
                data-bar="event"
                data-id="${next.id}"
                title="Show what is known about it"
              >
                ${event}
              </button>
              <button
                class="app-notice-close"
                data-bar="dismiss"
                data-id="${next.id}"
                aria-label="Dismiss this notice"
                title="Dismiss"
              >
                ×
              </button>
            </div>`
      }
      ${
        sprint
          ? html`<button
              class="app-sprint"
              data-bar="sprint"
              title="Edit the sprint"
            >
              <span class="app-sprint-track"
                ><span
                  class="app-sprint-fill"
                  style="width: ${Math.round(sprint.done * 100)}%"
                ></span
              ></span>
              <span class="app-sprint-text">${sprint.text}</span>
            </button>`
          : none
      }
    `.html;
  };

  document.body.prepend(bar);
  document.body.append(root);
  let showing = false; // SRI is the side on screen
  const workspace = new SriWorkspace(root, {
    onChange() {
      drawStatus(workspace.calendar);
    },
    // A conversation is shown on the Zulip side, so go there with it.
    async openThread(url) {
      const shown = await openThread(url);
      if (shown) {
        show(false);
      }

      return shown;
    },
  });

  function show(sri: boolean): void {
    showing = sri;
    if (!sri) {
      void workspace.flush();
      workspace.endFind();
    }

    document.body.classList.toggle("sri-active", sri);
    content.toggleAttribute("inert", sri);
    root.hidden = !sri;
    for (const tab of bar.querySelectorAll<HTMLElement>(".app-tab")) {
      tab.setAttribute(
        "aria-pressed",
        String((tab.dataset.workspace === "sri") === sri),
      );
    }

    if (sri) {
      void workspace.load();
      workspace.focusCommand();
    }
  }

  bar.addEventListener("click", (event) => {
    if (!(event.target instanceof Element)) {
      return;
    }

    const tab = event.target.closest<HTMLElement>("[data-workspace]");
    const action = event.target.closest<HTMLElement>("[data-bar]");
    if (tab) {
      show(tab.dataset.workspace === "sri");
    } else if (action?.dataset.bar === "dismiss") {
      workspace.dismissEvent(action.dataset.id ?? "");
    } else if (action?.dataset.bar === "event") {
      show(true);
      workspace.showEvent(action.dataset.id ?? "");
    } else if (action) {
      show(true);
      workspace.editSprint();
    }
  });
  document.addEventListener("keydown", (event) => {
    if (!showing || !(event.metaKey || event.ctrlKey) || event.altKey) {
      return;
    }

    const key = event.key.toLowerCase();
    if (key === "k") {
      event.preventDefault();
      workspace.focusCommand(true);
    } else if (key === "f") {
      // Finding on the page, as in a browser.
      event.preventDefault();
      workspace.find();
    } else if (
      key === "g" &&
      workspace.find(event.shiftKey ? "previous" : "next")
    ) {
      event.preventDefault();
    }
  });
  // The same keys pressed inside an artifact's own page arrive this way.
  ipcRenderer.on("sri-find", (_event, step) => {
    if (showing) {
      workspace.find(step);
    }
  });
  ipcRenderer.on("sri-found", (_event, matches, at) => {
    workspace.found(matches, at);
  });
  // "→ SRI question" on a Zulip message: SRI comes up with the question
  // to look over. Muse's wording follows without changing sides.
  ipcRenderer.on("sri-draft-question", (_event, draft) => {
    if (draft.muse === "none" || draft.muse === "asked") {
      show(true);
    }

    workspace.draftQuestion(draft);
  });
  // The countdowns are in days; redraw them when the window is looked at
  // again, which covers a window left open overnight.
  const view = document.defaultView;
  if (view) {
    view.addEventListener("focus", () => {
      drawStatus(workspace.calendar);
    });
  }

  void workspace.load();
}
