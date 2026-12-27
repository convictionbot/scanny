import { ApplicationIntegrationType, ChannelType, InteractionContextType, MessageFlags, PermissionFlagsBits, type ChatInputCommandInteraction } from "discord.js";
import { describe, expect, it, vi } from "vitest";
import { CALLFEED_COMMAND, handleCallFeedCommand } from "../services/discordCallFeedCommand";
import { SLASH_COMMANDS } from "../services/discordBot";
vi.mock("@workspace/db",()=>({db:{}}));
const guild="1586177111088173209", owner="1585112363684864002", app="1585112363684864003", channel="1586626820768403466", other="1586626820768403467";

function setup(action="status",opts: {guildId?:string|null;ownerId?:string;userId?:string;installation?:string;appId?:string;channelId?:string;type?:ChannelType;share?:boolean}={}){
  const id=opts.guildId===undefined?guild:opts.guildId;
  const interaction={
    guildId:id,guild:id?{id,ownerId:opts.ownerId??owner}:null,
    applicationId:opts.appId??app,client:{application:{id:app}},
    authorizingIntegrationOwners:{guildId:opts.installation??guild},user:{id:opts.userId??owner},
    options:{getSubcommand:()=>action,getChannel:()=>({id:opts.channelId??channel,type:opts.type??ChannelType.GuildText}),getBoolean:()=>opts.share??true},
    reply:vi.fn(async()=>{}),deferReply:vi.fn(async()=>{}),editReply:vi.fn(async()=>{}),
  };
  let state:{sharePublicCalls:boolean;receiveChannelId:string|null}={sharePublicCalls:false,receiveChannelId:null};
  const deps={
    gateway:{ownedChannels:vi.fn(async(_guild:string,_owner:string)=>({channels:[{id:channel,name:"feed"}]})),
      isPublicSource:vi.fn(),destination:vi.fn()},
    getSettings:vi.fn(async()=>state),
    saveSettings:vi.fn(async(_guild:string,_owner:string,patch:Partial<typeof state>)=>state={...state,...patch}),
    available:vi.fn(()=>false),
  };
  return {interaction,deps,run:()=>handleCallFeedCommand(interaction as unknown as ChatInputCommandInteraction,deps),getState:()=>state};
}
describe("owner-only guild-local /callfeed",()=>{
  it("registers only GuildInstall/Guild, native text channel picker, no global/DM command",()=>{
    const body=CALLFEED_COMMAND.toJSON();
    expect(body.integration_types).toEqual([ApplicationIntegrationType.GuildInstall]);
    expect(body.contexts).toEqual([InteractionContextType.Guild]);
    expect(body.default_member_permissions).toBe(PermissionFlagsBits.ManageGuild.toString());
    expect(body.options!.map(o=>o.name)).toEqual(["status","on","off","share"]);
    expect(body.options!.find(o=>o.name==="on")).toMatchObject({options:[{name:"channel",required:true,channel_types:[ChannelType.GuildText]}]});
    expect(SLASH_COMMANDS.some(c=>c.toJSON().name==="callfeed")).toBe(false);
  });
  it.each([{guildId:null},{userId:other},{ownerId:other},{installation:other},{appId:other}])("denies unauthorized context %j without gateway or DB",async(opts)=>{
    const t=setup("on",opts);
    await t.run();
    expect(t.interaction.reply).toHaveBeenCalledWith(expect.objectContaining({flags:MessageFlags.Ephemeral}));
    expect(t.deps.gateway.ownedChannels).not.toHaveBeenCalled();
    expect(t.deps.saveSettings).not.toHaveBeenCalled();
    expect(t.deps.getSettings).not.toHaveBeenCalled();
  });
  it("rechecks actual installed ownership and refuses when transferred",async()=>{
    const t=setup("on");
    t.deps.gateway.ownedChannels.mockResolvedValueOnce(null as never);
    await t.run();
    expect(t.deps.gateway.ownedChannels).toHaveBeenCalledWith(guild,owner);
    expect(t.deps.saveSettings).not.toHaveBeenCalled();
    expect(t.interaction.editReply).toHaveBeenCalledWith(expect.objectContaining({content:expect.stringContaining("actual owner")}));
  });
  it.each([{channelId:other},{type:ChannelType.GuildVoice}])("rejects an inaccessible or non-text destination %j",async(opts)=>{
    const t=setup("on",opts);
    await t.run();
    expect(t.deps.saveSettings).not.toHaveBeenCalled();
  });
  it("on selects exactly eligible channel, owner state saved independently, global off stated",async()=>{
    const t=setup("on");
    await t.run();
    expect(t.deps.saveSettings).toHaveBeenCalledWith(guild,owner,{receiveChannelId:channel});
    expect(t.interaction.deferReply).toHaveBeenCalledWith({flags:MessageFlags.Ephemeral});
    expect(t.interaction.editReply).toHaveBeenCalledWith(expect.objectContaining({content:expect.stringContaining("OFF globally")}));
    expect(t.getState()).toEqual({sharePublicCalls:false,receiveChannelId:channel});
  });
  it("off only changes reception; share separately changes source consent; status performs no writes",async()=>{
    const off=setup("off"), share=setup("share",{share:false}), status=setup();
    await off.run();await share.run();await status.run();
    expect(off.deps.saveSettings).toHaveBeenCalledWith(guild,owner,{receiveChannelId:null});
    expect(share.deps.saveSettings).toHaveBeenCalledWith(guild,owner,{sharePublicCalls:false});
    expect(status.deps.getSettings).toHaveBeenCalledWith(guild,owner);
    expect(status.deps.saveSettings).not.toHaveBeenCalled();
  });
});
