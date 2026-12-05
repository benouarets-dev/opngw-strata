---
title: Types and JSON columns
description: How Strata column types map to Go, nullability, user-defined Go types for JSON columns, and generated defaults.
updated: 2026-12-05
audience: developers
tags: [strata, go, types, json]
---

| Strata column                      | Go field (NOT NULL)                            | Nullable                    | SQLite storage                          | PostgreSQL                 |
| ---------------------------------- | ---------------------------------------------- | --------------------------- | --------------------------------------- | -------------------------- |
| `text`, `varchar`                  | `string`                                       | `*string`                   | `text`                                  | `text`, `varchar(n)`       |
| `enumeration`, `text(…, { enum })` | `<Row><Field>` + consts                        | `*<Row><Field>`             | `text` + CHECK                          | `text` + CHECK             |
| `pgEnum("mood", …)`                | `Mood` + consts                                | `*Mood`                     | (PostgreSQL only)                       | `"mood"`                   |
| `integer`                          | `int32`                                        | `*int32`                    | `integer`                               | `integer`                  |
| `bigint` (both modes)              | `int64`                                        | `*int64`                    | `integer`; > 2^53 as decimal text (RPC) | `bigint`                   |
| `real`                             | `float64`                                      | `*float64`                  | `real`                                  | `double precision`         |
| `boolean`                          | `bool`                                         | `*bool`                     | `integer` 0/1                           | `boolean`                  |
| `timestamp`                        | `time.Time` (UTC)                              | `*time.Time`                | ISO 8601 text, UTC, milliseconds        | `timestamptz`, `timestamp` |
| `json`, `jsonb`                    | `json.RawMessage`                              | `json.RawMessage`, nil NULL | `text`                                  | `json`, `jsonb`            |
| `json().goType("T")`               | `T`                                            | `*T`                        | `text`                                  | `json`, `jsonb`            |
| `uuid`                             | `string`                                       | `*string`                   | `text`                                  | `uuid`                     |
| `blob`                             | `[]byte`                                       | `[]byte`, nil NULL          | `blob`                                  | `bytea`                    |
| `vector(n)`                        | `[]float32`                                    | `[]float32`, nil NULL       | (PostgreSQL only)                       | `vector(n)`                |
| `T.array()`                        | `[]T`                                          | `[]T`, nil NULL             | (PostgreSQL only)                       | `T[]`                      |
| `tsvector`                         | no field: `strata.Search` in the typed columns | —                           | FTS5 table                              | `tsvector`                 |

- **Nullability:** pointers for scalars (they compose with generics and JSON, and match TS's
  `T | null`); slices use nil for NULL, like `database/sql` does for `[]byte`. Array elements are
  never NULL in Go.
- **Big integers:** the bindings RPC sends integers beyond ±(2^53 − 1) as decimal strings; the
  runtime parses them exactly, and `integer` columns check the int32 range.
- **Timestamps on SQLite** are written as `2006-01-02T15:04:05.000Z`, exactly like
  `Date.toISOString()` and `defaultNow()`, so text order is time order and the TypeScript side
  reads Go's rows. Reads accept every format SQLite and PostgreSQL produce and return UTC.
- **Enums** are named string types with one constant per value (`CustomerTierPro`).

## Go types for JSON columns

By default a JSON column is `json.RawMessage`: `$type<T>()` is a TypeScript type, not a Go one.
`goType(type, importPath)` gives the column a Go type of your own; the runtime writes it with
`encoding/json` (its `MarshalJSON` included) and reads it back with `json.Unmarshal`.

```ts example
export const customers = table("customers", {
  // A type in the generated package: write it in a file next to strata_gen.go.
  prefs: json<Prefs>().notNull().default({}).goType("Prefs"),
  // A type of another package: the generated file imports it.
  home: json().goType("netip.Addr", "net/netip"),
  items: jsonb().goType("[]model.Item", "example.com/app/model"),
})

// TypeScript keeps the $type / generic: prefs is a Prefs here as well.
const [c] = await db
  .insert(customers)
  .values({ prefs: { theme: "dark" } })
  .returning()
console.log(c.prefs.theme, c.home)
```

```go example
type Prefs struct {
    Theme string   `json:"theme,omitempty"`
    Langs []string `json:"langs,omitempty"`
}

c, err := q.Customers.Insert(ctx, db.CustomerInsert{
    Prefs: strata.Some(db.Prefs{Theme: "dark"}),
    Home:  strata.Some(&addr), // *netip.Addr: nil writes SQL NULL
})
fmt.Println(c.Prefs.Theme, c.Home)
```

- The type is any Go type expression: `Settings`, `model.Settings`, `[]model.Item`,
  `map[string]any`. With an import path the qualifier must be the package's name; when it
  differs from the path's last element (`v2`, `go-…`) the import gets an explicit name.
- A not-null column has the type itself; a nullable one a pointer to it, so SQL NULL (nil
  pointer) and JSON's `null` (a nil slice or map) stay apart.
- The default `json.RawMessage` keeps working: invalid JSON is refused before it reaches the
  database.
- `goType` changes nothing in TypeScript or in migrations.

## Generated defaults

A column with [`defaultGenerator(name)`](../schema/defaults.md) carries
`Generate: strata.GenerateULID` (and so on) in its column definition; an insert that leaves it
unset gets a value from the runtime: `strata.UUIDv7`, `strata.ULID`, `strata.NanoID`, a v4 UUID
or the current time, exactly as the TypeScript runtime makes them.
