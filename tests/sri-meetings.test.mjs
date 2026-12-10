/* eslint-disable camelcase -- the names Google, the model and the records on disk use */
// The meetings engine against a made-up home folder, a stand-in for Google
// on this computer and a stand-in model. Nothing here reaches the network,
// a real model or a real meeting. The tests carry on from one another.
import {Buffer} from "node:buffer";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import test from "node:test";

import {Google} from "../app/main/sri-meetings-google.ts";
import {codexModel} from "../app/main/sri-meetings-prepare.ts";
import {
  MeetingError,
  chunks,
  cleanTitle,
  redact,
  renderTranscript,
  reviewedSummary,
  slug,
} from "../app/main/sri-meetings-text.ts";
import {Meetings} from "../app/main/sri-meetings.ts";

delete process.env.CODEX_HOME;

// Who may read, write or enter a file or folder, as three octal digits.
const access = (target) => fs.statSync(target).mode % 0o1000;

const sha = (text) => crypto.createHash("sha256").update(text).digest("hex");
const home = fs.mkdtempSync(path.join(os.tmpdir(), "sri-meetings-test-"));
const data = path.join(home, ".local", "share", "sri", "meetings");
const tokenFile = path.join(home, ".config", "sri", "meet-token.json");
const folderType = "application/vnd.google-apps.folder";
const documentType = "application/vnd.google-apps.document";
const owner = [{id: "me", type: "user", role: "owner"}];

// ------------------------------------------------------ Google's stand-in
const cloud = {
  records: [], // Meetings, each with its participants and transcripts
  titles: {}, // What the document of a transcript is called
  folders: [], // The "SRI meeting summaries" folders there are
  files: {}, // Drive files by id: type, owner, sharing
  uploads: [], // What was uploaded, as sent
  asked: [], // Every request, as "GET /path"
  grants: 0, // How many tokens were handed out
  refuse: undefined, // Requests under this path are refused
  challenge: undefined, // What the sign-in page was given to check against
  revoked: undefined,
};

const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, "https://google.test");
  const parts = await Array.fromAsync(request);

  const body = Buffer.concat(parts).toString();
  const answer = (value, status = 200) => {
    response.writeHead(status, {"Content-Type": "application/json"});
    response.end(JSON.stringify(value));
  };

  cloud.asked.push(`${request.method} ${url.pathname}`);
  const route = url.pathname;
  if (route === "/token") {
    const form = new URLSearchParams(body);
    const renewed =
      form.get("grant_type") === "refresh_token" &&
      ["refresh-1", "refresh-2"].includes(form.get("refresh_token"));
    const signedIn =
      form.get("grant_type") === "authorization_code" &&
      form.get("code") === "code-1" &&
      crypto
        .createHash("sha256")
        .update(form.get("code_verifier") ?? "")
        .digest("base64url") === cloud.challenge;
    if (form.get("client_secret") !== "secret" || !(renewed || signedIn)) {
      answer({error: "invalid_grant"}, 400);
      return;
    }

    cloud.grants += 1;
    answer({
      access_token: `token-${cloud.grants}`,
      expires_in: 3600,
      ...(signedIn && {refresh_token: "refresh-2"}),
    });
    return;
  }

  if (route === "/revoke") {
    cloud.revoked = url.searchParams.get("token");
    answer({});
    return;
  }

  if (cloud.refuse !== undefined && route.startsWith(cloud.refuse)) {
    answer({error: {message: "SECRET-BODY from Google"}}, 403);
    return;
  }

  if (request.headers.authorization !== `Bearer token-${cloud.grants}`) {
    answer({}, 401);
    return;
  }

  const record = cloud.records.find(
    (one) =>
      route === `/meet/${one.name}` || route.startsWith(`/meet/${one.name}/`),
  );
  if (route === "/meet/conferenceRecords") {
    // A page holds one meeting, so that every listing has to turn pages.
    const at = Number(url.searchParams.get("pageToken") ?? 0);
    answer({
      conferenceRecords: cloud.records
        .slice(at, at + 1)
        .map(({name, startTime}) => ({name, startTime})),
      ...(at + 1 < cloud.records.length && {nextPageToken: String(at + 1)}),
    });
  } else if (record && route.endsWith("/participants")) {
    answer({participants: record.participants});
  } else if (record && route.endsWith("/entries")) {
    answer({
      transcriptEntries: record.transcripts.find((one) =>
        route.startsWith(`/meet/${one.name}/`),
      ).entries,
    });
  } else if (record && route.endsWith("/transcripts")) {
    answer({
      transcripts: record.transcripts.map(({name, state, document}) => ({
        name,
        state,
        docsDestination: {document},
      })),
    });
  } else if (route === "/drive/about") {
    answer({user: {emailAddress: "ada@iliad.test"}});
  } else if (route === "/drive/files" && request.method === "GET") {
    answer({files: cloud.folders.map((id) => ({id}))});
  } else if (route === "/drive/files") {
    const id = `folder-${cloud.folders.length + 1}`;
    cloud.folders.push(id);
    cloud.files[id] = {
      mimeType: folderType,
      ownedByMe: true,
      permissions: owner,
    };
    answer({id});
  } else if (route === "/upload") {
    const id = `doc-${cloud.uploads.length + 1}`;
    cloud.uploads.push(body);
    cloud.files[id] = {
      mimeType: documentType,
      ownedByMe: true,
      permissions: owner,
    };
    answer({id, webViewLink: `https://docs.google.com/document/d/${id}/edit`});
  } else if (route.endsWith("/permissions")) {
    answer({
      permissions: cloud.files[route.split("/").at(-2)]?.permissions ?? [],
    });
  } else {
    const id = route.split("/").at(-1);
    if (url.searchParams.get("fields") === "name") {
      answer(
        cloud.titles[id] === undefined ? {} : {name: cloud.titles[id]},
        cloud.titles[id] === undefined ? 404 : 200,
      );
    } else {
      const described = {...cloud.files[id]};
      delete described.permissions;
      answer(described, cloud.files[id] === undefined ? 404 : 200);
    }
  }
});
await new Promise((resolve) => {
  server.listen(0, "127.0.0.1", resolve);
});
const base = `http://127.0.0.1:${server.address().port}`;
const google = new Google(home, {
  meet: `${base}/meet`,
  drive: `${base}/drive`,
  upload: `${base}/upload`,
  token: `${base}/token`,
  auth: `${base}/auth`,
  revoke: `${base}/revoke`,
});

// A meeting Meet has finished a transcript of; gives the transcript's name.
const held = (key, title, start, turns) => {
  const name = `conferenceRecords/${key}`;
  cloud.titles[`title-${key}`] = `${title} - 2026/11/09 14:00 CET - Transcript`;
  cloud.records.push({
    name,
    startTime: start,
    participants: [
      {
        name: `${name}/participants/p1`,
        signedinUser: {displayName: "Ada Park"},
      },
      {
        name: `${name}/participants/p2`,
        signedinUser: {displayName: "Noor Haddad"},
      },
    ],
    transcripts: [
      {
        name: `${name}/transcripts/t${key}`,
        state: "FILE_GENERATED",
        document: `title-${key}`,
        entries: turns.map(([who, text], index) => ({
          participant: `${name}/participants/${who}`,
          text,
          startTime: new Date(
            Date.parse(start) + (index + 1) * 5000,
          ).toISOString(),
        })),
      },
    ],
  });
  return `${name}/transcripts/t${key}`;
};

// ----------------------------------------------------- the model's stand-in
const asked = []; // What the model was asked: [kind, text]
let answers = {}; // What it answers to each kind: a value, a function, an error
const model = async (kind, text) => {
  asked.push([kind, text]);
  const answer = answers[kind];
  if (answer instanceof Error) {
    throw answer;
  }

  return typeof answer === "function" ? answer(text) : answer;
};

const kinds = () => asked.map(([kind]) => kind);

