import { ApplicationCommandType, Routes, type REST, type RESTPostAPIChatInputApplicationCommandsJSONBody } from "discord.js";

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

export async function syncDiscordCommandMenu(
  rest: Pick<REST, "get" | "put">,
  applicationId: string,
  commands: readonly RESTPostAPIChatInputApplicationCommandsJSONBody[],
): Promise<{ verified: string[]; missing: string[] }> {
  const names = commands.map(command => command.name);
  if (!names.length || new Set(names).size !== names.length) {
    throw new Error("Expected a nonempty list of unique Discord slash commands");
  }

  // Always publish the full definitions so changes to options, descriptions
  // and contexts reach Discord even if the command names stayed the same.
  const route = Routes.applicationCommands(applicationId);
  await retryOnce(() => rest.put(route, { body: commands }));
  return retryOnce(async () => {
    const response = await rest.get(route);
    const registered = new Set<string>();
    if (Array.isArray(response)) {
      for (const item of response) {
        if (typeof item?.name === "string" && (item.type === undefined || item.type === ApplicationCommandType.ChatInput)) {
          registered.add(item.name);
        }
      }
    }
    return {
      verified: names.filter(name => registered.has(name)),
      missing: names.filter(name => !registered.has(name)),
    };
  }, result => result.missing.length > 0);
}
