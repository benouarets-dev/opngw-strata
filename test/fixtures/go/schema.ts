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
  relations,
  table,
  tenant,
  text,
  timestamp,
  tsvector,
  unique,
  uuid,
  varchar,
  vector,
  vectorIndex,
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
    // A JavaScript default with a portable one next to it: optional in Go.
    code: text()
      .notNull()
      .$defaultFn(() => "js")
      .defaultGenerator("nanoid"),
    // JSON columns with Go types of their own (encoding/json).
    prefs: json().notNull().default({}).goType("Prefs"),
    home: json().goType("netip.Addr", "net/netip"),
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

// Tags of a tenant: names are unique per tenant; ids and values from portable generators.
export const tags = table(
  "tags",
  {
    id: text().primaryKey().defaultGenerator("ulid"),
    orgId: bigint().notNull(),
    name: text().notNull(),
    uid: uuid().notNull().defaultGenerator("uuidv7"),
    seenAt: timestamp().notNull().defaultGenerator("now"),
    uses: integer().notNull().default(0),
  },
  (t) => [unique("tags_org_name_key", t.orgId, t.name), tenant(t.orgId)],
)

// The join table of projects and tags (many-to-many), scoped to the tenant too.
export const projectTags = table(
  "project_tags",
  {
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    tagId: text()
      .notNull()
      .references(() => tags.id, { onDelete: "cascade" }),
    orgId: bigint().notNull(),
  },
  (t) => [primaryKey(t.projectId, t.tagId), tenant(t.orgId)],
)

export const customersRelations = relations(customers, ({ many }) => ({
  items: many(orderItems),
}))

export const orderItemsRelations = relations(orderItems, ({ one }) => ({
  customer: one(customers, { fields: [orderItems.orderId], references: [customers.id] }),
}))

export const projectsRelations = relations(projects, ({ many }) => ({
  tags: many(tags, { through: projectTags }),
}))

export const tagsRelations = relations(tags, ({ many }) => ({
  projects: many(projects, {
    through: { table: projectTags, source: projectTags.tagId, target: projectTags.projectId },
  }),
}))

// Full-text search: a generated search column (FTS5 on SQLite, tsvector on PostgreSQL).
export const articles = table("articles", {
  id: integer().primaryKey().identity(),
  title: text().notNull(),
  body: text(),
  search: tsvector(undefined, {
    source: ["title", "body"],
    config: "english",
    weights: { title: "A", body: "B" },
  }),
})

export const events = table("events", {
  name: text().notNull(),
  at: timestamp().notNull(),
})

export const mood = pgEnum("mood", ["happy", "sad", "so-so"])

export const documents = pgTable(
  "documents",
  {
    id: integer().primaryKey().identity(),
    uid: uuid().notNull().defaultRandom(),
    tags: text().array().notNull(),
    scores: integer().array(),
    embedding: vector(undefined, { dimensions: 3 }),
    mood: mood().notNull(),
    moods: mood("moods").array(),
    meta: jsonb().notNull().default({}),
    at: timestamp(undefined, { withTimezone: false }),
    // A plain tsvector the application writes (PostgreSQL only).
    fts: tsvector(undefined, { config: "simple" }),
  },
  (t) => [
    vectorIndex("documents_embedding_idx").on(t.embedding).hnsw({ metric: "cosine", m: 16 }),
    vectorIndex("documents_embedding_l2_idx").on(t.embedding).ivfflat({ metric: "l2", lists: 1 }),
  ],
)
