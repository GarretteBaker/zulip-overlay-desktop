/* eslint-disable @typescript-eslint/naming-convention -- Google's names, and those of the saved sign-in */
// Google, as far as meetings need it: signing in once, listing the Meet
// transcripts the signed-in person can see, fetching one, and saving an
// approved version as a Google Doc that only they can open. The sign-in is
// kept in ~/.config/sri/meet-token.json, readable by this user only, in the
// form it has always had there.

import {Buffer} from "node:buffer";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";

import {z} from "zod";

import {
  MeetingError,
  type TranscriptEntry,
  cleanTitle,
  privateWrite,
} from "./sri-meetings-text.ts";

export type GoogleEndpoints = {
  meet: string;
  drive: string;
  upload: string;
  token: string;
  auth: string;
  revoke: string;
};

export const googleEndpoints: GoogleEndpoints = {
  meet: "https://meet.googleapis.com/v2",
  drive: "https://www.googleapis.com/drive/v3",
  upload: "https://www.googleapis.com/upload/drive/v3/files",
  token: "https://oauth2.googleapis.com/token",
  auth: "https://accounts.google.com/o/oauth2/auth",
  revoke: "https://oauth2.googleapis.com/revoke",
};

const scopes = [
  // Conference records, participants, transcripts
  "https://www.googleapis.com/auth/meetings.space.readonly",
  // Transcript titles and the account's address
  "https://www.googleapis.com/auth/drive.metadata.readonly",
  // Only files made here: the saved summaries
  "https://www.googleapis.com/auth/drive.file",
];
const driveFolder = "SRI meeting summaries";
const folderType = "application/vnd.google-apps.folder";
export const documentType = "application/vnd.google-apps.document";
// The account chooser's hint only; Google itself refuses other domains.
const domain = "iliad.ac";

const recordName = /^conferenceRecords\/[\w\-]+$/v;
export const transcriptName =
  /^conferenceRecords\/[\w\-]+\/transcripts\/[\w\-]+$/v;
const fileId = /^[\w\-]+$/v;

const tokenSchema = z.looseObject({
  token: z.string().nullish(),
  refresh_token: z.string().min(1),
  client_id: z.string().min(1),
  client_secret: z.string().min(1),
  expiry: z.string().nullish(),
});
const clientSchema = z.object({
  installed: z.object({
    client_id: z.string().min(1),
    client_secret: z.string().min(1),
  }),
});
const grantSchema = z.object({
  access_token: z.string().min(1),
  expires_in: z.number().positive(),
  refresh_token: z.string().min(1).optional(),
});

// A transcript Meet has finished, and the meeting it is of.
export type FoundTranscript = {
  id: string;
  record: string;
  start: string;
  transcriptStart: string;
  document: string | undefined;
};

function speaker(participant: unknown): string {
  const kinds = z.record(z.string(), z.unknown()).catch({}).parse(participant);
  for (const kind of ["signedinUser", "anonymousUser", "phoneUser"]) {
    if (Object.hasOwn(kinds, kind)) {
      const named = z
        .object({displayName: z.string().min(1)})
        .safeParse(kinds[kind]);
      return named.success ? named.data.displayName : kind;
    }
  }

  return "Unknown";
}

export class Google {
  private readonly tokenFile: string;
  private readonly clientFile: string;
  private readonly endpoints: GoogleEndpoints;

  constructor(home: string, endpoints: GoogleEndpoints = googleEndpoints) {
    this.tokenFile = path.join(home, ".config", "sri", "meet-token.json");
    this.clientFile = path.join(home, ".config", "sri", "google-client.json");
    this.endpoints = endpoints;
  }

  private stored(): z.infer<typeof tokenSchema> | undefined {
    try {
      return tokenSchema.parse(
        JSON.parse(fs.readFileSync(this.tokenFile, "utf8")),
      );
    } catch {
      return undefined;
    }
  }

  // A token Google accepts right now, renewed if the saved one has run out.
  private async bearer(): Promise<string> {
    const saved = this.stored();
    if (saved === undefined) {
      throw new MeetingError("Not connected to Google.");
    }

    const stamp = saved.expiry ?? "";
    const token = saved.token ?? "";
    if (
      stamp !== "" &&
      token !== "" &&
      new Date(stamp.endsWith("Z") ? stamp : `${stamp}Z`).getTime() -
        Date.now() >
        60_000
    ) {
      return token;
    }

    const grant = await this.exchange({
      grant_type: "refresh_token",
      refresh_token: saved.refresh_token,
      client_id: saved.client_id,
      client_secret: saved.client_secret,
    });
    privateWrite(
      this.tokenFile,
      JSON.stringify({
        ...saved,
        token: grant.access_token,
        expiry: new Date(Date.now() + grant.expires_in * 1000).toISOString(),
      }),
    );
    return grant.access_token;
  }

