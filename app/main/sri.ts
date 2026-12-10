import {shell} from "electron/common";
import {
  type BrowserWindow,
  type IpcMainInvokeEvent,
  Notification,
  app,
  dialog,
  session,
  webContents,
} from "electron/main";
import os from "node:os";
import path from "node:path";

import {z} from "zod";

import {isOverlayUrl} from "../common/overlay-config.ts";
import {sriBriefSchema, sriQuestionDraftSchema} from "../common/sri.ts";

import {Google} from "./sri-meetings-google.ts";
import {codexModel, stopModels} from "./sri-meetings-prepare.ts";
import {Meetings} from "./sri-meetings.ts";
import {SriStore, sriExtensions} from "./sri-store.ts";
import {ipcMain, send} from "./typed-ipc-main.ts";

export function registerSri(window: BrowserWindow): void {
  const store = new SriStore(path.join(app.getPath("userData"), "sri"));
  const authorize = (event: IpcMainInvokeEvent): void => {
    if (
      event.sender !== window.webContents ||
      event.senderFrame !== window.webContents.mainFrame
    ) {
      throw new Error("SRI is only available to the desktop workspace.");
    }
  };

  ipcMain.handle("sri-read", (event) => {
    authorize(event);
    store.seedSchedule();
    store.adoptAnswerFiles();
    return store.seedSamples();
  });
  ipcMain.handle("sri-action", (event, action) => {
    authorize(event);
    return store.act(action);
  });
  ipcMain.handle("sri-import", async (event, paths, projectId, forAnswer) => {
    authorize(event);
    let files = z.array(z.string()).max(100).parse(paths);
    const project = z.uuid().nullable().parse(projectId);
    const ofAnswer = z.boolean().optional().parse(forAnswer) ?? false;
    if (files.length === 0) {
      const result = await dialog.showOpenDialog(window, {
        title: ofAnswer
          ? "Attach a file to the answer"
          : "Add artifacts to SRI",
        properties: ofAnswer ? ["openFile"] : ["openFile", "multiSelections"],
        filters: [
          {
            name: "Artifacts",
            extensions: sriExtensions.map((extension) => extension.slice(1)),
          },
        ],
      });
      if (result.canceled) {
        return store.read();
      }

      files = result.filePaths;
    }

    return store.importFiles(
      ofAnswer ? files.slice(0, 1) : files,
      project,
      ofAnswer,
    );
  });
  // Where the window can show this artifact itself, or null if it cannot.
  ipcMain.handle("sri-view", (event, id) => {
    authorize(event);
    const paperId = z.uuid().parse(id);
    const url = store.viewUrl(paperId);
    if (url === undefined) {
      return null;
    }

    store.markOpened(paperId);
    return url;
  });
  ipcMain.handle("sri-open", async (event, id) => {
    authorize(event);
    const paperId = z.uuid().parse(id);
    const error = await shell.openPath(store.paperPath(paperId));
    if (error !== "") {
      throw new Error(error);
    }

    return store.markOpened(paperId);
  });

  // A Zulip message to make a question of comes from the overlay's script
  // in a Zulip page, and from nowhere else. It is checked and handed to the
  // window, where the person decides what becomes of it.
  ipcMain.handle("sri-question-from-post", (event, draft) => {
    if (!isOverlayUrl(event.senderFrame?.url ?? "")) {
      throw new Error("Only a Zulip page of the overlay may do this.");
    }

    if (!window.isDestroyed()) {
      send(
        window.webContents,
        "sri-draft-question",
        sriQuestionDraftSchema.parse(draft),
      );
    }
  });

  // An artifact is read in a page of its own, which gets the keys pressed
  // while it has the focus. Those for finding words are handed back to the
  // window, whose find bar asks that page to do the finding.
  const reader = session.fromPartition("sri-reader");
  app.on("web-contents-created", (_event, contents) => {
    if (contents.getType() === "webview" && contents.session === reader) {
      contents.on("before-input-event", (event, input) => {
        const key = input.key.toLowerCase();
        if (
          input.type === "keyDown" &&
          (input.meta || input.control) &&
          !input.alt &&
          (key === "f" || key === "g") &&
          !window.isDestroyed()
        ) {
          event.preventDefault();
          send(
            window.webContents,
            "sri-find",
            key === "f" ? "open" : input.shift ? "previous" : "next",
          );
        }
      });
      contents.on("found-in-page", (_found, result) => {
        if (result.finalUpdate && !window.isDestroyed()) {
          send(
            window.webContents,
            "sri-found",
            result.matches,
            result.activeMatchOrdinal,
          );
        }
      });
    }
  });
  ipcMain.handle("sri-reader-find", (event, words, step) => {
    authorize(event);
    const text = z.string().max(500).parse(words);
    const how = z.enum(["new", "next", "previous", "stop"]).parse(step);
    // The page the artifact on screen is read in: the newest one this
    // window holds. The window's own code cannot tell which that is.
    const guest = webContents
      .getAllWebContents()
      .filter(
        (one) =>
          !one.isDestroyed() &&
          one.getType() === "webview" &&
          one.session === reader &&
          one.hostWebContents === window.webContents,
      )
      .toSorted((one, other) => one.id - other.id)
      .at(-1);
    if (guest === undefined) {
      return;
    }

    if (how === "stop" || text === "") {
      guest.stopFindInPage("clearSelection");
    } else {
      guest.findInPage(text, {
        findNext: how === "new",
        forward: how !== "previous",
      });
    }
  });

  // Meetings: fetched from Google Meet, prepared by a model and reviewed
  // here. Nothing of a meeting leaves this computer except its transcript
  // to that model and, once the person has approved a version and asks,
  // that version to their own Drive.
  const home = os.homedir();
  const meetings = new Meetings({
    home,
    settingsFile: path.join(app.getPath("userData"), "sri", "meetings.json"),
    google: new Google(home),
    model: codexModel({
      home,
      work: path.join(home, ".local", "share", "sri", "meetings", ".model"),
    }),
    addArtifact: (title, markdown) =>
      store.addDocument(title, markdown, "meeting"),
    hasArtifact: (id) => store.hasPaper(id),
    changed() {
      if (!window.isDestroyed()) {
        send(window.webContents, "sri-meetings-changed");
      }
    },
    ready(meeting) {
      // Who and when, never what about: a title can itself be private.
      const when = new Date(meeting.start);
      new Notification({
        title: "Meeting notes are ready to review",
        body: [
          meeting.participants.length > 0
            ? `With ${meeting.participants.slice(0, 4).join(", ")}`
            : "",
          Number.isNaN(when.getTime())
            ? ""
            : when.toLocaleString("en-GB", {
                day: "numeric",
                month: "short",
                hour: "2-digit",
                minute: "2-digit",
              }),
        ]
          .filter(Boolean)
          .join(" · "),
      }).show();
    },
  });
  // While the app is open it looks for new transcripts every two minutes.
  const look = (): void => {
    void meetings.check();
  };

  const first = setTimeout(look, 10_000);
  const regular = setInterval(look, 120_000);
  app.on("before-quit", () => {
    clearTimeout(first);
    clearInterval(regular);
    stopModels();
  });

  ipcMain.handle("sri-meetings-open", async (event, first_) => {
    authorize(event);
    let problem = "";
    try {
      switch (
        z.enum(["list", "check", "connect", "disconnect"]).parse(first_)
      ) {
        case "check": {
          await meetings.check();
          break;
        }

        case "connect": {
          await meetings.connect(async (url) => shell.openExternal(url));
          await meetings.check();
          break;
        }

        case "disconnect": {
          await meetings.disconnect();
          break;
        }

        case "list": {
          break;
        }
      }
    } catch (error) {
      problem = error instanceof Error ? error.message : "That did not work.";
    }

    const opened = meetings.open();
    return problem !== "" && opened.state === "ready"
      ? {...opened, problem}
      : opened;
  });
  ipcMain.handle("sri-meetings-waiting", (event) => {
    authorize(event);
    return meetings.waiting() ?? null;
  });
  const meetingId = z.string().min(1).max(400);
  const digest = z.string().max(200);
  ipcMain.handle("sri-meeting-notes", (event, id) => {
    authorize(event);
    return meetings.notesWithBrief(meetingId.parse(id));
  });
  ipcMain.handle("sri-meeting-brief", (event, id) => {
    authorize(event);
    return meetings.notesWithBrief(meetingId.parse(id), true);
  });
  ipcMain.handle("sri-meeting-brief-save", async (event, id, brief) => {
    authorize(event);
    return meetings.saveBrief(meetingId.parse(id), sriBriefSchema.parse(brief));
  });
  ipcMain.handle("sri-meeting-transcript", (event, id) => {
    authorize(event);
    return meetings.transcript(meetingId.parse(id));
  });
  ipcMain.handle("sri-meeting-save", async (event, id, version, summary) => {
    authorize(event);
    return meetings.saveNotes(
      meetingId.parse(id),
      digest.parse(version),
      z.string().min(1).max(24_000).parse(summary),
    );
  });
  ipcMain.handle("sri-meeting-shorten", async (event, id, version, back) => {
    authorize(event);
    return z.boolean().parse(back)
      ? meetings.longer(meetingId.parse(id), digest.parse(version))
      : meetings.shorten(meetingId.parse(id), digest.parse(version));
  });
  ipcMain.handle("sri-meeting-research", async (event, id, research) => {
    authorize(event);
    await meetings.setResearch(
      meetingId.parse(id),
      z.boolean().nullable().parse(research),
    );
    return meetings.list();
  });
  ipcMain.handle("sri-meeting-status", async (event, id, status) => {
    authorize(event);
    await meetings.setStatus(
      meetingId.parse(id),
      z.enum(["done", "skipped"]).parse(status),
    );
    return meetings.list();
  });
  ipcMain.handle("sri-meeting-retry", async (event, id) => {
    authorize(event);
    await meetings.retry(meetingId.parse(id));
    return meetings.list();
  });
  ipcMain.handle("sri-meeting-censor", async (event, id, version, change) => {
    authorize(event);
    return meetings.censor(
      meetingId.parse(id),
      digest.parse(version),
      z
        .union([
          z.object({flag: z.number().int(), removed: z.boolean()}),
          z.object({quote: z.string().min(1).max(4000)}),
        ])
        .parse(change),
    );
  });
  ipcMain.handle("sri-meeting-approve", async (event, id, version, name) => {
    authorize(event);
    return meetings.approve(
      meetingId.parse(id),
      digest.parse(version),
      z.string().max(200).parse(name),
    );
  });
  ipcMain.handle("sri-meeting-publish", async (event, id, version, to) => {
    authorize(event);
    return z.enum(["drive", "sri"]).parse(to) === "drive"
      ? meetings.saveToDrive(meetingId.parse(id), digest.parse(version))
      : meetings.addToSri(meetingId.parse(id), digest.parse(version));
  });
}
