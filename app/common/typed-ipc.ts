import type {DndSettings} from "./dnd-util.ts";
import type {
  SriAction,
  SriBrief,
  SriLibrary,
  SriMeeting,
  SriMeetingNotes,
  SriMeetingTranscript,
  SriMeetings,
  SriQuestionDraft,
} from "./sri.ts";
import type {MenuProperties, ServerConfig} from "./types.ts";

export type MainMessage = {
  "clear-app-settings": () => void;
  "configure-spell-checker": () => void;
  "copy-text": (text: string) => void;
  "fetch-user-agent": () => string;
  "focus-this-webview": () => void;
  "new-clipboard-key": () => {key: Uint8Array; sig: Uint8Array};
  "permission-callback": (permissionCallbackId: number, grant: boolean) => void;
  "realm-icon-changed": (serverURL: string, iconURL: string) => void;
  "realm-name-changed": (serverURL: string, realmName: string) => void;
  "reload-full-app": () => void;
  "save-last-tab": (index: number) => void;
  "switch-server-tab": (index: number) => void;
  "toggle-badge-option": (newValue: boolean) => void;
  "toggle-menubar": (showMenubar: boolean) => void;
  "toggle-tray": (showTray: boolean) => void;
  toggleAutoLauncher: (AutoLaunchValue: boolean) => void;
  "unread-count": (unreadCount: number) => void;
  "update-badge": (messageCount: number) => void;
  "update-menu": (properties: MenuProperties) => void;
  "update-taskbar-icon": (data: string, text: string) => void;
  "update-tray-icon": (unreadCount: number, data: string) => void;
};

export type MainCall = {
  "sri-read": () => SriLibrary;
  "sri-action": (action: SriAction) => SriLibrary;
  // Copies files into the library; with no paths, asks which. With
  // `forAnswer` it is one file, to be an answer's and no artifact.
  "sri-import": (
    paths: string[],
    projectId: string | null,
    forAnswer?: boolean,
  ) => SriLibrary;
  "sri-open": (id: string) => SriLibrary;
  "sri-view": (id: string) => string | null;
  // The meetings on this computer, after doing what was asked first:
  // nothing, looking at Google for new ones, signing in to Google, or
  // signing out of it.
  "sri-meetings-open": (
    first: "list" | "check" | "connect" | "disconnect",
  ) => SriMeetings;
  "sri-meetings-waiting": () => number | null;
  // The notes of a meeting that was opened; a brief of them that is
  // wanting is then written in the background.
  "sri-meeting-notes": (id: string) => SriMeetingNotes;
  // Asks for the brief to be written anew.
  "sri-meeting-brief": (id: string) => SriMeetingNotes;
  // Keeps the brief as a person changed it on the page.
  "sri-meeting-brief-save": (id: string, brief: SriBrief) => SriMeetingNotes;
  "sri-meeting-transcript": (id: string) => SriMeetingTranscript;
  // Each of these changes the version named by `digest` and gives the
  // notes as they are afterwards.
  "sri-meeting-censor": (
    id: string,
    digest: string,
    change: {flag: number; removed: boolean} | {quote: string},
  ) => SriMeetingNotes;
  "sri-meeting-approve": (
    id: string,
    digest: string,
    reviewer: string,
  ) => SriMeetingNotes;
  "sri-meeting-publish": (
    id: string,
    digest: string,
    to: "drive" | "sri",
  ) => SriMeetingNotes;
  "sri-meeting-retry": (id: string) => SriMeeting[];
  // From a Zulip page of the overlay's organization: a message to make an
  // SRI question of. It is handed to the window as "sri-draft-question".
  "sri-question-from-post": (draft: SriQuestionDraft) => void;
  // Has the page an artifact is read in find words: anew, the next or
  // previous match, or no more. What it finds comes back as "sri-found".
  "sri-reader-find": (
    words: string,
    step: "new" | "next" | "previous" | "stop",
  ) => void;
  "sri-meeting-save": (
    id: string,
    digest: string,
    summary: string,
  ) => SriMeetingNotes;
  // Has the model write the notes again, shorter; or, with `back`, puts
  // back the notes as they were before that.
  "sri-meeting-shorten": (
    id: string,
    digest: string,
    back: boolean,
  ) => SriMeetingNotes;
  // Each gives the meetings as they are afterwards.
  "sri-meeting-research": (
    id: string,
    research: boolean | null,
  ) => SriMeeting[];
  "sri-meeting-status": (
    id: string,
    status: "done" | "skipped",
  ) => SriMeeting[];
  "get-server-settings": (domain: string) => ServerConfig;
  "is-online": (url: string) => boolean;
  "overlay-request": (
    method: string,
    path: string,
    body: unknown,
    token: string | undefined,
    to?: "muse",
  ) => {status: number; body: unknown};
  "poll-clipboard": (key: Uint8Array, sig: Uint8Array) => string | undefined;
  "save-server-icon": (iconURL: string) => string | null;
};

export type RendererMessage = {
  // A question to be made from a Zulip message, or Muse's wording of one.
  "sri-draft-question": (draft: SriQuestionDraft) => void;
  // A meeting was fetched or prepared without the window asking.
  "sri-meetings-changed": () => void;
  // The keys for finding on the page were pressed inside an artifact.
  "sri-find": (step: "open" | "next" | "previous") => void;
  // How many matches an artifact's own page found, and which one it is at.
  "sri-found": (matches: number, at: number) => void;
  back: () => void;
  "copy-zulip-url": () => void;
  "enter-fullscreen": () => void;
  focus: () => void;
  "focus-webview-with-id": (webviewId: number) => void;
  forward: () => void;
  "hard-reload": () => void;
  "leave-fullscreen": () => void;
  "log-out": () => void;
  logout: () => void;
  "new-server": () => void;
  "open-about": () => void;
  "open-help": () => void;
  "open-network-settings": () => void;
  "open-org-tab": () => void;
  "open-settings": () => void;
  "permission-request": (
    options: {webContentsId: number | null; origin: string; permission: string},
    rendererCallbackId: number,
  ) => void;
  "play-ding-sound": () => void;
  "reload-current-viewer": () => void;
  "reload-proxy": (showAlert: boolean) => void;
  "reload-viewer": () => void;
  "render-taskbar-icon": (messageCount: number) => void;
  "render-tray-icon": (unreadCount: number) => void;
  "set-active": () => void;
  "set-idle": () => void;
  "show-keyboard-shortcuts": () => void;
  "show-notification-settings": () => void;
  "switch-server-tab": (index: number) => void;
  "tab-devtools": () => void;
  "toggle-autohide-menubar": (
    autoHideMenubar: boolean,
    updateMenu: boolean,
  ) => void;
  "toggle-dnd": (state: boolean, newSettings: Partial<DndSettings>) => void;
  "toggle-sidebar": (show: boolean) => void;
  "toggle-silent": (state: boolean) => void;
  "toggle-tray": (state: boolean) => void;
  "update-realm-icon": (serverURL: string, iconURL: string) => void;
  "update-realm-name": (serverURL: string, realmName: string) => void;
  "webview-reload": () => void;
  zoomActualSize: () => void;
  zoomIn: () => void;
  zoomOut: () => void;
};