  private async exchange(
    form: Record<string, string>,
  ): Promise<z.infer<typeof grantSchema>> {
    let response;
    try {
      response = await fetch(this.endpoints.token, {
        method: "POST",
        body: new URLSearchParams(form),
        signal: AbortSignal.timeout(60_000),
      });
    } catch {
      throw new MeetingError("Google could not be reached.");
    }

    if (response.status === 400 || response.status === 401) {
      throw new MeetingError(
        "Google no longer accepts this sign-in. Connect to Google again.",
      );
    }

    const grant = grantSchema.safeParse(
      response.ok ? await response.json().catch(() => undefined) : undefined,
    );
    if (!grant.success) {
      throw new MeetingError("Google did not complete the sign-in.");
    }

    return grant.data;
  }

  // One request to Google. What Google says when it refuses is not passed
  // on, since it can repeat what was sent.
  private async call(
    what: string,
    url: string,
    options: {
      parameters?: Record<string, string>;
      method?: "POST";
      body?: string | Uint8Array<ArrayBuffer>;
      type?: string;
      missingOk?: boolean;
    } = {},
  ): Promise<unknown> {
    const token = await this.bearer();
    const address = new URL(url);
    for (const [name, value] of Object.entries(options.parameters ?? {})) {
      address.searchParams.set(name, value);
    }

    let response;
    try {
      response = await fetch(address, {
        method: options.method ?? "GET",
        headers: {
          Authorization: `Bearer ${token}`,
          ...(options.type !== undefined && {"Content-Type": options.type}),
        },
        ...(options.body !== undefined && {body: options.body}),
        signal: AbortSignal.timeout(60_000),
      });
    } catch {
      throw new MeetingError(`Google could not be reached for ${what}.`);
    }

    if (options.missingOk && response.status === 404) {
      return undefined;
    }

    if (!response.ok) {
      throw new MeetingError(
        `Google refused the request for ${what} (${response.status}).`,
      );
    }

    return response.json().catch(() => {
      throw new MeetingError(`Google gave an unreadable answer for ${what}.`);
    });
  }

  // Everything a listing has, a page at a time.
  private async all(
    what: string,
    url: string,
    key: string,
    parameters: Record<string, string> = {},
  ): Promise<unknown[]> {
    const page = z
      .looseObject({nextPageToken: z.string().optional()})
      .parse(await this.call(what, url, {parameters}));
    const items = z.array(z.unknown()).catch([]).parse(page[key]);
    const next = page.nextPageToken ?? "";
    return next === ""
      ? items
      : [
          ...items,
          ...(await this.all(what, url, key, {...parameters, pageToken: next})),
        ];
  }

  // That a file is its owner's alone: not shared, not in a shared drive.
  private async ownerOnly(id: string, type: string): Promise<void> {
    if (!fileId.test(id)) {
      throw new MeetingError("Drive gave an invalid file identifier.");
    }

    const file = z
      .looseObject({
        mimeType: z.string().optional(),
        ownedByMe: z.boolean().optional(),
        trashed: z.boolean().optional(),
        shared: z.boolean().optional(),
        driveId: z.string().optional(),
      })
      .parse(
        await this.call("a Drive file", `${this.endpoints.drive}/files/${id}`, {
          parameters: {fields: "id,mimeType,ownedByMe,trashed,shared,driveId"},
        }),
      );
    if (
      file.mimeType !== type ||
      file.ownedByMe !== true ||
      file.trashed === true ||
      file.shared === true ||
      (file.driveId ?? "") !== ""
    ) {
      throw new MeetingError(
        "The Drive destination is not private to its owner. Nothing further was uploaded.",
      );
    }

    const permissions = z
      .array(
        z.looseObject({
          type: z.string().optional(),
          role: z.string().optional(),
          deleted: z.boolean().optional(),
        }),
      )
      .parse(
        await this.all(
          "a Drive file's sharing",
          `${this.endpoints.drive}/files/${id}/permissions`,
          "permissions",
          {
            fields: "nextPageToken,permissions(id,type,role,deleted)",
            pageSize: "100",
          },
        ),
      )
      .filter((permission) => !permission.deleted);
    if (
      permissions.length === 0 ||
      permissions.some(
        (permission) =>
          permission.type !== "user" || permission.role !== "owner",
      )
    ) {
      throw new MeetingError(
        "The Drive destination has sharing permissions. Saving needs a destination only its owner can open.",
      );
    }
  }

  connected(): boolean {
    return this.stored() !== undefined;
  }

