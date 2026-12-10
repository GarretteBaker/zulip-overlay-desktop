import {Buffer} from "node:buffer";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {pathToFileURL} from "node:url";

import {
  type SriAction,
  type SriLibrary,
  type SriPaper,
  addDays,
  emptyLibrary,
  sriActionSchema,
  sriLibrarySchema,
  sriViewable,
  toDay,
} from "../common/sri.ts";

import {sampleRound, sriSamples} from "./sri-samples.ts";

// What an artifact may be: documents, data and figures. Nothing a click on
// "open" could run.
export const sriExtensions = [
  ".pdf",
  ".md",
  ".txt",
  ".tex",
  ".ipynb",
  ".csv",
  ".json",
  ".png",
  ".jpg",
  ".jpeg",
];
const extensions = new Set(sriExtensions);

const viewable = new Set(sriViewable);

function find<Item extends {id: string}>(
  items: Item[],
  id: string,
  what: string,
): Item {
  const item = items.find((candidate) => candidate.id === id);
  if (item === undefined) {
    throw new Error(`${what} not found.`);
  }

  return item;
}

function remove<Item extends {id: string}>(
  items: Item[],
  id: string,
  what: string,
): void {
  items.splice(items.indexOf(find(items, id, what)), 1);
}

// A project's papers and questions stay, no longer filed under a project.
function removeProject(library: SriLibrary, id: string): void {
  remove(library.projects, id, "Project");
  for (const item of [...library.papers, ...library.questions]) {
    if (item.projectId === id) {
      item.projectId = null;
    }
  }
}

// Answers that cited the paper stay, without a source.
function removePaper(library: SriLibrary, id: string): void {
  remove(library.papers, id, "Paper");
  for (const answer of library.answers) {
    if (answer.paperId === id) {
      answer.paperId = null;
    }
  }
}

// Metadata is replaced atomically. Imported files are copies, so moving the
// original never breaks the library. Nothing in this store uses the network.
export class SriStore {
  private readonly directory: string;
  // Files just attached for answers that are still being written.
  private readonly attached = new Set<string>();

  constructor(directory: string) {
    this.directory = directory;
  }

  private write(library: SriLibrary): SriLibrary {
    const validated = sriLibrarySchema.parse(library);
    fs.mkdirSync(this.directory, {recursive: true});
    const temporary = path.join(this.directory, "library.json.tmp");
    fs.writeFileSync(temporary, JSON.stringify(validated, null, 2), {
      mode: 0o600,
    });
    fs.renameSync(temporary, path.join(this.directory, "library.json"));
    return validated;
  }

  // Where a paper's copy is kept. The name comes from the metadata file, so
  // it is checked rather than trusted: it must be the paper's own id plus a
  // supported extension, which keeps the path inside the library.
  private fileOf(paper: SriPaper): string {
    const extension = path.extname(paper.fileName);
    if (paper.fileName !== paper.id + extension || !extensions.has(extension)) {
      throw new Error("Paper not found.");
    }

    return path.join(this.directory, "papers", paper.fileName);
  }

  read(): SriLibrary {
    const file = path.join(this.directory, "library.json");
    return fs.existsSync(file)
      ? sriLibrarySchema.parse(JSON.parse(fs.readFileSync(file, "utf8")))
      : emptyLibrary();
  }

  // A library that never had a schedule gets a sample sprint and a sample
  // event, dated from today, so the status bar has something to count down
  // to. They can be changed or removed, and then stay as they are left. The
  // one event that older libraries kept in the schedule becomes an event.
  seedSchedule(today = new Date()): SriLibrary {
    const library = this.read();
    if (library.schedule === null) {
      library.schedule = {
        event: null,
        sprint: {
          label: "the sprint",
          start: toDay(addDays(today, -5)),
          end: toDay(addDays(today, 23)),
        },
        dismissed: false,
      };
      library.events.push({
        id: crypto.randomUUID(),
        label: "Group retreat",
        date: toDay(addDays(today, 10)),
        end: toDay(addDays(today, 12)),
        place: "",
        detail: "",
        dismissed: false,
      });
      return this.write(library);
    }

    const {event, dismissed} = library.schedule;
    if (event === null) {
      return library;
    }

    library.events.push({
      id: crypto.randomUUID(),
      label: event.label,
      date: event.date,
      end: null,
      place: "",
      detail: "",
      dismissed,
    });
    library.schedule = {...library.schedule, event: null, dismissed: false};
    return this.write(library);
  }

  // The files that answers name are the answers' own. Libraries from when
  // an answer named an artifact have them among the artifacts; this takes
  // them out, once.
  adoptAnswerFiles(): SriLibrary {
    const library = this.read();
    const named = new Set(library.answers.map((answer) => answer.paperId));
    const strays = library.papers.filter(
      (paper) => named.has(paper.id) && !paper.ofAnswer,
    );
    if (strays.length === 0) {
      return library;
    }

    for (const paper of strays) {
      paper.ofAnswer = true;
    }

    return this.write(library);
  }

