import {
  ApplicationCommandType,
  chatInputApplicationCommandMention,
  Routes,
  type REST,
  type RESTPostAPIChatInputApplicationCommandsJSONBody,
} from "discord.js";
import { buildHelpEmbedFields, SCANNY_HELP_TITLE } from "./botPresentation";

function transient(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  if ("status" in error && typeof error.status === "number") {
    return error.status === 408 || (error.status >= 500 && error.status < 600);
  }
  return "code" in error && ["ECONNRESET", "ETIMEDOUT", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT"].includes(String(error.code));
}

// discord.js handles rate limits. Allow one more attempt for a transient
// failure or an incomplete readback, without repeating a successful write.
async function retryOnce<T>(run: () => Promise<T>, incomplete?: (value: T) => boolean): Promise<T> {
  try {
    const result = await run();
    if (!incomplete?.(result)) return result;
  } catch (error) {
    if (!transient(error)) throw error;
  }
  await new Promise(resolve => setTimeout(resolve, 1000));
  return run();
}

type Definition = RESTPostAPIChatInputApplicationCommandsJSONBody;

function matchesContexts(actual: unknown, expected: readonly number[] | undefined): boolean {
  return Array.isArray(actual) && !!expected && actual.length === expected.length
    && expected.every(value => actual.includes(value));
}

// This is the global catalog. A healthy catalog does not imply that Discord
// permits any given member to invoke a command in a particular channel.
export async function readDiscordCommandMenu(
  rest: Pick<REST, "get">,
  applicationId: string,
  commands: readonly Definition[],
) {
  return retryOnce(async () => {
    const response = await rest.get(Routes.applicationCommands(applicationId));
    const items = Array.isArray(response) ? response : [];
    const verified: string[] = [];
    const missing: string[] = [];
    const mismatched: string[] = [];
    const ids = new Map<string, string>();
    for (const command of commands) {
      const { name } = command;
      const item = items.find(row => row?.name === name && row.type === ApplicationCommandType.ChatInput);
      if (!item) {
        missing.push(name);
      } else if (item.application_id !== applicationId || item.guild_id != null ||
          typeof item.id !== "string" || !/^\d{17,20}$/.test(item.id) ||
          !matchesContexts(item.integration_types, command.integration_types) ||
          !matchesContexts(item.contexts, command.contexts) ||
          (item.default_member_permissions ?? null) !== (command.default_member_permissions ?? null)) {
        mismatched.push(name);
      } else {
        verified.push(name);
        ids.set(name, item.id);
      }
    }
    return { verified, missing, mismatched, ids };
  }, result => result.missing.length > 0 || result.mismatched.length > 0);
}

export async function syncDiscordCommandMenu(
  rest: Pick<REST, "get" | "put">,
  applicationId: string,
  commands: readonly Definition[],
) {
  const names = commands.map(command => command.name);
  if (!names.length || new Set(names).size !== names.length) {
    throw new Error("Expected a nonempty list of unique Discord slash commands");
  }
  // Update options and contexts even if Discord already knows each name.
  await retryOnce(() => rest.put(Routes.applicationCommands(applicationId), { body: commands }));
  return readDiscordCommandMenu(rest, applicationId, commands);
}

export function discordHelpMessage(ids: ReadonlyMap<string, string>): string {
  // Native mentions open the real command with Discord's access checks intact.
  // Keep the plain command and its arguments if verification is unavailable.
  const fields = buildHelpEmbedFields().map(({ name, value }) => {
    const linked = value.replace(/`\/([a-z]+)([^`]*)`/g, (original, command, args) => {
      const id = ids.get(command);
      if (!id) return original;
      const hint = args.trim() ? ` \`${args.trim()}\`` : "";
      return chatInputApplicationCommandMention(command, id) + hint;
    });
    return `**${name}**\n${linked}`;
  });
  return [
    `**${SCANNY_HELP_TITLE}**`,
    ...fields,
    ...(ids.has("callfeed") ? [`**Server owner settings**\n${chatInputApplicationCommandMention("callfeed",ids.get("callfeed")!)} \`status | on | off | share\``] : []),
    "You can also open the App Launcher beside the chat box and select Scanny.",
  ].join("\n\n");
}
