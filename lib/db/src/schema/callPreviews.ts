import { sql } from "drizzle-orm";
import { boolean, check, index, integer, jsonb, pgTable, serial, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";

// A preview is never a token_scans entry or a call. Keep its original
// observation and source identity unchanged after a successful submission.
export const callPreviewsTable = pgTable("call_previews", {
  id: serial("id").primaryKey(),
  platform: text("platform").notNull(),
  sourceEventId: text("source_event_id").notNull(),
  senderId: text("sender_id").notNull(),
  guildId: text("guild_id").notNull(),
  channelId: text("channel_id").notNull(),
  mint: text("mint").notNull(),
  chatCaAttribution: boolean("chat_ca_attribution").notNull().default(false),
  scan: jsonb("scan").notNull(),
  receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
  submittedAt: timestamp("submitted_at", { withTimezone: true }),
  // A removed call must not make a replayed submission eligible again.
  callId: integer("call_id"),
}, (t) => ({
  event: uniqueIndex("call_previews_source_unique").on(t.platform, t.guildId, t.channelId, t.sourceEventId),
  call: uniqueIndex("call_previews_call_unique").on(t.callId),
  cooldown: index("call_previews_sender_time_idx").on(t.senderId, t.submittedAt),
  state: check("call_previews_state_check", sql`(${t.callId} is null) = (${t.submittedAt} is null)`),
}));
