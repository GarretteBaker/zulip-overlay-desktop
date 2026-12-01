// Checks the Ask Muse code of app/overlay/overlay.js (F7) by running the
// whole overlay script in a stand-in page (jsdom) against stand-ins for
// Zulip, the overlay service and Muse's compose API. Nothing leaves this
// machine.
//
//   node extension/test-muse.mjs
//
// What it cannot show: how the controls look on Zulip's real page, and
// anything about the real Muse. See extension/README.md.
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
const messages = [
  {id: 100, sender_id: 8, sender_full_name: "Bob", subject: "plans"},
  {id: 101, sender_id: MUSE, sender_full_name: "Muse", subject: "plans"},
  {id: 102, sender_id: 8, sender_full_name: "Bob", subject: "other"},
].map((message) => ({
  ...message,
  type: "stream",
  stream_id: 30,
  timestamp: 1_800_000_000,
  content: "text",
}));

function row(id, selected) {
  return `<div class="message_row${selected ? " selected_message" : ""}" data-message-id="${id}">
    <div class="messagebox"><div class="messagebox-content">
      <div class="message_content">text</div></div></div></div>`;
}

// Zulip's compose box as far as the overlay looks at it: the banner area,
// the topic box, the text box and the row of compose buttons.
const stockCompose = (topic) => `<div id="compose"><div class="message_comp">
  <div id="compose_banners"></div>
  <input id="stream_message_recipient_topic" value="${topic}">
  <textarea id="compose-textarea">my draft</textarea>
  <div id="message-formatting-controls-container">
    <div class="compose-scrollable-buttons compose-control-buttons-container">
      <div class="compose_control_button_container">
        <a role="button" class="compose_control_button zulip-icon zulip-icon-smile-bigger emoji_map"></a></div>
      <div class="compose_control_button_container">
        <a role="button" class="saved_snippets_widget compose_control_button zulip-icon zulip-icon-message-square-text"></a></div>
      <div class="divider"></div>
      <a role="button" class="compose_control_button zulip-icon zulip-icon-link"></a>
    </div>
  </div></div></div>`;

