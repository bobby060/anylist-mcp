import { Router } from "express";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import AnyListClient from "../anylist-client.js";
import { upsertAnyListCredentials, getAnyListCredentials } from "./db.js";
import { anyListStorageDir, evictSession } from "./session-manager.js";
import { basePath } from "./auth/oauth.js";

const router = Router();

// GET /setup — show the AnyList credentials form
router.get("/setup", (req, res) => {
  if (!req.session.userId) return res.redirect(`${basePath()}/login`);
  const existing = getAnyListCredentials(req.session.userId);
  res.render("setup", {
    prefillUsername: existing ? existing.username : "",
    prefillDefaultList: existing ? (existing.defaultListName || "") : "",
    error: req.session.setupError || null,
    saved: req.query.saved === "1",
  });
  delete req.session.setupError;
});

// POST /setup — save AnyList credentials
router.post("/setup", async (req, res) => {
  if (!req.session.userId) return res.redirect(`${basePath()}/login`);

  const { anylist_username, anylist_password, default_list } = req.body || {};

  if (!anylist_username || !anylist_password) {
    req.session.setupError = "AnyList username and password are required.";
    return res.redirect(`${basePath()}/setup`);
  }

  // Test the credentials before saving, signing in from scratch in a scratch
  // directory. anylist-js keys saved tokens by password only, so a check that
  // signed in and then failed must not leave another account's tokens where
  // this user's session reads them.
  const checkDir = mkdtempSync(path.join(tmpdir(), "anylist-setup-"));
  const testClient = new AnyListClient({
    username: anylist_username,
    password: anylist_password,
    defaultListName: default_list || null,
    storageDir: checkDir,
  });

  let verifyError;
  try {
    verifyError = await verifyCredentials(testClient, default_list);
  } finally {
    rmSync(checkDir, { recursive: true, force: true });
  }
  if (verifyError) {
    req.session.setupError = verifyError;
    return res.redirect(`${basePath()}/setup`);
  }

  // Close the user's session and delete its saved tokens before saving: they
  // may be for the account being replaced, so the next session signs in fresh
  // with the new credentials. Nothing here awaits, so no request runs between.
  evictSession(req.session.userId);
  rmSync(path.join(anyListStorageDir(req.session.userId), "credentials"), { force: true });
  upsertAnyListCredentials(req.session.userId, {
    username: anylist_username,
    password: anylist_password,
    defaultListName: default_list || null,
  });

  // If an OAuth flow was pending, continue it
  if (req.session.oauthParams) {
    return res.redirect(`${basePath()}/oauth/consent`);
  }
  res.redirect(`${basePath()}/setup?saved=1`);
});

/**
 * Log in to AnyList with the submitted credentials (always), then check the
 * default list if one was given. A default list that doesn't exist is allowed
 * once login has succeeded. Closes the client. Returns an error message, or
 * null on success.
 */
export async function verifyCredentials(client, defaultList) {
  try {
    await client.login();
    if (defaultList) await client.connect(defaultList);
    return null;
  } catch (err) {
    if (client.client && err.message.includes("not found")) return null;
    return `Could not connect to AnyList: ${err.message}`;
  } finally {
    await client.disconnect();
  }
}

export default router;
