// Checks the "SRI question" item of app/overlay/overlay.js (F8) by running
// the whole overlay script in a stand-in page (jsdom) against stand-ins for
// Zulip, the overlay service, Muse's compose API and the desktop app that
// takes the question. Nothing leaves this machine.
//
//   node extension/test-sri.mjs
//
// What it cannot show: how the item looks in Zulip's real page, anything
// about the real Muse, and the app's side (tests/sri-ui.test.mjs has that).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import {JSDOM} from "jsdom";

const here = path.dirname(new URL(import.meta.url).pathname);
const script = fs.readFileSync(
  path.join(here, "../app/overlay/overlay.js"),
  "utf8",
);

const ME = 7;
const MUSE = 20;
const limits = {
  question_chars: 4000,
  draft_chars: 10_000,
  instruction_chars: 2000,
};
// The first begins with the line the overlay puts at the top of a reply.
const said =
  "Why does the **probe** fail on seed 3?\n\nWe tried two widths; see [the run](https://example.org/run).";
const messages = [
  {
    id: 100,
    sender_id: 8,
    sender_full_name: "Bob",
    subject: "plans (v2)",
    content: `@_**Ada|9** [said](https://alignment-theory.zulipchat.com/#narrow/channel/30-general/topic/plans/near/99)\n${said}`,
  },
  {
    id: 101,
    sender_id: 8,
    sender_full_name: "Bob",
    subject: "plans (v2)",
    content: "Short one.",
  },
].map((message) => ({
  ...message,
  type: "stream",
  stream_id: 30,
  timestamp: 1_800_000_000,
}));

function row(id) {
  return `<div class="message_row" data-message-id="${id}">
    <div class="messagebox"><div class="messagebox-content">
      <div class="message_content">text</div></div></div></div>`;
}

// A page of the organization with the overlay script started in it. `app`
// is whether the desktop app is there to take a question; `muse` answers
// the compose API, or is left out where Muse cannot be reached; `off` are
// the features switched off in the overlay's settings.
async function page({app = true, muse, off = [], refuses = false} = {}) {
  const dom = new JSDOM(
    `<body><input name="csrfmiddlewaretoken" value="csrf">
      <div id="help-menu"></div>
      <div class="recipient_row">
        <div class="message_header_stream" data-stream-id="30" data-topic-name="plans (v2)">
          <div class="message-header-contents"></div></div>
        ${row(100)}${row(101)}
      </div>
      <input id="stream_message_recipient_topic" value="plans (v2)">
      <textarea id="compose-textarea"></textarea></body>`,
    {
      url: "https://alignment-theory.zulipchat.com/#narrow/channel/30-general/topic/plans",
      runScripts: "outside-only",
    },
  );
  const {window} = dom;
  const seen = {muse: [], drafts: []};
  window.localStorage.setItem(`zo-token-${ME}`, "a-token-from-an-earlier-run");
  window.localStorage.setItem("zo-settings", JSON.stringify({off}));
  // Waits between polls take no real time.
  const realTimeout = window.setTimeout.bind(window);
  window.setTimeout = (run, delay, ...rest) =>
    realTimeout(run, Math.min(delay ?? 0, 2), ...rest);
  window.fetch = async (url, options = {}) => {
    const {pathname, searchParams} = new URL(url, window.location.href);
    if ((options.method ?? "GET") !== "GET") {
      return {ok: false, status: 400};
    }

    const answers = {
      "/json/users/me": {user_id: ME},
      [`/json/users/${ME}`]: {user: {full_name: "Alice", is_bot: false}},
      "/json/streams/30": {stream: {name: "general", invite_only: false}},
    };
    const one = /^\/json\/messages\/(\d+)$/.exec(pathname);
    if (one) {
      const message = messages.find((item) => item.id === Number(one[1]));
      answers[pathname] = message === undefined ? undefined : {message};
    } else if (pathname === "/json/messages" && searchParams.has("narrow")) {
      // The first message of the topic, which votes on it hang on.
      answers[pathname] = {messages: [messages[0]]};
    } else if (
      pathname === "/json/messages" &&
      searchParams.has("message_ids")
    ) {
      const ids = JSON.parse(searchParams.get("message_ids"));
      answers[pathname] = {
        messages: messages.filter((message) => ids.includes(message.id)),
      };
    }

    const body = answers[pathname];
    return body === undefined
      ? {ok: false, status: 400}
      : {ok: true, json: async () => body};
  };

  window.zulip_overlay = {
    updatesItself: true,
    async request(method, path_) {
      const body =
        {
          "/health": {extra_streams: [], latest_version: null},
          "/auth/me": {user_id: ME},
          "/scores": {topics: {}, messages: {}},
          "/inline/query": {reactions: {}},
        }[path_] ?? {};
      return {status: 200, body};
    },
    ...(muse === undefined
      ? {}
      : {
          async muse(method, path_, body) {
            // Copied, so that it compares as an object of this side.
            seen.muse.push({
              method,
              path: path_,
              body:
                body === undefined
                  ? undefined
                  : JSON.parse(JSON.stringify(body)),
            });
            return muse(method, path_, body);
          },
        }),
    ...(app
      ? {
          async sriQuestion(draft) {
            if (refuses) {
              throw new Error("not from here");
            }

            seen.drafts.push(structuredClone(draft));
          },
        }
      : {}),
  };
  window.eval(script);
  await settle(window);
  return {window, document: window.document, seen};
}