  // A library that has never had them gets the sample questions, each sent
  // to Anthropic and answered, so both panels have something to show. One
  // that got them before their answers had key points is given those, once.
  seedSamples(): SriLibrary {
    const library = this.read();
    if (library.sampled && library.sampleRound >= sampleRound) {
      return library;
    }

    const now = new Date().toISOString();
    for (const sample of sriSamples) {
      const earlier = library.answers.find(
        (answer) =>
          answer.title === sample.answer.title && answer.from === "anthropic",
      );
      if (library.sampled) {
        if (earlier?.summary === "") {
          earlier.summary = sample.answer.summary;
        }

        continue;
      }

      const id = crypto.randomUUID();
      library.questions.push({
        ...sample.question,
        id,
        projectId: null,
        createdAt: now,
        sentTo: "anthropic",
        sentAt: now,
      });
      library.answers.push({
        ...sample.answer,
        id: crypto.randomUUID(),
        questionId: id,
        paperId: null,
        createdAt: now,
        from: "anthropic",
      });
    }

    library.sampled = true;
    library.sampleRound = sampleRound;
    return this.write(library);
  }

  // With `ofAnswer` the files are to be answers' own, and no artifacts.
  async importFiles(
    files: string[],
    projectId: string | null,
    ofAnswer = false,
  ): Promise<SriLibrary> {
    const initial = this.read();
    if (
      projectId !== null &&
      initial.projects.every((project) => project.id !== projectId)
    ) {
      throw new Error("This project no longer exists.");
    }

    // Validate the entire selection before copying any file.
    await Promise.all(
      files.map(async (file) => {
        if (
          !extensions.has(path.extname(file).toLowerCase()) ||
          !(await fs.promises.stat(file)).isFile()
        ) {
          throw new Error(
            "Choose documents, data or figures: PDF, Markdown, text, TeX, notebooks, CSV, JSON, PNG or JPEG.",
          );
        }
      }),
    );

    const copied: string[] = [];
    const papers: SriPaper[] = [];
    try {
      await fs.promises.mkdir(path.join(this.directory, "papers"), {
        recursive: true,
      });
      const results = await Promise.allSettled(
        files.map(async (file) => {
          const id = crypto.randomUUID();
          const extension = path.extname(file).toLowerCase();
          const destination = path.join(
            this.directory,
            "papers",
            id + extension,
          );
          await fs.promises.copyFile(
            file,
            destination,
            fs.constants.COPYFILE_EXCL,
          );
          copied.push(destination);
          const title = path
            .basename(file, path.extname(file))
            .replaceAll(/[\-_]/gv, " ")
            .trim()
            .slice(0, 240);
          return {
            id,
            title: title === "" ? "Untitled artifact" : title,
            fileName: id + extension,
            size: (await fs.promises.stat(destination)).size,
            tags: [],
            projectId,
            createdAt: new Date().toISOString(),
            openedAt: null,
            kind: null,
            description: "",
            ofAnswer,
          };
        }),
      );
      for (const result of results) {
        if (result.status === "rejected") {
          throw result.reason instanceof Error
            ? result.reason
            : new Error("Could not import the file.");
        }

        papers.push(result.value);
        if (ofAnswer) {
          this.attached.add(result.value.id);
        }
      }

      const library = this.read();
      library.papers.push(...papers);
      return this.write(library);
    } catch (error) {
      await Promise.all(
        copied.map(async (file) => fs.promises.rm(file, {force: true})),
      );
      throw error;
    }
  }

  // Adds a Markdown document written here, rather than copied from a file,
  // and says which artifact it became.
  addDocument(title: string, markdown: string, tag: string): string {
    const id = crypto.randomUUID();
    const fileName = `${id}.md`;
    const file = path.join(this.directory, "papers", fileName);
    fs.mkdirSync(path.dirname(file), {recursive: true});
    fs.writeFileSync(file, markdown, {flag: "wx", mode: 0o600});
    try {
      const library = this.read();
      library.papers.push({
        id,
        title:
          title.trim() === ""
            ? "Untitled artifact"
            : title.trim().slice(0, 240),
        fileName,
        size: Buffer.byteLength(markdown),
        tags: [tag],
        projectId: null,
        createdAt: new Date().toISOString(),
        openedAt: null,
        kind: "own",
        description: "",
        ofAnswer: false,
      });
      this.write(library);
      return id;
    } catch (error) {
      fs.rmSync(file, {force: true});
      throw error;
    }
  }

  hasPaper(id: string): boolean {
    return this.read().papers.some((paper) => paper.id === id);
  }

  paperPath(id: string): string {
    return this.fileOf(find(this.read().papers, id, "Paper"));
  }

  // The address of an artifact's copy for showing it inside the app, or
  // undefined for a kind the app cannot show.
  viewUrl(id: string): string | undefined {
    const file = this.paperPath(id);
    return viewable.has(path.extname(file))
      ? pathToFileURL(file).href
      : undefined;
  }

  markOpened(id: string): SriLibrary {
    const library = this.read();
    find(library.papers, id, "Paper").openedAt = new Date().toISOString();
    return this.write(library);
  }

