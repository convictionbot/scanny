import { describe, expect, it, vi } from "vitest";
import { feedNonce, isDiscordPublicFeedSource, projectPublicFeedQuote, publicFeedMessage } from "../services/monetizedFeedPolicy";
import { createDiscordFeedGateway, isPublicFeedSourceChannel } from "../services/discordMonetizedFeedGateway";
import { ChannelType } from "discord.js";
const guildId="1586177111088173209", channelId="1586626820768403466", ownerId="1585112363684864002";
const mint="So11111111111111111111111111111111111111112";
const scan={mint,priceUsd:.003,name:"Token <@1585112363684864002> https://evil.invalid/secret",symbol:"T",marketCapUsd:120000,marketCapBasis:"market_cap",liquidityUsd:1000,riskLevel:"high",riskScore:7, caller:"PRIVATE_CALLER", guildId, wallet:"PRIVATE_WALLET", riskFlags:["PRIVATE_STRATEGY"], links:{website:"https://hidden.invalid"}};
describe("public certified feed policy",()=>{
  it("requires explicit visible Discord guild context and rejects DMs, unknown visibility and ephemeral",()=>{
    expect(isDiscordPublicFeedSource({guildId,channelId,ephemeral:false,publicChannel:true})).toBe(true);
    for (const input of [{guildId,channelId,ephemeral:true,publicChannel:true},{guildId,channelId,ephemeral:false},{guildId:"telegram:-1",channelId,ephemeral:false,publicChannel:true}]) expect(isDiscordPublicFeedSource(input)).toBe(false);
  });
  it("allowlists token metrics, sanitizes labels and embeds no private data",()=>{
    const quote=projectPublicFeedQuote(scan)!;
    const card=publicFeedMessage(quote,new Date("2026-12-26T00:00:00Z"),feedNonce(1,guildId,channelId));
    const serialized=JSON.stringify(card);
    for(const value of ["PRIVATE_CALLER","PRIVATE_WALLET","PRIVATE_STRATEGY",guildId,ownerId,"evil.invalid","hidden.invalid"]) expect(serialized).not.toContain(value);
    expect(serialized).toContain(mint);
    expect(serialized).toContain("Entry Cap");
    expect(card.allowed_mentions.parse).toEqual([]);
    expect(card.enforce_nonce).toBe(true);
    expect(projectPublicFeedQuote({...scan,mint:"abc"})).toBeNull();
    expect(projectPublicFeedQuote({...scan,priceUsd:0})).toBeNull();
    expect(feedNonce(1,guildId,channelId)).toBe(feedNonce(1,guildId,channelId));
    expect(feedNonce(2,guildId,channelId)).not.toBe(feedNonce(1,guildId,channelId));
  });
  it("requires actual guild text, @everyone access, and a rightful owner; external sends are mocked",async()=>{
    const everyone={id:guildId};
    const guild={id:guildId, ownerId, roles:{everyone}, channels:{fetch:vi.fn()},members:{fetchMe:vi.fn(async()=>({id:"bot"}))}};
    const channel={id:channelId,name:"feed",type:ChannelType.GuildText,guild,permissionsFor:vi.fn(()=>({has:()=>true}))};
    guild.channels.fetch.mockImplementation(async(id?:string)=>id?channel:new Map([[channelId,channel]]));
    const client={isReady:()=>true,guilds:{cache:new Map([[guildId,guild]]),fetch:vi.fn(async()=>guild)}};
    const fetcher=vi.fn(async()=>Response.json({id:channelId}));
    const gateway=createDiscordFeedGateway(()=>client as never,fetcher as never);
    expect(isPublicFeedSourceChannel(channel)).toBe(true);
    expect(isPublicFeedSourceChannel({...channel,type:ChannelType.GuildAnnouncement})).toBe(false);
    expect(isPublicFeedSourceChannel({...channel,permissionsFor:()=>({has:()=>false})})).toBe(false);
    expect(await gateway.ownedChannels(guildId,channelId)).toBeNull();
    expect(await gateway.ownedChannels(guildId,ownerId)).toEqual({channels:[{id:channelId,name:"feed"}]});
    expect(await gateway.isPublicSource(guildId,ownerId,channelId)).toBe(true);
    const dest=await gateway.destination(guildId,ownerId,channelId);
    vi.stubEnv("DISCORD_BOT_TOKEN","fixture-only");
    try{
      const msg=publicFeedMessage(projectPublicFeedQuote(scan)!,new Date(),feedNonce(1,guildId,channelId));
      expect(await dest!.send(msg)).toEqual({status:"sent",messageId:channelId});
      fetcher.mockResolvedValueOnce(new Response("rate", {status:429,headers:{"retry-after":"2"}}));
      expect(await dest!.send(msg)).toEqual({status:"retry",reason:"rate_limit",retryMs:2000});
      fetcher.mockRejectedValueOnce(new Error("ambiguous"));
      expect(await dest!.send(msg)).toEqual({status:"uncertain",reason:"send_unconfirmed"});
      expect(fetcher).toHaveBeenCalledTimes(3);
    }finally{vi.unstubAllEnvs();}
  });
});
