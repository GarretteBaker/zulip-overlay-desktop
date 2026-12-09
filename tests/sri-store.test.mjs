import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  artifactsOf,
  eventText,
  eventWhen,
  linksIn,
  parseThreads,
  splitAtLinks,
  sprintStatus,
  threadLabel,
  upcomingEvents,
} from "../app/common/sri.ts";
import {SriStore} from "../app/main/sri-store.ts";

async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "sri-store-test-"));
  t.after(async () => fs.rm(directory, {recursive: true, force: true}));
  const library = path.join(directory, "library");
  const paper = path.join(directory, "A_research-paper.md");
  await fs.writeFile(paper, "# A paper\nLocal research notes.");
  return {directory, library, paper, store: new SriStore(library)};
}

test("imports copies, links papers, and persists notes and tasks across restarts", async (t) => {
  const {store, library, paper} = await fixture(t);
  const project = store.act({
    type: "create-project",
    title: "Research",
    description: "A question",
  }).projects[0];
  const imported = (await store.importFiles([paper], project.id)).papers[0];
  t.assert.strictEqual(imported.title, "A research paper");
  t.assert.strictEqual(imported.projectId, project.id);
  t.assert.notStrictEqual(store.paperPath(imported.id), paper);
  await fs.unlink(paper);
  t.assert.match(
    await fs.readFile(store.paperPath(imported.id), "utf8"),
    /Local research/v,
  );
  store.act({
    type: "save-paper",
    id: imported.id,
    title: "Renamed",
    tags: ["alignment"],
    projectId: project.id,
  });
  const tasks = [
    {id: crypto.randomUUID(), text: "Read the appendix", done: true},
  ];
  store.act({
    type: "save-project",
    id: project.id,
    title: project.title,
    description: "Updated",
    notes: "Keep this thought",
    tasks,
  });
  store.markOpened(imported.id);
  store.act({type: "visit-project", id: project.id});
  const restored = new SriStore(library).read();
  t.assert.strictEqual(restored.projects[0].notes, "Keep this thought");
  t.assert.deepStrictEqual(restored.projects[0].tasks, tasks);
  t.assert.strictEqual(restored.papers[0].title, "Renamed");
  t.assert.deepStrictEqual(restored.papers[0].tags, ["alignment"]);
  t.assert.ok(restored.papers[0].openedAt);
  t.assert.ok(restored.projects[0].openedAt);
});

test("rejects unsupported files and invalid projects without partial imports", async (t) => {
  const {store, directory, paper} = await fixture(t);
  const executable = path.join(directory, "untrusted.command");
  await fs.writeFile(executable, "do not execute");
  await t.assert.rejects(
    store.importFiles([paper, executable], null),
    /Choose documents/v,
  );
  t.assert.strictEqual(store.read().papers.length, 0);
  await t.assert.rejects(
    store.importFiles([paper], crypto.randomUUID()),
    /project no longer exists/v,
  );
  t.assert.throws(
    () => store.act({type: "create-project", title: " ", description: ""}),
    Error,
  );
  t.assert.strictEqual(store.read().projects.length, 0);
});

test("concurrent imports retain both papers and existing projects", async (t) => {
  const {store, paper} = await fixture(t);
  store.act({type: "create-project", title: "Keep me", description: ""});
  await Promise.all([
    store.importFiles([paper], null),
    store.importFiles([paper], null),
  ]);
  t.assert.strictEqual(store.read().papers.length, 2);
  t.assert.strictEqual(store.read().projects[0].title, "Keep me");
});

test("corrupt metadata is reported, never reset or overwritten", async (t) => {
  const {store, library} = await fixture(t);
  await fs.mkdir(library);
  await fs.writeFile(path.join(library, "library.json"), "not valid JSON");
  t.assert.throws(() => store.read(), SyntaxError);
  t.assert.throws(
    () => store.act({type: "create-project", title: "New", description: ""}),
    SyntaxError,
  );
  t.assert.throws(() => store.seedSchedule(), SyntaxError);
  t.assert.strictEqual(
    await fs.readFile(path.join(library, "library.json"), "utf8"),
    "not valid JSON",
  );
});

