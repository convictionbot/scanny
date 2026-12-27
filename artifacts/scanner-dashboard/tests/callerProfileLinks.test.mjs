import assert from "node:assert/strict";
import { test } from "node:test";
import { callerProfileHref, groupProfileIds, profileIdFromHash } from "../src/callerProfileLinks.ts";
test("only positive exact team group profile IDs link, and viewer routes are denied", () => {
  assert.equal(callerProfileHref(23), "/dashboard#caller-23");
  assert.equal(profileIdFromHash("#caller-23", true), 23);
  assert.equal(profileIdFromHash("#caller-23", false), null);
  for (const invalid of [null, undefined, -1, 0, 1.5, "23", Infinity, 2**54]) assert.equal(callerProfileHref(invalid), null);
  for (const invalid of ["#caller-0", "#caller-01", "#caller-9007199254740992", "#caller-3/4", "#caller-1?role=team", "#caller-1.5"]) assert.equal(profileIdFromHash(invalid, true), null);
});
test("aggregate caller identity never guesses a group profile or matches ambiguous usernames", () => {
  const profiles = [{id: 19, callerId: 8}, {id: 21, callerId: 8}, {id: 9, callerId: 7}, {id: 19, callerId: 8}, {id: 8}];
  assert.deepEqual(groupProfileIds(profiles, 8), [19,21]);
  assert.deepEqual(groupProfileIds(profiles, 9), []);
});

import { manualActionScope, scopedManualActions } from "../src/callerProfileLinks.ts";
test("profile manual-action history never uses the group profile as a global identity or displays other groups", () => {
  const details = {caller:{id:23, callerId:11, guildId:"a"},calls:[
    { id:77, callerId:11, guildId:"a" },
    { id:78, callerId:11, guildId:"b" },
    { id:79, callerId:23, guildId:"a" },
  ]};
  const scope = manualActionScope(details,23);
  assert.equal(scope.callerId,11);
  assert.deepEqual([...scope.callIds],[77]);
  assert.deepEqual(scopedManualActions([
    {callerId:11,callId:77}, {callerId:11,callId:78}, {callerId:23,callId:77}, {callerId:23,callId:79},
  ],scope),[{callerId:11,callId:77}]);
  assert.equal(manualActionScope(details,11),null);
  assert.equal(manualActionScope({...details,caller:{id:23,guildId:"a"}},23),null);
});
