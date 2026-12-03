import {
  boolean,
  index,
  integer,
  table,
  text,
  uniqueIndex,
  type AnyTable,
} from "../../src/index.js"

/**
 * One schema in three versions, as an app would evolve it. Every call builds fresh tables (a
 * column belongs to one table).
 */
export function schemaVersion(version: 1 | 2 | 3): Record<string, AnyTable> {
  const users = table(
    "users",
    {
      id: integer().primaryKey().identity(),
      name: text().notNull(),
      email: text().notNull(),
      ...(version >= 2 ? { active: boolean().notNull().default(true) } : {}),
      ...(version === 2 ? { bio: text() } : {}),
    },
    (t) => [uniqueIndex("users_email_key").on(t.email)],
  )
  const posts = table(
    "posts",
    {
      id: integer().primaryKey().identity(),
      userId: integer()
        .notNull()
        .references(() => users.id, { onDelete: "cascade" }),
      title: version === 3 ? text() : text().notNull(),
    },
    (t) => [
      index("posts_user_idx").on(t.userId),
      ...(version >= 2 ? [index("posts_title_idx").on(t.title)] : []),
    ],
  )
  const tags = table("tags", { id: integer().primaryKey().identity(), label: text().notNull() })
  return version === 2 ? { users, posts, tags } : { users, posts }
}