test("paper opening cannot escape the managed library", async (t) => {
  const {store, library, paper} = await fixture(t);
  const data = await store.importFiles([paper], null);
  const {id} = data.papers[0];
  data.papers[0].fileName = "../../outside.pdf";
  await fs.writeFile(path.join(library, "library.json"), JSON.stringify(data));
  t.assert.throws(() => store.paperPath(id), /Paper not found/v);
  t.assert.throws(() => store.act({type: "delete-paper", id}), /not found/v);
  t.assert.throws(
    () => store.paperPath(crypto.randomUUID()),
    /Paper not found/v,
  );
});

test("a library written before questions existed still loads", async (t) => {
  const {store, library} = await fixture(t);
  await fs.mkdir(library);
  await fs.writeFile(
    path.join(library, "library.json"),
    JSON.stringify({version: 1, papers: [], projects: []}),
  );
  t.assert.deepStrictEqual(store.read().questions, []);
  t.assert.deepStrictEqual(store.read().answers, []);
  t.assert.strictEqual(store.read().schedule, null);
  store.act({type: "ask", text: "Still works?", detail: "", projectId: null});
  t.assert.strictEqual(store.read().questions.length, 1);
});

test("questions collect answers, which can cite a paper", async (t) => {
  const {store, paper} = await fixture(t);
  const source = (await store.importFiles([paper], null)).papers[0];
  const question = store.act({
    type: "ask",
    text: "  Does it generalize?  ",
    detail: "",
    projectId: null,
  }).questions[0];
  t.assert.strictEqual(question.text, "Does it generalize?");
  store.act({
    type: "answer",
    questionId: question.id,
    text: "Only in distribution.",
    paperId: source.id,
    title: "",
    from: "self",
    verdict: null,
    summary: "",
  });
  const second = store.act({
    type: "answer",
    questionId: question.id,
    text: "A second view.",
    paperId: null,
    title: "",
    from: "swarm",
    verdict: "partial",
    summary: "",
  }).answers[1];
  store.act({
    type: "save-answer",
    id: second.id,
    text: "A revised second view.",
    paperId: source.id,
    title: "Second view",
    from: "anthropic",
    verdict: "solved",
    summary: "",
  });
  t.assert.deepStrictEqual([second.from, second.verdict], ["swarm", "partial"]);
  const revised = store.read().answers[1];
  t.assert.deepStrictEqual(
    [revised.title, revised.from, revised.verdict, revised.summary],
    ["Second view", "anthropic", "solved", ""],
  );
  t.assert.deepStrictEqual(
    store.read().answers.map((answer) => [answer.text, answer.paperId]),
    [
      ["Only in distribution.", source.id],
      ["A revised second view.", source.id],
    ],
  );
  t.assert.throws(
    () =>
      store.act({
        type: "answer",
        questionId: crypto.randomUUID(),
        text: "To nothing",
        paperId: null,
        title: "",
        from: "self",
        verdict: null,
        summary: "",
      }),
    /Question not found/v,
  );
  t.assert.throws(
    () =>
      store.act({
        type: "answer",
        questionId: question.id,
        text: "From nowhere",
        paperId: crypto.randomUUID(),
        title: "",
        from: "self",
        verdict: null,
        summary: "",
      }),
    /Paper not found/v,
  );
  store.act({type: "delete-answer", id: second.id});
  t.assert.strictEqual(store.read().answers.length, 1);
  store.act({type: "delete-question", id: question.id});
  t.assert.strictEqual(store.read().questions.length, 0);
  t.assert.strictEqual(store.read().answers.length, 0);
});

