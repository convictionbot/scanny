import {
  ApplicationCommandType,
  Routes,
  type REST,
  type RESTPostAPIChatInputApplicationCommandsJSONBody,
} from "discord.js";

function transient(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  if ("status" in error && typeof error.status === "number") {
    return error.status === 408 || (error.status >= 500 && error.status < 600);
  }
  return "code" in error && ["ECONNRESET", "ETIMEDOUT", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT"].includes(String(error.code));
}

const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

// Retry only reads; an ambiguous write is reconciled by a later read.
async function retryRead<T>(run: () => Promise<T>, incomplete?: (value: T) => boolean): Promise<T> {
  try {
    const result = await run();
    if (!incomplete?.(result)) return result;
  } catch (error) {
    if (!transient(error)) throw error;
  }
  await delay(1000);
  return run();
}

type Definition = RESTPostAPIChatInputApplicationCommandsJSONBody;
type Row = Record<string, unknown>;
type Scope = { applicationId: string; guildId: string };
type RegistryREST = Pick<REST, "get" | "post" | "patch">;
type CommandIdentity = { name: string; id: string };

const commandRoute = ({ applicationId, guildId }: Scope) =>
  Routes.applicationGuildCommands(applicationId, guildId);

function idRoute({ applicationId, guildId }: Scope, id: string) {
  return Routes.applicationGuildCommand(applicationId, guildId, id);
}

const snowflake = (value: unknown): value is string => typeof value === "string" && /^\d{17,20}$/.test(value);

function isRow(value: unknown): value is Row {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// Compare only behavior we own. Discord may omit default-false option flags
// and empty lists on readback; order is meaningful for choices and options.
function canonicalOptions(value: unknown): unknown {
  if (value == null) return [];
  if (!Array.isArray(value)) return null;
  return value.map(option => {
    if (!isRow(option)) return null;
    return {
      type: option.type, name: option.name, description: option.description,
      required: option.required ?? false, autocomplete: option.autocomplete ?? false,
      min_value: option.min_value ?? null, max_value: option.max_value ?? null,
      min_length: option.min_length ?? null, max_length: option.max_length ?? null,
      channel_types: Array.isArray(option.channel_types) ? [...option.channel_types].sort() : [],
      choices: Array.isArray(option.choices) ? option.choices.map(choice =>
        isRow(choice) ? { name: choice.name, value: choice.value } : null) : [],
      options: canonicalOptions(option.options),
    };
  });
}

function validIdentity(row: Row, scope: Scope) {
  return row.application_id === scope.applicationId && (row.guild_id ?? null) === (scope.guildId ?? null)
    && snowflake(row.id);
}

function matchesDefinition(row: Row, command: Definition) {
  return row.description === command.description
    && (row.default_member_permissions ?? null) === (command.default_member_permissions ?? null)
    && (row.nsfw ?? false) === (command.nsfw ?? false)
    && JSON.stringify(canonicalOptions(row.options)) === JSON.stringify(canonicalOptions(command.options));
}

function findCommand(items: Row[], name: string) {
  const matching = items.filter(row => row.name === name && (row.type === ApplicationCommandType.ChatInput || row.type == null));
  if (!matching.length) return { kind: "missing" as const };
  if (matching.length !== 1 || matching[0]!.type !== ApplicationCommandType.ChatInput) return { kind: "ambiguous" as const };
  return { kind: "found" as const, row: matching[0]! };
}

async function readRegistry(rest: Pick<REST, "get">, scope: Scope): Promise<Row[]> {
  const response = await rest.get(commandRoute(scope));
  // Do not turn a broken or partial non-list response into a mass create.
  if (!Array.isArray(response) || !response.every(row => isRow(row) && typeof row.name === "string" && typeof row.type === "number")) {
    throw new Error("Invalid Discord command registry");
  }
  return response;
}

function inspect(items: Row[], scope: Scope, commands: readonly Definition[]) {
  const verified: string[] = [], missing: string[] = [], mismatched: string[] = [];
  const ids = new Map<string, string>();
  for (const command of commands) {
    const match = findCommand(items, command.name);
    if (match.kind === "missing") missing.push(command.name);
    else if (match.kind !== "found" || !validIdentity(match.row, scope) || !matchesDefinition(match.row, command)) {
      mismatched.push(command.name);
    } else {
      verified.push(command.name);
      ids.set(command.name, match.row.id as string);
    }
  }
  return { verified, missing, mismatched, ids };
}

async function readMenu(rest: Pick<REST, "get">, scope: Scope, commands: readonly Definition[]) {
  return retryRead(async () => inspect(await readRegistry(rest, scope), scope, commands),
    result => result.missing.length > 0 || result.mismatched.length > 0);
}

function commandPayload(definition: Definition, editing: boolean) {
  const { integration_types, contexts, type: _type, dm_permission, ...body } = definition;
  // Guild endpoints accept guild-local definitions, not global install or
  // interaction contexts. PATCH must not attempt to change the command type.
  return {
    ...body,
    options: definition.options ?? [],
    default_member_permissions: definition.default_member_permissions ?? null,
    nsfw: definition.nsfw ?? false,
    ...(editing ? {} : { type: ApplicationCommandType.ChatInput }),
  };
}

async function reconcile(rest: RegistryREST, scope: Scope, commands: readonly Definition[], pause: () => Promise<void>) {
  const names = commands.map(command => command.name);
  if (!names.length || new Set(names).size !== names.length) throw new Error("Expected a nonempty list of unique Discord slash commands");
  const initial = await retryRead(() => readRegistry(rest, scope));
  const creates: string[] = [], updates: string[] = [];
  for (const command of commands) {
    const match = findCommand(initial, command.name);
    if (match.kind === "missing") {
      await rest.post(commandRoute(scope), { body: commandPayload(command, false) });
      creates.push(command.name);
      await pause();
    } else if (match.kind === "found" && validIdentity(match.row, scope) && !matchesDefinition(match.row, command)) {
      await rest.patch(idRoute(scope, match.row.id as string), { body: commandPayload(command, true) });
      updates.push(command.name);
      await pause();
    }
    // A malformed or ambiguous ID is never overwritten. Existing unrelated
    // names (including /ticket), context menus and permissions are untouched.
  }
  const menu = creates.length || updates.length
    ? await readMenu(rest, scope, commands)
    : inspect(initial, scope, commands);
  const confirmed = (names: string[]): CommandIdentity[] =>
    names.flatMap(name => { const id = menu.ids.get(name); return id ? [{ name, id }] : []; });
  return { ...menu, created: confirmed(creates), updated: confirmed(updates) };
}

const paceWrite = () => delay(300);

const STANDARD_GUILD_COMMANDS = new Set(["display", "scan", "pnl", "conditions", "status", "callstatus", "wallet", "treasury", "help", "commands", "callfeed"]);

export function syncDiscordGuildCommandMenu(rest: RegistryREST, applicationId: string, guildId: string,
  definitions: readonly Definition[], pause = paceWrite) {
  // Explicit allowlist: never register /ticket or /ticketpanel here.
  const commands = definitions.filter(command => STANDARD_GUILD_COMMANDS.has(command.name));
  if (commands.length !== STANDARD_GUILD_COMMANDS.size) throw new Error("Missing standard Discord guild definitions");
  return reconcile(rest, { applicationId, guildId }, commands, pause);
}

/** One worker, deduplicated by guild. Startup/event callers enqueue rather
 * than start parallel REST floods. No automatic write retry inside a drain. */
export function createDiscordGuildCommandQueue({
  isInstalled, sync, onError, pause = () => delay(200),
}: {
  isInstalled: (guildId: string) => boolean;
  sync: (guildId: string) => Promise<void>;
  onError: (guildId: string, error: unknown) => void;
  pause?: () => Promise<void>;
}) {
  const pending = new Set<string>();
  let running: Promise<void> | undefined;
  let current: string | undefined;

  async function drain() {
    while (pending.size) {
      const guildId = pending.values().next().value!;
      pending.delete(guildId);
      if (!isInstalled(guildId)) continue;
      current = guildId;
      try { await sync(guildId); }
      catch (error) { onError(guildId, error); }
      finally { current = undefined; }
      await pause();
    }
  }
  function enqueue(guildIds: Iterable<string>) {
    for (const guildId of guildIds) if (guildId !== current) pending.add(guildId);
    if (!running) {
      running = drain().finally(() => {
        running = undefined;
        // Catch an enqueue arriving after the last loop check.
        if (pending.size) void enqueue([]);
      });
    }
    return running;
  }
  return { enqueue, forget: (guildId: string) => pending.delete(guildId) };
}
