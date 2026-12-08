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

- **Command** is the start page: a command line (Cmd/Ctrl+K), a button for
  each panel, the sprint's timeline, and what was touched last. The command
  line searches everything and runs commands; typing words nothing matches
  offers to ask them as a question or to start a project with that name.
- **Questions** are what the research is built around: a short title, a
  statement, who asked, and links to the Zulip threads the question came out
  of. In the list a question opens only as far as its statement; **Details**
  leads to its own page, where the statement, the threads and each answer are
  set out in labelled blocks. A question is open until it goes out in a
  bundle, to Anthropic or to our swarm, and sent until an answer is posted.
  **Bundle open questions** copies the chosen questions as text and marks
  them sent; SRI itself sends nothing.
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
  "Covered: ..." becomes a block named Covered) and optionally the artifact
  that holds the full answer. The Answers panel lists them one to a line,
  counted and filtered by verdict. A new library starts with three sample
  pairs from the list (`app/main/sri-samples.ts`).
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
  PDFs, images and plain text open inside the app, in a web view that shares
  nothing with the Zulip side; other kinds open in the system's program for
  them. Inside the code and the library file they are still called papers.
  The papers that answers link to are listed apart, under "Papers of
  answers": removing one takes "Read the paper" off its answer, and its
  Remove says so before it goes ahead.
  Each artifact is **self-made** or **context** (someone else's work kept
  for reference) once the person says which: the list asks "Self-made?" on
  each one that has neither, shows the choice as a chip, and can be narrowed
  to either kind. It is also among an artifact's details. Notes the app
  wrote itself, such as a meeting's, are self-made from the start.
- A link to a Zulip conversation, anywhere in a project's notes or
  description or in a question or answer, is shown by its channel and topic
  and opens that conversation on the Zulip side. Notes are text with live
  links until clicked, then a box to type in.
- The bar also counts down to one event ("Group retreat in 10 days") and to
  the end of the sprint ("23 days left until the end of the sprint"). A new
  library starts with that sample event and sprint, dated from the day it is
  first opened, so there is something to see; click either to change the
  names and dates, or empty a name to show nothing. The × hides the event's
  notice until the schedule is next changed.
- The **Command panel style** box at the bottom of SRI's left column switches
  to a starship-console look. It changes colours, shapes and type only (the
  last section of `sri.css`) and is remembered on this computer.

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
