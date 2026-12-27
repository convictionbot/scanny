import assert from "node:assert/strict";
import { test } from "node:test";
import { activityIsStale, snapshotAge } from "../src/liveActivitySnapshot.ts";
test("successful snapshot freshness is local and failures remain explicit", () => {
  assert.equal(snapshotAge(null,1000),null);
  assert.equal(snapshotAge(1000,1020),0);
  assert.equal(snapshotAge(1000,80000),79);
  assert.equal(snapshotAge(2000,1000),0);
  assert.equal(activityIsStale(null,false),false);
  assert.equal(activityIsStale(75,false),false);
  assert.equal(activityIsStale(76,false),true);
  assert.equal(activityIsStale(0,true),true);
  assert.equal(activityIsStale(null,true),true);
});