async function settle(window, turns = 40) {
  for (let turn = 0; turn < turns; turn++) {
    // eslint-disable-next-line no-await-in-loop
    await new Promise((resolve) => {
      setTimeout(resolve, 5);
    });
  }

  return window;
}

// A Muse that answers a question after one "running"; `accepts` false for
// one that takes no question.
function standInMuse({answer, accepts = true}) {
  let polls = 0;
  return (method, path_) => {
    if (path_ === "/me") {
      return {status: 200, body: {user_id: ME, muse_user_id: MUSE, limits}};
    }

    if (method === "POST" && path_ === "/ask") {
      return accepts
        ? {status: 202, body: {id: "ask-1", kind: "ask", status: "queued"}}
        : {status: 429, body: {error: "too many questions"}};
    }

    polls += 1;
    return polls === 1
      ? {status: 200, body: {status: "running"}}
      : {status: 200, body: {kind: "ask", status: "done", answer}};
  };
}

async function ask({window, document}, id = 100) {
  document
    .querySelector(`.message_row[data-message-id="${id}"] .zo-sri-button`)
    .dispatchEvent(new window.MouseEvent("click", {bubbles: true}));
  await settle(window);
}

const own = {
  text: "Why does the probe fail on seed 3? We tried two widths; see the run.",
  detail: said,
  thread:
    "https://alignment-theory.zulipchat.com/#narrow/channel/30/topic/plans.20.28v2.29/near/100",
  askedBy: "Bob",
};

