import { pgTable, uuid, text, timestamp, boolean, doublePrecision, serial, index } from "drizzle-orm/pg-core";

export const sessions = pgTable("sessions", {
  id: uuid().primaryKey(),
  ownerHash: text("owner_hash").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  sharing: boolean().notNull().default(false),
  stoppedAt: timestamp("stopped_at", { withTimezone: true }),
});

export const locations = pgTable(
  "locations",
  {
    id: serial().primaryKey(),
    sessionId: uuid("session_id").notNull().references(() => sessions.id, { onDelete: "cascade" }),
    lat: doublePrecision().notNull(),
    lng: doublePrecision().notNull(),
    accuracy: doublePrecision(),
    recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull().defaultNow(),
  },
  t => [index("locations_session_recorded_idx").on(t.sessionId, t.recordedAt)]
);