test("removing a paper or a project keeps what pointed at it", async (t) => {
  const {store, paper} = await fixture(t);
  const project = store.act({
    type: "create-project",
    title: "Research",
    description: "",
  }).projects[0];
  const kept = (await store.importFiles([paper], project.id)).papers[0];
  const removed = (await store.importFiles([paper], project.id)).papers[1];
  const question = store.act({
    type: "ask",
    text: "Why?",
    detail: "",
    projectId: project.id,
  }).questions[0];
  store.act({
    type: "answer",
    questionId: question.id,
    text: "Because.",
    paperId: removed.id,
    title: "",
    from: "self",
    verdict: null,
    summary: "",
  });
  const copy = store.paperPath(removed.id);
  await fs.access(copy);
  store.act({type: "delete-paper", id: removed.id});
  await t.assert.rejects(fs.access(copy), /ENOENT/v);
  t.assert.deepStrictEqual(
    store.read().papers.map((item) => item.id),
    [kept.id],
  );
  t.assert.strictEqual(store.read().answers[0].paperId, null);
  await fs.access(store.paperPath(kept.id));

  store.act({type: "delete-project", id: project.id});
  const after = store.read();
  t.assert.strictEqual(after.projects.length, 0);
  t.assert.strictEqual(after.papers[0].projectId, null);
  t.assert.strictEqual(after.questions[0].projectId, null);
  await fs.access(store.paperPath(kept.id));
});

test("an artifact is self-made or context, once the person says which", async (t) => {
  const {store, library, paper} = await fixture(t);
  const imported = (await store.importFiles([paper], null)).papers[0];
  // Nobody has said yet, and a save that does not say leaves it so.
  t.assert.strictEqual(imported.kind, null);
  store.act({
    type: "save-paper",
    id: imported.id,
    title: "A paper",
    tags: [],
    projectId: null,
  });
  t.assert.strictEqual(store.read().papers[0].kind, null);
  // It is said from the list, or with the other details.
  t.assert.strictEqual(
    store.act({type: "mark-paper", id: imported.id, kind: "context"}).papers[0]
      .kind,
    "context",
  );
  t.assert.strictEqual(
    store.act({
      type: "save-paper",
      id: imported.id,
      title: "A paper",
      tags: ["mine"],
      projectId: null,
      kind: "own",
    }).papers[0].kind,
    "own",
  );
  store.act({
    type: "save-paper",
    id: imported.id,
    title: "Renamed",
    tags: [],
    projectId: null,
  });
  t.assert.strictEqual(store.read().papers[0].kind, "own");
  t.assert.strictEqual(
    store.act({type: "mark-paper", id: imported.id, kind: null}).papers[0].kind,
    null,
  );
  t.assert.throws(
    () => store.act({type: "mark-paper", id: imported.id, kind: "borrowed"}),
    /Invalid/v,
  );
  t.assert.throws(
    () => store.act({type: "mark-paper", id: crypto.randomUUID(), kind: "own"}),
    /Paper not found/v,
  );
  // A document the app wrote itself, such as a meeting's notes, is
  // self-made from the start.
  const written = store.addDocument("Notes of a call", "# Notes\n", "meeting");
  t.assert.strictEqual(
    store.read().papers.find((one) => one.id === written).kind,
    "own",
  );
  // A library from before artifacts had a kind still loads, with none.
  const file = path.join(library, "library.json");
  const saved = JSON.parse(await fs.readFile(file, "utf8"));
  for (const one of saved.papers) {
    delete one.kind;
  }

  await fs.writeFile(file, JSON.stringify(saved));
  t.assert.deepStrictEqual(
    new SriStore(library).read().papers.map((one) => one.kind),
    [null, null],
  );
});

test("an artifact keeps a description, which other changes leave alone", async (t) => {
  const {store, paper} = await fixture(t);
  await store.importFiles([paper], null);
  const [{id, title, tags, projectId}] = store.read().papers;
  t.assert.strictEqual(store.read().papers[0].description, "");
  store.act({
    type: "save-paper",
    id,
    title,
    tags,
    projectId,
    description: "What it shows.\nWhy it is kept.",
  });
  // A change that does not name the description leaves it as it is.
  store.act({type: "save-paper", id, title: "Renamed", tags, projectId});
  store.act({type: "mark-paper", id, kind: "context"});
  t.assert.deepStrictEqual(
    [store.read().papers[0].title, store.read().papers[0].description],
    ["Renamed", "What it shows.\nWhy it is kept."],
  );
  t.assert.throws(
    () =>
      store.act({
        type: "save-paper",
        id,
        title,
        tags,
        projectId,
        description: "x".repeat(5001),
      }),
    /5000/v,
  );
});

