// Upload a new version of the browser extension to the Chrome Web Store and publish it.
//
//   CWS_SERVICE_ACCOUNT='<service account key, JSON>' node tools/overlay-cws-publish.mjs <zip>
//
// With CWS_UPLOAD_ONLY=1 the upload stays a draft in the dashboard and is not submitted.
//
// The service account is cws-publisher@iliad-muse.iam.gserviceaccount.com, added to the
// publisher "Iliad" in the developer dashboard (Settings → Service account) on 2026-12-09.
// The store reviews an upload before it goes out; with "publish automatically after review"
// (the item's setting) nothing more is needed. No dependencies: the token is a signed JWT
// exchanged at Google's token endpoint.
import {createSign} from "node:crypto";
import fs from "node:fs";
import process from "node:process";

const PUBLISHER = "f249575f-39bf-4d97-b98a-6544c2211c2c";
const ITEM = "bajobbdfgkbnhbdifclcieggbpdcdand";
const NAME = `publishers/${PUBLISHER}/items/${ITEM}`;
const API = "https://chromewebstore.googleapis.com";

const [zip] = process.argv.slice(2);
const key = JSON.parse(process.env.CWS_SERVICE_ACCOUNT);

async function answer(response, what) {
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`${what}: ${response.status} ${text.slice(0, 600)}`);
  }

  return text === "" ? {} : JSON.parse(text);
}

async function accessToken() {
  const now = Math.floor(Date.now() / 1000);
  const part = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const unsigned = `${part({alg: "RS256", typ: "JWT"})}.${part({
    iss: key.client_email,
    scope: "https://www.googleapis.com/auth/chromewebstore",
    aud: key.token_uri,
    iat: now,
    exp: now + 600,
  })}`;
  const signature = createSign("RSA-SHA256").update(unsigned).sign(key.private_key, "base64url");
  const response = await fetch(key.token_uri, {
    method: "POST",
    headers: {"content-type": "application/x-www-form-urlencoded"},
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: `${unsigned}.${signature}`,
    }),
  });
  return (await answer(response, "token")).access_token;
}

const authorization = {authorization: `Bearer ${await accessToken()}`};
const status = async () =>
  answer(await fetch(`${API}/v2/${NAME}:fetchStatus`, {headers: authorization}), "fetchStatus");

let upload = await answer(
  await fetch(`${API}/upload/v2/${NAME}:upload`, {
    method: "POST",
    headers: {...authorization, "content-type": "application/zip"},
    body: fs.readFileSync(zip),
  }),
  "upload",
);
console.log("upload:", JSON.stringify(upload));
for (let i = 0; i < 60 && upload.uploadState === "IN_PROGRESS"; i += 1) {
  await new Promise((resolve) => setTimeout(resolve, 5000));
  upload = {uploadState: (await status()).lastAsyncUploadState ?? "IN_PROGRESS"};
  console.log("upload state:", upload.uploadState);
}

if (upload.uploadState !== undefined && upload.uploadState !== "SUCCEEDED") {
  throw new Error(`the store did not take the upload: ${JSON.stringify(upload)}`);
}

if (process.env.CWS_UPLOAD_ONLY === "1") {
  console.log("uploaded and left as a draft; not submitted for review");
  process.exit(0);
}

const published = await answer(
  await fetch(`${API}/v2/${NAME}:publish`, {
    method: "POST",
    headers: {...authorization, "content-type": "application/json"},
    body: "{}",
  }),
  "publish",
);
console.log("publish:", JSON.stringify(published));
const now = await status();
console.log("submitted:", JSON.stringify(now.submittedItemRevisionStatus ?? now));
