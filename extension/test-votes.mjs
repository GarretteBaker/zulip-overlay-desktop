// Checks what app/overlay/overlay.js draws on a message (F1 votes, F2 Reply,
// and the hover toolbar) by running the whole overlay script in a stand-in
// page (jsdom) against stand-ins for Zulip and the overlay service. Nothing
// leaves this machine.
//
//   node extension/test-votes.mjs
//
// What it cannot show: how any of it looks. jsdom lays nothing out, so where
// the controls land on Zulip's real page has to be looked at in the app.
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
const topics = {plans: [100, 101, 102, 103], other: [200, 201]};

// A message row as Zulip draws it; `controls` is its column of hover
// buttons at the top right, which a changed Zulip page might not have.
function row(id, controls) {
  return `<div class="message_row" data-message-id="${id}">
    <div class="messagebox"><div class="messagebox-content">
      ${controls ? '<div class="message_controls"><div class="message_control_button"></div></div>' : ""}
      <div class="message_content">text</div></div></div></div>`;
}

// A page of one channel with two topics, with the overlay script started in
// it. `scores` is what the service says of each message; `invite_only`
// makes the channel a private one, which the service does not cover.
async function page({scores = {}, controls = true, inviteOnly = false} = {}) {
  const groups = Object.entries(topics).map(
    ([topic, ids]) => `<div class="recipient_row">
      <div class="message_header_stream" data-stream-id="30" data-topic-name="${topic}">
        <div class="message-header-contents"></div></div>
      ${ids.map((id) => row(id, controls)).join("")}
    </div>`,
  );
  const dom = new JSDOM(
    `<body><input name="csrfmiddlewaretoken" value="csrf">
      <div id="help-menu"></div>${groups.join("")}
      <textarea id="compose-textarea"></textarea></body>`,
    {
      url: "https://alignment-theory.zulipchat.com/#narrow/channel/30-general",
      runScripts: "outside-only",
    },
  );
  const {window} = dom;
  const seen = {scored: [], votes: [], errors: []};
  window.addEventListener("unhandledrejection", (event) => {
    seen.errors.push(event.reason);
  });
  window.addEventListener("error", (event) => {
    seen.errors.push(event.error);
  });
  window.localStorage.setItem(`zo-token-${ME}`, "a-token-from-an-earlier-run");
  const realTimeout = window.setTimeout.bind(window);
  window.setTimeout = (run, delay, ...rest) =>
    realTimeout(run, Math.min(delay ?? 0, 2), ...rest);
  window.fetch = async (url) => {
    const {pathname, searchParams} = new URL(url, window.location.href);
    const answers = {
      "/json/users/me": {user_id: ME},
      "/json/users/8": {user: {full_name: "Bob", is_bot: false}},
      "/json/streams/30": {
        stream: {name: "general", invite_only: inviteOnly},
      },
    };
    if (pathname === "/json/messages") {
      const all = Object.entries(topics).flatMap(([topic, ids]) =>
        ids.map((id) => ({
          id,
          type: "stream",
          stream_id: 30,
          subject: topic,
          sender_id: 8,
          sender_full_name: "Bob",
          timestamp: 1_800_000_000 + id,
          content: "text",
        })),
      );
      const wanted = searchParams.has("message_ids")
        ? JSON.parse(searchParams.get("message_ids"))
        : // The first message of a topic, for the topic's own votes.
          [
            topics[
              JSON.parse(searchParams.get("narrow")).find(
                (term) => term.operator === "topic",
              ).operand
            ][0],
          ];
      answers[pathname] = {
        messages: all.filter((message) => wanted.includes(message.id)),
      };
    }

    const body = answers[pathname];
    return body === undefined
      ? {ok: false, status: 400}
      : {ok: true, json: async () => body};
  };

  window.zulip_overlay = {
    updatesItself: true,
    async request(method, path_, body) {
      if (path_ === "/scores") {
        seen.scored.push(...body.messages);
        return {status: 200, body: {topics: {}, messages: scores}};
      }

      if (method === "PUT" && path_.startsWith("/votes/message/")) {
        const id = Number(path_.split("/").at(-1));
        seen.votes.push([id, body.value]);
        return {status: 200, body: {score: body.value, my_vote: body.value}};
      }

      const answers = {
        "/health": {extra_streams: [], latest_version: null},
        "/auth/me": {user_id: ME},
        "/inline/query": {reactions: {}},
      };
      return {status: 200, body: answers[path_] ?? {}};
    },
  };
  window.eval(script);
  await settle();
  return {window, document: window.document, seen};
}

async function settle(turns = 40) {
  for (let turn = 0; turn < turns; turn++) {
    // eslint-disable-next-line no-await-in-loop
    await new Promise((resolve) => {
      setTimeout(resolve, 5);
    });
  }
}

// The ids of the messages whose votes are drawn as the topic's best.
function tops(document) {
  return [...document.querySelectorAll(".zo-votes-message.zo-top")].map(
    ($votes) => Number($votes.dataset.zoId),
  );
}

