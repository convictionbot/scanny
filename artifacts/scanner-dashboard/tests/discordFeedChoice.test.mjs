import { test } from "node:test";
import assert from "node:assert/strict";
import { feedChoicePatch, mergeFeedChoice } from "../src/discordFeedChoice.ts";

const original={sharePublicCalls:true,receiveChannelId:"old-unavailable"};
test("sharing revocation sends no stale receiving destination; receive off sends no sharing consent",()=>{
  assert.deepEqual(feedChoicePatch("sharePublicCalls",{...original,sharePublicCalls:false}),{sharePublicCalls:false});
  assert.deepEqual(feedChoicePatch("receiveChannelId",{...original,receiveChannelId:null}),{receiveChannelId:null});
});
test("a sharing save accepts concurrent slash channel changes without reasserting earlier preferences",()=>{
  const draft={...original,sharePublicCalls:false};
  assert.deepEqual(mergeFeedChoice("sharePublicCalls",original,draft,{sharePublicCalls:false,receiveChannelId:"new"}),{sharePublicCalls:false,receiveChannelId:"new"});
});
test("independent saves preserve unsaved edits to the other field",()=>{
  const draft={sharePublicCalls:false,receiveChannelId:null};
  assert.deepEqual(mergeFeedChoice("sharePublicCalls",original,draft,{...original,sharePublicCalls:false}),draft);
  assert.deepEqual(mergeFeedChoice("receiveChannelId",original,draft,{...original,receiveChannelId:null}),draft);
});
