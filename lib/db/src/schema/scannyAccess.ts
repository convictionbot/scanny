import { boolean, index, pgTable, serial, text, timestamp } from "drizzle-orm/pg-core";

export const accessEvents = pgTable("scanny_access_events", {
  id: serial("id").primaryKey(),
  subject: text("subject").notNull(),
  banned: boolean("banned").notNull(),
  actor: text("actor").notNull(),
  reason: text("reason").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, t => [index("scanny_subject_idx").on(t.subject, t.id)]);

export const scanRequests = pgTable("scanny_requests", {
  delivery: text("delivery").primaryKey(),
  sender: text("sender").notNull(),
  mint: text("mint").notNull(),
  action: text("action").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, t => [
  index("scanny_sender_idx").on(t.sender, t.createdAt),
  index("scanny_mint_idx").on(t.mint, t.createdAt),
  index("scanny_expiry_idx").on(t.createdAt),
]);

export const providerStarts = pgTable("scanny_provider_starts", {
  id: serial("id").primaryKey(),
  lane: text("lane").notNull(),
  community: text("community").notNull(),
  principal: text("principal").notNull(),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
}, t => [index("scanny_provider_window_idx").on(t.lane, t.startedAt)]);
