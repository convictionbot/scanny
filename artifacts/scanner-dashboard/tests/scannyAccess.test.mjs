import assert from "node:assert/strict";
import { test } from "node:test";
import { validAccessState, validModerationReason, scannyAccessUrl, moderationRequest, accessErrorMessage, readScannyAccess } from "../src/scannyAccess.ts";
const active = { banned: false, updatedAt: null, reason: null };
test("access status requires exact booleans and known nullable audit fields", () => {
  assert.equal(validAccessState(active), true);
  assert.equal(validAccessState({ banned: true, updatedAt: "2026-12-27T12:00:00Z", reason: "Example" }), true);
  for (const value of [null, {}, {banned: "false",updatedAt:null,reason:null}, {...active,updatedAt:"bogus"}, {...active,reason:12}, {...active,updatedAt:undefined}]) assert.equal(validAccessState(value),false);
});
test("moderation uses valid exact group-profile URLs and required private reason", () => {
  assert.equal(scannyAccessUrl(19), "/api/admin/callers/19/access");
  for (const id of [0, -1, 2.3, NaN, Infinity, "19", 2147483648]) assert.equal(scannyAccessUrl(id), null);
  for (const value of ["", "ab", "  a  ", "x".repeat(501)]) assert.equal(validModerationReason(value), false);
  assert.deepEqual(moderationRequest(active, "  test reason  "),{ action:"ban", reason:"test reason"});
  assert.deepEqual(moderationRequest({...active,banned:true},"Appeal accepted"),{ action:"unban",reason:"Appeal accepted"});
  assert.equal(moderationRequest(active,"xx"),null);
});
test("same-origin no-cache transport and explicit read vs mutation on an isolated mock", async () => {
  const original = globalThis.fetch;
  const calls=[];
  const signal = new AbortController().signal;
  try {
    globalThis.fetch=async (url,options)=>{calls.push([url,options]);return new Response(JSON.stringify(active),{status:200});};
    const url=scannyAccessUrl(19);
    assert.deepEqual(await readScannyAccess(url,signal),active);
    await readScannyAccess(url,signal,{action:"ban",reason:"fixture"});
    assert.equal(calls[0][1].method,undefined);
    assert.equal(calls[0][1].credentials,"same-origin");
    assert.equal(calls[0][1].cache,"no-store");
    assert.equal(calls[0][1].signal,signal);
    assert.equal(calls[1][1].method,"POST");
    assert.equal(calls[1][1].headers["Content-Type"],"application/json");
    assert.deepEqual(JSON.parse(calls[1][1].body),{action:"ban",reason:"fixture"});
    globalThis.fetch=async()=>new Response("",{status:403});
    await assert.rejects(()=>readScannyAccess(url,signal),new RegExp("team session"));
    globalThis.fetch=async()=>new Response(JSON.stringify({banned:false}),{status:200});
    await assert.rejects(()=>readScannyAccess(url,signal),new RegExp("incomplete"));
  } finally { globalThis.fetch=original; }
  assert.match(accessErrorMessage(401),/expired/);
  assert.match(accessErrorMessage(404),/platform account/);
});
