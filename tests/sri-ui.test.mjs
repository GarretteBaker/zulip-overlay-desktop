// Drives the SRI page in a stand-in document (jsdom) against a real store in
// a temporary directory. Electron's renderer modules are replaced by small
// stand-ins; nothing here needs the app, a window or a Zulip account.
import fs from "node:fs/promises";
import {registerHooks} from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {setImmediate, setTimeout as wait} from "node:timers/promises";

import {JSDOM} from "jsdom";

import {SriStore} from "../app/main/sri-store.ts";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "electron/renderer") {
      return {
        url: "data:text/javascript,export const webUtils = {getPathForFile: file => file.name};",
        shortCircuit: true,
      };
    }

    if (specifier.endsWith("/typed-ipc-renderer.ts")) {
      return {
        url: "data:text/javascript,export const ipcRenderer = {invoke: (...args) => globalThis.sriTestInvoke(...args), send: (...args) => globalThis.sriTestSend(...args), on: (...args) => globalThis.sriTestOn(...args)};",
        shortCircuit: true,
      };
    }

    return nextResolve(specifier, context);
  },
});

const {mountSri} = await import("../app/renderer/js/pages/sri.ts");

// One page, one library; each test below carries on from the one before.
const directory = await fs.mkdtemp(path.join(os.tmpdir(), "sri-ui-test-"));
const dom = new JSDOM('<div id="content">Zulip stays here</div>', {
  url: "https://local.invalid",
});
const {document} = dom.window;
for (const name of [
  "document",
  "localStorage",
  "Element",
  "Node",
  "HTMLElement",
  "HTMLFormElement",
  "HTMLInputElement",
  "HTMLTextAreaElement",
  "HTMLSelectElement",
  "HTMLDetailsElement",
  "KeyboardEvent",
  "FocusEvent",
  "FormData",
]) {
  globalThis[name] = dom.window[name];
}

// What jsdom leaves out.
dom.window.HTMLDialogElement.prototype.showModal = function () {
  this.open = true;
};

dom.window.HTMLDialogElement.prototype.close = function () {
  this.open = false;
  this.dispatchEvent(new dom.window.Event("close"));
};

dom.window.Element.prototype.scrollIntoView = () => undefined;

// Highlights laid over the page: kept here as the ranges they are made of.
dom.window.Highlight = class {
  priority = 0;

  constructor(...ranges) {
    this.ranges = ranges;
  }
};

dom.window.CSS = {highlights: new Map()};

const store = new SriStore(path.join(directory, "library"));
const paper = path.join(directory, "Attention_notes.md");
await fs.writeFile(paper, "# Attention\nResearch notes.");
const opened = [];
const shownThreads = []; // Conversations SRI asked the window to show
const copied = []; // Text sent to the clipboard
// The meetings as the main process would report them: kept on this
// computer, with Google connected or not.
const meetingsAsked = [];
let googleConnected = false;
const heard = {}; // What the page listens for from the main process
// Three meetings as they would be listed, and the notes of the first.
const unknown = {value: null, by: null, reason: ""};
const meetingList = [
  {
    id: "records/a/transcripts/1",
    title: "Features of tree tensor networks",
    start: "2026-11-04T14:00:00Z",
    status: "prepared",
    participants: ["Ada", "Noor"],
    research: {value: true, by: "model", reason: "Mostly results."},
    problem: "",
  },
  {
    id: "records/b/transcripts/2",
    title: "Budget for the retreat",
    start: "2026-11-03T10:00:00Z",
    status: "prepared",
    participants: ["Ada"],
    research: unknown,
    problem: "",
  },
  {
    id: "records/c/transcripts/3",
    title: "An older call",
    start: "2026-10-01T10:00:00Z",
    status: "published",
    participants: [],
    research: unknown,
    problem: "",
  },
];
const meetingNotes = {
  id: "records/a/transcripts/1",
  summary: [
    "> **Draft — awaiting review.**",
    "",
    "# Features",
    "",
    "**Decisions**",
    "- Test the second feature.",
    "  - with **whitened** inputs",
    "",
    // A table, spaced unevenly as models and people write them.
    "| Owner | Task | Due |",
    "|:--|---|--:|",
    "| Ada   | Rerun the **sweep** |  |",
    String.raw`| Noor | a \| b | Friday |`,
    "",
    "## Open",
    "An unbalanced ** mark stays as it is.",
  ].join("\n"),
  digest: "d1",
  shared: true,
  draft: true,
  approved: false,
  approvable: true,
  reason: "",
  reviewer: "Ada Park",
  locked: false,
  censored: [
    {
      id: 1,
      quote: "the offer",
      category: "hiring",
      whole: false,
      removed: true,
    },
  ],
  driveUrl: null,
  sriUrl: null,
  artifactId: null,
};
// What was said in it, as said and as shared.
const said = [
  "# Features of tree tensor networks",
  "",
  "- Date: 2026-11-04 14:00 UTC",
  "",
  "**Ada** [0:00:05]: We should talk about the offer before the sweep.",
  "",
  "**Noor** [0:00:19]: The second feature looks real, and Sam agrees.",
  "",
].join("\n");
const meetingCalls = [];
const readerAsked = []; // What an artifact's own page was asked to find
// What was said, without what is censored.
const sharedTranscript = () => {
  let shown = said;
  for (const flag of meetingNotes.censored) {
    if (flag.removed) {
      shown = shown.replaceAll(flag.quote, () => `[removed: ${flag.category}]`);
    }
  }

  return shown;
};

// Every change to the notes gives them a new version.
const changedNotes = (changes) => {
  Object.assign(meetingNotes, changes, {
    digest: `d${Number(meetingNotes.digest.slice(1)) + 1}`,
  });
  return structuredClone(meetingNotes);
};

