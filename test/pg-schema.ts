import {
  bigint,
  blob,
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uuid,
  vector,
} from "../src/index.js"

export const mood = pgEnum("mood", ["happy", "sad"])

/** PostgreSQL-only column types in one table. */
export const documents = pgTable(
  "documents",
  {
    id: integer().primaryKey().identity(),
    ref: uuid().notNull().defaultRandom(),
    title: text().notNull(),
    tags: text().array().notNull().default([]),
    scores: integer().array(),
    data: jsonb<{ pages: number; authors: string[] }>(),
    body: blob(),
    views: bigint(undefined, { mode: "bigint" }).notNull().default(0n),
    size: bigint(),
    mood: mood(),
    published: boolean().notNull().default(false),
    createdAt: timestamp().notNull().defaultNow(),
    embedding: vector(undefined, { dimensions: 3 }),
  },
  (t) => [index("documents_embedding_idx").using("hnsw").on(t.embedding).ops("vector_l2_ops")],
)