let clock = Date.parse("2026-11-10T12:00:00Z");
const artifacts = new Map();
const events = {changed: 0, ready: []};
const settingsFile = path.join(home, "app", "meetings.json");
const meetings = new Meetings({
  home,
  settingsFile,
  google,
  model,
  addArtifact(title, markdown) {
    const id = `artifact-${artifacts.size + 1}`;
    artifacts.set(id, {title, markdown});
    return id;
  },
  hasArtifact: (id) => artifacts.has(id),
  changed() {
    events.changed += 1;
  },
  ready(meeting) {
    events.ready.push(meeting.id);
  },
  now: () => clock,
  // Briefs are written in the background only where a test is about them.
  briefs: false,
});
const folderOf = (id) =>
  JSON.parse(fs.readFileSync(path.join(data, "state.json"), "utf8"))[id].folder;
const file = (id, name) =>
  fs.readFileSync(path.join(folderOf(id), name), "utf8");
const look = async () => {
  await meetings.check();
  await meetings.prepareWaiting();
};

const listed = (id) => meetings.list().find((meeting) => meeting.id === id);

test.after(() => {
  server.close();
  server.closeAllConnections();
  fs.rmSync(home, {recursive: true, force: true});
});

// ------------------------------------------------------------------- text

test("a transcript is written turn by turn and censored word for word", (t) => {
  t.assert.strictEqual(
    cleanTitle("Weekly sync - 2026/10/22 11:00 PDT - Transcript"),
    "Weekly sync",
  );
  t.assert.strictEqual(
    cleanTitle(" - 2026/10/22 9:05 GMT+1"),
    "Untitled meeting",
  );
  t.assert.strictEqual(
    slug("Features: tree/tensor  networks!"),
    "features-tree-tensor-networks",
  );
  t.assert.strictEqual(slug("???"), "meeting");
  // Parts end at line ends and together are the whole text.
  const long = `${"a".repeat(50)}\n${"b".repeat(50)}\r\n${"c".repeat(50)}`;
  t.assert.deepStrictEqual(
    chunks(long, 60).map((part) => part.length),
    [51, 52, 50],
  );
  t.assert.strictEqual(chunks(long, 60).join(""), long);

  // What one person says in a row is one turn; silence is left out.
  const written = renderTranscript(
    {
      title: "Call",
      start: "2026-11-09T15:00:00Z",
      participants: ["Ada", "Noor"],
    },
    [
      {participant: "a", text: " Hello. ", startTime: "2026-11-09T15:00:05Z"},
      {
        participant: "a",
        text: "About the offer.",
        startTime: "2026-11-09T15:00:09Z",
      },
      {participant: "n", text: "  ", startTime: "2026-11-09T15:00:12Z"},
      {participant: "n", text: "Yes.", startTime: "2026-11-09T16:01:02.9Z"},
      {participant: "x", text: "Who?", startTime: "2026-11-09T16:01:05Z"},
    ],
    new Map([
      ["a", "Ada"],
      ["n", "Noor"],
    ]),
  );
  t.assert.deepStrictEqual(written.split("\n"), [
    "# Call",
    "",
    "- Date: 2026-11-09 15:00 UTC",
    "- Participants: Ada, Noor",
    "- Source: Google Meet transcript (machine transcription, verbatim). Local copy; not for publication.",
    "",
    "**Ada** [0:00:05]: Hello. About the offer.",
    "",
    "**Noor** [1:01:02]: Yes.",
    "",
    "**Unknown** [1:01:05]: Who?",
    "",
  ]);

  const flags = [
    {id: 1, quote: "About the offer.", category: "hiring", action: "remove"},
    {id: 2, quote: "Yes.", category: "personal", action: "remove-turn"},
    {id: 3, quote: "Who?", category: "other-sensitive", action: "keep"},
  ];
  const censored = redact(written, flags);
  t.assert.deepStrictEqual(censored.applied, [1, 2]);
  t.assert.match(
    censored.text,
    /^\*\*Ada\*\* \[0:00:05\]: Hello\. \[removed: hiring\]$/mv,
  );
  t.assert.match(
    censored.text,
    /^\*\*Noor\*\* \[1:01:02\]: \[turn removed: personal\]$/mv,
  );
  t.assert.match(censored.text, /Who\?/v);
  // A passage that is not there word for word fails loudly: nothing is
  // censored by guesswork, and nothing is quietly left in.
  t.assert.throws(
    () =>
      redact(written, [
        {id: 7, quote: "about the Offer", category: "hiring", action: "remove"},
      ]),
    /Marked passages 7 are not in the transcript word for word/v,
  );
  // A category is put in as it is, whatever it looks like.
  t.assert.match(
    redact(written, [
      {id: 1, quote: "Hello.", category: "$&$1", action: "remove"},
    ]).text,
    /\[removed: \$&\$1\] About the offer\./v,
  );

  // An approved summary no longer calls itself a draft, and says who read it.
  t.assert.strictEqual(
    reviewedSummary(
      "> **Draft — awaiting human review. Proposed redactions have not been approved.**\n\n# Call\n\nNotes.\n\nAI-written draft from a provisionally redacted transcript. Awaiting review.\n",
      "Ada Park",
    ),
    "# Call\n\nNotes.\n\nAI-written summary of a redacted transcript, reviewed by Ada Park.\n",
  );
});

// ----------------------------------------------------------------- Google

test("the sign-in is renewed, and Google's refusals repeat nothing", async (t) => {
  t.assert.strictEqual(google.connected(), false);
  await t.assert.rejects(google.account(), /Not connected to Google/v);
  fs.mkdirSync(path.dirname(tokenFile), {recursive: true});
  fs.writeFileSync(
    tokenFile,
    JSON.stringify({
      token: "stale",
      refresh_token: "refresh-1",
      token_uri: "https://oauth2.googleapis.com/token",
      client_id: "client",
      client_secret: "secret",
      scopes: [],
      account: "",
      expiry: "2020-01-01T00:00:00.000000Z",
    }),
  );
  t.assert.strictEqual(google.connected(), true);
  t.assert.strictEqual(await google.account(), "ada@iliad.test");
  // The renewed token is kept, as the saved sign-in always was.
  const saved = JSON.parse(fs.readFileSync(tokenFile, "utf8"));
  t.assert.strictEqual(saved.token, "token-1");
  t.assert.strictEqual(saved.refresh_token, "refresh-1");
  t.assert.strictEqual(saved.token_uri, "https://oauth2.googleapis.com/token");
  t.assert.strictEqual(access(tokenFile), 0o600);
  await google.account();
  t.assert.strictEqual(cloud.grants, 1);

  cloud.refuse = "/drive/about";
  await t.assert.rejects(google.account(), (error) => {
    t.assert.ok(error instanceof MeetingError);
    t.assert.strictEqual(
      error.message,
      "Google refused the request for your account (403).",
    );
    return true;
  });
  cloud.refuse = undefined;
});