const tests = {
  async "every message's menu has the item, in the desktop app only"() {
    const app = await page();
    assert.equal(app.document.querySelectorAll(".zo-sri-button").length, 2);
    assert.equal(
      app.document.querySelector(".zo-bar .zo-sri-button").textContent,
      "→ SRI question",
    );
    assert.equal(app.document.body.classList.contains("zo-off-sri"), false);
    // The browser extension has no SRI to hand a message to: the item is
    // switched off there, and no switch for it is offered.
    const extension = await page({app: false});
    assert.equal(
      extension.document.body.classList.contains("zo-off-sri"),
      true,
    );
    extension.document
      .querySelector(".zo-settings-button .header-button")
      .dispatchEvent(new extension.window.MouseEvent("click", {bubbles: true}));
    assert.doesNotMatch(
      extension.document.querySelector(".zo-settings").textContent,
      /SRI question/,
    );
    app.document
      .querySelector(".zo-settings-button .header-button")
      .dispatchEvent(new app.window.MouseEvent("click", {bubbles: true}));
    assert.match(
      app.document.querySelector(".zo-settings").textContent,
      /SRI question from a message/,
    );
    // Switched off in the settings, it is hidden like any other feature.
    const off = await page({off: ["sri"]});
    assert.equal(off.document.body.classList.contains("zo-off-sri"), true);
  },

  async "the message goes to the app in its own words, with a link back to it"() {
    const there = await page();
    await ask(there);
    assert.equal(there.seen.drafts.length, 1);
    const [{draft, ...first}] = there.seen.drafts;
    assert.match(draft, /^100-\d+$/);
    // Without Muse nothing more follows, and nothing is asked of anyone.
    assert.deepEqual(first, {...own, muse: "none"});
    assert.deepEqual(there.seen.muse, []);
    assert.equal(
      there.document.querySelector(".zo-notice")?.textContent,
      undefined,
    );
    // The menu it was picked from is closed again.
    assert.equal(there.document.querySelector(".zo-actions.zo-open"), null);
  },

  async "where Muse answers, it is asked to phrase the message, and its wording follows"() {
    const there = await page({
      muse: standInMuse({
        answer:
          "**Question:** Why does the probe fail on seed 3 but not on the others?\n\n**Details:** Known: it fails only on seed 3.\nTried: two widths.\nAn answer would name the cause.",
      }),
    });
    await ask(there);
    assert.equal(there.seen.drafts.length, 2);
    const [first, second] = there.seen.drafts;
    assert.deepEqual(
      {...first, draft: undefined},
      {
        ...own,
        muse: "asked",
        draft: undefined,
      },
    );
    assert.deepEqual(second, {
      ...own,
      draft: first.draft,
      text: "Why does the probe fail on seed 3 but not on the others?",
      detail:
        "Known: it fails only on seed 3.\nTried: two widths.\nAn answer would name the cause.",
      askedBy: "Bob, phrased by Muse",
      muse: "done",
    });
    // Muse is told which message, and reads it itself.
    const asked = there.seen.muse.find((call) => call.path === "/ask");
    assert.deepEqual(
      {...asked.body, question: undefined},
      {
        stream_id: 30,
        topic: "plans (v2)",
        question: undefined,
        draft: "",
        selected_message_ids: [100],
      },
    );
    assert.match(asked.body.question, /research question/);
    assert.match(asked.body.question, /Do not answer the question/);
  },

  async "an answer in another shape, or none, leaves the message's own words"() {
    const shapeless = await page({
      muse: standInMuse({answer: "I would rather not."}),
    });
    await ask(shapeless);
    assert.deepEqual(
      shapeless.seen.drafts.map(({muse, text}) => [muse, text]),
      [
        ["asked", own.text],
        ["failed", own.text],
      ],
    );

    const refused = await page({muse: standInMuse({accepts: false})});
    await ask(refused);
    assert.deepEqual(
      refused.seen.drafts.map(({muse}) => muse),
      ["asked", "failed"],
    );
    // With Ask Muse switched off, Muse is not asked for this either.
    const quiet = await page({muse: standInMuse({answer: "x"}), off: ["muse"]});
    await ask(quiet);
    assert.deepEqual(
      quiet.seen.drafts.map(({muse}) => muse),
      ["none"],
    );
    assert.equal(
      quiet.seen.muse.some((call) => call.path === "/ask"),
      false,
    );
  },

  async "an app that does not take the message says so, and Muse is not asked"() {
    const there = await page({
      refuses: true,
      muse: standInMuse({answer: "Question: x\nDetails: y"}),
    });
    await ask(there);
    assert.match(
      there.document.querySelector(".zo-notice").textContent,
      /did not take the message/,
    );
    assert.equal(
      there.seen.muse.some((call) => call.path === "/ask"),
      false,
    );
  },

  async "Muse's answer is taken apart whatever marks it puts around the two parts"() {
    const {window} = await page();
    const {sriWording} = window.__zulipOverlay;
    // Copied, so that it compares as an object of this side.
    const wording = (answer) => ({...sriWording(answer)});
    assert.deepEqual(wording("Question: A?\nDetails: B\nC"), {
      text: "A?",
      detail: "B\nC",
    });
    assert.deepEqual(
      wording("Sure.\n\n## Question: **A?**\n\n- **Details:**\nB"),
      {text: "A?", detail: "B"},
    );
    assert.equal(sriWording("Question: only half"), undefined);
    assert.equal(sriWording("Details: only the other half"), undefined);
    assert.equal(
      sriWording(`Question: ${"a".repeat(600)}\nDetails: b`).text.length,
      500,
    );
  },
};

// A failed check throws and stops the run with its message.
for (const [name, run] of Object.entries(tests)) {
  // eslint-disable-next-line no-await-in-loop
  await run();
  console.log(`ok   ${name}`);
}

console.log(
  `${Object.keys(tests).length} of ${Object.keys(tests).length} passed`,
);
process.exit(0);