const tests = {
  async "vote and Reply sit in Zulip's controls column; the rest waits in the hover toolbar"() {
    const {document, seen} = await page();
    for (const $row of document.querySelectorAll(".message_row")) {
      const $actions = $row.querySelector(".zo-actions");
      assert.equal($actions.parentElement.className, "message_controls");
      // After Zulip's own buttons, so Reply is right next to the time.
      assert.equal(
        $actions.previousElementSibling.className,
        "message_control_button",
      );
      assert.equal($actions.nextElementSibling, null);
      assert.deepEqual(
        [...$actions.children].map(($child) => $child.classList[0]),
        ["zo-bar", "zo-votes", "zo-more-button", "zo-reply-button"],
      );
      // As on LessWrong: down on the left, the score, up on the right.
      assert.deepEqual(
        [...$actions.querySelector(".zo-votes").children].map(
          ($child) => $child.classList[0],
        ),
        ["zo-down", "zo-score", "zo-up"],
      );
      // Reply is a drawn arrow with a name for screen readers, no word.
      const $reply = $actions.querySelector(".zo-reply-button");
      assert.ok($reply.querySelector("svg.zo-reply-icon"));
      assert.equal($reply.textContent, "");
      assert.equal($reply.getAttribute("aria-label"), "Reply to this message");
      const $bar = $actions.querySelector(".zo-bar");
      assert.ok($bar.querySelector(".zo-thread-button"));
      assert.ok($bar.querySelector(".zo-quick"));
      assert.ok($bar.querySelector(".zo-muse-edit"));
      assert.equal($bar.querySelector(".zo-votes, .zo-reply-button"), null);
      assert.equal($row.querySelectorAll(".zo-actions").length, 1);
      // The menu opens on a click, one at a time, and closes on Escape.
      const $more = $actions.querySelector(".zo-more-button");
      assert.ok(!$actions.classList.contains("zo-open"));
      $more.click();
      assert.ok($actions.classList.contains("zo-open"));
      assert.equal($more.getAttribute("aria-expanded"), "true");
      assert.equal(document.querySelectorAll(".zo-actions.zo-open").length, 1);
    }

    document.dispatchEvent(
      new document.defaultView.KeyboardEvent("keydown", {key: "Escape"}),
    );
    assert.equal(document.querySelectorAll(".zo-actions.zo-open").length, 0);
    assert.deepEqual(seen.errors, []);
  },

  async "without a controls column the controls take a place under the message"() {
    const {document, seen} = await page({controls: false});
    const $actions = document.querySelector(".zo-actions");
    assert.equal($actions.parentElement.className, "messagebox-content");
    assert.ok($actions.querySelector(".zo-reply-button"));
    assert.ok($actions.querySelector(".zo-votes-message"));
    assert.deepEqual(seen.errors, []);
  },

  async "a score shows once someone has voted, and each topic's best message is marked"() {
    const {document} = await page({
      scores: {
        100: {score: 2, my_vote: 0},
        101: {score: 3, my_vote: 1},
        102: {score: 3, my_vote: 0},
        103: {score: -4, my_vote: 0},
        200: {score: -1, my_vote: -1},
      },
    });
    const votes = (id) =>
      [...document.querySelectorAll(".zo-votes-message")].find(
        ($votes) => $votes.dataset.zoId === String(id),
      );
    assert.equal(votes(101).querySelector(".zo-score").textContent, "3");
    assert.equal(votes(103).querySelector(".zo-score").textContent, "−4");
    assert.ok(votes(101).classList.contains("zo-active"));
    assert.ok(!votes(201).classList.contains("zo-active"));
    assert.equal(
      votes(101).querySelector(".zo-up").getAttribute("aria-pressed"),
      "true",
    );
    assert.equal(
      votes(200).querySelector(".zo-down").getAttribute("aria-pressed"),
      "true",
    );
    // The highest score above zero; the earlier message wins a tie. A topic
    // with nothing above zero has no best message.
    assert.deepEqual(tops(document), [101]);
  },

  async "a vote moves the mark to the new best message"() {
    const {document, seen} = await page({
      scores: {100: {score: 1, my_vote: 0}},
    });
    assert.deepEqual(tops(document), [100]);
    document
      .querySelector('[data-message-id="100"] .zo-votes-message .zo-down')
      .dispatchEvent(
        new document.defaultView.MouseEvent("click", {bubbles: true}),
      );
    await settle();
    assert.deepEqual(seen.votes, [[100, -1]]);
    assert.deepEqual(tops(document), []);
    document
      .querySelector('[data-message-id="201"] .zo-votes-message .zo-up')
      .dispatchEvent(
        new document.defaultView.MouseEvent("click", {bubbles: true}),
      );
    await settle();
    assert.deepEqual(tops(document), [201]);
  },

  async "in a channel the service does not cover, votes go and the rest still works"() {
    const {window, document, seen} = await page({inviteOnly: true});
    assert.equal(document.querySelector(".zo-votes-message"), null);
    assert.equal(document.querySelectorAll(".zo-reply-button").length, 6);
    assert.equal(document.querySelectorAll(".zo-thread-button").length, 6);
    // The service is not told which messages are on screen...
    assert.deepEqual(seen.scored, []);
    // ...but Zulip is still asked about them, which Reply and Thread need.
    assert.equal(window.__zulipOverlay.state.meta.size, 6);
    assert.deepEqual(seen.errors, []);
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