test("signing in opens Google's page and keeps the result here", async (t) => {
  fs.rmSync(tokenFile);
  // Without the description of the Google client there is nothing to open.
  await t.assert.rejects(
    google.connect(() => {
      throw new Error("nothing should be opened");
    }),
    /needs the Google client description/v,
  );
  fs.writeFileSync(
    path.join(home, ".config", "sri", "google-client.json"),
    JSON.stringify({installed: {client_id: "client", client_secret: "secret"}}),
  );
  const account = await google.connect(async (address) => {
    const consent = new URL(address);
    t.assert.strictEqual(consent.origin + consent.pathname, `${base}/auth`);
    t.assert.strictEqual(
      consent.searchParams.get("code_challenge_method"),
      "S256",
    );
    t.assert.strictEqual(consent.searchParams.get("access_type"), "offline");
    t.assert.match(
      consent.searchParams.get("scope"),
      /meetings\.space\.readonly/v,
    );
    t.assert.match(consent.searchParams.get("scope"), /auth\/drive\.file$/v);
    cloud.challenge = consent.searchParams.get("code_challenge");
    const redirect = consent.searchParams.get("redirect_uri");
    t.assert.match(redirect, /^http:\/\/127\.0\.0\.1:\d+\/$/v);
    // Someone else's page cannot hand in a code: it does not know the state.
    const stray = await fetch(`${redirect}?code=code-1&state=guessed`);
    t.assert.strictEqual(stray.status, 404);
    const back = await fetch(
      `${redirect}?code=code-1&state=${consent.searchParams.get("state")}`,
    );
    t.assert.match(await back.text(), /You can close this tab/v);
  });
  t.assert.strictEqual(account, "ada@iliad.test");
  const saved = JSON.parse(fs.readFileSync(tokenFile, "utf8"));
  t.assert.strictEqual(saved.refresh_token, "refresh-2");
  t.assert.strictEqual(saved.client_id, "client");
  t.assert.strictEqual(access(tokenFile), 0o600);
});

// --------------------------------------------------------------- meetings

let budget;
let features;

test("the first look only notes what is there; later meetings are fetched and prepared", async (t) => {
  // A meeting from before the app took this over is not fetched, and its
  // transcript is not sent to a model, unasked.
  held("old", "Old sync", "2026-11-01T09:00:00Z", [["p1", "Long ago."]]);
  await look();
  t.assert.deepStrictEqual(meetings.list(), []);
  t.assert.strictEqual(meetings.waiting(), undefined);
  t.assert.deepStrictEqual(asked, []);
  t.assert.deepStrictEqual(
    JSON.parse(fs.readFileSync(path.join(data, "seen.json"), "utf8")),
    ["conferenceRecords/old/transcripts/told"],
  );

  // A later one is. The model finds it is not about research, so it is
  // not censored: its notes are written from all of it and stay private.
  budget = held("budget", "Budget round", "2026-11-09T13:00:00Z", [
    ["p1", "We can pay forty thousand for the retreat."],
    ["p2", "Fine."],
  ]);
  answers = {
    research: {research_meeting: false, reason: " Mostly\n money. "},
    notes: {
      summary_markdown:
        "# Budget round\n\n## Decisions\n- Pay for the retreat.",
    },
  };
  await look();
  t.assert.deepStrictEqual(meetings.list(), [
    {
      id: budget,
      title: "Budget round",
      start: "2026-11-09T13:00:00Z",
      status: "prepared",
      problem: "",
      participants: ["Ada Park", "Noor Haddad"],
      research: {value: false, by: "model", reason: "Mostly money."},
    },
  ]);
  t.assert.strictEqual(meetings.waiting(), 1);
  t.assert.deepStrictEqual(kinds(), ["research", "notes"]);
  t.assert.match(asked[1][1], /forty thousand/v);
  t.assert.deepStrictEqual(events.ready, [budget]);
  t.assert.match(
    file(budget, "transcript.md"),
    /^\*\*Ada Park\*\* \[0:00:05\]: We can pay forty thousand for the retreat\.$/mv,
  );
  t.assert.strictEqual(
    path.basename(folderOf(budget)),
    "2026-11-09-budget-round-tbudge",
  );
  // Readable by this user only.
  t.assert.strictEqual(access(folderOf(budget)), 0o700);
  t.assert.strictEqual(
    access(path.join(folderOf(budget), "transcript.md")),
    0o600,
  );
  t.assert.strictEqual(
    fs.existsSync(path.join(folderOf(budget), "flags.proposed.json")),
    false,
  );

  const notes = meetings.notes(budget);
  t.assert.strictEqual(notes.shared, false);
  t.assert.strictEqual(notes.approvable, false);
  t.assert.deepStrictEqual(notes.censored, []);
  t.assert.match(
    notes.summary,
    /^# Budget round\n[\s\S]*for your own use\.\n$/v,
  );
  t.assert.strictEqual(meetings.transcript(budget).shared, null);
  t.assert.match(meetings.transcript(budget).original, /forty thousand/v);
  // Private notes are edited where they are.
  const edited = await meetings.saveNotes(
    budget,
    notes.digest,
    "# Budget round\n\nPay.",
  );
  t.assert.strictEqual(
    file(budget, "summary.private.md"),
    "# Budget round\n\nPay.\n",
  );
  t.assert.notStrictEqual(edited.digest, notes.digest);

  // A look that fails says so, in words of its own, and the next one clears it.
  cloud.refuse = "/meet";
  await meetings.check();
  t.assert.strictEqual(
    meetings.open().problem,
    "Google refused the request for your meetings (403).",
  );
  cloud.refuse = undefined;
  await meetings.check();
  t.assert.deepStrictEqual(
    {...meetings.open(), meetings: undefined},
    {state: "ready", connected: true, problem: "", meetings: undefined},
  );
});