test("an answer's file is the answer's own: no artifact, and gone with its answer", async (t) => {
  const {store, paper} = await fixture(t);
  await store.importFiles([paper], null);
  // Attached for an answer that is still being written.
  await store.importFiles([paper], null, true);
  const [artifact, file] = store.read().papers;
  const artifacts = () => artifactsOf(store.read()).map((one) => one.id);
  t.assert.deepStrictEqual(artifacts(), [artifact.id]);
  t.assert.strictEqual(file.ofAnswer, true);
  // Whatever else is done meanwhile leaves it where it is.
  store.act({type: "ask", text: "Why?", detail: "", projectId: null});
  t.assert.strictEqual(store.read().papers.length, 2);
  const question = store.read().questions[0].id;
  const written = {
    text: "Because.",
    title: "",
    from: "self",
    verdict: null,
    summary: "",
  };
  store.act({
    type: "answer",
    questionId: question,
    paperId: file.id,
    ...written,
  });
  const answer = store.read().answers[0].id;
  t.assert.deepStrictEqual(artifacts(), [artifact.id]);

  // Taken off its answer, the file is gone, and so is its copy.
  const copy = store.paperPath(file.id);
  store.act({type: "save-answer", id: answer, paperId: null, ...written});
  t.assert.deepStrictEqual(
    store.read().papers.map((one) => one.id),
    [artifact.id],
  );
  await t.assert.rejects(fs.access(copy), /ENOENT/v);

  // An answer made to name an artifact, as answers once did, makes it its
  // own; and a question that is deleted takes answer and file with it.
  store.act({
    type: "save-answer",
    id: answer,
    paperId: artifact.id,
    ...written,
  });
  t.assert.strictEqual(store.read().papers[0].ofAnswer, true);
  t.assert.deepStrictEqual(artifacts(), []);
  const kept = store.paperPath(artifact.id);
  store.act({type: "delete-question", id: question});
  t.assert.deepStrictEqual(store.read().papers, []);
  t.assert.deepStrictEqual(store.read().answers, []);
  await t.assert.rejects(fs.access(kept), /ENOENT/v);
});

test("the files answers named in an older library are taken out of its artifacts, once", async (t) => {
  const {store, library, paper} = await fixture(t);
  await store.importFiles([paper, paper], null);
  store.act({type: "ask", text: "Why?", detail: "", projectId: null});
  const [named, other] = store.read().papers;
  store.act({
    type: "answer",
    questionId: store.read().questions[0].id,
    text: "Because.",
    paperId: named.id,
    title: "",
    from: "anthropic",
    verdict: "solved",
    summary: "",
  });
  // As an older library has it: the file is one of the artifacts.
  const file = path.join(library, "library.json");
  const older = JSON.parse(await fs.readFile(file, "utf8"));
  for (const one of older.papers) {
    delete one.ofAnswer;
  }

  await fs.writeFile(file, JSON.stringify(older));
  t.assert.strictEqual(artifactsOf(store.read()).length, 2);
  const adopted = store.adoptAnswerFiles();
  t.assert.deepStrictEqual(
    artifactsOf(adopted).map((one) => one.id),
    [other.id],
  );
  t.assert.strictEqual(adopted.answers[0].paperId, named.id);
  t.assert.deepStrictEqual(store.adoptAnswerFiles(), adopted);
});