Object.defineProperties(globalThis, {
  sriTestOn: {
    value(channel, listener) {
      heard[channel] = listener;
    },
  },
  sriTestSend: {
    value(channel, text) {
      if (channel === "copy-text") {
        copied.push(text);
      }
    },
  },
  sriTestInvoke: {
    async value(channel, argument, ...rest) {
      const [projectId] = rest;
      switch (channel) {
        case "sri-read": {
          return store.seedSchedule();
        }

        case "sri-action": {
          return store.act(argument);
        }

        case "sri-import": {
          return store.importFiles([paper], projectId);
        }

        case "sri-open": {
          opened.push(argument);
          return store.markOpened(argument);
        }

        case "sri-view": {
          return store.viewUrl(argument) ?? null;
        }

        case "sri-meetings-open": {
          meetingsAsked.push(argument);
          if (argument === "connect") {
            googleConnected = true;
          } else if (argument === "disconnect") {
            googleConnected = false;
          }

          return {
            state: "ready",
            connected: googleConnected,
            meetings: structuredClone(meetingList),
            problem: "",
          };
        }

        case "sri-meeting-notes": {
          meetingCalls.push(["notes", argument]);
          if (argument !== meetingNotes.id) {
            throw new Error("Meeting not found.");
          }

          return structuredClone(meetingNotes);
        }

        case "sri-meeting-transcript": {
          meetingCalls.push(["transcript", argument]);
          return {
            id: argument,
            original: said,
            shared: sharedTranscript(),
          };
        }

        case "sri-meeting-save": {
          const [digest, summary] = rest;
          meetingCalls.push(["save", argument, digest, summary]);
          if (digest !== meetingNotes.digest) {
            throw new Error("This version changed. Open the meeting again.");
          }

          return changedNotes({summary: `${summary}\n`, approved: false});
        }

        case "sri-meeting-censor": {
          const [digest, change] = rest;
          meetingCalls.push(["censor", argument, digest, change]);
          if (digest !== meetingNotes.digest) {
            throw new Error("This version changed. Open the meeting again.");
          }

          return changedNotes({
            draft: false,
            approved: false,
            censored:
              "quote" in change
                ? [
                    ...meetingNotes.censored,
                    {
                      id: meetingNotes.censored.length + 1,
                      quote: change.quote,
                      category: "other-sensitive",
                      whole: false,
                      removed: true,
                    },
                  ]
                : meetingNotes.censored.map((flag) =>
                    flag.id === change.flag
                      ? {...flag, removed: change.removed}
                      : flag,
                  ),
          });
        }

        case "sri-meeting-approve": {
          const [digest, reviewer] = rest;
          meetingCalls.push(["approve", argument, digest, reviewer]);
          return changedNotes({draft: false, approved: true, reviewer});
        }

        case "sri-meeting-publish": {
          const [digest, to] = rest;
          meetingCalls.push(["publish", argument, digest, to]);
          meetingList.find((meeting) => meeting.id === argument).status =
            "published";
          return changedNotes(
            to === "drive"
              ? {
                  locked: true,
                  driveUrl: "https://docs.google.com/document/d/abc/edit",
                }
              : {
                  locked: true,
                  artifactId: store.addDocument(
                    "Features of tree tensor networks, 2026-11-04",
                    "# Features\n",
                    "meeting",
                  ),
                },
          );
        }

        case "sri-reader-find": {
          readerAsked.push([argument, ...rest]);
          return undefined;
        }

        case "sri-meeting-retry": {
          meetingCalls.push(["retry", argument]);
          Object.assign(
            meetingList.find((meeting) => meeting.id === argument),
            {status: "preparing", problem: ""},
          );
          return structuredClone(meetingList);
        }

        case "sri-meeting-research": {
          const [research] = rest;
          meetingCalls.push(["research", argument, research]);
          meetingList.find((meeting) => meeting.id === argument).research =
            research === null
              ? unknown
              : {value: research, by: "person", reason: ""};
          return structuredClone(meetingList);
        }

        case "sri-meeting-status": {
          const [status] = rest;
          meetingCalls.push(["status", argument, status]);
          meetingList.find((meeting) => meeting.id === argument).status =
            status;
          return structuredClone(meetingList);
        }

        case "sri-meetings-waiting": {
          return 3;
        }

        default: {
          throw new Error("Unexpected channel");
        }
      }
    },
  },
});

const flush = async () => {
  for (let turn = 0; turn < 6; turn++) {
    // eslint-disable-next-line no-await-in-loop
    await setImmediate();
  }
};

// An import copies files, which takes longer than a few turns of the loop.
const imported = async (count) => {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (store.read().papers.length >= count) {
      break;
    }

    // eslint-disable-next-line no-await-in-loop
    await wait(10);
  }

  await flush();
};

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
const text = (selector) => $(selector).textContent.replaceAll(/\s+/gv, " ");

const click = async (target) => {
  (typeof target === "string" ? $(target) : target).click();
  await flush();
};

const fill = (selector, value) => {
  const input = $(selector);
  input.value = value;
  input.dispatchEvent(new dom.window.Event("input", {bubbles: true}));
};

const submit = async (selector) => {
  $(selector).dispatchEvent(
    new dom.window.Event("submit", {bubbles: true, cancelable: true}),
  );
  await flush();
};

const key = (selector, name) => {
  $(selector).dispatchEvent(
    new dom.window.KeyboardEvent("keydown", {key: name, bubbles: true}),
  );
};

test.after(async () => {
  dom.window.close();
  await fs.rm(directory, {recursive: true, force: true});
});

test("the bar counts down to the event and the sprint, over Zulip too", async (t) => {
  mountSri(async (url) => {
    shownThreads.push(url);
    return url.startsWith("https://alignment-theory.zulipchat.com/");
  });
  await flush();
  t.assert.strictEqual(text(".app-notice-text"), " Group retreat in 10 days ");
  t.assert.strictEqual(
    text(".app-sprint-text"),
    "23 days left until the end of the sprint",
  );
  t.assert.match($(".app-sprint-fill").getAttribute("style"), /width: 18%/v);
  t.assert.strictEqual($("#sri").hidden, true);
  t.assert.strictEqual($("#content").hasAttribute("inert"), false);
});

test("SRI opens over Zulip as a deck of four panels", async (t) => {
  await click('[data-workspace="sri"]');
  t.assert.strictEqual($("#sri").hidden, false);
  // Zulip keeps its place in the page; it is only made inert.
  t.assert.strictEqual($("#content").hasAttribute("inert"), true);
  t.assert.strictEqual($("#content").hidden, false);
  t.assert.deepStrictEqual(
    $$(".sri-tile-label").map((label) => label.textContent),
    ["Questions", "Answers", "My projects", "My artifacts"],
  );
  t.assert.strictEqual(document.activeElement, $(".sri-command-input"));
  await click('.sri-tile[data-go="papers"]');
  t.assert.strictEqual(text(".sri-title"), "My artifacts");
  t.assert.strictEqual(
    $('.sri-nav-item[data-go="papers"]').getAttribute("aria-current"),
    "page",
  );
});

test("a project keeps next steps and saves notes as they are typed", async (t) => {
  await click('.sri-nav-item[data-go="projects"]');
  await click('[data-act="new-project"]');
  fill('dialog [name="title"]', "Attention study");
  fill('dialog [name="description"]', "What should we read next?");
  await submit("dialog form");
  t.assert.strictEqual($("dialog"), null);
  t.assert.strictEqual(text(".sri-title"), "Attention study");

  fill(".sri-step-input", "Read the appendix");
  await submit('[data-form="add-step"]');
  fill(".sri-step-input", "Write the summary");
  await submit('[data-form="add-step"]');
  const box = $(".sri-step-box");
  box.checked = true;
  box.dispatchEvent(new dom.window.Event("change", {bubbles: true}));
  await flush();
  t.assert.deepStrictEqual(
    store.read().projects[0].tasks.map((task) => [task.text, task.done]),
    [
      ["Read the appendix", true],
      ["Write the summary", false],
    ],
  );

  // Notes are text until clicked, then a box to type in. They go to the
  // store on their own, a moment after typing stops, and a step ticked in
  // the meantime does not undo them.
  t.assert.strictEqual($(".sri-notes"), null);
  await click(".sri-notes-view");
  t.assert.strictEqual(document.activeElement, $(".sri-notes"));
  fill(".sri-notes", "  Keep the leading spaces.\nAnd this line.");
  t.assert.strictEqual(store.read().projects[0].notes, "");
  await click('[data-act="delete-step"]');
  t.assert.strictEqual(
    store.read().projects[0].notes,
    "  Keep the leading spaces.\nAnd this line.",
  );
  t.assert.strictEqual(store.read().projects[0].tasks.length, 1);
  fill(".sri-notes", "Typed, then left alone.");
  await wait(800);
  await flush();
  t.assert.strictEqual(
    store.read().projects[0].notes,
    "Typed, then left alone.",
  );
  t.assert.strictEqual(text(".sri-notes-state"), "Saved");

  // Leaving the page at once still saves what was typed.
  fill(".sri-notes", "Typed, then gone.");
  await click('.sri-nav-item[data-go="home"]');
  t.assert.strictEqual(store.read().projects[0].notes, "Typed, then gone.");
});

