import {
  ApplicationIntegrationType, ChannelType, InteractionContextType, MessageFlags,
  PermissionFlagsBits, SlashCommandBuilder, type ChatInputCommandInteraction,
} from "discord.js";
import type { FeedGateway } from "./discordMonetizedFeedGateway";
import { discordId } from "./monetizedFeedPolicy";

export const CALLFEED_COMMAND = new SlashCommandBuilder()
  .setName("callfeed")
  .setDescription("Manage this server's certified call feed (server owner only)")
  .setIntegrationTypes(ApplicationIntegrationType.GuildInstall)
  .setContexts(InteractionContextType.Guild)
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addSubcommand(sub => sub.setName("status").setDescription("Show current feed preferences"))
  .addSubcommand(sub => sub.setName("on").setDescription("Receive future certified calls in a selected channel")
    .addChannelOption(option=>option.setName("channel").setDescription("Server text channel").addChannelTypes(ChannelType.GuildText).setRequired(true)))
  .addSubcommand(sub => sub.setName("off").setDescription("Stop receiving certified calls"))
  .addSubcommand(sub => sub.setName("share").setDescription("Allow or stop sharing future certified calls from public channels")
    .addBooleanOption(option=>option.setName("enabled").setDescription("Share public certified calls with opted-in servers").setRequired(true)));

type Choice={sharePublicCalls:boolean;receiveChannelId:string|null};
type FeedCommandDependencies = {
  gateway: FeedGateway;
  getSettings:(guildId:string,ownerId:string)=>Promise<Choice>;
  saveSettings:(guildId:string,ownerId:string,choice:Partial<Choice>)=>Promise<Choice|null>;
  available:()=>boolean;
};
const denial="Only the actual owner of a server where Scanny is installed can manage /callfeed.";

function statusText(choice:Choice, channels:{id:string;name:string}[], available:boolean){
  const channel=choice.receiveChannelId && channels.find(c=>c.id===choice.receiveChannelId);
  const destination=choice.receiveChannelId
    ? channel ? `ON → <#${channel.id}>` : "ON (previously selected channel unavailable; choose another or turn off)"
    : "OFF";
  return [
    "**Scanny certified call feed**",
    `Receive: ${destination}`,
    `Share public calls: ${choice.sharePublicCalls?"ON":"OFF"}`,
    available ? "Delivery service: enabled." : "Delivery service: OFF globally. Saved choices do not activate messages until Scanny enables delivery.",
    "Receiving and sharing are independent. Only future certified public calls are shared, without private caller data.",
  ].join("\n");
}

export async function handleCallFeedCommand(interaction:ChatInputCommandInteraction,deps:FeedCommandDependencies){
  const guildId=interaction.guildId, ownerId=interaction.user.id;
  // Discord default permissions are not an owner authorization boundary.
  // Check the installed integration, actual guild identity and invoking owner
  // here, then force-check current ownership again in the REST gateway.
  if (interaction.applicationId!==interaction.client.application.id ||
      !discordId(guildId) || !discordId(ownerId) ||
      interaction.authorizingIntegrationOwners?.guildId!==guildId ||
      interaction.guild?.id!==guildId || interaction.guild.ownerId!==ownerId) {
    await interaction.reply({content:denial,flags:MessageFlags.Ephemeral});return;
  }
  await interaction.deferReply({flags:MessageFlags.Ephemeral});
  const reply=(content:string)=>interaction.editReply({content,allowedMentions:{parse:[]}});
  try {
    const owned=await deps.gateway.ownedChannels(guildId,ownerId);
    if(!owned){await reply(denial);return;}
    const action=interaction.options.getSubcommand();
    if(action==="status"){
      await reply(statusText(await deps.getSettings(guildId,ownerId),owned.channels,deps.available()));
      return;
    }
    let patch:Partial<Choice>;
    if(action==="on"){
      const selected=interaction.options.getChannel("channel",true);
      if(!discordId(selected.id)||selected.type!==ChannelType.GuildText||!owned.channels.some(c=>c.id===selected.id)){
        await reply("Choose a text channel in this server where Scanny can view, send messages and embed links.");return;
      }
      patch={receiveChannelId:selected.id};
    }else if(action==="off"){
      patch={receiveChannelId:null};
    }else if(action==="share"){
      const enabled=interaction.options.getBoolean("enabled",true);
      if(typeof enabled!=="boolean"){await reply("Choose true or false for sharing.");return;}
      patch={sharePublicCalls:enabled};
    }else{await reply("Use /callfeed status, on, off or share.");return;}
    const saved=await deps.saveSettings(guildId,ownerId,patch);
    if(!saved){await reply("Feed destination capacity is currently full.");return;}
    await reply("Settings saved.\n"+statusText(saved,owned.channels,deps.available()));
  }catch{
    await reply("Feed settings are temporarily unavailable. Use /callfeed status to verify the current choices before trying again.");
  }
}
