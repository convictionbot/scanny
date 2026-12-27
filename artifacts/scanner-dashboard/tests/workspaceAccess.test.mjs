import { test } from "node:test";
import assert from "node:assert/strict";
import { canOpenWorkspace, workspaceAccess } from "../src/workspaceAccess.ts";

const discord = (role) => ({
  authenticated: true,
  role,
  discordUserId: "user",
  walletAddress: null,
});
const wallet = {
  authenticated: true,
  discordUserId: null,
  role: "viewer",
  walletAddress: "test wallet",
};

test("only a Discord team session reveals operator and support views", () => {
  assert.deepEqual(workspaceAccess(discord("team")), {
    discord: true,
    isTeam: true,
    managesServers: true,
    canAccessCommunities: true,
  });
  assert.deepEqual(workspaceAccess(discord("owner")), {
    discord: true,
    isTeam: false,
    managesServers: true,
    canAccessCommunities: true,
  });
  assert.deepEqual(workspaceAccess(discord("viewer")), {
    discord: true,
    isTeam: false,
    managesServers: false,
    canAccessCommunities: true,
  });
  for (const role of ["team", "owner", "viewer"])
    assert.equal(canOpenWorkspace(discord(role), null), true);
});

test("wallet viewer requires the currently connected public key", () => {
  assert.equal(canOpenWorkspace(wallet, wallet.walletAddress), true);
  assert.equal(canOpenWorkspace(wallet, null), false);
  assert.equal(canOpenWorkspace(wallet, "another wallet"), false);
  assert.deepEqual(workspaceAccess(wallet), {
    discord: false,
    isTeam: false,
    managesServers: false,
    canAccessCommunities: true,
  });
});

test("guests, mixed identities and historical wallet-admin claims fail closed", () => {
  for (const session of [
    undefined,
    { ...discord("team"), authenticated: false },
    { ...wallet, role: "team" },
    { ...wallet, role: "owner" },
    { ...wallet, walletAddress: null },
    { ...wallet, authenticated: false },
    { ...discord("team"), walletAddress: wallet.walletAddress },
  ]) {
    assert.equal(canOpenWorkspace(session, wallet.walletAddress), false);
    assert.equal(workspaceAccess(session).isTeam, false);
    assert.equal(workspaceAccess(session).managesServers, false);
    assert.equal(workspaceAccess(session).canAccessCommunities, false);
  }
});

test("Telegram sign-in opens the viewer workspace without wallet or Discord privilege", () => {
  const telegram = { authenticated: true, role: "viewer", telegramUserId: "42", discordUserId: null, walletAddress: null };
  assert.equal(canOpenWorkspace(telegram, null), true);
  assert.deepEqual(workspaceAccess(telegram), { discord: false, isTeam: false, managesServers: false, canAccessCommunities: false });
  for (const invalid of [{ ...telegram, role: "team" }, { ...telegram, role: "owner" },
    { ...telegram, walletAddress: "wallet" }, { ...telegram, discordUserId: "42" }]) {
    assert.equal(canOpenWorkspace(invalid, null), false);
    assert.equal(workspaceAccess(invalid).isTeam, false);
  }
});