test("artifacts are uploaded into a project, edited safely, read here and removed on a second click", async (t) => {
  await click('.sri-nav-item[data-go="projects"]');
  await click('[data-act="show-project"]');
  t.assert.strictEqual(text(".sri-notes-view"), " Typed, then gone. ");
  await click('[data-act="upload"]');
  await imported(1);
  t.assert.strictEqual(
    store.read().papers[0].projectId,
    store.read().projects[0].id,
  );
  t.assert.match(text(".sri-status"), /1 artifact added/v);

  await click('[data-act="edit-paper"]');
  t.assert.strictEqual($('dialog [name="title"]').value, "Attention notes");
  fill('dialog [name="title"]', '<img src=x onerror="bad()">');
  fill('dialog [name="tags"]', "attention, to read, attention");
  await submit("dialog form");
  t.assert.strictEqual($("#sri img"), null);
  t.assert.match(text(".sri-row-title"), /<img/v);
  t.assert.deepStrictEqual(store.read().papers[0].tags, [
    "attention",
    "to read",
  ]);

  // A kind the app can show opens inside it, with a way out to the
  // system's own program and a way back.
  await click('[data-act="open-paper"]');
  t.assert.match($(".sri-reader").getAttribute("src"), /^file:.*\.md$/v);
  t.assert.strictEqual(
    text(".sri-reader-title"),
    '<img src=x onerror="bad()">',
  );
  t.assert.deepStrictEqual(opened, []);
  await click('[data-act="open-outside"]');
  t.assert.deepStrictEqual(opened, [store.read().papers[0].id]);
  await click('[data-act="back"]');
  t.assert.strictEqual(text(".sri-title"), "Attention study");

  await click('.sri-nav-item[data-go="papers"]');
  await click('[data-act="upload"]');
  await imported(2);
  t.assert.strictEqual(store.read().papers.length, 2);
  const remove = $('[data-act="delete-paper"]');
  await click(remove);
  t.assert.strictEqual(remove.textContent, "Really remove?");
  t.assert.strictEqual(store.read().papers.length, 2);
  await click(remove);
  t.assert.strictEqual(store.read().papers.length, 1);
});

test("a Zulip link in a project's notes is a reference that opens the thread", async (t) => {
  const thread =
    "https://alignment-theory.zulipchat.com/#narrow/channel/639233-Data-Attribution/topic/SGD.20susceptibility/with/637474298";
  await click('.sri-nav-item[data-go="projects"]');
  await click('[data-act="show-project"]');
  await click('[data-act="edit-notes"]');
  fill(".sri-notes", `With others.\n\n${thread}`);
  // Leaving the box saves the notes and shows them as text, links live.
  $(".sri-notes").dispatchEvent(
    new dom.window.FocusEvent("focusout", {bubbles: true}),
  );
  await flush();
  t.assert.strictEqual($(".sri-notes"), null);
  t.assert.strictEqual(
    store.read().projects[0].notes,
    `With others.\n\n${thread}`,
  );
  const link = $(".sri-notes-view [data-act=open-thread]");
  t.assert.strictEqual(
    link.textContent.trim(),
    "Data Attribution › SGD susceptibility",
  );
  // A click on the link follows it; it does not start editing.
  await click(link);
  t.assert.deepStrictEqual(shownThreads, [thread]);
  t.assert.strictEqual($("#sri").hidden, true);
  shownThreads.length = 0;
  await click('[data-workspace="sri"]');
  t.assert.strictEqual($(".sri-notes"), null);
});

test("a question opens to its statement, and has a page with its answer in blocks", async (t) => {
  await click('.sri-nav-item[data-go="questions"]');
  fill(".sri-ask-input", "Is attention all you need?");
  await submit('[data-form="ask"]');
  fill(".sri-ask-input", "What comes after transformers?");
  await submit('[data-form="ask"]');
  t.assert.strictEqual(store.read().questions.length, 2);
  t.assert.strictEqual(
    text('.sri-nav-item[data-go="questions"] .sri-nav-count'),
    "2",
  );
  // In the list a question holds its statement and a way on, nothing more.
  t.assert.strictEqual($(".sri-question textarea"), null);
  t.assert.strictEqual($(".sri-question form"), null);
  t.assert.match(text(".sri-question-body"), /No statement yet\. Details/v);

  // The Answers panel lists what still waits and leads to its page.
  await click('.sri-nav-item[data-go="answers"]');
  const waiting = $$('.sri-section [data-act="show-question"]');
  t.assert.strictEqual(waiting.length, 2);
  await click(waiting[1]);
  t.assert.strictEqual(text(".sri-title"), "Is attention all you need?");
  t.assert.strictEqual(text(".sri-block-label"), "Statement");
  t.assert.strictEqual($(".sri-answer-card"), null);

  // An answer is posted from the page, in a dialog.
  await click('[data-act="write-answer"]');
  t.assert.strictEqual($('dialog [name="from"]').value, "self");
  fill('dialog [name="text"]', "For translation, nearly.");
  $('dialog [name="paperId"]').value = store.read().papers[0].id;
  await submit("dialog form");
  t.assert.deepStrictEqual(
    store.read().answers.map((answer) => [answer.text, answer.paperId]),
    [["For translation, nearly.", store.read().papers[0].id]],
  );
  t.assert.match(text(".sri-answer-card"), /Written here · today/v);
  t.assert.doesNotMatch(text(".sri-answer-card"), /unverified/v);
  // What a person wrote is not marked as a model's.
  t.assert.strictEqual($(".sri-answer-card").dataset.written, "person");
  t.assert.strictEqual($(".sri-origin"), null);

  // Its artifact is read inside the app, and Back returns to the question.
  t.assert.match(text(".sri-file"), /Open the artifact MD, 1 KB/v);
  await click(".sri-file");
  t.assert.match($(".sri-reader").getAttribute("src"), /^file:/v);
  await click('[data-act="back"]');
  t.assert.strictEqual(text(".sri-title"), "Is attention all you need?");

  // Key points become blocks of their own, named by their labels.
  await click('[data-act="edit-answer"]');
  fill('dialog [name="text"]', "For translation, yes.");
  $('dialog [name="from"]').value = "swarm";
  $('dialog [name="verdict"]').value = "letter";
  fill('dialog [name="summary"]', "Covered: translation.\nNot a labelled line");
  await submit("dialog form");
  const answer = store.read().answers[0];
  t.assert.deepStrictEqual(
    [answer.text, answer.from, answer.verdict],
    ["For translation, yes.", "swarm", "letter"],
  );
  t.assert.deepStrictEqual(
    $$(".sri-block-label").map((label) => label.textContent),
    ["Statement", "Covered", "Note", "Abstract"],
  );
  t.assert.match(
    text(".sri-answer-card .sri-verdict"),
    /Solved according to the letter, spirit unclear/v,
  );
  t.assert.match(text(".sri-answer-card"), /Our swarm · today · unverified/v);
  t.assert.match(text(".sri-file"), /Read the paper MD, 1 KB/v);
  // A model's answer is marked as a whole, and says so in the same tone.
  t.assert.strictEqual($(".sri-answer-card").dataset.written, "model");
  t.assert.strictEqual(text(".sri-origin"), "unverified model output");

  // Back leads to where the page was reached from; the answer is listed
  // there on one line, and the counts by verdict choose what is listed.
  await click('[data-act="back"]');
  t.assert.strictEqual(text(".sri-title"), "Answers");
  t.assert.match(text(".sri-rows .sri-row"), /Is attention all you need\?/v);
  t.assert.strictEqual(text(".sri-rows .sri-origin"), "Our swarm");
  t.assert.match(text(".sri-rows .sri-row-meta"), /Our swarm · today$/v);
  t.assert.match(text('.sri-tally-item[data-id="letter"]'), /^ 1 Solved/v);
  await click('.sri-tally-item[data-id="partial"]');
  t.assert.strictEqual($(".sri-rows .sri-verdict"), null);
  await click('.sri-tally-item[data-id="all"]');
  t.assert.notStrictEqual($(".sri-rows .sri-verdict"), null);
  // In the list of questions it now shows its verdict.
  await click('.sri-nav-item[data-go="questions"]');
  await click('.sri-segment[data-id="answered"]');
  t.assert.match(text(".sri-question .sri-verdict"), /letter, spirit unclear/v);
  t.assert.match(text(".sri-question-body"), /Details and answer/v);

  // The paper an answer links to is kept apart in My artifacts, and its
  // Remove says what the answer would lose before it goes ahead.
  await click('.sri-nav-item[data-go="papers"]');
  t.assert.match(text(".sri-empty"), /No artifacts of your own yet/v);
  t.assert.match(text(".sri-section"), /Papers of answers/v);
  t.assert.match(text(".sri-section .sri-row-main"), /paper of an answer/v);
  const cited = $('.sri-section [data-act="delete-paper"]');
  await click(cited);
  t.assert.strictEqual(
    cited.textContent,
    "Its answer loses the paper. Remove?",
  );
  t.assert.strictEqual(
    store.read().answers[0].paperId,
    store.read().papers[0].id,
  );
});

