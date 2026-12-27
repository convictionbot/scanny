type TelegramRequest = <T>(method: string, body?: Record<string, unknown>) => Promise<T>;
type Command = { command: string; description: string };
const scopes = ["default", "all_private_chats", "all_group_chats"] as const;

export interface TelegramCommandMenuReport {
  verified: string[];
  failed: string[];
  menuButton: "commands" | "web_app" | "failed";
}

const commands: Command[] = [
  { command: "start", description: "Get started with Scanny" },
  { command: "help", description: "Learn how to scan tokens and track calls" },
  { command: "commands", description: "List all Scanny commands" },
  { command: "scan", description: "Scan a Solana token by contract address" },
  { command: "pnl", description: "Get a PnL card for a token or your last call" },
  { command: "conditions", description: "Show current chain market conditions (Solana)" },
  { command: "status", description: "Check your caller status and hit rate" },
  { command: "callstatus", description: "Check your last 10 calls and reward eligibility" },
  { command: "wallet", description: "Set your payout wallet in private chat" },
  { command: "positions", description: "See your linked wallet positions in private chat" },
  { command: "link", description: "Link a group or channel with a dashboard code" },
  { command: "treasury", description: "Open the treasury on Solscan" },
];

function matches(actual: Command[], expected: Command[]) {
  return Array.isArray(actual) && actual.length === expected.length &&
    expected.every(({ command, description }, i) =>
      actual[i]?.command === command && actual[i]?.description === description);
}

// The adapter owns the retry budget. Stop making requests once it reports
// a rate limit, but allow other independent scopes to recover from local failures.
function propagateRateLimit(error: unknown) {
  if (error && typeof error === "object" && "statusCode" in error && error.statusCode === 429) {
    throw error;
  }
}

function commandsFor(type: typeof scopes[number]) {
  return commands.filter(({ command }) => {
    if (type === "all_private_chats") return command !== "link";
    if (type === "all_group_chats") return command !== "wallet" && command !== "positions";
    return true;
  });
}

export function telegramPrivateCommandNames(): string[] {
  return commandsFor("all_private_chats").map(({ command }) => command);
}

async function syncScope(request: TelegramRequest, type: typeof scopes[number]) {
  const scope = { type };
  const expected = commandsFor(type);
  const read = () => request<Command[]>("getMyCommands", { scope });
  if (matches(await read(), expected)) return true;
  if (!await request<boolean>("setMyCommands", { scope, commands: expected })) return false;
  return matches(await read(), expected);
}

async function syncButton(request: TelegramRequest): Promise<TelegramCommandMenuReport["menuButton"]> {
  // Omitting chat_id addresses the private-chat default only. Never replace
  // a configured Web App or a button Telegram doesn't recognize here.
  const read = () => request<{ type: string }>("getChatMenuButton");
  const { type } = await read();
  if (type === "web_app" || type === "commands") return type;
  if (type !== "default") return "failed";
  if (!await request<boolean>("setChatMenuButton", { menu_button: { type: "commands" } })) return "failed";
  return (await read()).type === "commands" ? "commands" : "failed";
}

export async function syncTelegramCommandMenu(request: TelegramRequest): Promise<TelegramCommandMenuReport> {
  const report: TelegramCommandMenuReport = { verified: [], failed: [], menuButton: "failed" };
  for (const type of scopes) {
    try {
      const verified = await syncScope(request, type);
      (verified ? report.verified : report.failed).push(type);
    } catch (error) {
      propagateRateLimit(error);
      report.failed.push(type);
    }
  }
  try {
    report.menuButton = await syncButton(request);
  } catch (error) {
    propagateRateLimit(error);
  }
  return report;
}
