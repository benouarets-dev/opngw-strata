---
title: Full-text search
description: Search text columns with one API on SQLite (FTS5) and PostgreSQL (tsvector) — match, rank and headline in TypeScript and Go, web search query syntax, and the differences between the databases.
updated: 2026-12-05
audience: developers
tags: [strata, full-text search, fts5, tsvector, postgres, sqlite, go]
---

A search column makes text columns of a table searchable. On PostgreSQL it is a generated
`tsvector` column with a GIN index; on SQLite migrations create an FTS5 table that triggers keep
in sync with the table. Queries use the same three operators on both databases, in TypeScript
and Go: `match` (a condition), `rank` (relevance, higher is better) and `headline` (a fragment
with the matches marked).

## Declaring a search column

```ts title="src/db/schema.ts"
import { integer, table, text, tsvector } from "@opngw/strata"

export const articles = table("articles", {
  id: integer().primaryKey().identity(),
  title: text().notNull(),
  body: text(),
  search: tsvector(undefined, {
    source: ["title", "body"], // text columns of the table, in order
    config: "english", // text search configuration; default "simple"
    weights: { title: "A", body: "B" }, // optional, A (highest) to D (the default)
  }),
})
```

- `source` names text columns (`text`, `varchar`, enumerations) of the same table. The search
  column is generated from them: it is not part of rows, inserts or updates, in TypeScript
  (`InferSelect`, `InferInsert`) and in Go (no field of the row struct; the typed columns get a
  `strata.Search`).
- `config` is the PostgreSQL text search configuration (`simple`, `english`, `german`, …). On
  SQLite it picks the FTS5 tokenizer: `porter unicode61 remove_diacritics 0` for `english`,
  `unicode61 remove_diacritics 0` otherwise; `tokenize` sets another one.
- On SQLite the table needs a single `integer` (or `bigint`) primary key: the FTS5 table follows
  its rowid.
- The SQLite binding of opngw does not take search columns yet: its database node refuses
  virtual tables, so a migration that creates the FTS5 table fails there (`denied`). They work
  with `node:sqlite`, a `database/sql` SQLite driver and PostgreSQL (also through opngw's
  PostgreSQL binding).
- Without `source`, `tsvector()` is a plain PostgreSQL `tsvector` column (`pgTable` only) that
  the application writes, for example with `to_tsvector` in SQL. TypeScript reads it as text; Go
  leaves it out of rows. `match`, `rank` and `headline` work on it as well.

What migrations create:

| PostgreSQL                                                                                                                       | SQLite                                                                                                              |
| -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `"search" tsvector GENERATED ALWAYS AS (setweight(to_tsvector('english'::regconfig, coalesce("title", '')), 'A') \|\| …) STORED` | `CREATE VIRTUAL TABLE "articles_search_fts" USING fts5("title", "body", content='articles', content_rowid='id', …)` |
| `CREATE INDEX "articles_search_idx" ON "articles" USING gin ("search")` (unless the table declares an index on the column)       | triggers `articles_search_fts_ai`, `_ad`, `_au` after insert, delete and update, then `'rebuild'` for existing rows |

Changing the sources, weights or config is a migration: PostgreSQL drops and adds the generated
column (and its index), SQLite drops and recreates the FTS5 table and indexes the rows again.
Neither loses data.

## Searching

```ts example
import { desc, headline, match, rank } from "@opngw/strata"

const q = 'cat -garden "lazy dog" or fox'
const hits = await db
  .select({
    id: articles.id,
    title: articles.title,
    rank: rank(articles.search, q),
    snippet: headline(articles.search, articles.body, q),
  })
  .from(articles)
  .where(match(articles.search, q))
  .orderBy(desc(rank(articles.search, q)))
  .limit(10)
// { id: number; title: string; rank: number; snippet: string | null }[]

const rows = await db.select().from(articles).where(match(articles.search, "cat")) // whole rows
```

```go example
type Hit struct {
    ID      int32
    Title   string
    Rank    float64
    Snippet string
}

q := `cat -garden "lazy dog" or fox`
hits, err := strata.Select(ctx, strata.From(queries.Articles),
    func(r *Hit) []strata.Field {
        return []strata.Field{
            db.Articles.ID.Into(&r.ID),
            db.Articles.Title.Into(&r.Title),
            db.Articles.Search.Rank(q).Into(&r.Rank),
            db.Articles.Search.Headline(db.Articles.Body, q).Into(&r.Snippet),
        }
    },
    strata.Where(db.Articles.Search.Match(q)),
    strata.OrderBy(db.Articles.Search.Rank(q).Desc()),
    strata.Limit(10),
)

rows, err := queries.Articles.List(ctx, strata.Where(db.Articles.Search.Match("cat"))) // whole rows
```

`match` is a condition like any other: combine it with `and`, use it in relational queries,
updates, deletes, counts, batches and inside `withTenant` / `WithTenant`. `rank` and `headline`
are expressions for the select list and `ORDER BY`; Go's `Page` (cursor pagination) orders by
columns only and refuses them.

### Headline options

```ts example
headline(articles.search, articles.body, q, {
  start: "<mark>",
  stop: "</mark>",
  ellipsis: "…",
  maxWords: 20,
})
```

```go example
db.Articles.Search.Headline(db.Articles.Body, q, strata.HeadlineOptions{
    Start:    "<mark>",
    Stop:     "</mark>",
    Ellipsis: "…",
    MaxWords: 20,
})
```

The text column must be one of the sources. The headline is the stored text with markers: it is
not HTML-escaped, so escape it before rendering it as HTML (except for the markers). In Go a NULL
text gives `""`.

## Query syntax

The query is web search syntax on both databases, the syntax of PostgreSQL's
`websearch_to_tsquery`: user input can be passed as it is.

| Input        | Means                                 |
| ------------ | ------------------------------------- |
| `cat dog`    | both words                            |
| `"lazy dog"` | the phrase                            |
| `cat or dog` | either (`or` binds weaker than words) |
| `cat -dog`   | `cat` without `dog`                   |

On SQLite Strata translates it into an FTS5 query of quoted terms (`websearchToFts5` /
`strata.WebsearchToFTS5`), so characters that are FTS5 syntax (`*`, `:`, `^`, `NEAR`, column
filters) are plain text and never cause a syntax error.

## Differences between the databases

| Topic                   | PostgreSQL                                                                      | SQLite (FTS5)                                                                                     |
| ----------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Words                   | the configuration's dictionary: stemming and stop words (`english` drops "the") | the tokenizer: `porter` stems English, no stop words; other languages are not stemmed             |
| Only negations (`-dog`) | rows without the word                                                           | nothing (FTS5's `NOT` needs a positive term); a group of only negations is dropped                |
| `rank`                  | `ts_rank` (small fractions)                                                     | `-bm25(…)` with the weights A 1.0, B 0.4, C 0.2, D 0.1; 0 for rows that do not match              |
| `headline`              | `ts_headline`: `MaxWords`, `MinWords` (half of it, at most 15); no ellipsis     | `snippet`: at most 64 tokens, the ellipsis at cut ends; the whole text for rows that do not match |
| Storage                 | a generated column on the table, GIN index                                      | an FTS5 table `<table>_<column>_fts` with external content, kept in sync by triggers              |
| Keys                    | any primary key                                                                 | a single integer primary key                                                                      |

Compare ranks of one query on one database only; their scales differ. Ordering by
`rank` descending gives the best matches first on both.