  // The address of the signed-in account.
  async account(): Promise<string> {
    const about = z.object({user: z.object({emailAddress: z.string()})}).parse(
      await this.call("your account", `${this.endpoints.drive}/about`, {
        parameters: {fields: "user(emailAddress)"},
      }),
    );
    return about.user.emailAddress;
  }

  // Signs in: Google's consent page opens in the browser and hands the
  // result to this computer alone. Resolves with the account's address.
  async connect(open: (url: string) => void | Promise<void>): Promise<string> {
    let client;
    try {
      client = clientSchema.parse(
        JSON.parse(fs.readFileSync(this.clientFile, "utf8")),
      ).installed;
    } catch {
      throw new MeetingError(
        `Signing in needs the Google client description in ${this.clientFile}.`,
      );
    }

    const verifier = crypto.randomBytes(48).toString("base64url");
    const state = crypto.randomBytes(24).toString("base64url");
    const server = http.createServer();
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    const redirect = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}/`;
    try {
      const code = new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new MeetingError("The Google sign-in was not completed."));
        }, 300_000);
        server.on("request", (request, response) => {
          const asked = new URL(request.url ?? "/", redirect);
          const given = asked.searchParams.get("code");
          if (
            asked.pathname !== "/" ||
            asked.searchParams.get("state") !== state
          ) {
            response.writeHead(404).end();
            return;
          }

          response.writeHead(200, {
            "Content-Type": "text/plain; charset=utf-8",
          });
          clearTimeout(timer);
          if (given === null) {
            response.end(
              "The sign-in was not completed. You can close this tab.",
            );
            reject(new MeetingError("The Google sign-in was declined."));
          } else {
            response.end("Connected to SRI meetings. You can close this tab.");
            resolve(given);
          }
        });
      });
      const consent = new URL(this.endpoints.auth);
      consent.search = new URLSearchParams({
        response_type: "code",
        client_id: client.client_id,
        redirect_uri: redirect,
        scope: scopes.join(" "),
        state,
        code_challenge: crypto
          .createHash("sha256")
          .update(verifier)
          .digest("base64url"),
        code_challenge_method: "S256",
        access_type: "offline",
        prompt: "consent",
        hd: domain,
      }).toString();
      await open(consent.href);
      const grant = await this.exchange({
        grant_type: "authorization_code",
        code: await code,
        client_id: client.client_id,
        client_secret: client.client_secret,
        redirect_uri: redirect,
        code_verifier: verifier,
      });
      if (grant.refresh_token === undefined) {
        throw new MeetingError("Google did not grant a lasting sign-in.");
      }

      privateWrite(
        this.tokenFile,
        JSON.stringify({
          token: grant.access_token,
          refresh_token: grant.refresh_token,
          token_uri: googleEndpoints.token,
          client_id: client.client_id,
          client_secret: client.client_secret,
          scopes,
          universe_domain: "googleapis.com",
          account: "",
          expiry: new Date(Date.now() + grant.expires_in * 1000).toISOString(),
        }),
      );
      return await this.account();
    } finally {
      server.close();
      server.closeAllConnections();
    }
  }

  // Takes the sign-in back at Google and forgets it here. Meetings already
  // on this computer stay.
  async disconnect(): Promise<void> {
    const saved = this.stored();
    if (saved !== undefined) {
      const revoke = new URL(this.endpoints.revoke);
      revoke.searchParams.set("token", saved.refresh_token);
      await fetch(revoke, {
        method: "POST",
        signal: AbortSignal.timeout(30_000),
      }).catch(() => undefined);
    }

    fs.rmSync(this.tokenFile, {force: true});
  }

  // The finished transcripts of meetings since a moment, oldest first.
  async transcripts(since: Date): Promise<FoundTranscript[]> {
    const records = z
      .array(
        z.object({name: z.string().regex(recordName), startTime: z.string()}),
      )
      .parse(
        await this.all(
          "your meetings",
          `${this.endpoints.meet}/conferenceRecords`,
          "conferenceRecords",
          {
            filter: `start_time>="${since.toISOString().slice(0, 19)}Z"`,
            pageSize: "100",
          },
        ),
      );
    const found = await Promise.all(
      records.map(async (record) =>
        z
          .array(
            z.looseObject({
              name: z.string().regex(transcriptName),
              state: z.string().optional(),
              startTime: z.string().optional(),
              docsDestination: z
                .looseObject({document: z.string().optional()})
                .optional(),
            }),
          )
          .parse(
            await this.all(
              "a meeting's transcripts",
              `${this.endpoints.meet}/${record.name}/transcripts`,
              "transcripts",
            ),
          )
          .filter(
            (transcript) =>
              transcript.state === "FILE_GENERATED" &&
              transcript.name.startsWith(`${record.name}/`),
          )
          .map((transcript) => ({
            id: transcript.name,
            record: record.name,
            start: record.startTime,
            transcriptStart: transcript.startTime ?? record.startTime,
            document: transcript.docsDestination?.document,
          })),
      ),
    );
    return found
      .flat()
      .toSorted((one, other) => one.start.localeCompare(other.start));
  }

  // What a transcript's meeting was called, from the name of the document
  // Meet made of it.
  async title(document: string | undefined): Promise<string> {
    if (document === undefined || !fileId.test(document)) {
      return "Untitled meeting";
    }

    const file = z.object({name: z.string()}).safeParse(
      await this.call(
        "a transcript's title",
        `${this.endpoints.drive}/files/${document}`,
        {
          parameters: {fields: "name", supportsAllDrives: "true"},
          missingOk: true,
        },
      ),
    );
    return file.success ? cleanTitle(file.data.name) : "Title unavailable";
  }

  // Who was in a meeting and what was said, in order.
  async said(found: {id: string; record: string}): Promise<{
    names: Map<string, string>;
    entries: TranscriptEntry[];
  }> {
    if (!recordName.test(found.record) || !transcriptName.test(found.id)) {
      throw new MeetingError("That is not a Meet transcript.");
    }

    const [participants, entries] = await Promise.all([
      this.all(
        "a meeting's participants",
        `${this.endpoints.meet}/${found.record}/participants`,
        "participants",
      ),
      this.all(
        "a transcript",
        `${this.endpoints.meet}/${found.id}/entries`,
        "transcriptEntries",
        {pageSize: "100"},
      ),
    ]);
    const names = new Map<string, string>();
    for (const participant of participants) {
      const named = z.object({name: z.string()}).safeParse(participant);
      if (named.success) {
        names.set(named.data.name, speaker(participant));
      }
    }

    return {
      names,
      entries: z
        .array(
          z.object({
            participant: z.string().optional(),
            text: z.string().optional(),
            startTime: z.string(),
          }),
        )
        .parse(entries),
    };
  }

  // Checks that a document saved earlier is still the owner's alone.
  async stillPrivate(id: string): Promise<void> {
    await this.ownerOnly(id, documentType);
  }

  // Saves Markdown as a Google Doc in the "SRI meeting summaries" folder,
  // which like the document must be its owner's alone. `created` is told
  // of the document as soon as it exists, before anything else is asked of
  // Google, so that a receipt of it can be kept whatever happens next; and
  // `started` just before the upload, after which a failure no longer
  // means that nothing was uploaded.
  async saveDocument(
    markdown: string,
    title: string,
    started: () => void,
    created: (document: {id: string; url: string | undefined}) => void,
  ): Promise<string> {
    const {drive, upload} = this.endpoints;
    const folders = z
      .object({files: z.array(z.object({id: z.string()}))})
      .parse(
        await this.call("your Drive folder", `${drive}/files`, {
          parameters: {
            q: `name='${driveFolder}' and mimeType='${folderType}' and trashed=false`,
            fields: "files(id)",
          },
        }),
      ).files;
    const folder =
      folders[0]?.id ??
      z.object({id: z.string()}).parse(
        await this.call("a new Drive folder", `${drive}/files`, {
          method: "POST",
          body: JSON.stringify({name: driveFolder, mimeType: folderType}),
          type: "application/json",
        }),
      ).id;
    await this.ownerOnly(folder, folderType);

    const boundary = `sri-${crypto.randomUUID()}`;
    const body = Buffer.from(
      [
        `--${boundary}`,
        "Content-Type: application/json; charset=UTF-8",
        "",
        JSON.stringify({
          name: title,
          mimeType: documentType,
          parents: [folder],
        }),
        `--${boundary}`,
        "Content-Type: text/markdown; charset=UTF-8",
        "",
        markdown,
        `--${boundary}--`,
        "",
      ].join("\r\n"),
    );
    started();
    const made = z
      .object({
        id: z.string().regex(fileId),
        webViewLink: z.string().optional(),
      })
      .safeParse(
        await this.call("saving to Drive", upload, {
          method: "POST",
          parameters: {uploadType: "multipart", fields: "id,webViewLink"},
          body: new Uint8Array(body),
          type: `multipart/related; boundary=${boundary}`,
        }),
      );
    if (!made.success) {
      throw new MeetingError("Drive returned an invalid document identifier.");
    }

    created({id: made.data.id, url: made.data.webViewLink});
    await this.ownerOnly(made.data.id, documentType);
    return made.data.id;
  }
}
