// Internal offline preparation only. The trusted caller chooses the file;
// neither this reader nor its tests look up a real credential automatically.
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
} from "node:fs";
import { dirname, isAbsolute, normalize, relative } from "node:path";
import { fileURLToPath } from "node:url";

const maxBytes = 16 * 1024;
const projectId = "signmons-booknow-test";
const redirect = "http://127.0.0.1:4219/oauth2/callback";
const backendRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const clientIdPattern = /^[a-zA-Z0-9_-]+\.apps\.googleusercontent\.com$/;
const unavailable = "BookNow test credential unavailable";
const allowedFields = new Set([
  "client_id",
  "client_secret",
  "project_id",
  "auth_uri",
  "token_uri",
  "auth_provider_x509_cert_url",
  "redirect_uris",
  "javascript_origins",
]);

function valid(condition) {
  if (!condition) throw new Error(unavailable);
}

function object(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function sameEntry(a, b) {
  return a.dev === b.dev && a.ino === b.ino;
}

function unchangedFile(a, b) {
  return (
    sameEntry(a, b) &&
    a.size === b.size &&
    a.mtimeMs === b.mtimeMs &&
    a.ctimeMs === b.ctimeMs
  );
}

function privateFile(stat, owner) {
  return (
    stat.isFile() &&
    stat.uid === owner &&
    (stat.mode & 0o7777) === 0o600 &&
    stat.nlink === 1 &&
    stat.size > 0 &&
    stat.size <= maxBytes
  );
}

function outsideCheckout(filePath) {
  const fromBackend = relative(backendRoot, filePath);
  valid(
    fromBackend === ".." ||
      fromBackend.startsWith("../") ||
      isAbsolute(fromBackend),
  );
  // Reject checkout ancestors marked by a Git directory or worktree file.
  // No repository contents or credential data are read by this check.
  let current = dirname(filePath);
  while (true) {
    try {
      lstatSync(current + (current === "/" ? "" : "/") + ".git");
      throw new Error(unavailable);
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
}

function privateParent(parent, owner) {
  valid(realpathSync(parent) === parent);
  const stat = lstatSync(parent);
  valid(
    stat.isDirectory() &&
      !stat.isSymbolicLink() &&
      stat.uid === owner &&
      (stat.mode & 0o7777) === 0o700,
  );
  return stat;
}

function parseWebClient(bytes) {
  const parsed = JSON.parse(
    new TextDecoder("utf-8", { fatal: true }).decode(bytes),
  );
  valid(
    object(parsed) &&
      Object.keys(parsed).length === 1 &&
      Object.hasOwn(parsed, "web") &&
      object(parsed.web),
  );
  const web = parsed.web;
  valid(
    Object.keys(web).every((key) => allowedFields.has(key)) &&
      web.project_id === projectId &&
      Array.isArray(web.redirect_uris) &&
      web.redirect_uris.length === 1 &&
      web.redirect_uris[0] === redirect &&
      (!Object.hasOwn(web, "javascript_origins") ||
        (Array.isArray(web.javascript_origins) &&
          web.javascript_origins.length === 0)) &&
      typeof web.client_id === "string" &&
      clientIdPattern.test(web.client_id) &&
      web.client_id.trim() === web.client_id &&
      typeof web.client_secret === "string" &&
      web.client_secret.length > 0 &&
      !/[^!-~]/.test(web.client_secret) &&
      (!Object.hasOwn(web, "auth_uri") ||
        web.auth_uri === "https://accounts.google.com/o/oauth2/auth" ||
        web.auth_uri === "https://accounts.google.com/o/oauth2/v2/auth") &&
      (!Object.hasOwn(web, "token_uri") ||
        web.token_uri === "https://oauth2.googleapis.com/token") &&
      (!Object.hasOwn(web, "auth_provider_x509_cert_url") ||
        web.auth_provider_x509_cert_url ===
          "https://www.googleapis.com/oauth2/v1/certs"),
  );
  return Object.freeze({
    clientId: web.client_id,
    clientSecret: web.client_secret,
  });
}

/**
 * Read only an explicitly selected, private local Google web-client JSON.
 * No path, provider response, credential or parse exception escapes on failure.
 */
export function readBookNowTestWebClient(filePath) {
  let fd;
  let bytes;
  try {
    valid(
      typeof filePath === "string" &&
        isAbsolute(filePath) &&
        normalize(filePath) === filePath &&
        realpathSync(filePath) === filePath &&
        typeof process.getuid === "function" &&
        typeof constants.O_NOFOLLOW === "number" &&
        typeof constants.O_NONBLOCK === "number",
    );
    outsideCheckout(filePath);
    const owner = process.getuid();
    const parent = dirname(filePath);
    const parentBefore = privateParent(parent, owner);
    const before = lstatSync(filePath);
    valid(privateFile(before, owner) && !before.isSymbolicLink());

    // Open without following a swapped link or blocking on a swapped FIFO.
    // Match the opened descriptor and path to the checked inode.
    fd = openSync(
      filePath,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    const opened = fstatSync(fd);
    valid(
      privateFile(opened, owner) &&
        unchangedFile(before, opened) &&
        sameEntry(parentBefore, privateParent(parent, owner)),
    );
    bytes = Buffer.alloc(maxBytes + 1);
    let length = 0;
    while (length < bytes.length) {
      const count = readSync(fd, bytes, length, bytes.length - length, null);
      if (count === 0) break;
      length += count;
    }
    const after = fstatSync(fd);
    const pathAfter = lstatSync(filePath);
    valid(
      length > 0 &&
        length <= maxBytes &&
        length === opened.size &&
        unchangedFile(opened, after) &&
        unchangedFile(opened, pathAfter) &&
        privateFile(after, owner) &&
        privateFile(pathAfter, owner) &&
        sameEntry(parentBefore, privateParent(parent, owner)) &&
        realpathSync(filePath) === filePath,
    );
    outsideCheckout(filePath);
    return parseWebClient(bytes.subarray(0, length));
  } catch {
    throw new Error(unavailable);
  } finally {
    if (bytes) bytes.fill(0);
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // No descriptor or user-controlled path escapes to the caller.
      }
    }
  }
}
