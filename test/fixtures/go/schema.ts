// The schema of the Go code generation tests. Portable tables run on SQLite and PostgreSQL;
// `documents` is PostgreSQL only. opngw-sdk compiles and runs the generated code
// (integration/testschema there): change both together.
import {
  bigint,
  blob,
  boolean,
  enumeration,
  index,
  integer,
  json,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  real,
  table,
  tenant,
  text,
  timestamp,
  uuid,
  varchar,
  vector,
} from "../../../src/index.js"

export const customers = table(
  "customers",
  {
    id: integer().primaryKey().identity(),
    name: text().notNull(),
    email: varchar(undefined, { length: 200 }).unique(),
    tier: enumeration(["free", "pro", "enterprise-plus"]).notNull().default("free"),
    createdAt: timestamp().notNull().defaultNow(),
    deletedAt: timestamp(),
    active: boolean().notNull().default(true),
    balance: bigint().notNull().default(0),
    score: real(),
    settings: json(),
    avatar: blob(),
    ref: text()
      .notNull()
      .$defaultFn(() => crypto.randomUUID()),
  },
  (t) => [index("customers_created_idx").on(t.createdAt)],
)

export const projects = table(
  "projects",
  {
    id: uuid().primaryKey().defaultRandom(),
    orgId: bigint().notNull(),
    name: text().notNull(),
    apiURL: text("api_url"),
  },
  (t) => [tenant(t.orgId)],
)

export const orderItems = table(
  "order_items",
  {
    orderId: integer()
      .notNull()
      .references(() => customers.id, { onDelete: "cascade" }),
    line: integer().notNull(),
    qty: integer().notNull().default(1),
    note: text(),
  },
  (t) => [primaryKey(t.orderId, t.line)],
)

export const events = table("events", {
  name: text().notNull(),
  at: timestamp().notNull(),
})

export const mood = pgEnum("mood", ["happy", "sad", "so-so"])

export const documents = pgTable("documents", {
  id: integer().primaryKey().identity(),
  uid: uuid().notNull().defaultRandom(),
  tags: text().array().notNull(),
  scores: integer().array(),
  embedding: vector(undefined, { dimensions: 3 }),
  mood: mood().notNull(),
  moods: mood("moods").array(),
  meta: jsonb().notNull().default({}),
  at: timestamp(undefined, { withTimezone: false }),
})
