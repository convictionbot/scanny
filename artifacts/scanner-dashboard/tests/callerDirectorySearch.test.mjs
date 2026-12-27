import assert from "node:assert/strict";
import { test } from "node:test";
import { DIRECTORY_PAGE_SIZE, directoryPage, directoryPlatform, normalizeDirectoryQuery, searchCallerProfiles } from "../src/callerDirectorySearch.ts";

function row(id, name, handle, platform="discord", group="a") {
  return {rank:id,caller:{id,username:handle,displayName:name,discordUserId:platform==="telegram"?`telegram:${id}`:String(id),guildId:group}};
}
test("case, Unicode compatibility, optional @ and display names; exact priority",()=>{
  const entries=[row(1,"Nobody","beforefox"),row(2,"FoX Team","something"),row(3,"Name","fOx","telegram"),row(4,"Fox","other")];
  assert.deepEqual(searchCallerProfiles(entries,"  @ＦＯＸ  ").map(x=>x.caller.id),[3,4,2,1]);
  assert.equal(normalizeDirectoryQuery("@  "), "");
  assert.deepEqual(searchCallerProfiles(entries,""), []);
  assert.equal(directoryPlatform("telegram:333"),"Telegram");
  assert.equal(directoryPlatform("333"),"Discord");
  assert.equal(directoryPlatform("unknown"),"Unknown platform");
});
test("search covers complete directory before paging, distinguishes same handle across groups and platforms",()=>{
  const entries=Array.from({length:250},(_,i)=>row(i+1,`Name ${i+1}`,`user${i+1}`));
  entries.push(row(251,"Far Match","target","telegram","g1"),row(252,"Another","TARGET","discord","g2"),row(253,"Another","target","telegram","g3"));
  assert.deepEqual(searchCallerProfiles(entries,"@target").map(x=>[x.caller.id,x.caller.guildId]),[[251,"g1"],[252,"g2"],[253,"g3"]]);
  const results=searchCallerProfiles(entries,"user");
  assert.equal(results.length,250);
  assert.equal(directoryPage(results,1).rows.length,DIRECTORY_PAGE_SIZE);
  const last=directoryPage(results,900);
  assert.equal(last.page,13);
  assert.equal(last.rows.at(-1).caller.id,250);
  assert.equal(directoryPage(results,-1).page,1);
  assert.equal(directoryPage([],1).totalPages,1);
});
test("malformed records do not create links and query length is bounded",()=>{
  const entries=[row(3,"John","John"),{rank:1,caller:{id:0,username:"John"}},{rank:2,caller:null}];
  assert.equal(searchCallerProfiles(entries,"john").length,1);
  assert.equal(normalizeDirectoryQuery("x".repeat(500)).length,100);
});