// A page of the organization narrowed to one topic, with the overlay script
// started in it. `muse` answers the compose API: (method, path, body) =>
// {status, body}; leave it out for an app with no relay to Muse. `stock`
// false gives a page with the text box but none of Zulip's compose markup
// around it.
async function page({
  muse,
  topic = "plans",
  hash = "#narrow/channel/30-general/topic/plans",
  stock = true,
} = {}) {
  const dom = new JSDOM(
    `<body><input name="csrfmiddlewaretoken" value="csrf">
      <div id="help-menu"></div>
      <div class="recipient_row">
        <div class="message_header_stream" data-stream-id="30" data-topic-name="plans">
          <div class="message-header-contents"></div></div>
        ${row(100, true)}${row(101, false)}
      </div>
      <div class="recipient_row">
        <div class="message_header_stream" data-stream-id="30" data-topic-name="other">
          <div class="message-header-contents"></div></div>
        ${row(102, false)}
      </div>
      ${
        stock
          ? stockCompose(topic)
          : `<input id="stream_message_recipient_topic" value="${topic}">
             <textarea id="compose-textarea">my draft</textarea>`
      }</body>`,
    {
      url: `https://alignment-theory.zulipchat.com/${hash}`,
      runScripts: "outside-only",
    },
  );
  const {window} = dom;
  const seen = {zulipWrites: [], muse: [], composeOpen: true};
  window.localStorage.setItem(`zo-token-${ME}`, "a-token-from-an-earlier-run");
  // Jsdom lays nothing out; the overlay reads offsetParent to tell whether
  // the compose box is open.
  Object.defineProperty(window.HTMLElement.prototype, "offsetParent", {
    get() {
      return this.id === "compose-textarea" && !seen.composeOpen
        ? null
        : this.parentNode;
    },
  });
  // Jsdom has no pseudo-elements; the overlay asks for one to learn whether
  // the page's stylesheet has the glyph it wants from Zulip's icon font.
  const realStyle = window.getComputedStyle.bind(window);
  window.getComputedStyle = ($element, pseudo) =>
    pseudo === "::before"
      ? {
          content:
            stock && $element.classList.contains("zulip-icon-smart-toy")
              ? '"\\e900"'
              : "none",
        }
      : realStyle($element);
  // Waits (between polls, before placing the button) take no real time.
  const realTimeout = window.setTimeout.bind(window);
  window.setTimeout = (run, delay, ...rest) =>
    realTimeout(run, Math.min(delay ?? 0, 2), ...rest);
  window.fetch = async (url, options = {}) => {
    const {pathname, searchParams} = new URL(url, window.location.href);
    if ((options.method ?? "GET") !== "GET") {
      seen.zulipWrites.push(`${options.method} ${pathname}`);
      return {ok: false, status: 400};
    }

    const answers = {
      "/json/users/me": {user_id: ME},
      [`/json/users/${ME}`]: {user: {full_name: "Alice", is_bot: false}},
      "/json/streams/30": {stream: {name: "general", invite_only: false}},
    };
    if (pathname === "/json/messages" && searchParams.has("message_ids")) {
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
          async muse(method, path_, body, token) {
            seen.muse.push({method, path: path_, body, token});
            return muse(method, path_, body);
          },
        }),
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

// A Muse that answers a question after one "running", and edits when asked.
function standInMuse({
  answer = "We decided X.\n\n```python\nprint(1)\n```",
  edited = true,
  note = null,
} = {}) {
  const polls = new Map();
  return (method, path_, body) => {
    if (path_ === "/me") {
      return {status: 200, body: {user_id: ME, muse_user_id: MUSE, limits}};
    }

    if (method === "POST" && path_ === "/ask") {
      return {status: 202, body: {id: "ask-1", kind: "ask", status: "queued"}};
    }

    if (method === "POST" && path_ === "/edit") {
      return body.message_id === 101
        ? {status: 202, body: {id: "edit-1", kind: "edit", status: "queued"}}
        : {
            status: 403,
            body: {error: "Muse edits only its own replies to you"},
          };
    }

    const count = (polls.get(path_) ?? 0) + 1;
    polls.set(path_, count);
    if (count === 1) {
      return {status: 200, body: {status: "running"}};
    }

    return path_ === "/requests/ask-1"
      ? {status: 200, body: {kind: "ask", status: "done", answer}}
      : {
          status: 200,
          body: {kind: "edit", status: "done", answer: note, edited},
        };
  };
}

function key($element, name, more = {}) {
  const event = new $element.ownerDocument.defaultView.KeyboardEvent(
    "keydown",
    {key: name, bubbles: true, cancelable: true, ...more},
  );
  $element.dispatchEvent(event);
  return event;
}

function click($element) {
  $element.dispatchEvent(
    new $element.ownerDocument.defaultView.MouseEvent("click", {
      bubbles: true,
      cancelable: true,
    }),
  );
}

async function openPanel({window, document}) {
  document.querySelector("#compose-textarea").focus();
  await settle(window, 3);
  click(document.querySelector(".zo-muse-button"));
  await settle(window, 3);
  return document.querySelector(".zo-muse");
}

const tests = {
  async "the inserted block is one labelled spoiler whose fence outlasts any inside"() {
    const {window} = await page();
    const {museBlock} = window.__zulipOverlay;
    assert.equal(
      museBlock("\n# We decided `X`\nmore\n", "\u{1F534}", "Alice"),
      "```spoiler \u{1F534} Muse, via Alice | We decided X\n# We decided `X`\nmore\n```\n",
    );
    const fenced = museBlock(
      "see\n````\n```\ninner\n```\n````",
      "\u{1F7E2}",
      "A`b",
    );
    assert.ok(fenced.startsWith("`````spoiler \u{1F7E2} Muse, via Ab | see\n"));
    assert.ok(fenced.endsWith("\n`````\n"));
    assert.equal(
      museBlock("```\ncode\n```", "\u{1F7E1}", "Al").split("\n")[0],
      "````spoiler \u{1F7E1} Muse, via Al",
    );
  },

  async "nothing is drawn when the app has no relay to Muse or Muse refuses the sign-in"() {
    for (const muse of [
      undefined,
      () => ({status: 401, body: {error: "no"}}),
      () => ({status: 0}),
    ]) {
      // eslint-disable-next-line no-await-in-loop
      const {window, document, seen} = await page({muse});
      document.querySelector("#compose-textarea").focus();
      // eslint-disable-next-line no-await-in-loop
      await settle(window, 3);
      assert.equal(document.querySelector(".zo-muse-button"), null);
      assert.equal(document.querySelector(".zo-muse-reply"), null);
      assert.ok(seen.muse.length <= 1);
      assert.deepEqual(seen.zulipWrites, []);
    }
  },

  async "a question goes to Muse with the draft and the answer is shown, not posted"() {
    const view = await page({muse: standInMuse()});
    const {window, document, seen} = view;
    const $panel = await openPanel(view);
    assert.equal($panel.hidden, false);
    assert.equal(
      $panel.querySelector(".zo-muse-about").textContent,
      "general > plans",
    );
    $panel.querySelector(".zo-muse-question").value = " What did we decide? ";
    click($panel.querySelector(".zo-muse-ask-button"));
    await settle(window);
    const asked = seen.muse.find((call) => call.path === "/ask");
    assert.deepEqual(JSON.parse(JSON.stringify(asked)), {
      method: "POST",
      path: "/ask",
      token: "a-token-from-an-earlier-run",
      body: {
        stream_id: 30,
        topic: "plans",
        question: "What did we decide?",
        draft: "my draft",
        selected_message_ids: [],
      },
    });
    const $answer = $panel.querySelector(".zo-muse-answer");
    assert.equal($answer.hidden, false);
    assert.ok($answer.textContent.startsWith("We decided X."));
    // Shown beside the draft: the draft itself is untouched until the user inserts.
    const $compose = document.querySelector("#compose-textarea");
    assert.equal($compose.value, "my draft");
    click($panel.querySelector(".zo-muse-insert"));
    await settle(window, 3);
    assert.equal(
      $compose.value,
      "my draft\n\n````spoiler \u{1F534} Muse, via Alice | We decided X.\nWe decided X.\n\n```python\nprint(1)\n```\n````\n",
    );
    // The overlay sent nothing to Zulip: no message, no reaction, no sign-in code.
    assert.deepEqual(seen.zulipWrites, []);
    // Inserting closes the panel and keeps the answer; the button opens the
    // same panel again, and its close button closes it.
    assert.equal($panel.hidden, true);
    assert.equal(document.activeElement, $compose);
    click(document.querySelector(".zo-muse-button"));
    await settle(window, 3);
    assert.equal($panel.hidden, false);
    assert.equal($answer.hidden, false);
    click($panel.querySelector(".zo-muse-close"));
    assert.equal($panel.hidden, true);
  },

  async "the button is one of Zulip's compose buttons and the panel is inside the compose box"() {
    const view = await page({muse: standInMuse()});
    const {window, document} = view;
    document.querySelector("#compose-textarea").focus();
    await settle(window, 3);
    const $button = document.querySelector(".zo-muse-button");
    const $slot = $button.parentElement;
    assert.ok(
      $slot.previousElementSibling.firstElementChild.classList.contains(
        "saved_snippets_widget",
      ),
    );
    for (const name of ["compose_control_button", "zulip-icon-smart-toy"]) {
      assert.ok($button.classList.contains(name));
    }

    assert.ok($slot.classList.contains("compose_button_tooltip"));
    assert.equal($slot.dataset.tippyContent, "Ask Muse");
    assert.equal(document.querySelectorAll(".zo-muse-button").length, 1);
    // Zulip closes its compose box on a click outside it, so the panel
    // must be inside: right after the banners, above the topic box.
    const $panel = await openPanel(view);
    assert.equal($panel.previousElementSibling.id, "compose_banners");
    assert.ok(document.querySelector("#compose").contains($panel));
    assert.ok($button.classList.contains("zo-muse-open"));
    assert.equal(
      document.activeElement,
      $panel.querySelector(".zo-muse-question"),
    );
  },

  async "without Zulip's row of compose buttons a plain button goes under the text box"() {
    const view = await page({muse: standInMuse(), stock: false});
    const {window, document} = view;
    document.querySelector("#compose-textarea").focus();
    await settle(window, 3);
    const $button = document.querySelector(".zo-muse-button");
    assert.equal($button.textContent, "Ask Muse");
    assert.equal(
      $button.parentElement.previousElementSibling.id,
      "compose-textarea",
    );
    const $panel = await openPanel(view);
    assert.equal($panel.nextElementSibling.id, "compose-textarea");
    assert.equal($panel.hidden, false);
  },

  async "Enter asks, Escape closes the panel and not the compose box, and the button shows what waits"() {
    const view = await page({muse: standInMuse({answer: "Short."})});
    const {window, document, seen} = view;
    const heard = [];
    document.addEventListener("keydown", (event) => {
      heard.push(event.key); // What Zulip's own shortcuts would hear.
    });
    const $panel = await openPanel(view);
    const $button = document.querySelector(".zo-muse-button");
    const $question = $panel.querySelector(".zo-muse-question");
    $question.value = "line one";
    assert.equal(
      key($question, "Enter", {shiftKey: true}).defaultPrevented,
      false,
    );
    assert.equal(seen.muse.filter((call) => call.path === "/ask").length, 0);
    assert.equal(key($question, "Enter").defaultPrevented, true);
    assert.equal(seen.muse.filter((call) => call.path === "/ask").length, 1);
    assert.equal($panel.dataset.state, "asking");
    // Closed while Muse works: the draft has the caret, the button a mark.
    key($question, "Escape");
    assert.equal($panel.hidden, true);
    assert.equal(
      document.activeElement,
      document.querySelector("#compose-textarea"),
    );
    assert.ok($button.classList.contains("zo-muse-busy"));
    await settle(window);
    assert.ok($button.classList.contains("zo-muse-ready"));
    assert.equal(
      $button.parentElement.dataset.tippyContent,
      "Ask Muse: an answer is waiting",
    );
    click($button);
    await settle(window, 3);
    assert.equal($panel.hidden, false);
    assert.equal($panel.querySelector(".zo-muse-answer").textContent, "Short.");
    assert.ok(!$button.classList.contains("zo-muse-ready"));
    assert.deepEqual(heard, []);
  },

  async "the user picks the label and the selected message goes only when ticked"() {
    const view = await page({muse: standInMuse({answer: "Short."})});
    const {window, document, seen} = view;
    const $panel = await openPanel(view);
    const $include = $panel.querySelector(".zo-muse-include");
    assert.equal($include.hidden, false);
    assert.equal($include.querySelector("input").checked, false);
    $include.querySelector("input").checked = true;
    $panel.querySelector(".zo-muse-question").value = "And this one?";
    click($panel.querySelector(".zo-muse-ask-button"));
    await settle(window);
    assert.deepEqual(
      [
        ...seen.muse.find((call) => call.path === "/ask").body
          .selected_message_ids,
      ],
      [100],
    );
    const [, $yellow, $green] = $panel.querySelectorAll(".zo-muse-label");
    assert.ok(
      $panel.querySelector(".zo-muse-label").classList.contains("zo-mine"),
    );
    click($yellow);
    click($green);
    document.querySelector("#compose-textarea").value = "";
    click($panel.querySelector(".zo-muse-insert"));
    await settle(window, 3);
    assert.equal(
      document.querySelector("#compose-textarea").value,
      "```spoiler \u{1F7E2} Muse, via Alice | Short.\nShort.\n```\n",
    );
    assert.deepEqual(seen.zulipWrites, []);
  },

  async "a refusal or a dead request is said in the panel and nothing is inserted"() {
    const refusing = (method, path_) =>
      path_ === "/me"
        ? {status: 200, body: {user_id: ME, muse_user_id: MUSE, limits}}
        : method === "POST"
          ? {status: 429, body: {error: "at most 20 of these requests an hour"}}
          : {status: 200, body: {status: "failed"}};
    const view = await page({muse: refusing});
    const $panel = await openPanel(view);
    $panel.querySelector(".zo-muse-question").value = "Again?";
    click($panel.querySelector(".zo-muse-ask-button"));
    await settle(view.window);
    assert.equal(
      $panel.querySelector(".zo-muse-status").textContent,
      "Not asked: at most 20 of these requests an hour",
    );
    assert.equal($panel.querySelector(".zo-muse-answer").hidden, true);
    assert.equal($panel.querySelector(".zo-muse-actions").hidden, true);
    assert.equal($panel.querySelector(".zo-muse-ask-button").disabled, false);
    // Read, closed, opened again: the refusal is not repeated.
    click($panel.querySelector(".zo-muse-close"));
    click(view.document.querySelector(".zo-muse-button"));
    await settle(view.window, 3);
    assert.equal($panel.hidden, false);
    assert.equal($panel.querySelector(".zo-muse-status").textContent, "");

    const dying = (method, path_) =>
      path_ === "/me"
        ? {status: 200, body: {user_id: ME, muse_user_id: MUSE, limits}}
        : method === "POST"
          ? {status: 202, body: {id: "ask-2"}}
          : {status: 200, body: {status: "failed"}};
    const second = await page({muse: dying});
    const $second = await openPanel(second);
    $second.querySelector(".zo-muse-question").value = "Hello?";
    click($second.querySelector(".zo-muse-ask-button"));
    await settle(second.window);
    assert.equal(
      $second.querySelector(".zo-muse-status").textContent,
      "Muse produced no answer. Ask again.",
    );
    assert.equal($second.querySelector(".zo-muse-answer").hidden, true);
    assert.equal(
      second.document.querySelector("#compose-textarea").value,
      "my draft",
    );
  },

  async "outside a channel topic, or with the compose box closed, nothing is asked"() {
    const noTopic = await page({muse: standInMuse(), topic: ""});
    noTopic.document.querySelector("#compose-textarea").focus();
    await settle(noTopic.window, 3);
    assert.ok(
      noTopic.document
        .querySelector(".zo-muse-button")
        .classList.contains("zo-muse-off"),
    );
    click(noTopic.document.querySelector(".zo-muse-button"));
    await settle(noTopic.window, 3);
    assert.equal(noTopic.document.querySelector(".zo-muse"), null);
    assert.match(
      noTopic.document.querySelector(".zo-notice").textContent,
      /channel topic/,
    );

    const inbox = await page({muse: standInMuse(), hash: "#inbox"});
    inbox.document.querySelector("#compose-textarea").focus();
    await settle(inbox.window, 3);
    click(inbox.document.querySelector(".zo-muse-button"));
    await settle(inbox.window, 3);
    assert.equal(inbox.document.querySelector(".zo-muse"), null);

    const closed = await page({muse: standInMuse()});
    const $panel = await openPanel(closed);
    closed.seen.composeOpen = false;
    closed.document.body.append(closed.document.createElement("p")); // any redraw of the page
    await settle(closed.window, 3);
    assert.equal(closed.document.querySelector(".zo-muse-button"), null);
    assert.equal($panel.hidden, true);
    for (const view of [noTopic, inbox, closed]) {
      assert.deepEqual(
        view.seen.muse.filter((call) => call.method === "POST"),
        [],
      );
    }
  },

  async "only Muse's messages offer an edit, which sends the instruction and reports the outcome"() {
    const view = await page({muse: standInMuse()});
    const {window, document, seen} = view;
    const marked = [...document.querySelectorAll(".zo-muse-reply")].map(
      ($row) => $row.dataset.messageId,
    );
    assert.deepEqual(marked, ["101"]);
    assert.equal(document.querySelectorAll(".zo-muse-edit").length, 3); // hidden by the stylesheet elsewhere
    click(
      document.querySelector(
        '.message_row[data-message-id="101"] .zo-muse-edit',
      ),
    );
    // The instruction is typed under the message; Escape takes it away
    // and asks nothing.
    const $row = document.querySelector('.message_row[data-message-id="101"]');
    assert.notEqual($row.querySelector(".zo-meta .zo-muse-ask"), null);
    key(document.querySelector(".zo-muse-ask input"), "Escape");
    assert.equal(document.querySelector(".zo-muse-ask"), null);
    assert.equal(seen.muse.filter((call) => call.path === "/edit").length, 0);
    click($row.querySelector(".zo-muse-edit"));
    const $input = document.querySelector(".zo-muse-ask input");
    $input.value = "The meeting was on the 12th.";
    $input.dispatchEvent(
      new window.KeyboardEvent("keydown", {key: "Enter", bubbles: true}),
    );
    // From then on the row says what Muse is doing, in place of the box.
    assert.equal($input.hidden, true);
    assert.equal(
      document.querySelector(".zo-muse-ask-status").textContent,
      "Asking Muse…",
    );
    await settle(window);
    const edit = seen.muse.find((call) => call.path === "/edit");
    assert.deepEqual(
      {...edit.body},
      {message_id: 101, instruction: "The meeting was on the 12th."},
    );
    assert.equal(document.querySelector(".zo-muse-ask"), null);
    assert.match(
      document.querySelector(".zo-notice").textContent,
      /Muse edited its reply/,
    );
    assert.deepEqual(seen.zulipWrites, []);
  },

  async "Muse's refusal to edit, and its private note when it leaves the reply alone, are shown"() {
    const declined = await page({
      muse: standInMuse({
        edited: false,
        note: "That date is the one in the minutes.",
      }),
    });
    click(
      declined.document.querySelector(
        '.message_row[data-message-id="101"] .zo-muse-edit',
      ),
    );
    const $input = declined.document.querySelector(".zo-muse-ask input");
    $input.value = "Change the date";
    $input.dispatchEvent(
      new declined.window.KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
      }),
    );
    await settle(declined.window);
    assert.match(
      declined.document.querySelector(".zo-notice").textContent,
      /unchanged: That date is the one in the minutes\./,
    );

    const refused = await page({muse: standInMuse()});
    click(
      refused.document.querySelector(
        '.message_row[data-message-id="100"] .zo-muse-edit',
      ),
    );
    const $other = refused.document.querySelector(".zo-muse-ask input");
    $other.value = "Rewrite Bob";
    $other.dispatchEvent(
      new refused.window.KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
      }),
    );
    await settle(refused.window);
    assert.match(
      refused.document.querySelector(".zo-notice").textContent,
      /did not take the edit: Muse edits only its own replies to you/,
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