test("a question made from a Zulip message keeps who asked and where", async (t) => {
  const {store} = await fixture(t);
  const thread =
    "https://alignment-theory.zulipchat.com/#narrow/channel/30/topic/plans/near/100";
  const [question] = store.act({
    type: "ask",
    text: "Why does the probe fail on seed 3?",
    detail: "Known: only seed 3.",
    projectId: null,
    askedBy: "Bob, phrased by Muse",
    threads: [thread],
  }).questions;
  t.assert.strictEqual(question.askedBy, "Bob, phrased by Muse");
  t.assert.deepStrictEqual(question.threads, [thread]);
  // Asked in the app itself, it has neither.
  const plain = store.act({
    type: "ask",
    text: "And on seed 4?",
    detail: "",
    projectId: null,
  }).questions[1];
  t.assert.strictEqual(plain.askedBy, "");
  t.assert.deepStrictEqual(plain.threads, []);
  t.assert.throws(
    () =>
      store.act({
        type: "ask",
        text: "From elsewhere?",
        detail: "",
        projectId: null,
        threads: [["javascript", "alert(1)"].join(":")],
      }),
    /Invalid/v,
  );
});

test("a sprint and a first event are seeded once; events are added, changed, dismissed and deleted", async (t) => {
  const {store} = await fixture(t);
  const today = new Date(2026, 11, 7);
  const seeded = store.seedSchedule(today);
  t.assert.deepStrictEqual(seeded.schedule, {
    event: null,
    sprint: {label: "the sprint", start: "2026-12-02", end: "2026-12-30"},
    dismissed: false,
  });
  const [retreat] = seeded.events;
  t.assert.deepStrictEqual(seeded.events, [
    {
      id: retreat.id,
      label: "Group retreat",
      date: "2026-12-17",
      end: "2026-12-19",
      place: "",
      detail: "",
      dismissed: false,
    },
  ]);
  t.assert.strictEqual(
    eventText(retreat, "2026-12-07"),
    "Group retreat in 10 days",
  );
  t.assert.strictEqual(
    sprintStatus(seeded.schedule, "2026-12-07").text,
    "23 days left until the end of the sprint",
  );

  // A later start of the app leaves everything where it is.
  t.assert.deepStrictEqual(store.seedSchedule(new Date(2026, 11, 20)), seeded);
  store.act({type: "dismiss-event", id: retreat.id});
  t.assert.strictEqual(store.read().events[0].dismissed, true);

  // A changed event is announced again; what is known about it is kept.
  const changed = {
    label: "Group retreat",
    date: "2026-12-18",
    end: null,
    place: "The lake house",
    detail:
      "Bring boots.\nhttps://example.zulipchat.com/#narrow/channel/3-retreat",
  };
  store.act({type: "save-event", id: retreat.id, ...changed});
  t.assert.deepStrictEqual(store.read().events, [
    {id: retreat.id, ...changed, dismissed: false},
  ]);
  store.act({
    type: "save-event",
    id: null,
    label: "Demo day",
    date: "2027-01-15",
    end: null,
    place: "",
    detail: "",
  });
  const names = (day) =>
    upcomingEvents(store.read().events, day).map((event) => event.label);
  t.assert.deepStrictEqual(names("2026-12-07"), ["Group retreat", "Demo day"]);
  t.assert.deepStrictEqual(names("2026-12-19"), ["Demo day"]);
  t.assert.deepStrictEqual(names("2027-01-16"), []);
  t.assert.throws(
    () =>
      store.act({
        type: "save-event",
        id: null,
        label: "Backwards",
        date: "2027-02-10",
        end: "2027-02-01",
        place: "",
        detail: "",
      }),
    /end on or after/v,
  );
  t.assert.throws(
    () =>
      store.act({
        type: "save-sprint",
        sprint: {label: "Sprint 3", start: "2027-02-10", end: "2027-02-01"},
      }),
    /end on or after/v,
  );
  store.act({type: "delete-event", id: retreat.id});
  t.assert.deepStrictEqual(names("2026-12-07"), ["Demo day"]);
  t.assert.throws(
    () => store.act({type: "delete-event", id: retreat.id}),
    /Event not found/v,
  );

  // A sprint that was cleared stays cleared, and no event comes back.
  store.act({type: "save-sprint", sprint: null});
  const cleared = store.seedSchedule(today);
  t.assert.deepStrictEqual(cleared.schedule, {
    event: null,
    sprint: null,
    dismissed: false,
  });
  t.assert.strictEqual(cleared.events.length, 1);
});

