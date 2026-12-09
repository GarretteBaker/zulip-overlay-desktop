# Development Setup

This is a guide to running the Zulip desktop app from source,
in order to contribute to developing it.

## Prerequisites

To build and run the app from source, you'll need the following:

- [Git](http://git-scm.com/book/en/v2/Getting-Started-Installing-Git)
  - Use our [Git Guide](https://zulip.readthedocs.io/en/latest/git/setup.html) to get started with Git and GitHub.
- [Node.js](https://nodejs.org) (latest LTS version)
- [pnpm](https://pnpm.io/installation)
- [Python](https://www.python.org/downloads/)
- A C++ compiler

### Ubuntu/Linux and other Debian-based distributions

On a system running Debian, Ubuntu, or another Debian-based Linux
distribution, you can install all dependencies through the package
manager (see [here][node-debian] for more on the first command):

```sh
$ curl -sL https://deb.nodesource.com/setup_24.x | sudo -E bash -
$ sudo apt install git nodejs python build-essential
$ corepack enable
```

[node-debian]: https://nodejs.org/en/download/package-manager/#debian-and-ubuntu-based-linux-distributions

### MacOS

On a system running MacOS, you can refer to [official nodejs docs][node-mac] to
install nodejs. To ensure Node.js has been installed, run `node -v` in terminal to know your node version.

[node-mac]: https://nodejs.org/en/download/package-manager/#macos

### Windows

- Download Node.js for Windows and install it. You can refer to the official docs [here][node-windows] to do so. To ensure Node.js has been installed, run `node -v` in Git Bash to know your node version.

[node-windows]: https://nodejs.org/en/download/package-manager/#windows

- Also, install Windows-Build-Tools to compile native node modules by using
  ```sh
  $ npm install --global windows-build-tools
  ```

## Download, build, and run

Clone the source locally:

```sh
$ git clone https://github.com/zulip/zulip-desktop
$ cd zulip-desktop
```

Install project dependencies:

```sh
$ pnpm install
```

Start the app:

```sh
$ node --run dev
```

Run tests:

```sh
$ node --run test
```

## SRI workspace

The bar across the top of the window switches between **Zulip** and **SRI**.
SRI is a research workspace kept on this computer: it needs no Zulip account
and sends nothing to the overlay service. Its code is in
`app/renderer/js/pages/sri.ts` (what the page does), `sri-views.ts` (what it
looks like), `app/renderer/css/sri.css`, and `app/main/sri-store.ts` (where
it is kept).

- **Overview** is the start page, kept to three short lists: what waits
  for the person (meetings to look at, artifacts not yet marked, questions
  not sent, next steps open; a kind with nothing waiting is left out), what
  is coming up, and what was touched last. It repeats no panel: the column
  beside it already says how much each holds. Above every page is a command
  line (Cmd/Ctrl+K) that searches everything and runs commands; typing words
  nothing matches offers to ask them as a question or to start a project
  with that name.
- **Questions & answers** is one panel, because a question and its answers
  are read together. A question is what the research is built around: a
  short title, a statement, who asked, and links to the Zulip threads it
  came out of. The list holds every question, newest first, and can be
  narrowed to the open, the sent or the answered; each says where it stands
  and, once answered, by whom and with what verdict. In the list a question
  opens only as far as its statement; **Details** leads to its own page,
  where the statement, the threads and each answer are set out in labelled
  blocks. A question is open until it goes out in a bundle, to Anthropic or
  to our swarm, and sent until an answer is posted. **Bundle open
  questions** copies the chosen questions as text and marks them sent; SRI
  itself sends nothing.
- A question can be made **from a Zulip message**: "→ SRI question" in the
  message's ⋯ menu (overlay feature F8, desktop app only) hands the message
  to SRI, which comes up with a dialog holding the question to look over:
  title and statement in the message's own words, who posted it, and a link
  back to it. Nothing is added until "Add question". Where Muse answers, the
  overlay also asks it to phrase the message as a question; its wording
  arrives a minute or two later and replaces only the fields that were not
  changed meanwhile, and "asked by" then says "phrased by Muse". The message
  comes through the main process, which takes it only from a Zulip page of
  the overlay's organization (`sri-question-from-post`).
- **Answers** are posted from a question's page, with who gave them, a
  verdict in the words of Iliad's question list, key points (a line
  "Covered: ..." becomes a block named Covered) and optionally a file that
  holds the full answer, attached in the answer's dialog and read from the
  question's page. That file is the answer's own and no artifact: it is
  not listed in My artifacts, is not chosen from them, and goes when it is
  taken off its answer or the answer is deleted (`ofAnswer` in
  `app/common/sri.ts`; the end of `SriStore.act`). Libraries from when an
  answer named an artifact are put right by `SriStore.adoptAnswerFiles`. Among the answered questions the list counts
  the verdicts, and a count narrows the list to that verdict. A new library
  starts with three sample pairs from the list (`app/main/sri-samples.ts`).
- An answer a model wrote (from Anthropic or the swarm) stands on a peach
  ground with a peach edge, and "unverified model output" and the answerer's
  name in the list are set in the same tone; an answer written here keeps
  the plain card. The tone has dark-scheme values. The command panel look
  uses peach for other things, so there a model's answer has a dashed line
  around it instead. Questions carry no such mark yet: "asked by" is free
  text.
- **Meetings** are the app's own: it fetches Google Meet transcripts,
  has a model prepare them, and takes them through review, all in the main
  process (`app/main/sri-meetings*.ts`). There is no separate tool, service
  or background job. Meetings are kept under `~/.local/share/sri/meetings`,
  one folder a meeting, readable by this user only, in the file layout they
  always had there (it is listed at the top of `sri-meetings.ts`), so
  meetings from before the app took this over stay readable.
  - **Google.** The sign-in is in `~/.config/sri/meet-token.json`; signing
    in anew needs the client description in
    `~/.config/sri/google-client.json`. While the app is open it looks for
    finished transcripts every two minutes. The first look ever only notes
    what is there (`seen.json`); only later transcripts are fetched. Without
    Google the meetings already here are still listed.
  - **Preparation** runs the signed-in `codex` command, as before, with a
    read-only sandbox, every tool and MCP server switched off, and the
    transcript on standard input only. The model first proposes whether it
    was a **research meeting**. A research meeting gets a censored version:
    passages to remove (each checked to be in the transcript word for word,
    with one repair attempt), the transcript without them, and notes written
    from that censored transcript only. Any other meeting gets notes from
    the whole transcript, which stay private. A failure is said on the
    meeting's page, tried again after a while, three times at most, and can
    be retried by hand. A notification says when a new meeting is ready,
    naming who and when, never the title.
  - **Research or not** is the person's choice, made in the list or on the
    meeting's page; until then the model's proposal is shown as "suggested".
    Choosing the same again takes the choice back. A meeting that lacks what
    its kind needs is prepared for it.
  - **Notes** are formatted text that is itself typed into: there is no edit
    mode and no Save. What stands on the page is read back as Markdown and
    saved a moment after typing stops and on leaving the notes; a click in
    and out sends nothing. Each line remembers the marks it began with
    ("## ", "> "), and bold words are the only thing inside a line that is
    not plain text. A Markdown table is shown as a table whose cells are
    typed into; Enter starts a row below, Tab moves between cells, a row
    left empty is not kept, and only a changed row is written anew.
  - **Long notes are folded.** Every heading has a mark that folds the
    lines under it, up to the next heading. Open questions and Discussion
    start folded, each saying how many lines it holds, and so do the lines
    under the title when they only say what the page says already (date,
    participants, source). What the person folds or unfolds is remembered
    while the app is open. Folding only puts lines out of sight
    (`foldSections` in `sri-views.ts`): they stay on the page, so typing
    saves all of the notes, and looking for words unfolds everything. Lines
    are kept to a width that is easy to read, with air between one point
    and the next.
  - **Shorten** has the model write a meeting's notes again so that they
    can be read in a minute (`Meetings.shorten`). The model is given the
    parts of the notes only, never the transcript; what stands above the
    first part and the line that says who wrote the notes stay as they
    are. It is an edit like any other, so an approval no longer covers the
    notes. The notes as they were are kept beside them
    (`summary.longer.md`) and **Put the longer notes back** restores them.
    Notes that come back no shorter, or without parts, change nothing.
  - **What the model is asked for** (`shape` in `sri-meetings-prepare.ts`):
    a part "In short" of two or three sentences first, then Decisions,
    Action items, Open questions and Discussion, each a list of at most five
    points of one sentence, those of Discussion beginning with a few words
    in bold that name what the point is about. This holds for meetings
    prepared from now on and for notes that are shortened; other notes that
    are already here stay as they are.
  - **Transcript** is the other side of a meeting's page: as shared, with a
    mark where a passage was taken out, or as said. For a research meeting
    each marked passage can be kept after all or removed again, and words
    selected in the shared transcript can be censored, wherever they occur.
  - **Approval** is of exactly one version (notes, censored transcript and
    what is censored), under a name. Any later change is a version nobody
    has approved. Only an approved version of a research meeting can be
    saved: to the person's own Google Drive, as a document checked to be
    theirs alone, with a receipt kept from before the upload; or to My
    artifacts as a Markdown document. Once saved, what it censors can no
    longer be changed.
  - **A meeting opens on its brief**, which the model writes from the notes
    alone, never from the transcript (`briefOf` in
    `sri-meetings-prepare.ts`, `SriBrief` in `app/common/sri.ts`): what the
    meeting came to in a sentence or two, then decisions, action items and
    open questions in a few words each, and each discussion point as what
    it is about and what was said. The brief has one item for every point
    of the notes: it is short because each is said in few words, not
    because points are dropped. On the page every part is a heading over a
    rule and every point a line ruled off from the next, so that none runs
    into another; points that stand alone on their line are numbered. A
    click on a point shows the point of the notes it was taken from. A
    change to what the model is asked for is given a new number (`briefWay`)
    and the briefs that are already there are then written anew. The brief is kept beside the notes
    (`brief.json`, with the hash of the notes it is of) and is no version
    of them: writing it changes neither the notes nor an approval, and it
    is never saved anywhere else. It is written in the background, one
    meeting after another, for every meeting still to be dealt with and
    for any meeting that is opened; a brief of notes that have since
    changed says so and is written anew when the meeting is next opened,
    or by itself once the notes have been left alone for ten minutes.
    The written brief is typed into where it stands: every piece of it is
    a box of its own, Enter starts a point under the caret's, a point
    emptied of its words is gone, and what stands on the page is read back
    (`readBrief`) and kept when a piece is left (`Meetings.saveBrief`).
    A brief a person changed is theirs: it is not written anew by itself,
    whatever happens to the notes, only when they ask, and the notes are
    not touched by it. The mark at the end of a point shows the point of
    the notes under it.
    Until a brief is there, the page shows the notes themselves cut down
    (`briefParts` in `sri-views.ts`): one line a point, cut off at the end
    of the line and shown whole when clicked, open questions and the
    discussion a heading and a count until opened. Nothing is typed into
    the brief. **Notes** is the notes in full, to read and to type into,
    and **Transcript** what was said.
  - **A meeting's page** is its notes and little else, so that it can be
    taken in at a glance: one line above them says which kind of meeting it
    is (what either kind means is said when its choice is pointed at), one
    line below them says how many passages are censored and opens into the
    list, and one row at the foot holds what there is to do: approve, then
    save, and Done or Skip. The lines in which the notes say that they are a
    draft or that a model wrote them are set small; they stay part of the
    notes.
  - The count beside "Meetings" is the meetings not yet saved, done or
    skipped.
- **Finding words** on the page that is open: ⌘F or Ctrl+F shows a small
  bar in the top bar (`sri-find.ts`); Enter and Shift+Enter, or ⌘G and
  ⇧⌘G, go from match to match, Esc closes it. Matches are marked with
  highlights laid over the page (the CSS Custom Highlight API), never by
  changing the page, so notes being typed into are read back unchanged. A
  match may run across bold words but not across lines, and case and the
  amount of blank space do not matter. An artifact is read in a page of its
  own, which the main process asks to do the finding (the window's code
  runs apart from the page and cannot reach into it); keys pressed while
  that page has the focus are handed back to the bar. The page that shows a
  PDF cannot find words, and the bar says so.
- **My projects** group artifacts, next steps, questions and notes. Notes are
  saved as they are typed.
- **My artifacts** holds papers, notes, data and figures (PDF, Markdown,
  text, TeX, notebooks, CSV, JSON, PNG, JPEG), uploaded or dropped on the
  page. SRI keeps its own copy, so the original can be moved or deleted.
  Inside the code and the library file they are still called papers.
  The panel is a table of files in two groups, **Self-made** and **Context**
  (someone else's work kept for reference); any that are neither yet stand
  above them, each asking which it is. Notes the app wrote itself, such as a
  meeting's, are self-made from the start.
  Each artifact has a page of its own, which says what it is before the
  file is opened: its name, a description in the person's words (typed into
  where it is read, saved when the box is left), and under Details whether
  it is self-made or context, its project and its tags. Artifacts and
  answers know nothing of each other.
  Nothing about an artifact is changed anywhere else; Remove is there
  too. A change to the name,
  the project or the tags does not draw the page afresh (`changeArtifact` in
  `sri.ts`), so the box clicked into next keeps the caret.
  **Open** on that page shows a PDF, an image or plain text on a page of
  its own, in a web view that shares nothing with the Zulip side; other
  kinds have only **Open in its default app**. Back leads from the file to
  the artifact's page, and from there to where it was opened from.
- A link to a Zulip conversation, anywhere in a project's notes or
  description or in a question or answer, is shown by its channel and topic
  and opens that conversation on the Zulip side. Notes are text with live
  links until clicked, then a box to type in.
- **Events** lists what is coming up (a retreat, a deadline), nearest first,
  the sprint as a line with the events marked on it, and what is past. An
  event has a page of its own: when and where it is, and details typed into
  where they are read (the plan, who is coming, links to Zulip threads),
  saved when the box is left. Its name, days and place are changed with
  Edit. Older libraries kept one event inside the schedule;
  `SriStore.seedSchedule` moves it into the list.
- The bar also counts down to the nearest event ("Group retreat in 10
  days") and to the end of the sprint ("23 days left until the end of the
  sprint"). A new library starts with that sample event and sprint, dated
  from the day it is first opened, so there is something to see. A click on
  the event's notice shows the event's page; a click on the sprint changes
  its name and dates. The × hides that event's notice, which makes way for
  the next event's, until the event is next changed.
- The **Command panel style** box at the bottom of SRI's left column switches
  to a starship-console look. It changes colours, shapes and type only (the
  last section of `sri.css`) and is remembered on this computer. The box is
  at the same place in both looks, so a second click on the same spot
  switches back; the numbers that make it so are explained at `.sri-skin`.

To do:

- Back and forward through the places visited, as in a browser: buttons, the
  usual keys, and a history that also covers going to the Zulip side and
  coming back. For now there is only **Back**, on a question's page and in
  the reader, which returns to where that page was opened from.
- An answer names one artifact; the pages of Iliad's list give a paper as
  both PDF and LaTeX.

Paper copies and `library.json` live in the `sri` directory under Electron's
user-data directory. Keep this directory when backing up or migrating the
library. There is no cloud synchronization.

Run the SRI storage and page tests with `node --run test-sri`. They use
temporary libraries and a stand-in page, independently of your signed-in
desktop app.

## How to contribute?

Feel free to fork this repository, test it locally and then report any bugs
you find in the [issue tracker](https://github.com/zulip/zulip-desktop/issues).

You can read more about making contributions in our [Contributing Guide](./CONTRIBUTING.md).

## Making a release

To package the app into an installer:

```sh
node --run dist
```

This command will produce distributable packages or installers for the
operating system you're running on:

- on Windows, a .7z nsis file and a .exe WebSetup file
- on macOS, a `.dmg` file
- on Linux, a plain `.zip` file as well as a `.deb` file, `.snap` file and an
  `AppImage` file.

To generate all three types of files, you will need all three operating
systems.

The output distributable packages appear in the `dist/` directory.
