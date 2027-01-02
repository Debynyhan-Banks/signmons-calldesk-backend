import assert from "node:assert/strict";
import {
  chmodSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readBookNowTestWebClient } from "./eternity-credentials.mjs";

const redirect = "http://127.0.0.1:4219/oauth2/callback";
const makeWeb = () => ({
  client_id: "fictional-test.apps.googleusercontent.com",
  client_secret: "synthetic-secret",
  project_id: "signmons-booknow-test",
  auth_uri: "https://accounts.google.com/o/oauth2/auth",
  token_uri: "https://oauth2.googleapis.com/token",
  auth_provider_x509_cert_url: "https://www.googleapis.com/oauth2/v1/certs",
  redirect_uris: [redirect],
});
const fail = { name: "Error", message: "BookNow test credential unavailable" };

function fixture(t) {
  const root = mkdtempSync(
    join(realpathSync(tmpdir()), "booknow-client-fixture-"),
  );
  chmodSync(root, 0o700);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, "client.json");
  function write(value = { web: makeWeb() }) {
    writeFileSync(path, JSON.stringify(value), { mode: 0o600 });
    chmodSync(path, 0o600);
    return path;
  }
  return { root, path, write };
}

test("reads only the expected web client into a frozen minimal value", (t) => {
  const { write } = fixture(t);
  const result = readBookNowTestWebClient(write());
  assert.deepEqual(result, {
    clientId: "fictional-test.apps.googleusercontent.com",
    clientSecret: "synthetic-secret",
  });
  assert(Object.isFrozen(result));
  assert.throws(
    () => Object.assign(result, { clientSecret: "changed" }),
    TypeError,
  );
});

test("accepts an explicitly empty origin list and omitted optional provider URI fields", (t) => {
  const { write } = fixture(t);
  const web = makeWeb();
  web.javascript_origins = [];
  delete web.auth_uri;
  delete web.token_uri;
  delete web.auth_provider_x509_cert_url;
  assert.equal(
    readBookNowTestWebClient(write({ web })).clientId,
    web.client_id,
  );
});

test("rejects noncanonical, absent, relative and non-file paths with the same error", (t) => {
  const { root, path, write } = fixture(t);
  write();
  for (const invalid of [
    undefined,
    null,
    {},
    "",
    "client.json",
    root,
    join(root, "missing.json"),
    root + "/./client.json",
    root + "/../" + root.split("/").at(-1) + "/client.json",
    path + "\0",
  ])
    assert.throws(() => readBookNowTestWebClient(invalid), fail);
});

test("rejects group/world and unusual permission bits on the file or its directory", (t) => {
  const { root, path, write } = fixture(t);
  write();
  for (const mode of [0o400, 0o640, 0o644, 0o660, 0o700, 0o777]) {
    chmodSync(path, mode);
    assert.throws(() => readBookNowTestWebClient(path), fail);
  }
  chmodSync(path, 0o600);
  for (const mode of [0o500, 0o710, 0o750, 0o755, 0o777]) {
    chmodSync(root, mode);
    assert.throws(() => readBookNowTestWebClient(path), fail);
  }
  chmodSync(root, 0o700);
});

test("rejects file symlinks, directory symlinks and multiply linked files", (t) => {
  const { root, path, write } = fixture(t);
  write();
  const fileAlias = join(root, "file-alias.json");
  symlinkSync(path, fileAlias);
  assert.throws(() => readBookNowTestWebClient(fileAlias), fail);

  const sub = join(root, "private-sub");
  mkdirSync(sub, { mode: 0o700 });
  const subFile = join(sub, "client.json");
  writeFileSync(subFile, JSON.stringify({ web: makeWeb() }), { mode: 0o600 });
  const dirAlias = join(root, "alias");
  symlinkSync(sub, dirAlias);
  assert.throws(
    () => readBookNowTestWebClient(join(dirAlias, "client.json")),
    fail,
  );

  const hard = join(root, "hard.json");
  linkSync(path, hard);
  assert.throws(() => readBookNowTestWebClient(path), fail);
  assert.throws(() => readBookNowTestWebClient(hard), fail);
});