test("a question points at its Zulip thread and goes out in a bundle", async (t) => {
  const thread =
    "https://alignment-theory.zulipchat.com/#narrow/channel/637443-Bits-of-Selection/topic/The.20Golden.20Path.20is.20a.20Straight.20Line/near/633744768";
  const label = "Bits of Selection › The Golden Path is a Straight Line";
  await click('.sri-nav-item[data-go="questions"]');
  await click('.sri-segment[data-id="open"]');
  t.assert.strictEqual(
    text(".sri-question-text"),
    "What comes after transformers?",
  );
  await click('.sri-question [data-act="show-question"]');
  await click('[data-act="edit-question"]');
  fill('dialog [name="detail"]', "Posed so that an answer can be checked.");
  fill('dialog [name="askedBy"]', "Ada");
  fill('dialog [name="threads"]', "not a link");
  await submit("dialog form");
  t.assert.match(text(".sri-dialog-error"), /must be a link/v);
  fill('dialog [name="threads"]', thread);
  await submit("dialog form");
  t.assert.deepStrictEqual(store.read().questions[1].threads, [thread]);
  t.assert.match(text(".sri-lede"), /Not sent yet · asked by Ada/v);
  t.assert.deepStrictEqual(
    $$(".sri-block-label").map((item) => item.textContent),
    ["Statement", "Zulip threads"],
  );

  // The link opens on the Zulip side, where the conversation is.
  const link = $('[data-act="open-thread"]');
  t.assert.strictEqual(link.textContent.trim(), label);
  await click(link);
  t.assert.deepStrictEqual(shownThreads, [thread]);
  t.assert.strictEqual($("#sri").hidden, true);
  await click('[data-workspace="sri"]');

  await click('[data-act="back"]');
  await click('[data-act="bundle"]');
  t.assert.strictEqual($$('dialog [name="question"]').length, 1);
  $('dialog [name="to"]').value = "swarm";
  await click("dialog .sri-copy");
  t.assert.strictEqual(
    copied.at(-1),
    [
      "# Questions for Our swarm (1)",
      "## 1. What comes after transformers?",
      "Posed so that an answer can be checked.",
      "Asked by: Ada",
      `Zulip: ${label} (${thread})`,
    ].join("\n\n"),
  );
  await submit("dialog form");
  t.assert.strictEqual(store.read().questions[1].sentTo, "swarm");
  // Sent questions leave Open and wait under Sent.
  t.assert.strictEqual(
    $('.sri-segment[aria-pressed="true"]').dataset.id,
    "sent",
  );
  t.assert.match(
    text(".sri-question .sri-row-meta"),
    /Sent to Our swarm today/v,
  );
  // An answer to it is taken, unless said otherwise, to be the swarm's.
  await click('.sri-question [data-act="show-question"]');
  await click('[data-act="write-answer"]');
  t.assert.strictEqual($('dialog [name="from"]').value, "swarm");
  await click("dialog [data-cancel]");
  await click('[data-act="unsend-question"]');
  t.assert.strictEqual(store.read().questions[1].sentTo, null);
});

test("the command line finds things, runs commands and makes new ones", async (t) => {
  await click('.sri-nav-item[data-go="home"]');
  // Titles and tags are searched; a title is shown as text, never as markup.
  fill(".sri-command-input", "attention");
  t.assert.deepStrictEqual(
    $$(".sri-result-title").map((title) => title.textContent),
    [
      '<img src=x onerror="bad()">',
      "Attention study",
      "Is attention all you need?",
      "Ask “attention”",
      "New project “attention”",
    ],
  );
  t.assert.strictEqual($(".sri-results img"), null);
  key(".sri-command-input", "ArrowDown");
  t.assert.strictEqual(document.activeElement, $(".sri-result"));
  key(".sri-results", "ArrowDown");
  t.assert.strictEqual(document.activeElement, $$(".sri-result")[1]);
  key(".sri-results", "Escape");
  t.assert.strictEqual($(".sri-results").hidden, true);
  t.assert.strictEqual(document.activeElement, $(".sri-command-input"));

  // Enter runs the first match.
  fill(".sri-command-input", "my pro");
  key(".sri-command-input", "Enter");
  await flush();
  t.assert.strictEqual(text(".sri-title"), "My projects");
  t.assert.strictEqual($(".sri-command-input").value, "");

  fill(".sri-command-input", "why is the sky blue?");
  await click($$(".sri-result").at(-2));
  t.assert.strictEqual(
    store.read().questions.at(-1).text,
    "why is the sky blue?",
  );
  t.assert.strictEqual(text(".sri-title"), "Questions");
});

test("the box switches to the command panel look and remembers it", async (t) => {
  t.assert.strictEqual(document.body.classList.contains("sri-console"), false);
  await click(".sri-skin-box");
  t.assert.strictEqual(document.body.classList.contains("sri-console"), true);
  t.assert.strictEqual(dom.window.localStorage.getItem("sri-console"), "1");
  // The same page, only dressed differently.
  t.assert.strictEqual(text(".sri-title"), "Questions");
  await click(".sri-skin-box");
  t.assert.strictEqual(document.body.classList.contains("sri-console"), false);
  t.assert.strictEqual(dom.window.localStorage.getItem("sri-console"), "0");
});

test("the schedule is edited from the bar and its notice can be dismissed", async (t) => {
  await click(".app-sprint");
  t.assert.strictEqual($('dialog [name="eventLabel"]').value, "Group retreat");
  fill('dialog [name="eventLabel"]', "Demo day");
  fill('dialog [name="sprintLabel"]', "Sprint 14");
  fill('dialog [name="sprintEnd"]', "2000-01-01");
  await submit("dialog form");
  t.assert.match(text(".sri-dialog-error"), /end on or after/v);
  fill('dialog [name="sprintEnd"]', store.read().schedule.sprint.end);
  await submit("dialog form");
  t.assert.strictEqual($("dialog"), null);
  t.assert.strictEqual(text(".app-notice-text"), " Demo day in 10 days ");
  t.assert.strictEqual(
    text(".app-sprint-text"),
    "23 days left until the end of Sprint 14",
  );

  await click(".app-notice-close");
  t.assert.strictEqual($(".app-notice"), null);
  t.assert.strictEqual(store.read().schedule.dismissed, true);
  t.assert.notStrictEqual($(".app-sprint"), null);
});