  act(input: SriAction): SriLibrary {
    const action = sriActionSchema.parse(input);
    const library = this.read();
    const now = new Date().toISOString();
    const checkProject = (projectId: string | null): void => {
      if (projectId !== null) {
        find(library.projects, projectId, "Project");
      }
    };

    const checkPaper = (paperId: string | null): void => {
      if (paperId !== null) {
        find(library.papers, paperId, "Paper");
      }
    };

    // A removed paper's copy is deleted only after the metadata that no
    // longer names it has been written.
    const orphans: string[] = [];
    switch (action.type) {
      case "create-project": {
        library.projects.push({
          id: crypto.randomUUID(),
          title: action.title,
          description: action.description,
          notes: "",
          tasks: [],
          createdAt: now,
          openedAt: null,
        });
        break;
      }

      case "save-project": {
        Object.assign(find(library.projects, action.id, "Project"), {
          title: action.title,
          description: action.description,
          notes: action.notes,
          tasks: action.tasks,
        });
        break;
      }

      case "visit-project": {
        find(library.projects, action.id, "Project").openedAt = now;
        break;
      }

      case "delete-project": {
        removeProject(library, action.id);
        break;
      }

      case "save-paper": {
        checkProject(action.projectId);
        Object.assign(find(library.papers, action.id, "Paper"), {
          title: action.title,
          tags: action.tags,
          projectId: action.projectId,
          ...(action.kind !== undefined && {kind: action.kind}),
          ...(action.description !== undefined && {
            description: action.description,
          }),
        });
        break;
      }

      case "mark-paper": {
        find(library.papers, action.id, "Paper").kind = action.kind;
        break;
      }

      case "delete-paper": {
        orphans.push(this.fileOf(find(library.papers, action.id, "Paper")));
        removePaper(library, action.id);
        break;
      }

      case "ask": {
        checkProject(action.projectId);
        library.questions.push({
          id: crypto.randomUUID(),
          text: action.text,
          detail: action.detail,
          projectId: action.projectId,
          createdAt: now,
          askedBy: action.askedBy,
          threads: action.threads,
          sentTo: null,
          sentAt: null,
        });
        break;
      }

      case "save-question": {
        checkProject(action.projectId);
        Object.assign(find(library.questions, action.id, "Question"), {
          text: action.text,
          detail: action.detail,
          projectId: action.projectId,
          askedBy: action.askedBy,
          threads: action.threads,
        });
        break;
      }

      case "send-questions": {
        for (const id of action.ids) {
          Object.assign(find(library.questions, id, "Question"), {
            sentTo: action.to,
            sentAt: action.to === null ? null : now,
          });
        }

        break;
      }

      // Its answers go with it.
      case "delete-question": {
        remove(library.questions, action.id, "Question");
        library.answers = library.answers.filter(
          (answer) => answer.questionId !== action.id,
        );
        break;
      }

      case "answer": {
        find(library.questions, action.questionId, "Question");
        checkPaper(action.paperId);
        library.answers.push({
          id: crypto.randomUUID(),
          questionId: action.questionId,
          text: action.text,
          paperId: action.paperId,
          createdAt: now,
          title: action.title,
          from: action.from,
          verdict: action.verdict,
          summary: action.summary,
        });
        break;
      }

      case "save-answer": {
        checkPaper(action.paperId);
        Object.assign(find(library.answers, action.id, "Answer"), {
          text: action.text,
          paperId: action.paperId,
          title: action.title,
          from: action.from,
          verdict: action.verdict,
          summary: action.summary,
        });
        break;
      }

      case "delete-answer": {
        remove(library.answers, action.id, "Answer");
        break;
      }

      case "save-sprint": {
        library.schedule = {
          event: null,
          sprint: action.sprint,
          dismissed: false,
        };
        break;
      }

      // A new or changed event is announced again.
      case "save-event": {
        const event = {
          label: action.label,
          date: action.date,
          end: action.end,
          place: action.place,
          detail: action.detail,
          dismissed: false,
        };
        if (action.id === null) {
          library.events.push({id: crypto.randomUUID(), ...event});
        } else {
          Object.assign(find(library.events, action.id, "Event"), event);
        }

        break;
      }

      case "delete-event": {
        remove(library.events, action.id, "Event");
        break;
      }

      case "dismiss-event": {
        find(library.events, action.id, "Event").dismissed = true;
        break;
      }
    }

    // The file an answer names is that answer's own from then on; and an
    // answer's file that no answer names any more goes, unless it was only
    // just attached for an answer that is still being written.
    const named = new Set(library.answers.map((answer) => answer.paperId));
    for (const paper of library.papers) {
      if (named.has(paper.id)) {
        paper.ofAnswer = true;
        this.attached.delete(paper.id);
      }
    }

    const unnamed = library.papers.filter(
      (one) => one.ofAnswer && !named.has(one.id) && !this.attached.has(one.id),
    );
    for (const paper of unnamed) {
      orphans.push(this.fileOf(paper));
      remove(library.papers, paper.id, "Paper");
    }

    const written = this.write(library);
    for (const orphan of orphans) {
      fs.rmSync(orphan, {force: true});
    }

    return written;
  }
}