test("rejects files inside ordinary repositories and Git worktrees", (t) => {
  const { root } = fixture(t);
  for (const gitMarker of ["directory", "file"]) {
    const repo = join(root, gitMarker);
    mkdirSync(repo, { mode: 0o700 });
    const git = join(repo, ".git");
    if (gitMarker === "directory") mkdirSync(git);
    else writeFileSync(git, "gitdir: synthetic-worktree");
    const privateDir = join(repo, "private");
    mkdirSync(privateDir, { mode: 0o700 });
    const path = join(privateDir, "client.json");
    writeFileSync(path, JSON.stringify({ web: makeWeb() }), { mode: 0o600 });
    assert.throws(() => readBookNowTestWebClient(path), fail);
  }
});

test("reads exactly 16 KiB and rejects the same valid JSON one byte over the limit", (t) => {
  const { path, write } = fixture(t);
  write();
  const json = JSON.stringify({ web: makeWeb() });
  writeFileSync(path, json.padEnd(16 * 1024, " "));
  assert.equal(readBookNowTestWebClient(path).clientSecret, "synthetic-secret");
  writeFileSync(path, json.padEnd(16 * 1024 + 1, " "));
  assert.throws(() => readBookNowTestWebClient(path), fail);
});

test("rejects empty, oversized, invalid UTF-8 or invalid JSON without exposing content", (t) => {
  const { path, write } = fixture(t);
  write();
  for (const bytes of [
    Buffer.alloc(0),
    Buffer.alloc(16 * 1024 + 1, 65),
    Buffer.from([0xff, 0xfe]),
    Buffer.from('{"web": "synthetic-private-invalid"'),
  ]) {
    writeFileSync(path, bytes);
    assert.throws(() => readBookNowTestWebClient(path), fail);
  }
});

test("rejects project, client, secret, callback, origin and endpoint mismatches", (t) => {
  const { write } = fixture(t);
  for (const changed of [
    { project_id: "signmons" },
    { project_id: null },
    { client_id: "not-a-google-web-client" },
    { client_id: "fictional-test.apps.googleusercontent.com\n" },
    { client_id: "fictional-test.apps.googleusercontent.com\r" },
    { client_id: "fictional-test.apps.googleusercontent.com\t" },
    { client_id: "fictional-test.apps.googleusercontent.com " },
    { client_id: 42 },
    { client_secret: "" },
    { client_secret: " bad" },
    { client_secret: "bad\nvalue" },
    { client_secret: "bad\n" },
    { client_secret: "bad\r" },
    { client_secret: "bad\t" },
    { client_secret: "bad " },
    { client_secret: null },
    { redirect_uris: [] },
    { redirect_uris: [redirect, redirect] },
    { redirect_uris: ["http://localhost:4219/oauth2/callback"] },
    { redirect_uris: ["http://127.0.0.1:4219/oauth2/callback/"] },
    { javascript_origins: ["http://127.0.0.1:4219"] },
    { javascript_origins: null },
    { auth_uri: "https://example.test/auth" },
    { token_uri: "https://example.test/token" },
    { auth_provider_x509_cert_url: "https://example.test/certs" },
    { unknown: true },
  ]) {
    assert.throws(
      () =>
        readBookNowTestWebClient(write({ web: { ...makeWeb(), ...changed } })),
      fail,
    );
  }
});

test("rejects other top-level structures and malformed web entries", (t) => {
  const { write } = fixture(t);
  for (const value of [
    null,
    [],
    {},
    { installed: makeWeb() },
    { web: [] },
    { web: makeWeb(), installed: makeWeb() },
    { web: null },
    { web: {} },
  ])
    assert.throws(() => readBookNowTestWebClient(write(value)), fail);
});