test("meetings are listed, and Google is connected from the list", async (t) => {
  // The count of meetings still waiting is beside the panel's name.
  t.assert.strictEqual(
    text('.sri-nav-item[data-go="meetings"] .sri-nav-count'),
    "3",
  );
  await click('.sri-nav-item[data-go="meetings"]');
  t.assert.deepStrictEqual(meetingsAsked, ["list"]);
  // The meetings are a plain list of the app's own: those still to do first.
  t.assert.strictEqual($("webview"), null);
  t.assert.deepStrictEqual(
    $$(".sri-rows .sri-row-title").map((title) => title.textContent),
    ["Features of tree tensor networks", "Budget for the retreat"],
  );
  t.assert.match(
    text(".sri-rows .sri-row-meta"),
    /^4 Nov 2026 · Ada, Noor · Ready to review$/v,
  );
  // What the model proposed is shown as a suggestion, not a decision.
  t.assert.strictEqual(
    text(".sri-rows .sri-meeting-kind"),
    "Research · suggested",
  );
  await click('.sri-segment[data-id="all"]');
  t.assert.strictEqual($$(".sri-rows .sri-row").length, 3);
  await click('.sri-segment[data-id="waiting"]');

  // Meetings already here are listed without Google; connecting it is what
  // makes new ones arrive, and it can be asked to look at once.
  t.assert.match(text(".sri-detail-foot"), /Google is not connected/v);
  await click('[data-act="meetings"][data-id="connect"]');
  t.assert.strictEqual(meetingsAsked.at(-1), "connect");
  t.assert.match(text(".sri-detail-foot"), /Google Meet is connected/v);
  await click('[data-act="meetings"][data-id="check"]');
  t.assert.strictEqual(meetingsAsked.at(-1), "check");
  t.assert.strictEqual(
    text('[data-act="meetings"][data-id="check"]').trim(),
    "Look now",
  );
});

const calls = (kind) => meetingCalls.filter(([name]) => name === kind);

test("a meeting is marked research or not, in the list or on its page", async (t) => {
  // One the model had no view on is asked about in the list itself.
  const budget = $$(".sri-rows .sri-row")[1];
  t.assert.match(budget.textContent, /Research\?/v);
  budget.querySelector('[data-act="meeting-private"]').click();
  await flush();
  t.assert.deepStrictEqual(calls("research").at(-1), [
    "research",
    "records/b/transcripts/2",
    false,
  ]);
  t.assert.strictEqual(
    $$(".sri-rows .sri-row")[1].querySelector(".sri-meeting-kind").textContent,
    "Private",
  );
  t.assert.match(text(".sri-status"), /kept as your private notes/v);

  // A private meeting is not censored and is never offered for saving.
  await click($$('.sri-rows [data-act="show-meeting"]')[1]);
  t.assert.strictEqual(text(".sri-title"), "Budget for the retreat");
  t.assert.match(text(".sri-meeting-choice"), /Nothing of it is shared/v);
  t.assert.strictEqual($(".sri-approve"), null);
  t.assert.strictEqual($('[data-act="meeting-drive"]'), null);
  t.assert.doesNotMatch(text(".sri-main"), /Censored in the shared version/v);
  // Choosing again what was chosen takes the choice back.
  await click('.sri-meeting-choice [data-act="meeting-private"]');
  t.assert.deepStrictEqual(calls("research").at(-1), [
    "research",
    "records/b/transcripts/2",
    null,
  ]);
  t.assert.match(text(".sri-meeting-choice"), /Say which it is/v);
  await click('.sri-meeting-choice [data-act="meeting-private"]');
  await click('[data-act="meeting-done"]');
  t.assert.deepStrictEqual(meetingCalls.at(-1), [
    "status",
    "records/b/transcripts/2",
    "done",
  ]);
  // Done with, it leaves the list of what is still to do.
  t.assert.strictEqual(text(".sri-title"), "Meetings");
  t.assert.deepStrictEqual(
    $$(".sri-rows .sri-row-title").map((title) => title.textContent),
    ["Features of tree tensor networks"],
  );
});

// Typing cannot be done in a stand-in document, so a line's text is changed
// and the page told, as the window would tell it.
const typeInto = (line, words) => {
  line.textContent = words;
  line.dispatchEvent(new dom.window.Event("input", {bubbles: true}));
};

const leaveNotes = async () => {
  $("[data-summary]").dispatchEvent(
    new dom.window.FocusEvent("focusout", {bubbles: true}),
  );
  await flush();
};

const saves = () => meetingCalls.filter(([kind]) => kind === "save");