test("the one event of an older library becomes an event, dismissed if its notice was", async (t) => {
  const {store, library} = await fixture(t);
  await fs.mkdir(library);
  await fs.writeFile(
    path.join(library, "library.json"),
    JSON.stringify({
      version: 1,
      papers: [],
      projects: [],
      schedule: {
        event: {label: "Group retreat", date: "2026-12-11"},
        sprint: {label: "the sprint", start: "2026-12-02", end: "2027-01-01"},
        dismissed: true,
      },
    }),
  );
  const moved = store.seedSchedule(new Date(2026, 11, 9));
  t.assert.deepStrictEqual(moved.schedule, {
    event: null,
    sprint: {label: "the sprint", start: "2026-12-02", end: "2027-01-01"},
    dismissed: false,
  });
  t.assert.deepStrictEqual(
    moved.events.map((event) => ({...event, id: ""})),
    [
      {
        id: "",
        label: "Group retreat",
        date: "2026-12-11",
        end: null,
        place: "",
        detail: "",
        dismissed: true,
      },
    ],
  );
  // Once moved it is not moved again.
  t.assert.deepStrictEqual(store.seedSchedule(new Date(2026, 11, 10)), moved);
});

test("countdowns are worded by how near the day is", (t) => {
  const retreat = {label: "Group retreat", date: "2026-12-17", end: null};
  const schedule = {
    event: null,
    sprint: {label: "Sprint 14", start: "2026-12-02", end: "2026-12-30"},
    dismissed: false,
  };
  t.assert.strictEqual(
    eventText(retreat, "2026-12-16"),
    "Group retreat is tomorrow",
  );
  t.assert.strictEqual(
    eventText(retreat, "2026-12-17"),
    "Group retreat is today",
  );
  t.assert.strictEqual(eventText(retreat, "2026-12-18"), undefined);
  t.assert.strictEqual(eventText(undefined, "2026-12-18"), undefined);
  // One that runs over several days is under way until its last day.
  const long = {...retreat, end: "2026-12-19"};
  t.assert.strictEqual(eventWhen(long, "2026-12-07"), "in 10 days");
  t.assert.strictEqual(
    eventText(long, "2026-12-18"),
    "Group retreat is under way",
  );
  t.assert.strictEqual(eventWhen(long, "2026-12-19"), "under way");
  t.assert.strictEqual(eventWhen(long, "2026-12-20"), undefined);
  t.assert.deepStrictEqual(sprintStatus(schedule, "2026-12-01"), {
    text: "Sprint 14 starts in 1 day",
    done: 0,
    left: 29,
  });
  t.assert.deepStrictEqual(sprintStatus(schedule, "2026-12-16"), {
    text: "14 days left until the end of Sprint 14",
    done: 0.5,
    left: 14,
  });
  t.assert.strictEqual(
    sprintStatus(schedule, "2026-12-29").text,
    "1 day left until the end of Sprint 14",
  );
  t.assert.strictEqual(
    sprintStatus(schedule, "2026-12-30").text,
    "Last day of Sprint 14",
  );
  t.assert.deepStrictEqual(sprintStatus(schedule, "2027-01-02"), {
    text: "Sprint 14 ended 3 days ago",
    done: 1,
    left: -3,
  });
  t.assert.strictEqual(sprintStatus(null, "2026-12-16"), undefined);
});

test("links are found in writing and cut out of it", (t) => {
  const thread =
    "https://alignment-theory.zulipchat.com/#narrow/channel/639233-Data-Attribution/topic/SGD.20susceptibility/with/637474298";
  const notes = `With others.\n\n${thread}\nSee also (https://example.org/a).`;
  t.assert.deepStrictEqual(linksIn(notes), [thread, "https://example.org/a"]);
  t.assert.deepStrictEqual(splitAtLinks(notes), [
    "With others.\n\n",
    thread,
    "\nSee also (",
    "https://example.org/a",
    ").",
  ]);
  t.assert.deepStrictEqual(splitAtLinks("no links"), ["no links"]);
  t.assert.strictEqual(
    threadLabel(thread),
    "Data Attribution › SGD susceptibility",
  );
});

