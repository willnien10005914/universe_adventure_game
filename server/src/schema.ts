import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

// Exactly one row (id = 1): the single main mission timeline shared by
// every viewer. The whole game state is one JSON document so a reload,
// a new device, or a friend opening the page all read the same progress.
export const missionState = sqliteTable("mission_state", {
  id: integer("id").primaryKey(),
  stateJson: text("state_json").notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

// Exactly one row (id = 1): control-token hash + unlock rate limiting.
// The owner's key itself is never stored; only a salted hash lives in code.
export const authState = sqliteTable("auth_state", {
  id: integer("id").primaryKey(),
  tokenHash: text("token_hash"),
  tokenExpiresAt: integer("token_expires_at", { mode: "timestamp_ms" }),
  failedAttempts: integer("failed_attempts").notNull().default(0),
  lockedUntil: integer("locked_until", { mode: "timestamp_ms" }),
});

// Linear git-style history of mission decisions. No branches, no checkout:
// the log is a record, the mission only ever moves forward on main.
export const commits = sqliteTable("commits", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  hash: text("hash").notNull(),
  message: text("message").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
});
