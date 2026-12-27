import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import express from "express";
import type { AddressInfo } from "node:net";
import { createAdminSessionToken, ADMIN_SESSION_COOKIE } from "../services/adminWalletAuth";

const url=process.env.SCANNY_TEST_DATABASE_URL;
const source="1586177111088173209", receiver="1586177111088173210", owner="1585112363684864002", destOwner="1585112363684864003", channel="1586626820768403466", dest="1586626820768403467";
const scan={mint:"So11111111111111111111111111111111111111112",priceUsd:.3,name:"Token",symbol:"T",liquidityUsd:3000,riskLevel:"low"};
const mockGateway=vi.hoisted(()=>({ownedChannels:vi.fn()}));
vi.mock("../services/discordBot",()=>({getInstalledGuilds:()=>[],discordFeedGateway:mockGateway}));
vi.mock("../services/telegramBot",()=>({getTelegramBotStatus:()=>({connected:false,botTag:null})}));
vi.mock("../services/discordOAuth",()=>({isCurrentTeamMember:()=>false}));
describe.skipIf(!url)("public mirror with disposable PostgreSQL",()=>{
  let db:typeof import("@workspace/db"), svc:typeof import("../services/monetizedFeed");
  let server:ReturnType<ReturnType<typeof express>["listen"]>, base:string;
  const event=(callId:number,calledAt=new Date())=>({callId,calledAt,guildId:source,channelId:channel,ephemeral:false,publicChannel:true,certified:true,scan});
  beforeAll(async()=>{
    const u=new URL(url!);
    if(u.protocol!=="postgresql:"||u.hostname!=="127.0.0.1"||u.pathname!=="/scanny_ci"||u.username!=="scanny_ci"||u.search)throw Error("Require disposable loopback database");
    vi.stubEnv("DATABASE_URL",url!); vi.stubEnv("MONETIZED_FEED_MIRROR_ENABLED","true"); vi.stubEnv("SESSION_SECRET","local feed fixture session secret"); vi.stubEnv("ADMIN_VAULT_ONLY","false"); vi.stubEnv("ADMIN_ALLOWED_ORIGINS","");
    db=await import("@workspace/db"); svc=await import("../services/monetizedFeed");
    const app=express(); app.use(express.json()); app.use("/api",(await import("../routes/communityDashboard")).default);
    server=app.listen(0,"127.0.0.1"); await new Promise<void>(resolve=>server.once("listening",resolve));
    base=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async()=>{
    if(server)await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));
    if(db){
      await db.db.delete(db.monetizedFeedOutboxTable).where(eq(db.monetizedFeedOutboxTable.sourceGuildId,source));
      for(const id of [source,receiver])await db.db.delete(db.monetizedFeedSettingsTable).where(eq(db.monetizedFeedSettingsTable.guildId,id));
      await db.pool.end();
    }
    vi.unstubAllEnvs();
  });
  it("defaults both off, enqueues only new explicit consent, dedupes and refuses stale/disabled delivery",async()=>{
    expect(await svc.getFeedSettings(source,owner)).toEqual({sharePublicCalls:false,receiveChannelId:null});
    expect(await svc.enqueueMonetizedFeed(event(1))).toBe(0);
    const earlier=new Date(Date.now()-1000);
    await svc.saveFeedSettings(source,owner,{sharePublicCalls:true,receiveChannelId:channel});
    await svc.saveFeedSettings(receiver,destOwner,{sharePublicCalls:false,receiveChannelId:dest});
    expect(await svc.enqueueMonetizedFeed(event(2,earlier))).toBe(0);
    expect(await svc.enqueueMonetizedFeed({...event(3),ephemeral:true})).toBe(0);
    const e=event(4);
    expect(await svc.enqueueMonetizedFeed(e)).toBe(1);
    expect(await svc.enqueueMonetizedFeed(e)).toBe(0);
    const send=vi.fn(async()=>({status:"sent" as const,messageId:dest}));
    const gateway={ownedChannels:vi.fn(),isPublicSource:vi.fn(async()=>true),destination:vi.fn(async()=>({send}))};
    expect(await svc.dispatchMonetizedFeedOnce(gateway)).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
    expect(await svc.dispatchMonetizedFeedOnce(gateway)).toBe(false);
    expect(await svc.enqueueMonetizedFeed(event(5))).toBe(1);
    await svc.saveFeedSettings(receiver,destOwner,{sharePublicCalls:false,receiveChannelId:null});
    expect(await svc.dispatchMonetizedFeedOnce(gateway)).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
    const rows=await db.db.select().from(db.monetizedFeedOutboxTable).where(eq(db.monetizedFeedOutboxTable.sourceGuildId,source));
    expect(rows.map(r=>[r.callId,r.status])).toEqual([[4,"sent"],[5,"canceled"]]);
    expect(await svc.getFeedSettings(source,destOwner)).toEqual({sharePublicCalls:false,receiveChannelId:null});
    // Partial command updates modify only the selected preference under the same transaction lock.
    await svc.saveFeedSettings(source,owner,{receiveChannelId:channel});
    await svc.saveFeedSettings(source,owner,{sharePublicCalls:false});
    expect(await svc.getFeedSettings(source,owner)).toEqual({sharePublicCalls:false,receiveChannelId:channel});
    await svc.saveFeedSettings(source,owner,{sharePublicCalls:true});
    await svc.saveFeedSettings(source,owner,{receiveChannelId:null});
    expect(await svc.getFeedSettings(source,owner)).toEqual({sharePublicCalls:true,receiveChannelId:null});
  });
  it("only authorizes actual Discord owner and selectable channel, denies foreign IDs and team bypass",async()=>{
    mockGateway.ownedChannels.mockImplementation(async(g:string,o:string)=>g===source&&o===owner?{channels:[{id:channel,name:"test"}]}:null);
    const req=(discordUserId:string,method="GET",body?:object)=>fetch(base+"/api/dashboard/communities/discord/"+source+"/feed",{method,headers:{
      Cookie:`${ADMIN_SESSION_COOKIE}=${createAdminSessionToken({discordUserId,role:"owner"})}`,Origin:base,"Content-Type":"application/json"},body:body&&JSON.stringify(body)});
    expect((await req(destOwner)).status).toBe(403);
    expect((await req(owner)).status).toBe(200);
    expect((await req(owner,"PUT",{sharePublicCalls:true,receiveChannelId:dest})).status).toBe(400);
    expect((await req(owner,"PUT",{sharePublicCalls:false,receiveChannelId:null})).status).toBe(200);
    expect(await svc.getFeedSettings(source,owner)).toEqual({sharePublicCalls:false,receiveChannelId:null});
  });
  it("revokes source sharing while saved receiving destination is unavailable, without changing reception",async()=>{
    await svc.saveFeedSettings(source,owner,{sharePublicCalls:true,receiveChannelId:channel});
    mockGateway.ownedChannels.mockImplementation(async(g:string,o:string)=>g===source&&o===owner?{channels:[{id:dest,name:"new"}]}:null);
    const put=(body:object)=>fetch(base+"/api/dashboard/communities/discord/"+source+"/feed",{method:"PUT",headers:{
      Cookie:`${ADMIN_SESSION_COOKIE}=${createAdminSessionToken({discordUserId:owner,role:"owner"})}`,Origin:base,"Content-Type":"application/json"},body:JSON.stringify(body)});
    // The stale destination is no longer eligible, and cannot be reasserted.
    expect((await put({receiveChannelId:channel})).status).toBe(400);
    expect((await put({sharePublicCalls:false,receiveChannelId:channel})).status).toBe(400);
    expect(await svc.getFeedSettings(source,owner)).toEqual({sharePublicCalls:true,receiveChannelId:channel});
    const revoked=await put({sharePublicCalls:false});
    expect(revoked.status).toBe(200);
    expect(await revoked.json()).toMatchObject({sharePublicCalls:false,receiveChannelId:channel});
    // Independent simultaneous updates are merged under the settings transaction lock.
    const [share,receive]=await Promise.all([put({sharePublicCalls:true}),put({receiveChannelId:dest})]);
    expect([share.status,receive.status]).toEqual([200,200]);
    expect(await svc.getFeedSettings(source,owner)).toEqual({sharePublicCalls:true,receiveChannelId:dest});
    // Concurrent revocation and switching reception off leaves both revoked.
    const [stopShare,stopReceive]=await Promise.all([put({sharePublicCalls:false}),put({receiveChannelId:null})]);
    expect([stopShare.status,stopReceive.status]).toEqual([200,200]);
    expect(await svc.getFeedSettings(source,owner)).toEqual({sharePublicCalls:false,receiveChannelId:null});
    expect((await put({})).status).toBe(400);
    expect((await put({sharePublicCalls:"false"})).status).toBe(400);
    expect((await put({other:true})).status).toBe(400);
  });

});