test("a meeting's notes are typed into where they are read", async (t) => {
  await click('.sri-rows [data-act="show-meeting"]');
  t.assert.strictEqual(text(".sri-title"), "Features of tree tensor networks");
  t.assert.match(
    text(".sri-meeting-choice"),
    /Suggested by the model: Mostly results\./v,
  );
  t.assert.match(
    text(".sri-meeting-choice"),
    /only that version can be saved or added to SRI/v,
  );
  // Markdown is shown as headings and bold words, not as its marks.
  t.assert.deepStrictEqual(
    $$(".sri-md-heading").map((heading) => heading.textContent),
    ["Features", "Open"],
  );
  t.assert.deepStrictEqual(
    $$(".sri-summary-view strong").map((bold) => bold.textContent),
    ["Draft — awaiting review.", "Decisions", "whitened", "sweep"],
  );
  t.assert.doesNotMatch(text(".sri-summary-view"), /[#>]/v);
  // A table is rows of cells, not rows of bars.
  t.assert.deepStrictEqual(
    $$(".sri-md-row").map((row) =>
      [...row.children].map((cell) => cell.textContent),
    ),
    [
      ["Owner", "Task", "Due"],
      ["Ada", "Rerun the sweep", ""],
      ["Noor", "a | b", "Friday"],
    ],
  );
  t.assert.strictEqual($$(".sri-md-head").length, 1);
  t.assert.doesNotMatch(text(".sri-summary-view"), /---|\| Owner/v);
  t.assert.match(
    text(".sri-block-bar"),
    /the model's draft, not reviewed yet/v,
  );
  // A research meeting says what its shared version leaves out.
  t.assert.match(
    text(".sri-main"),
    /Censored in the shared version · 1 passage/v,
  );
  t.assert.match(text(".sri-censored"), /hiring “the offer”/v);
  t.assert.strictEqual($("webview"), null);

  // The notes themselves are what is typed into: no box, no Save.
  const notes = $("[data-summary]");
  t.assert.strictEqual(notes.getAttribute("contenteditable"), "plaintext-only");
  t.assert.strictEqual($(".sri-main textarea"), null);
  t.assert.strictEqual($('[data-act="save-summary"]'), null);
  // Going in and out without a change sends nothing: what is shown reads
  // back as exactly the Markdown it came from.
  notes.dispatchEvent(new dom.window.Event("input", {bubbles: true}));
  await leaveNotes();
  t.assert.deepStrictEqual(saves(), []);

  // A change is saved on leaving, as Markdown, naming the version it follows.
  const before = meetingNotes.summary;
  typeInto(
    $$(".sri-md-line").find((line) => line.textContent.startsWith("- Test")),
    "- Test the second feature, then the third.",
  );
  t.assert.deepStrictEqual(saves(), []);
  await leaveNotes();
  t.assert.deepStrictEqual(saves(), [
    [
      "save",
      "records/a/transcripts/1",
      "d1",
      before.replace("second feature.", "second feature, then the third."),
    ],
  ]);
  t.assert.strictEqual(text(".sri-notes-saved"), "Saved");
  t.assert.match(text(".sri-summary-view"), /then the third\./v);

  // Left alone for a moment, typing saves itself; the next version is named.
  typeInto($$(".sri-md-line").at(-1), "## Next steps");
  await wait(1100);
  await flush();
  t.assert.strictEqual(saves().length, 2);
  t.assert.strictEqual(saves()[1][2], "d2");
  t.assert.match(saves()[1][3], /\n## Next steps$/v);
  // Marks typed as text show as what they mean once the notes are left.
  t.assert.strictEqual($$(".sri-md-heading").length, 2);
  await leaveNotes();
  t.assert.deepStrictEqual(
    $$(".sri-md-heading").map((heading) => heading.textContent),
    ["Features", "Open", "Next steps"],
  );
  t.assert.strictEqual(saves().length, 2);

  // What is typed survives the page being drawn for another reason.
  typeInto($$(".sri-md-heading").at(-1), "Typed and not yet saved");
  await click('.sri-meeting-choice [data-act="meeting-research"]');
  t.assert.match(text(".sri-summary-view"), /Typed and not yet saved/v);
  await leaveNotes();
  t.assert.strictEqual(saves().length, 3);
  t.assert.match(saves()[2][3], /\n## Typed and not yet saved$/v);

  // A cell is typed into like a line. Only the row that changed is written
  // anew; the others, and the rule under the first, stay as they were.
  const cellOf = (words) =>
    $$(".sri-md-cell").find((cell) => cell.textContent === words);
  const press = (cell, name, shiftKey = false) => {
    document.getSelection().collapse(cell, 0);
    cell.dispatchEvent(
      new dom.window.KeyboardEvent("keydown", {
        key: name,
        shiftKey,
        bubbles: true,
        cancelable: true,
      }),
    );
  };

  typeInto(cellOf("Friday"), "Monday");
  await leaveNotes();
  t.assert.strictEqual(saves().length, 4);
  t.assert.deepStrictEqual(
    saves()[3][3]
      .split("\n")
      .filter((line) => line.startsWith("|")),
    [
      "| Owner | Task | Due |",
      "|:--|---|--:|",
      "| Ada   | Rerun the **sweep** |  |",
      String.raw`| Noor | a \| b | Monday |`,
    ],
  );

  // Enter in a cell starts a row under it; Tab goes from cell to cell.
  press(cellOf("Ada"), "Enter");
  t.assert.strictEqual($$(".sri-md-row").length, 4);
  const [first, second, ...others] = $$(".sri-md-row")[2].children;
  t.assert.strictEqual(others.length, 1);
  t.assert.strictEqual(document.getSelection().anchorNode, first);
  press(first, "Tab");
  t.assert.strictEqual(document.getSelection().anchorNode, second);
  press(second, "Tab", true);
  t.assert.strictEqual(document.getSelection().anchorNode, first);
  typeInto(first, "Sam");
  typeInto(second, "Book the rooms");
  await leaveNotes();
  t.assert.strictEqual(saves().length, 5);
  t.assert.deepStrictEqual(
    saves()[4][3]
      .split("\n")
      .filter((line) => line.startsWith("|")),
    [
      "| Owner | Task | Due |",
      "|:--|---|--:|",
      "| Ada   | Rerun the **sweep** |  |",
      "| Sam | Book the rooms |  |",
      String.raw`| Noor | a \| b | Monday |`,
    ],
  );
  // Tab after the last cell starts a row too; left empty, it is not kept.
  press(cellOf("Monday"), "Tab");
  t.assert.strictEqual($$(".sri-md-row").length, 5);
  await leaveNotes();
  t.assert.strictEqual(saves().length, 5);
  t.assert.strictEqual($$(".sri-md-row").length, 4);

  // Emptied notes are not saved over what was there.
  $("[data-summary]").replaceChildren();
  $("[data-summary]").dispatchEvent(
    new dom.window.Event("input", {bubbles: true}),
  );
  await leaveNotes();
  t.assert.strictEqual(saves().length, 5);
  t.assert.match(text(".sri-notes-saved"), /cannot be empty/v);
});

test("a research meeting is censored, approved and saved on its own page", async (t) => {
  // The last test left the notes emptied on the page; what is saved shows.
  await click('[data-act="back"]');
  await click('.sri-rows [data-act="show-meeting"]');
  const id = "records/a/transcripts/1";
  t.assert.strictEqual($('[data-act="meeting-drive"]'), null);

  // A passage the model would censor can be kept after all, and removed again.
  await click('[data-act="censor-keep"]');
  t.assert.deepStrictEqual(calls("censor").at(-1), [
    "censor",
    id,
    "d6",
    {flag: 1, removed: false},
  ]);
  t.assert.match(
    text(".sri-main"),
    /Censored in the shared version · 0 passages/v,
  );
  t.assert.strictEqual($(".sri-censored li").dataset.removed, "false");
  t.assert.match(text(".sri-status"), /Kept after all/v);
  await click('[data-act="censor-remove"]');
  t.assert.deepStrictEqual(calls("censor").at(-1)[3], {flag: 1, removed: true});

  // What was said is on the same page: as shared, with a mark where a
  // passage was taken out, or as said.
  await click('[data-act="meeting-tab"][data-id="transcript"]');
  t.assert.deepStrictEqual(meetingCalls.at(-1), ["transcript", id]);
  t.assert.deepStrictEqual(
    $$(".sri-turn-who").map((who) => who.textContent),
    ["Ada", "Noor"],
  );
  t.assert.strictEqual(text(".sri-removed"), "removed: hiring");
  t.assert.doesNotMatch(text(".sri-transcript"), /the offer/v);
  t.assert.match(text(".sri-block-bar"), /as shared/v);
  await click('[data-act="transcript-version"][data-id="original"]');
  t.assert.match(text(".sri-transcript"), /talk about the offer before/v);
  t.assert.strictEqual($(".sri-censor-selection"), null);
  t.assert.match(text(".sri-block-bar"), /never leaves this computer/v);
  await click('[data-act="transcript-version"][data-id="shared"]');

  // Words selected in the shared transcript can be censored too.
  const censor = $(".sri-censor-selection");
  t.assert.strictEqual(censor.disabled, true);
  const words = $$(".sri-turn-said")[1].firstChild;
  const range = document.createRange();
  range.setStart(words, words.textContent.indexOf("Sam"));
  range.setEnd(words, words.textContent.indexOf("Sam") + "Sam agrees".length);
  document.getSelection().removeAllRanges();
  document.getSelection().addRange(range);
  document.dispatchEvent(new dom.window.Event("selectionchange"));
  t.assert.strictEqual(censor.disabled, false);
  await click(censor);
  t.assert.deepStrictEqual(calls("censor").at(-1)[3], {quote: "Sam agrees"});
  t.assert.deepStrictEqual(
    $$(".sri-removed").map((mark) => mark.textContent),
    ["removed: hiring", "removed: other-sensitive"],
  );
  t.assert.match(
    text(".sri-status"),
    /Check that the notes do not mention it/v,
  );

  // Approval is of exactly the version shown, under a name; only then can
  // it be saved anywhere.
  await click('[data-act="meeting-tab"][data-id="notes"]');
  t.assert.strictEqual($('.sri-approve [name="text"]').value, "Ada Park");
  await submit(".sri-approve");
  t.assert.deepStrictEqual(calls("approve"), [
    ["approve", id, meetingCalls.at(-1)[2], "Ada Park"],
  ]);
  t.assert.strictEqual($(".sri-approve"), null);
  t.assert.match(text(".sri-block-bar"), /approved by Ada Park/v);
  t.assert.match(text(".sri-status"), /Nothing has been saved anywhere yet/v);

  await click('[data-act="meeting-drive"]');
  t.assert.strictEqual(calls("publish").at(-1)[3], "drive");
  t.assert.strictEqual(
    $('[data-act="open-thread"]').dataset.id,
    "https://docs.google.com/document/d/abc/edit",
  );
  t.assert.strictEqual($('[data-act="meeting-drive"]'), null);
  // Saved, what it censors can no longer change.
  t.assert.strictEqual($('[data-act="censor-keep"]'), null);
  t.assert.match(text(".sri-main"), /can no longer change/v);

  const papers = store.read().papers.length;
  await click('[data-act="meeting-sri"]');
  t.assert.strictEqual(calls("publish").at(-1)[3], "sri");
  t.assert.strictEqual(store.read().papers.length, papers + 1);
  t.assert.strictEqual(
    text('.sri-nav-item[data-go="papers"] .sri-nav-count'),
    String(papers + 1),
  );
  // The artifact opens from the meeting, and Back returns to the meeting.
  await click('.sri-meeting-choice [data-act="open-paper"]');
  t.assert.strictEqual(
    text(".sri-reader-title"),
    "Features of tree tensor networks, 2026-11-04",
  );
  await click('[data-act="back"]');
  t.assert.strictEqual(text(".sri-title"), "Features of tree tensor networks");
});

test("a meeting fetched or prepared in the background shows by itself", async (t) => {
  await click('.sri-nav-item[data-go="meetings"]');
  t.assert.deepStrictEqual(
    $$(".sri-rows .sri-row-title").map((title) => title.textContent),
    [],
  );
  // A new one arrives while its preparation is failing.
  meetingList.unshift({
    id: "records/d/transcripts/4",
    title: "Planning call",
    start: "2026-11-05T09:00:00Z",
    status: "preparation_failed",
    participants: ["Noor"],
    research: unknown,
    problem: "Codex did not complete.",
  });
  heard["sri-meetings-changed"]();
  await flush();
  t.assert.deepStrictEqual(
    $$(".sri-rows .sri-row-title").map((title) => title.textContent),
    ["Planning call"],
  );
  t.assert.match(text(".sri-rows .sri-row-meta"), /Could not be prepared/v);

  // Its page says why, and it can be tried again.
  await click('.sri-rows [data-act="show-meeting"]');
  t.assert.match(text(".sri-problem"), /Codex did not complete\./v);
  await click('[data-act="meeting-retry"]');
  t.assert.deepStrictEqual(meetingCalls.at(-1), [
    "retry",
    "records/d/transcripts/4",
  ]);
  t.assert.strictEqual($(".sri-problem"), null);
  t.assert.match(text(".sri-lede"), /Being prepared/v);
  await click('.sri-nav-item[data-go="home"]');
});

// A key pressed with Ctrl or Command held, wherever the caret is.
const shortcut = (name, held) => {
  const pressed = new dom.window.KeyboardEvent("keydown", {
    key: name,
    bubbles: true,
    cancelable: true,
    ...held,
  });
  (document.activeElement ?? document.body).dispatchEvent(pressed);
  return pressed;
};

// The words under a highlight, match by match.
const marked = (name) =>
  (dom.window.CSS.highlights.get(name)?.ranges ?? []).map((range) =>
    range.toString(),
  );

test("words are found on the page that is open, without changing it", async (t) => {
  await click('.sri-nav-item[data-go="meetings"]');
  await click('.sri-segment[data-id="all"]');
  await click(
    $$(".sri-rows .sri-row-main").find((row) =>
      row.textContent.includes("Features of tree"),
    ),
  );
  const notes = $("[data-summary]").cloneNode(true);
  const saved = saves().length;
  t.assert.strictEqual($(".sri-find").hidden, true);

  // Ctrl+F, or Command+F, opens a small bar with the caret in it.
  t.assert.strictEqual(shortcut("f", {ctrlKey: true}).defaultPrevented, true);
  t.assert.strictEqual($(".sri-find").hidden, false);
  t.assert.strictEqual(document.activeElement, $(".sri-find-input"));

  // Every match is marked, whatever its case, and counted.
  fill(".sri-find-input", "FEATURE");
  const shown = text(".sri-main").toLowerCase().split("feature").length - 1;
  t.assert.ok(shown >= 3);
  t.assert.strictEqual(text(".sri-find-count"), `1 of ${shown}`);
  t.assert.deepStrictEqual(
    marked("sri-find").map((words) => words.toLowerCase()),
    Array.from({length: shown}, () => "feature"),
  );
  t.assert.strictEqual(marked("sri-find-current").length, 1);
  // A match runs across a bold word, and blank space is one space.
  fill(".sri-find-input", "rerun the   sweep");
  t.assert.deepStrictEqual(marked("sri-find"), ["Rerun the sweep"]);
  fill(".sri-find-input", "features of TREE");
  t.assert.deepStrictEqual(marked("sri-find"), ["Features of tree"]);
  // Marking changes nothing on the page: the notes stand as they stood.
  t.assert.strictEqual($("[data-summary]").isEqualNode(notes), true);
  t.assert.strictEqual(saves().length, saved);

  // Enter goes to the next match, Shift+Enter back, round and round.
  fill(".sri-find-input", "the");
  const count = () => text(".sri-find-count");
  const [, total] = count().split(" of ", 2);
  t.assert.ok(Number(total) > 2);
  key(".sri-find-input", "Enter");
  t.assert.strictEqual(count(), `2 of ${total}`);
  shortcut("Enter", {shiftKey: true});
  shortcut("Enter", {shiftKey: true});
  t.assert.strictEqual(count(), `${total} of ${total}`);
  t.assert.strictEqual(shortcut("g", {metaKey: true}).defaultPrevented, true);
  t.assert.strictEqual(count(), `1 of ${total}`);
  shortcut("g", {metaKey: true, shiftKey: true});
  t.assert.strictEqual(count(), `${total} of ${total}`);

  // Words that are not there say so, and nothing stays marked.
  fill(".sri-find-input", "looks real");
  t.assert.strictEqual(count(), "No matches");
  t.assert.strictEqual(dom.window.CSS.highlights.has("sri-find"), false);
  // The page is drawn anew under the bar: the same words are found in it.
  await click('[data-act="meeting-tab"][data-id="transcript"]');
  t.assert.strictEqual(count(), "1 of 1");
  t.assert.deepStrictEqual(marked("sri-find"), ["looks real"]);

  // Esc closes the bar and takes the marks away.
  key(".sri-find-input", "Escape");
  t.assert.strictEqual($(".sri-find").hidden, true);
  t.assert.strictEqual(dom.window.CSS.highlights.size, 0);
  // Without the bar, the key for the next match is left alone.
  t.assert.strictEqual(shortcut("g", {metaKey: true}).defaultPrevented, false);

  // An artifact is read in a page of its own, which does the finding.
  await click('.sri-nav-item[data-go="papers"]');
  await click(
    $$('[data-act="open-paper"]').find((row) =>
      row.textContent.includes("Features of tree"),
    ),
  );
  const reader = $("webview.sri-reader");
  shortcut("f", {metaKey: true});
  fill(".sri-find-input", "tensor");
  t.assert.deepStrictEqual(readerAsked, [
    ["looks real", "new"],
    ["tensor", "new"],
  ]);
  heard["sri-found"]({}, 5, 2);
  t.assert.strictEqual(count(), "2 of 5");
  t.assert.strictEqual(document.activeElement, $(".sri-find-input"));
  key(".sri-find-input", "Enter");
  t.assert.deepStrictEqual(readerAsked.at(-1), ["tensor", "next"]);
  // The same keys pressed inside the artifact's page come from the main
  // process.
  heard["sri-find"]({}, "previous");
  t.assert.deepStrictEqual(readerAsked.at(-1), ["tensor", "previous"]);
  heard["sri-found"]({}, 0, 0);
  t.assert.strictEqual(count(), "No matches");
  key(".sri-find-input", "Escape");
  t.assert.deepStrictEqual(readerAsked.at(-1), ["", "stop"]);
  // The page that shows a PDF cannot find words, and the bar says so.
  reader.setAttribute("src", "file:///library/papers/one.pdf");
  heard["sri-find"]({}, "open");
  t.assert.strictEqual($(".sri-find").hidden, false);
  t.assert.strictEqual(count(), "Cannot search a PDF here");
  t.assert.strictEqual(readerAsked.length, 5);
});

test("an artifact is marked self-made or context, and the list shows either", async (t) => {
  key(".sri-find-input", "Escape");
  await click('.sri-nav-item[data-go="papers"]');
  const row = (title) =>
    $$(".sri-rows .sri-row").find(
      (one) => one.querySelector(".sri-row-title").textContent === title,
    );
  const kindOf = (title) =>
    row(title).querySelector(".sri-paper-kind")?.textContent;
  // A meeting's notes were written here: self-made from the start.
  const notes = "Features of tree tensor networks, 2026-11-04";
  t.assert.strictEqual(kindOf(notes), "Self-made");
  t.assert.doesNotMatch(row(notes).textContent, /Self-made\?/v);

  // An upload is neither until one says, which the list itself asks.
  const before = store.read().papers.length;
  await click('[data-act="upload"]');
  await imported(before + 1);
  const uploaded = "Attention notes";
  t.assert.strictEqual(kindOf(uploaded), undefined);
  t.assert.match(row(uploaded).textContent, /Self-made\?\s+Yes\s+No, context/v);
  await click(row(uploaded).querySelector('[data-act="paper-context"]'));
  t.assert.strictEqual(kindOf(uploaded), "Context");
  t.assert.strictEqual(text(".sri-status"), "Marked as context.");
  t.assert.strictEqual(
    store.read().papers.find((one) => one.title === uploaded).kind,
    "context",
  );
  t.assert.doesNotMatch(row(uploaded).textContent, /Self-made\?/v);

  // The list can be narrowed to either kind; each says how many it has.
  const counted = (kind) =>
    store.read().papers.filter((one) => kind === "all" || one.kind === kind)
      .length;
  t.assert.deepStrictEqual(
    $$('[data-act="paper-filter"]').map((segment) =>
      segment.textContent.replaceAll(/\s+/gv, " ").trim(),
    ),
    [
      `All ${counted("all")}`,
      `Self-made ${counted("own")}`,
      `Context ${counted("context")}`,
    ],
  );
  await click('[data-act="paper-filter"][data-id="context"]');
  t.assert.deepStrictEqual(
    $$(".sri-rows .sri-row-title").map((title) => title.textContent),
    [uploaded],
  );
  await click('[data-act="paper-filter"][data-id="own"]');
  t.assert.ok(row(notes));
  t.assert.strictEqual(row(uploaded), undefined);
  await click('[data-act="paper-filter"][data-id="all"]');

  // It is one of an artifact's details, and can be changed or taken back.
  await click(row(uploaded).querySelector('[data-act="edit-paper"]'));
  t.assert.strictEqual($('dialog [name="kind"]').value, "context");
  $('dialog [name="kind"]').value = "own";
  await submit("dialog form");
  t.assert.strictEqual(kindOf(uploaded), "Self-made");
  await click(row(uploaded).querySelector('[data-act="edit-paper"]'));
  $('dialog [name="kind"]').value = "";
  await submit("dialog form");
  t.assert.strictEqual(kindOf(uploaded), undefined);
  t.assert.match(row(uploaded).textContent, /Self-made\?/v);
});

test("a Zulip message arrives as a question to look over, in Muse's words where it has any", async (t) => {
  const thread =
    "https://alignment-theory.zulipchat.com/#narrow/channel/30/topic/plans/near/100";
  const own = {
    draft: "100-1",
    text: "Why does the probe fail on seed 3? We tried two widths.",
    detail: "Why does the **probe** fail on seed 3?\n\nWe tried two widths.",
    thread,
    askedBy: "Bob",
    muse: "asked",
  };
  const value = (name) => $(`dialog [name="${name}"]`).value;
  // It is picked on the Zulip side; SRI comes up with it.
  await click('[data-workspace="zulip"]');
  t.assert.strictEqual($("#sri").hidden, true);
  const questions = store.read().questions.length;
  heard["sri-draft-question"]({}, own);
  await flush();
  t.assert.strictEqual($("#sri").hidden, false);
  t.assert.strictEqual(
    $('.sri-nav-item[data-go="questions"]').getAttribute("aria-current"),
    "page",
  );
  t.assert.strictEqual(
    text(".sri-dialog-title"),
    "Question from a Zulip message",
  );
  t.assert.strictEqual(value("text"), own.text);
  t.assert.strictEqual(value("detail"), own.detail);
  t.assert.strictEqual(value("thread"), thread);
  t.assert.strictEqual($('dialog [name="thread"]').readOnly, true);
  t.assert.strictEqual(value("askedBy"), "Bob");
  t.assert.match(
    text(".sri-draft-note"),
    /Muse is phrasing them as a question/v,
  );
  // Nothing is added until the person says so.
  t.assert.strictEqual(store.read().questions.length, questions);

  // Muse's wording replaces what was left as it came, and nothing else.
  fill('dialog [name="text"]', "Why does the probe fail on seed 3?");
  heard["sri-draft-question"](
    {},
    {
      ...own,
      text: "What makes the probe fail on one seed?",
      detail: "Known: it fails only on seed 3.\nTried: two widths.",
      askedBy: "Bob, phrased by Muse",
      muse: "done",
    },
  );
  await flush();
  t.assert.strictEqual(value("text"), "Why does the probe fail on seed 3?");
  t.assert.strictEqual(
    value("detail"),
    "Known: it fails only on seed 3.\nTried: two widths.",
  );
  t.assert.strictEqual(value("askedBy"), "Bob, phrased by Muse");
  t.assert.match(text(".sri-draft-note"), /^Phrased by Muse from the message/v);
  // Wording for some other message's question changes nothing here.
  heard["sri-draft-question"](
    {},
    {...own, draft: "999-1", detail: "Not this one.", muse: "done"},
  );
  await flush();
  t.assert.match(value("detail"), /^Known: it fails only on seed 3/v);

  await submit("dialog form");
  t.assert.strictEqual($("dialog"), null);
  const added = store.read().questions.at(-1);
  t.assert.strictEqual(store.read().questions.length, questions + 1);
  t.assert.deepStrictEqual(
    {
      text: added.text,
      detail: added.detail,
      askedBy: added.askedBy,
      threads: added.threads,
    },
    {
      text: "Why does the probe fail on seed 3?",
      detail: "Known: it fails only on seed 3.\nTried: two widths.",
      askedBy: "Bob, phrased by Muse",
      threads: [thread],
    },
  );
  t.assert.strictEqual(text(".sri-status"), "Question added.");
  t.assert.ok(
    $$(".sri-main .sri-row-title, .sri-main .sri-question-title").some(
      (title) =>
        title.textContent.includes("Why does the probe fail on seed 3?"),
    ) || text(".sri-main").includes("Why does the probe fail on seed 3?"),
  );
  // Its wording arriving after the dialog is gone opens nothing.
  heard["sri-draft-question"]({}, {...own, muse: "done"});
  await flush();
  t.assert.strictEqual($("dialog"), null);

  // Without Muse, or when Muse gives nothing, the dialog says whose words
  // these are.
  heard["sri-draft-question"]({}, {...own, draft: "101-1", muse: "none"});
  await flush();
  t.assert.match(
    text(".sri-draft-note"),
    /^These are the message's own words\. Shape/v,
  );
  heard["sri-draft-question"]({}, {...own, draft: "102-1", muse: "asked"});
  await flush();
  heard["sri-draft-question"]({}, {...own, draft: "102-1", muse: "failed"});
  await flush();
  t.assert.match(text(".sri-draft-note"), /^Muse gave no wording/v);
  t.assert.strictEqual(value("text"), own.text);
  await click("dialog [data-cancel]");
  t.assert.strictEqual(store.read().questions.length, questions + 1);
});

test("Zulip comes back as it was", async (t) => {
  await click('[data-workspace="zulip"]');
  // The find bar goes with SRI, and its keys are Zulip's again.
  t.assert.strictEqual($(".sri-find").hidden, true);
  t.assert.strictEqual(shortcut("f", {ctrlKey: true}).defaultPrevented, false);
  t.assert.strictEqual($(".sri-find").hidden, true);
  t.assert.strictEqual($("#sri").hidden, true);
  t.assert.strictEqual($("#content").hasAttribute("inert"), false);
  t.assert.strictEqual($("#content").textContent, "Zulip stays here");
});