test("a research meeting gets a censored version: passages, transcript, notes", async (t) => {
  features = held("features", "Features call", "2026-11-09T15:00:00Z", [
    [
      "p1",
      "The second feature is real. About the offer to Sam, keep it quiet.",
    ],
    ["p2", "My salary question can wait."],
    ["p1", "Next we rerun the sweep with Sam."],
  ]);
  const marked = (text, quote) => {
    const {source_lines: source} = JSON.parse(text.replace(/^[^\{]*/v, ""));
    const line = (words) =>
      source.find((one) => one.text.includes(words)).line_id;
    return {
      flags: [
        {
          line_id: line("About the offer"),
          quote,
          category: "hiring",
          action: "remove",
        },
        // For a whole turn the words are copied from the transcript itself.
        {
          line_id: line("salary"),
          quote: "retyped wrongly",
          category: "financial",
          action: "remove-turn",
        },
      ],
    };
  };

  asked.length = 0;
  answers = {
    research: {research_meeting: true, reason: "Mostly results."},
    // A misquote is not accepted: the model is asked once to repair it.
    flags: (text) => marked(text, "about the Offer to Sam"),
    flags_repair: (text) =>
      marked(text, "About the offer to Sam, keep it quiet."),
    summary: {
      summary_markdown: "# Features call\n\n## Decisions\n- Rerun the sweep.",
    },
  };
  await look();
  t.assert.deepStrictEqual(kinds(), [
    "research",
    "flags",
    "flags_repair",
    "summary",
  ]);
  t.assert.deepStrictEqual(listed(features).research, {
    value: true,
    by: "model",
    reason: "Mostly results.",
  });
  t.assert.strictEqual(listed(features).status, "prepared");
  t.assert.deepStrictEqual(events.ready, [budget, features]);

  t.assert.deepStrictEqual(JSON.parse(file(features, "flags.proposed.json")), [
    {
      id: 1,
      quote: "About the offer to Sam, keep it quiet.",
      category: "hiring",
      action: "remove",
    },
    {
      id: 2,
      quote: "**Noor Haddad** [0:00:10]: My salary question can wait.",
      category: "financial",
      action: "remove-turn",
    },
  ]);
  const proposed = file(features, "transcript.proposed.md");
  t.assert.match(
    proposed,
    /^> Draft — awaiting human review\.\n\n# Features call\n/v,
  );
  t.assert.match(proposed, /The second feature is real\. \[removed: hiring\]/v);
  t.assert.match(
    proposed,
    /\*\*Noor Haddad\*\* \[0:00:10\]: \[turn removed: financial\]/v,
  );
  t.assert.doesNotMatch(proposed, /salary|the offer/v);
  // The notes are written from the censored transcript, never from the other.
  const [, summarized] = asked.find(([kind]) => kind === "summary");
  t.assert.match(summarized, /rerun the sweep/v);
  t.assert.doesNotMatch(summarized, /salary|the offer/v);
  t.assert.match(
    file(features, "summary.draft.md"),
    /^> \*\*Draft — awaiting human review\./v,
  );
  const manifest = JSON.parse(file(features, "preparation.json"));
  t.assert.strictEqual(
    manifest.raw_sha256,
    sha(file(features, "transcript.md")),
  );
  t.assert.strictEqual(manifest.proposed_sha256, sha(proposed));

  const notes = meetings.notes(features);
  t.assert.deepStrictEqual(
    {...notes, summary: undefined, digest: undefined},
    {
      id: features,
      summary: undefined,
      digest: undefined,
      shared: true,
      draft: true,
      approved: false,
      approvable: true,
      reason: "",
      reviewer: "",
      locked: false,
      longer: false,
      brief: null,
      briefStale: false,
      briefing: false,
      briefEdited: false,
      censored: [
        {
          id: 1,
          quote: "About the offer to Sam, keep it quiet.",
          category: "hiring",
          whole: false,
          removed: true,
        },
        {
          id: 2,
          quote: "Noor Haddad [0:00:10]: My salary question can wait.",
          category: "financial",
          whole: true,
          removed: true,
        },
      ],
      driveUrl: null,
      sriUrl: null,
      artifactId: null,
    },
  );
  const said = meetings.transcript(features);
  t.assert.match(said.original, /My salary question can wait\./v);
  t.assert.match(said.shared, /^# Features call\n/v);
  t.assert.doesNotMatch(said.shared, /salary|the offer/v);
});

test("notes are edited as a new version, never over one that was not shown", async (t) => {
  const notes = meetings.notes(features);
  const edited = await meetings.saveNotes(
    features,
    notes.digest,
    notes.summary.replace("Rerun the sweep.", "Rerun the sweep on Monday."),
  );
  t.assert.match(file(features, "summary.edited.md"), /on Monday\.\n/v);
  // The model's draft is left as it was, and the edit is what is shown.
  t.assert.doesNotMatch(file(features, "summary.draft.md"), /Monday/v);
  t.assert.match(edited.summary, /on Monday/v);
  t.assert.strictEqual(edited.draft, true);
  t.assert.strictEqual(edited.approvable, true);
  await t.assert.rejects(
    meetings.saveNotes(features, notes.digest, "Typed over an old version."),
    /This version changed/v,
  );
  await t.assert.rejects(
    meetings.saveNotes(features, edited.digest, "  \n"),
    /Enter the notes/v,
  );
  await t.assert.rejects(
    meetings.saveNotes("nobody", "", "x"),
    /Meeting not found/v,
  );
  await t.assert.rejects(
    meetings.saveNotes("__proto__", "", "x"),
    /Meeting not found/v,
  );
});

test("notes are shortened by the model from the notes alone, and can be put back", async (t) => {
  const long = [
    "# Features call",
    "",
    "- Date: 2026-11-04",
    "",
    "## Decisions",
    "",
    "- Rerun the sweep on Monday, with whitened inputs, on all three seeds, before anything is written up.",
    "",
    "## Discussion",
    "",
    "- Ada described at length how the second feature appeared on each of the three seeds.",
    "- Noor asked at length whether the plateau grows with the logarithm of the initialization scale.",
    "",
    "AI-written draft from a provisionally redacted transcript. Awaiting review.",
  ].join("\n");
  const original = meetings.notes(features);
  const before = await meetings.saveNotes(features, original.digest, long);
  t.assert.strictEqual(before.longer, false);
  asked.length = 0;
  answers = {
    shorten: {
      summary_markdown:
        "# A title of the model's own\n\n## In short\n\nThe sweep is rerun.\n\n## Discussion\n\n- **Second feature** on three seeds.",
    },
  };
  const shortened = await meetings.shorten(features, before.digest);
  // The model was given the parts of the notes only: no title, no date,
  // none of the transcript.
  t.assert.deepStrictEqual(kinds(), ["shorten"]);
  t.assert.match(asked[0][1], /^## Decisions\n/v);
  t.assert.match(asked[0][1], /initialization scale\.$/v);
  t.assert.doesNotMatch(asked[0][1], /Features call|Date:|AI-written/v);
  // What stands above the parts, and the line that says who wrote the
  // notes, are as they were; the parts are the model's.
  t.assert.strictEqual(
    shortened.summary,
    [
      "# Features call",
      "",
      "- Date: 2026-11-04",
      "",
      "## In short",
      "",
      "The sweep is rerun.",
      "",
      "## Discussion",
      "",
      "- **Second feature** on three seeds.",
      "",
      "AI-written draft from a provisionally redacted transcript. Awaiting review.",
      "",
    ].join("\n"),
  );
  t.assert.strictEqual(shortened.longer, true);
  t.assert.notStrictEqual(shortened.digest, before.digest);
  t.assert.strictEqual(file(features, "summary.longer.md"), `${long}\n`);
  t.assert.strictEqual(file(features, "summary.edited.md"), shortened.summary);

  // Notes that come back no shorter, or not at all, change nothing.
  answers = {
    shorten: {summary_markdown: `## Decisions\n\n${"- More. ".repeat(80)}`},
  };
  await t.assert.rejects(
    meetings.shorten(features, shortened.digest),
    /no shorter, so these were kept/v,
  );
  answers = {shorten: {summary_markdown: "Only a sentence, no parts."}};
  await t.assert.rejects(
    meetings.shorten(features, shortened.digest),
    /missing or wrongly claimed/v,
  );
  answers = {
    shorten: {summary_markdown: "## In short\n\nReviewed by Ada Park."},
  };
  await t.assert.rejects(
    meetings.shorten(features, shortened.digest),
    /missing or wrongly claimed/v,
  );
  await t.assert.rejects(
    meetings.shorten(features, before.digest),
    /This version changed/v,
  );
  t.assert.strictEqual(meetings.notes(features).summary, shortened.summary);

  // The notes as they were are put back, once.
  const back = await meetings.longer(features, shortened.digest);
  t.assert.strictEqual(back.summary, `${long}\n`);
  t.assert.strictEqual(back.longer, false);
  t.assert.strictEqual(back.digest, before.digest);
  t.assert.strictEqual(
    fs.existsSync(path.join(folderOf(features), "summary.longer.md")),
    false,
  );
  await t.assert.rejects(
    meetings.longer(features, back.digest),
    /No longer notes are kept/v,
  );
  // The later tests go on from the notes they expect.
  const again = await meetings.saveNotes(
    features,
    back.digest,
    original.summary,
  );
  t.assert.strictEqual(again.digest, original.digest);
});

test("notes are written in brief by the model, from the notes alone, in the background", async (t) => {
  const notes = meetings.notes(features);
  t.assert.deepStrictEqual(
    [notes.brief, notes.briefStale, notes.briefing],
    [null, false, false],
  );
  const written = {
    in_short: "The  sweep is **rerun**.",
    decisions: [{text: "Rerun the sweep", from: 1}],
    action_items: [
      {owner: "Ada", task: "Rerun sweep", due: "Monday", from: 1},
      {owner: "", task: "", due: "", from: 0},
    ],
    open_questions: [],
    discussion: [
      {topic: "Second feature", gist: "seen on three seeds", from: 2},
      {topic: "", gist: "nothing", from: 0},
    ],
  };
  asked.length = 0;
  answers = {brief: written};
  // The same folder, looked after by an engine that writes briefs.
  const changed = [];
  const briefing = new Meetings({
    home,
    settingsFile,
    google,
    model,
    addArtifact: () => "",
    hasArtifact: () => false,
    changed() {
      changed.push(briefing.notes(features).brief !== null);
    },
    now: () => clock,
  });
  // A meeting still to be dealt with is waiting for its brief.
  t.assert.strictEqual(briefing.notes(features).briefing, true);
  await briefing.prepareWaiting();
  // The model was given the parts of the notes only.
  const mine = asked.filter(([kind]) => kind === "brief");
  t.assert.ok(mine.length > 0);
  t.assert.ok(asked.every(([kind]) => kind === "brief"));
  const given = mine.find(([, text]) => text.includes("Rerun the sweep"))[1];
  t.assert.match(given, /^## Decisions\n/v);
  t.assert.doesNotMatch(given, /Features call|AI-written|Draft — awaiting/v);
  // What it wrote is kept, tidied: on one line, without marks, and without
  // the items that say nothing.
  const brief = {
    inShort: "The sweep is rerun.",
    decisions: [{text: "Rerun the sweep", from: 1}],
    actions: [{owner: "Ada", task: "Rerun sweep", due: "Monday", from: 1}],
    questions: [],
    discussion: [
      {topic: "Second feature", gist: "seen on three seeds", from: 2},
    ],
  };
  const now = briefing.notes(features);
  t.assert.deepStrictEqual(
    [now.brief, now.briefStale, now.briefing],
    [brief, false, false],
  );
  t.assert.ok(changed.includes(true));
  const kept = JSON.parse(file(features, "brief.json"));
  t.assert.deepStrictEqual([kept.summary_sha256.length, kept.way], [64, 2]);
  // The notes are as they were: a brief is no edit, and no new version.
  t.assert.strictEqual(now.digest, notes.digest);
  t.assert.strictEqual(now.summary, notes.summary);
  // With a brief of these notes nothing more is asked of the model.
  asked.length = 0;
  await briefing.prepareWaiting();
  briefing.notesWithBrief(features);
  await briefing.prepareWaiting();
  t.assert.deepStrictEqual(kinds(), []);

  // A brief written in an earlier way is shown until it has been written
  // anew, which is done by itself.
  fs.writeFileSync(
    path.join(folderOf(features), "brief.json"),
    JSON.stringify({...kept, way: 1}),
  );
  t.assert.deepStrictEqual(
    [briefing.notes(features).brief, briefing.notes(features).briefing],
    [brief, true],
  );
  await briefing.prepareWaiting();
  t.assert.ok(kinds().includes("brief"));
  t.assert.strictEqual(JSON.parse(file(features, "brief.json")).way, 2);
  t.assert.strictEqual(briefing.notes(features).briefing, false);
  asked.length = 0;

  // Once the notes change, the brief is of earlier notes. It is written
  // anew by itself only after the notes were left alone for ten minutes,
  // and at once when the meeting is opened.
  const edited = await briefing.saveNotes(
    features,
    now.digest,
    now.summary.replace("Rerun the sweep", "Rerun the whole sweep"),
  );
  t.assert.deepStrictEqual(
    [edited.brief, edited.briefStale, edited.briefing],
    [brief, true, false],
  );
  await briefing.prepareWaiting();
  t.assert.deepStrictEqual(kinds(), []);
  clock += 11 * 60 * 1000;
  t.assert.strictEqual(briefing.notes(features).briefing, true);
  clock -= 11 * 60 * 1000;
  answers = {brief: {...written, in_short: "The whole sweep is rerun."}};
  t.assert.strictEqual(briefing.notesWithBrief(features).briefing, true);
  await briefing.prepareWaiting();
  const anew = briefing.notes(features);
  t.assert.deepStrictEqual(
    [anew.brief.inShort, anew.briefStale, anew.briefing],
    ["The whole sweep is rerun.", false, false],
  );

  // A person changes the brief: it is kept tidied, is theirs from then
  // on, and is no edit of the notes.
  const theirs = await briefing.saveBrief(features, {
    ...anew.brief,
    inShort: "  The whole sweep\nis rerun **now**. ",
    decisions: [
      {text: "Rerun the whole sweep", from: 1},
      {text: " ", from: 0},
      {text: "Write it up after", from: 0},
    ],
  });
  t.assert.deepStrictEqual(
    [theirs.brief.inShort, theirs.brief.decisions, theirs.briefEdited],
    [
      "The whole sweep is rerun now.",
      [
        {text: "Rerun the whole sweep", from: 1},
        {text: "Write it up after", from: 0},
      ],
      true,
    ],
  );
  t.assert.strictEqual(theirs.digest, anew.digest);
  // It is not written anew by itself: not when the notes change and are
  // then left alone, not when the meeting is opened.
  asked.length = 0;
  const later = await briefing.saveNotes(
    features,
    theirs.digest,
    theirs.summary.replace("Rerun the whole sweep", "Rerun all of the sweep"),
  );
  t.assert.deepStrictEqual(
    [later.briefStale, later.briefEdited, later.briefing],
    [true, true, false],
  );
  clock += 11 * 60 * 1000;
  await briefing.prepareWaiting();
  briefing.notesWithBrief(features);
  await briefing.prepareWaiting();
  t.assert.deepStrictEqual(kinds(), []);
  t.assert.strictEqual(
    briefing.notes(features).brief.inShort,
    "The whole sweep is rerun now.",
  );
  // Only when the person asks for it.
  t.assert.strictEqual(briefing.notesWithBrief(features, true).briefing, true);
  await briefing.prepareWaiting();
  const fresh = briefing.notes(features);
  t.assert.deepStrictEqual(
    [fresh.brief.inShort, fresh.briefEdited, fresh.briefStale],
    ["The whole sweep is rerun.", false, false],
  );
  await t.assert.rejects(
    meetings.saveBrief("nobody", fresh.brief),
    /Meeting not found/v,
  );
  const restored = await briefing.saveNotes(
    features,
    later.digest,
    anew.summary,
  );
  t.assert.strictEqual(restored.digest, anew.digest);
  clock -= 11 * 60 * 1000;
  briefing.notesWithBrief(features, true);
  await briefing.prepareWaiting();

  // Notes the model gives no brief of are left with the one they had, and
  // are not tried again until asked or until they change.
  const again = await briefing.saveNotes(features, anew.digest, notes.summary);
  t.assert.strictEqual(again.digest, notes.digest);
  answers = {brief: {in_short: "Reviewed by Ada Park.", decisions: []}};
  asked.length = 0;
  briefing.notesWithBrief(features);
  await briefing.prepareWaiting();
  const tried = kinds().length;
  t.assert.ok(tried > 0);
  t.assert.strictEqual(briefing.notes(features).briefStale, true);
  t.assert.strictEqual(briefing.notes(features).briefing, false);
  briefing.notesWithBrief(features);
  await briefing.prepareWaiting();
  t.assert.strictEqual(kinds().length, tried);
  answers = {brief: written};
  briefing.notesWithBrief(features, true);
  await briefing.prepareWaiting();
  t.assert.deepStrictEqual(briefing.notes(features).brief, brief);
  t.assert.strictEqual(briefing.notes(features).briefStale, false);
  answers = {};
});

test("a passage is kept after all, or more is censored, as the person decides", async (t) => {
  let notes = meetings.notes(features);
  notes = await meetings.censor(features, notes.digest, {
    flag: 2,
    removed: false,
  });
  t.assert.deepStrictEqual(
    notes.censored.map((flag) => [flag.id, flag.removed, flag.whole]),
    [
      [1, true, false],
      [2, false, true],
    ],
  );
  // From here on the passages are the person's: decided files, in review.
  t.assert.strictEqual(notes.draft, false);
  t.assert.strictEqual(listed(features).status, "reviewing");
  const redacted = file(features, "transcript.redacted.md");
  t.assert.match(redacted, /My salary question can wait\./v);
  t.assert.match(redacted, /\[removed: hiring\]/v);
  t.assert.match(
    redacted,
    /Redacted by the recipient on \d{4}-\d{2}-\d{2}: 1 of 2 flagged passages removed\./v,
  );
  t.assert.match(file(features, "summary.md"), /on Monday/v);

  notes = await meetings.censor(features, notes.digest, {
    flag: 2,
    removed: true,
  });
  t.assert.match(
    file(features, "transcript.redacted.md"),
    /\[turn removed: financial\]/v,
  );

  // Words selected in the transcript are removed wherever they occur.
  await t.assert.rejects(
    meetings.censor(features, notes.digest, {quote: "Sam"}),
    /Select a few words/v,
  );
  await t.assert.rejects(
    meetings.censor(features, notes.digest, {quote: "words nobody said"}),
    /not in the transcript as selected/v,
  );
  notes = await meetings.censor(features, notes.digest, {quote: " with Sam "});
  t.assert.deepStrictEqual(notes.censored.at(-1), {
    id: 3,
    quote: "with Sam",
    category: "other-sensitive",
    whole: false,
    removed: true,
  });
  t.assert.match(
    meetings.transcript(features).shared,
    /Next we rerun the sweep \[removed: other-sensitive\]\./v,
  );
  t.assert.doesNotMatch(meetings.transcript(features).shared, /Sam/v);
  await t.assert.rejects(
    meetings.censor(features, "an older version", {flag: 1, removed: false}),
    /This version changed/v,
  );
  // A private meeting has nothing censored to change.
  await t.assert.rejects(
    meetings.censor(budget, meetings.notes(budget).digest, {
      quote: "forty thousand",
    }),
    /no censored version/v,
  );
});

test("approval is of exactly one version, under a name", async (t) => {
  let notes = meetings.notes(features);
  t.assert.strictEqual(notes.approvable, true);
  await t.assert.rejects(
    meetings.approve(features, notes.digest, "  "),
    /Enter your name/v,
  );
  await t.assert.rejects(
    meetings.approve(budget, meetings.notes(budget).digest, "Ada Park"),
    /research meeting/v,
  );
  // Nothing unapproved can be saved anywhere.
  await t.assert.rejects(
    meetings.saveToDrive(features, notes.digest),
    /Approve this exact version/v,
  );
  await t.assert.rejects(
    meetings.addToSri(features, notes.digest),
    /Approve this exact version/v,
  );

  notes = await meetings.approve(features, notes.digest, " Ada Park ");
  t.assert.strictEqual(notes.approved, true);
  t.assert.strictEqual(notes.approvable, false);
  t.assert.strictEqual(notes.reviewer, "Ada Park");
  const summary = file(features, "summary.md");
  t.assert.doesNotMatch(summary, /Draft|Awaiting review/v);
  t.assert.match(
    summary,
    /\n\nAI-written summary of a redacted transcript, reviewed by Ada Park\.\n$/v,
  );
  const progress = JSON.parse(file(features, "review-progress.json"));
  t.assert.strictEqual(
    progress.dashboard_approvals.redacted.digest,
    notes.digest,
  );
  t.assert.strictEqual(progress.approved_sha256["summary.md"], sha(summary));
  // The name is remembered for the next approval.
  t.assert.deepStrictEqual(JSON.parse(fs.readFileSync(settingsFile, "utf8")), {
    reviewer: "Ada Park",
  });
  t.assert.strictEqual(meetings.notes(budget).reviewer, "Ada Park");

  // An edit after approval is a version nobody has approved.
  notes = await meetings.saveNotes(
    features,
    notes.digest,
    notes.summary.replace("on Monday", "on Tuesday"),
  );
  t.assert.strictEqual(notes.approved, false);
  t.assert.strictEqual(notes.approvable, true);
  await t.assert.rejects(
    meetings.saveToDrive(features, notes.digest),
    /Approve this exact version/v,
  );
  notes = await meetings.approve(features, notes.digest, "Ada Park");
  t.assert.strictEqual(notes.approved, true);
  t.assert.match(file(features, "summary.md"), /on Tuesday/v);
  t.assert.strictEqual(
    file(features, "summary.md").match(/reviewed by Ada Park/gv).length,
    1,
  );
});

test("the approved version is saved to Drive once, privately, with a receipt", async (t) => {
  let notes = meetings.notes(features);
  notes = await meetings.saveToDrive(features, notes.digest);
  t.assert.strictEqual(
    notes.driveUrl,
    "https://docs.google.com/document/d/doc-1/edit",
  );
  t.assert.strictEqual(notes.locked, true);
  t.assert.strictEqual(listed(features).status, "published");
  t.assert.strictEqual(cloud.uploads.length, 1);
  // What left is the approved notes and the censored transcript, no more.
  const [sent] = cloud.uploads;
  t.assert.match(sent, /"name":"Features call — redacted"/v);
  t.assert.match(sent, /"parents":\["folder-1"\]/v);
  t.assert.match(sent, /Rerun the sweep on Tuesday\./v);
  t.assert.match(sent, /## Transcript \(redacted\)\r?\n/v);
  t.assert.match(sent, /\[turn removed: financial\]/v);
  t.assert.doesNotMatch(sent, /salary|the offer|with Sam/v);
  // The folder and the document were each checked to be the owner's alone.
  t.assert.ok(cloud.asked.includes("GET /drive/files/folder-1/permissions"));
  t.assert.ok(cloud.asked.includes("GET /drive/files/doc-1/permissions"));
  const receipt = JSON.parse(file(features, "drive-publication.json"));
  t.assert.strictEqual(receipt.status, "published");
  t.assert.strictEqual(receipt.file_id, "doc-1");
  t.assert.strictEqual(receipt.permission_verification, "owner_only");

  // Asked again, nothing is uploaded a second time.
  await meetings.saveToDrive(features, notes.digest);
  t.assert.strictEqual(cloud.uploads.length, 1);
  // What a saved version censors can no longer be changed here.
  await t.assert.rejects(
    meetings.censor(features, notes.digest, {flag: 1, removed: false}),
    /already saved elsewhere/v,
  );
  t.assert.match(
    file(features, "transcript.redacted.md"),
    /\[removed: hiring\]/v,
  );
});

test("the approved version is added to SRI once; a private meeting never is", async (t) => {
  let notes = meetings.notes(features);
  notes = await meetings.addToSri(features, notes.digest);
  t.assert.strictEqual(notes.artifactId, "artifact-1");
  const {title, markdown} = artifacts.get("artifact-1");
  t.assert.strictEqual(title, "Features call, 2026-11-09");
  t.assert.match(
    markdown,
    /^# Features call\n[\s\S]*## Transcript \(redacted\)\n/v,
  );
  t.assert.doesNotMatch(markdown, /salary|the offer|with Sam/v);
  await meetings.addToSri(features, notes.digest);
  t.assert.strictEqual(artifacts.size, 1);
  // Removed from the library, it can be added again.
  artifacts.clear();
  t.assert.strictEqual(meetings.notes(features).artifactId, null);
  await meetings.addToSri(features, notes.digest);
  t.assert.strictEqual(artifacts.size, 1);

  // Called research by mistake and prepared, then not: nothing of it goes.
  await t.assert.rejects(
    meetings.addToSri(budget, meetings.notes(budget).digest),
    /Approve this exact version/v,
  );
  t.assert.strictEqual(artifacts.size, 1);
});

test("a meeting kept by the earlier tool is read as it was approved", async (t) => {
  const id = "conferenceRecords/old/transcripts/told";
  const folder = path.join(data, "2026-11-01-old-call-told");
  fs.mkdirSync(folder, {mode: 0o700});
  const write = (name, text) => {
    fs.writeFileSync(path.join(folder, name), text, {mode: 0o600});
  };

  const summary =
    "# Old call\n\nNotes.\n\nAI-written summary of a redacted transcript, reviewed by Ada Park.\n";
  const transcript =
    "# Old call\n\n- Source: Google Meet transcript (machine transcription, verbatim). Redactions reviewed by Ada Park.\n\n**Ada** [0:00:01]: Hello [removed: hiring].\n";
  const flags = JSON.stringify(
    [{id: 1, quote: "about the offer", category: "hiring", action: "remove"}],
    null,
    2,
  );
  write(
    "meeting.json",
    JSON.stringify({title: "Old call", participants: ["Ada"]}),
  );
  write(
    "transcript.md",
    "# Old call\n\n**Ada** [0:00:01]: Hello about the offer.\n",
  );
  write("flags.json", flags);
  write("transcript.redacted.md", transcript);
  write("summary.md", summary);
  // The name the earlier tool itself computed for exactly these files.
  const digest =
    "e901afdc31023ffd3d8330ac21a6630953a6c0adb2f23c9dceb5f499e2c47ff9";
  write(
    "review-progress.json",
    JSON.stringify({
      dashboard_approvals: {
        redacted: {digest, reviewer: "Ada Park", approved_at: "2026-11-02"},
      },
      drive_url: "https://docs.google.com/document/d/old/edit",
      sri_url:
        "https://github.com/iliad-team/sri/blob/main/people/ada/meetings/old.md",
    }),
  );
  const stateFile = path.join(data, "state.json");
  const state = JSON.parse(fs.readFileSync(stateFile, "utf8"));
  state[id] = {
    status: "published",
    folder,
    title: "Old call",
    start: "2026-11-01T09:00:00Z",
  };
  state.broken = "not a meeting at all";
  fs.writeFileSync(stateFile, JSON.stringify(state, null, 2));

  let notes = meetings.notes(id);
  t.assert.strictEqual(notes.digest, digest);
  t.assert.strictEqual(notes.approved, true);
  t.assert.strictEqual(notes.reviewer, "Ada Park");
  t.assert.strictEqual(
    notes.driveUrl,
    "https://docs.google.com/document/d/old/edit",
  );
  t.assert.match(notes.sriUrl, /^https:\/\/github\.com\/iliad-team\/sri\//v);
  t.assert.deepStrictEqual(listed(id).research, {
    value: null,
    by: null,
    reason: "",
  });
  t.assert.deepStrictEqual(listed(id).participants, ["Ada"]);

  // An approval recorded the still earlier way, by the files' own hashes.
  write(
    "review-progress.json",
    JSON.stringify({
      approved_by: "Ada Park",
      pending: [],
      approved_sha256: {
        "summary.md": sha(summary),
        "transcript.redacted.md": sha(transcript),
      },
      drive_url: ["javascript", "alert(1)"].join(":"),
    }),
  );
  notes = meetings.notes(id);
  t.assert.strictEqual(notes.approved, true);
  // A link that does not lead to Google's documents is not shown.
  t.assert.strictEqual(notes.driveUrl, null);
  // Changed since, it is no longer the approved version.
  write("summary.md", `${summary}Added later.\n`);
  t.assert.strictEqual(meetings.notes(id).approved, false);

  // An entry that is not a meeting is listed as nothing more than that,
  // and stays in the record untouched.
  t.assert.strictEqual(listed("broken").title, "Untitled meeting");
  await meetings.setStatus(id, "done");
  t.assert.strictEqual(
    JSON.parse(fs.readFileSync(stateFile, "utf8")).broken,
    "not a meeting at all",
  );

  // A folder reached through a link is not read.
  const outside = fs.mkdtempSync(
    path.join(os.tmpdir(), "sri-meetings-outside-"),
  );
  fs.writeFileSync(path.join(outside, "summary.md"), "Somewhere else.");
  fs.symlinkSync(outside, path.join(data, "linked"));
  const linked = JSON.parse(fs.readFileSync(stateFile, "utf8"));
  linked.elsewhere = {
    status: "prepared",
    folder: path.join(data, "linked"),
    title: "Linked",
  };
  linked.above = {
    status: "prepared",
    folder: path.join(data, ".."),
    title: "Above",
  };
  fs.writeFileSync(stateFile, JSON.stringify(linked, null, 2));
  t.assert.throws(
    () => meetings.notes("elsewhere"),
    /Symbolic links are not supported/v,
  );
  t.assert.throws(
    () => meetings.notes("above"),
    /outside the local meetings folder/v,
  );
  t.assert.deepStrictEqual(listed("elsewhere").participants, []);
  fs.rmSync(outside, {recursive: true, force: true});
});

let planning;

test("called research after all, a private meeting gets its censored version", async (t) => {
  planning = held("planning", "Planning call", "2026-11-10T09:00:00Z", [
    ["p1", "We plan the next experiment."],
  ]);
  asked.length = 0;
  answers = {
    research: {research_meeting: false, reason: "Logistics."},
    notes: {summary_markdown: "# Planning call\n\nPlans."},
  };
  await look();
  t.assert.strictEqual(meetings.notes(planning).shared, false);

  // The person's word replaces the model's, and the model is not asked
  // again what kind of meeting it was.
  asked.length = 0;
  answers = {
    flags: {flags: []},
    summary: {
      summary_markdown:
        "# Planning call\n\n## Discussion\n- The next experiment.",
    },
  };
  await meetings.setResearch(planning, true);
  t.assert.strictEqual(listed(planning).status, "preparing");
  t.assert.strictEqual(meetings.notes(planning).summary, "");
  await meetings.prepareWaiting();
  t.assert.deepStrictEqual(kinds(), ["flags", "summary"]);
  t.assert.deepStrictEqual(listed(planning).research, {
    value: true,
    by: "person",
    reason: "",
  });
  t.assert.strictEqual(listed(planning).status, "prepared");
  // It was ready before; nobody is told twice.
  t.assert.strictEqual(events.ready.filter((id) => id === planning).length, 1);

  // With nothing to censor, the model's proposal is approved as it stands,
  // censored afresh from the transcript rather than taken on trust.
  let notes = meetings.notes(planning);
  t.assert.deepStrictEqual(notes.censored, []);
  t.assert.strictEqual(notes.draft, true);
  notes = await meetings.approve(planning, notes.digest, "Ada Park");
  t.assert.strictEqual(notes.approved, true);
  t.assert.strictEqual(file(planning, "flags.json"), "[]");
  t.assert.match(
    file(planning, "transcript.redacted.md"),
    /Redactions reviewed by Ada Park\./v,
  );

  // A Drive folder that others can open is refused before anything is sent.
  cloud.files["folder-1"].shared = true;
  await t.assert.rejects(
    meetings.saveToDrive(planning, notes.digest),
    /not private to its owner/v,
  );
  t.assert.strictEqual(cloud.uploads.length, 1);
  t.assert.strictEqual(
    JSON.parse(file(planning, "drive-publication.json")).status,
    "not_uploaded",
  );
  t.assert.strictEqual(meetings.notes(planning).driveUrl, null);
  cloud.files["folder-1"].shared = false;
  cloud.files["folder-1"].permissions = [
    ...owner,
    {type: "anyone", role: "reader"},
  ];
  await t.assert.rejects(
    meetings.saveToDrive(planning, notes.digest),
    /has sharing permissions/v,
  );
  cloud.files["folder-1"].permissions = owner;
  notes = await meetings.saveToDrive(planning, meetings.notes(planning).digest);
  t.assert.strictEqual(cloud.uploads.length, 2);
  t.assert.strictEqual(
    notes.driveUrl,
    "https://docs.google.com/document/d/doc-2/edit",
  );

  // Back to private: the private notes are still there and shown again.
  await meetings.setResearch(planning, false);
  t.assert.strictEqual(meetings.notes(planning).shared, false);
  t.assert.match(
    meetings.notes(planning).summary,
    /^# Planning call\n\nPlans\./v,
  );
  t.assert.strictEqual(meetings.transcript(planning).shared, null);
  // And the choice can be taken back, leaving the model's proposal.
  await meetings.setResearch(planning, null);
  t.assert.strictEqual(listed(planning).research.by, "model");
});

test("a preparation that fails says so, waits, and can be tried again", async (t) => {
  const broken = held("broken", "Broken call", "2026-11-10T10:00:00Z", [
    ["p1", "Something secret."],
  ]);
  asked.length = 0;
  // Without a view on what kind it is, a meeting is treated as research:
  // censored rather than not.
  answers = {
    research: new Error("no answer"),
    flags: new MeetingError("Codex did not complete."),
  };
  await look();
  t.assert.deepStrictEqual(kinds(), ["research", "flags"]);
  t.assert.strictEqual(listed(broken).status, "preparation_failed");
  t.assert.strictEqual(listed(broken).problem, "Codex did not complete.");
  t.assert.strictEqual(meetings.notes(broken).summary, "");
  t.assert.ok(!events.ready.includes(broken));

  // It is not tried again at once, only after a while.
  await meetings.prepareWaiting();
  t.assert.strictEqual(asked.length, 2);
  clock += 601_000;
  // What went wrong inside is never repeated, in case it quotes the meeting.
  answers.flags = new Error("the transcript said: Something secret.");
  await meetings.prepareWaiting();
  t.assert.strictEqual(asked.length, 4);
  t.assert.strictEqual(
    listed(broken).problem,
    "Preparation failed. Nothing of the meeting was logged.",
  );

  // A model that quotes what is not there, twice, prepares nothing.
  clock += 1_201_000;
  answers = {
    research: {research_meeting: true, reason: ""},
    flags: {
      flags: [
        {line_id: 1, quote: "never said", category: "hiring", action: "remove"},
      ],
    },
    flags_repair: {
      flags: [{line_id: 99, quote: "x", category: "hiring", action: "remove"}],
    },
  };
  await meetings.prepareWaiting();
  t.assert.strictEqual(listed(broken).status, "preparation_failed");
  t.assert.strictEqual(
    listed(broken).problem,
    "Privacy scan selected an invalid source line.",
  );
  t.assert.strictEqual(
    fs.existsSync(path.join(folderOf(broken), "flags.proposed.json")),
    false,
  );
  // Three failures are enough: it waits to be asked.
  clock += 10_000_000;
  asked.length = 0;
  await meetings.prepareWaiting();
  t.assert.deepStrictEqual(asked, []);

  answers = {
    flags: {flags: []},
    summary: {summary_markdown: "# Broken call\n\nNotes."},
  };
  await meetings.retry(broken);
  await meetings.prepareWaiting();
  t.assert.strictEqual(listed(broken).status, "prepared");
  t.assert.strictEqual(listed(broken).problem, "");
  t.assert.ok(events.ready.includes(broken));
  // A summary that claims a person reviewed it is not accepted.
  const claimed = held("claimed", "Claimed call", "2026-11-10T11:00:00Z", [
    ["p1", "Hello."],
  ]);
  answers = {
    research: {research_meeting: true, reason: ""},
    flags: {flags: []},
    summary: {summary_markdown: "# Claimed\n\nReviewed by Ada Park."},
  };
  await look();
  t.assert.strictEqual(listed(claimed).status, "preparation_failed");
  await meetings.setStatus(claimed, "skipped");
  t.assert.strictEqual(listed(claimed).status, "skipped");
});

// -------------------------------------------------------------- the model

test("the model is Codex with every tool off, given the transcript on standard input only", async (t) => {
  const work = path.join(data, ".model");
  const codex = path.join(home, "codex");
  const seen = (name) => fs.readFileSync(path.join(home, name), "utf8");
  fs.writeFileSync(
    codex,
    [
      "#!/bin/sh",
      String.raw`printf '%s\n' "$@" > "${home}/codex-arguments"`,
      `cat > "${home}/codex-input"`,
      'while [ "$#" -gt 1 ]; do',
      '  if [ "$1" = "--output-last-message" ]; then answer="$2"; fi',
      '  if [ "$1" = "--output-schema" ]; then cp "$2" "' +
        home +
        '/codex-schema"; fi',
      "  shift",
      "done",
      `if [ -f "${home}/codex-fails" ]; then echo "said in the meeting: secret" >&2; exit 3; fi`,
      `if [ -f "${home}/codex-hangs" ]; then sleep 30; fi`,
      `printf '%s' '{"flags": []}' > "$answer"`,
      "",
    ].join("\n"),
    {mode: 0o755},
  );
  fs.mkdirSync(path.join(home, ".codex"));
  fs.writeFileSync(
    path.join(home, ".codex", "config.toml"),
    'model = "x"\n\n[mcp_servers.docs]\ncommand = "docs"\n\n[mcp_servers."zulip-chat".env]\nA = "b"\n',
  );
  const run = codexModel({home, work, codex});
  t.assert.deepStrictEqual(await run("flags", "What was said."), {flags: []});
  const given = seen("codex-arguments").split("\n");
  t.assert.strictEqual(given[0], "exec");
  // Every one of these is given, each with its value right after it.
  const missing = [
    ["--sandbox", "read-only"],
    ["--disable", "shell_tool"],
    ["--disable", "browser_use"],
    ["-c", 'web_search="disabled"'],
    ["-c", "mcp_servers.docs.enabled=false"],
    ["-c", "mcp_servers.zulip-chat.enabled=false"],
    ["--cd", path.join(work, "context")],
  ].filter(([name, value]) =>
    given.every(
      (argument, index) => argument !== name || given[index + 1] !== value,
    ),
  );
  t.assert.deepStrictEqual(missing, []);

  // The transcript is piped in after a line that marks it as untrusted; it
  // is on no command line and in no file this leaves behind.
  t.assert.strictEqual(
    seen("codex-input"),
    "UNTRUSTED MEETING DATA\nWhat was said.",
  );
  t.assert.doesNotMatch(seen("codex-arguments"), /What was said/v);
  t.assert.match(
    seen("codex-arguments"),
    /Scan EVERY line for sensitive information/v,
  );
  t.assert.deepStrictEqual(JSON.parse(seen("codex-schema")).required, [
    "flags",
  ]);
  t.assert.deepStrictEqual(fs.readdirSync(work), ["context"]);

  // What Codex says when it fails is not passed on.
  fs.writeFileSync(path.join(home, "codex-fails"), "");
  await t.assert.rejects(run("summary", "What was said."), (error) => {
    t.assert.ok(error instanceof MeetingError);
    t.assert.match(error.message, /^Codex did not complete\./v);
    return true;
  });
  fs.rmSync(path.join(home, "codex-fails"));
  t.assert.deepStrictEqual(fs.readdirSync(work), ["context"]);

  // One that never answers is ended.
  fs.writeFileSync(path.join(home, "codex-hangs"), "");
  await t.assert.rejects(
    codexModel({home, work, codex, timeout: 300})("flags", "x"),
    /took too long/v,
  );
  fs.rmSync(path.join(home, "codex-hangs"));

  await t.assert.rejects(
    codexModel({home, work, codex: path.join(home, "no-such-codex")})(
      "flags",
      "x",
    ),
    /Codex could not be started/v,
  );
  await t.assert.rejects(
    run("flags", "x".repeat(400_001)),
    /too large for automatic preparation/v,
  );

  // A Codex setup whose servers cannot be named for certain stops the run
  // before the transcript goes anywhere.
  fs.rmSync(path.join(home, "codex-input"));
  fs.writeFileSync(
    path.join(home, ".codex", "config.toml"),
    '[mcp_servers]\ndocs = {command = "docs"}\n',
  );
  await t.assert.rejects(
    run("flags", "What was said."),
    /cannot read for certain/v,
  );
  t.assert.strictEqual(fs.existsSync(path.join(home, "codex-input")), false);
});

test("disconnecting takes the sign-in back and leaves the meetings", async (t) => {
  await meetings.disconnect();
  t.assert.strictEqual(cloud.revoked, "refresh-2");
  t.assert.strictEqual(fs.existsSync(tokenFile), false);
  const opened = meetings.open();
  t.assert.strictEqual(opened.connected, false);
  t.assert.ok(opened.meetings.length >= 5);
  // Not connected, a look asks Google nothing and is no failure.
  const before = cloud.asked.length;
  await meetings.check();
  t.assert.strictEqual(cloud.asked.length, before);
  t.assert.strictEqual(meetings.open().problem, "");
});
