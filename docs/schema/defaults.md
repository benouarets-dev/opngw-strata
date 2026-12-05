---
title: Defaults and generators
description: Database defaults, portable generators (uuid, uuidv7, ulid, nanoid, now) that run in TypeScript and Go, and JavaScript-only defaults.
updated: 2026-12-05
audience: developers
tags: [strata, defaults, uuid, ulid, nanoid, go]
---

A column with a default is optional in inserts, in TypeScript (`InferInsert`) and in generated
Go code (`strata.Opt`). Strata has three kinds of defaults.

## Database defaults

They are part of the DDL that [migrations](../migrations/index.md) create, so every client
gets them, raw SQL included.

| Declaration                | PostgreSQL                  | SQLite                                            |
| -------------------------- | --------------------------- | ------------------------------------------------- |
| `default(value)`           | `DEFAULT <literal>`         | `DEFAULT <literal>`                               |
| ``default(sql`…`)``        | `DEFAULT (…)`               | `DEFAULT (…)`                                     |
| `timestamp().defaultNow()` | `DEFAULT now()`             | `DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))` |
| `uuid().defaultRandom()`   | `DEFAULT gen_random_uuid()` | filled in by Strata (TypeScript and Go)           |

``default(sql`CURRENT_TIMESTAMP`)`` works too; on SQLite it stores `YYYY-MM-DD HH:MM:SS`,
which both runtimes read, but `defaultNow()` keeps Strata's sortable ISO format.

## Portable generators

`defaultGenerator(name)` names a generator that Strata runs at insert time, in TypeScript and in
generated Go code alike. Nothing changes in the DDL.

```ts example
import { nanoid, table, text, timestamp, ulid, uuid, uuidv7 } from "@opngw/strata"

export const tags = table("tags", {
  id: text().primaryKey().defaultGenerator("ulid"),
  uid: uuid().notNull().defaultGenerator("uuidv7"),
  slug: text().notNull().defaultGenerator("nanoid"),
  seenAt: timestamp().defaultGenerator("now"),
})

const tag = (await db.insert(tags).values({}).returning())[0] // id, uid, slug, seenAt generated

// The generators for your own code.
const id = ulid()
const uid = uuidv7()
const slug = nanoid()
```

```go example
// Generated: the columns carry Generate: strata.GenerateULID (…), so the insert fields are
// strata.Opt; unset, the Go runtime makes the value.
tag, err := q.Tags.Insert(ctx, db.TagInsert{})
fmt.Println(tag.ID, tag.UID, tag.Slug, tag.SeenAt)

// The generators for your own code.
id := strata.ULID(time.Now())
uid := strata.UUIDv7(time.Now())
slug := strata.NanoID()
```

| Generator | Columns                   | Value                                                                      |
| --------- | ------------------------- | -------------------------------------------------------------------------- |
| `uuid`    | `uuid`, `text`, `varchar` | random version 4 UUID                                                      |
| `uuidv7`  | `uuid`, `text`, `varchar` | version 7 UUID (RFC 9562): Unix milliseconds first, sorts by creation time |
| `ulid`    | `text`, `varchar`         | ULID: 26 characters of Crockford base32, time first, sorts as text         |
| `nanoid`  | `text`, `varchar`         | 21 URL-safe characters (`A-Za-z0-9_-`), 126 random bits                    |
| `now`     | `timestamp`               | the current time of the application                                        |

A generator on another column type throws when the schema loads. Both runtimes implement each
generator after its standard and are tested against the same vectors.

## JavaScript-only defaults

`$defaultFn(fn)` computes a value in TypeScript. It cannot run in Go: a not-null column whose
only default is a `$defaultFn` is a required field of the generated Go insert type. Give it a
portable default next to it and Go uses that one, while TypeScript keeps calling `fn`:

```ts example
export const customers = table("customers", {
  id: integer().primaryKey().identity(),
  code: text()
    .notNull()
    .$defaultFn(() => createCode()) // TypeScript
    .defaultGenerator("nanoid"), // Go (and the type: optional in both)
})

const [c] = await db.insert(customers).values({}).returning() // code from createCode()
```

```go example
// CustomerInsert.Code is strata.Opt[string] because of the portable default; unset, the Go
// runtime makes a nanoid. Without defaultGenerator it would be a required string field.
c, err := q.Customers.Insert(ctx, db.CustomerInsert{})
fmt.Println(c.Code)
```

In TypeScript the order is: a value you pass, then `$defaultFn`, then the generator, then
`defaultRandom` on SQLite, then the database default.