test("questions carry their Zulip threads and are sent off in bundles", (t) => {
  const store = new SriStore(
    path.join(os.tmpdir(), `sri-store-test-${crypto.randomUUID()}`),
  );
  t.after(async () => fs.rm(store.directory, {recursive: true, force: true}));
  for (const text of ["First?", "Second?", "Third?"]) {
    store.act({type: "ask", text, detail: "", projectId: null});
  }

  const [first, second, third] = store.read().questions;
  const thread =
    "https://alignment-theory.zulipchat.com/#narrow/channel/637443-Bits-of-Selection/topic/The.20Golden.20Path.20is.20a.20Straight.20Line/near/633744768";
  store.act({
    type: "save-question",
    id: first.id,
    text: "First, restated?",
    detail: "Posed so an answer can be checked.",
    projectId: null,
    askedBy: "Ada",
    threads: [thread],
  });
  t.assert.strictEqual(
    threadLabel(store.read().questions[0].threads[0]),
    "Bits of Selection › The Golden Path is a Straight Line",
  );
  t.assert.strictEqual(threadLabel("https://example.org/x"), "example.org");
  t.assert.deepStrictEqual(parseThreads(`${thread}\n  javascript:alert(1) `), [
    thread,
  ]);
  t.assert.throws(
    () =>
      store.act({
        type: "save-question",
        id: first.id,
        text: "First?",
        detail: "",
        projectId: null,
        askedBy: "",
        // eslint-disable-next-line unicorn/prefer-https
        threads: ["http://insecure.example/#narrow"],
      }),
    Error,
  );

  store.act({type: "send-questions", ids: [first.id, third.id], to: "swarm"});
  t.assert.deepStrictEqual(
    store.read().questions.map((question) => question.sentTo),
    ["swarm", null, "swarm"],
  );
  t.assert.ok(store.read().questions[0].sentAt);
  store.act({type: "send-questions", ids: [third.id], to: null});
  t.assert.deepStrictEqual(
    store
      .read()
      .questions.map((question) => [question.sentTo, question.sentAt]),
    [
      ["swarm", store.read().questions[0].sentAt],
      [null, null],
      [null, null],
    ],
  );
  t.assert.strictEqual(second.sentTo, null);
});

test("sample questions and their answers are added once", async (t) => {
  const {store} = await fixture(t);
  const seeded = store.seedSamples();
  t.assert.strictEqual(seeded.questions.length, 3);
  t.assert.strictEqual(seeded.answers.length, 3);
  // Each sample was sent to Anthropic and has its answer from there.
  t.assert.deepStrictEqual(
    seeded.answers.map((answer) => [answer.questionId, answer.from]),
    seeded.questions.map((question) => [question.id, question.sentTo]),
  );
  t.assert.strictEqual(seeded.answers[0].from, "anthropic");

  t.assert.strictEqual(
    threadLabel(seeded.questions[0].threads[0]),
    "Saddle to saddle TTN",
  );
  t.assert.match(seeded.answers[2].summary, /^Covered: .+\nMethod: /v);
  t.assert.strictEqual(seeded.sampleRound, 2);

  // A library seeded before answers had key points is given them, once,
  // and only where none have been written since.
  const older = store.read();
  older.sampleRound = 0;
  older.answers[0].summary = "";
  older.answers[1].summary = "Mine: kept.";
  await fs.writeFile(
    path.join(store.directory, "library.json"),
    JSON.stringify(older),
  );
  const upgraded = store.seedSamples();
  t.assert.match(upgraded.answers[0].summary, /^Covered: /v);
  t.assert.strictEqual(upgraded.answers[1].summary, "Mine: kept.");
  t.assert.strictEqual(upgraded.questions.length, 3);

  // Deleted samples do not come back.
  store.act({type: "delete-question", id: seeded.questions[0].id});
  t.assert.strictEqual(store.seedSamples().questions.length, 2);
});
