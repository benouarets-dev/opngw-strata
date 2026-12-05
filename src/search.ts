// Full-text search: the `tsvector` column type and the portable search operators `match`,
// `rank` and `headline`.
//
// PostgreSQL: a `tsvector` column, generated from text columns with a text search configuration
// (`GENERATED ALWAYS AS (to_tsvector(…)) STORED`) or written by the application, with a GIN
// index; queries use `websearch_to_tsquery`, `ts_rank` and `ts_headline`.
//
// SQLite: a generated search column is no column of the table. Migrations create an FTS5 table
// `<table>_<column>_fts` with external content (the table itself, by its integer primary key)
// and triggers that keep it in sync; queries use `MATCH`, `bm25` and `snippet` on it. The query
// text is web search syntax on both: words, "quoted phrases", `or` and `-word`.
//
// The Go runtime (opngw-sdk/strata, search.go) implements the same SQL; keep them in step.
import {
  Column,
  type AnyColumn,
  type ColumnValue,
  type SearchDef,
  type SearchWeight,
} from "./columns.js"
import { StrataError } from "./errors.js"
import { DialectSwitch, SQL, sql } from "./sql.js"

const CONFIG = /^[A-Za-z_][A-Za-z0-9_.]*$/
const SOURCE_KINDS = new Set(["text", "varchar", "enum"])
const WEIGHTS: Record<SearchWeight, number> = { A: 1, B: 0.4, C: 0.2, D: 0.1 }

/**
 * A `tsvector` column generated from text columns of its table: full-text search on SQLite
 * (FTS5) and PostgreSQL. It is not part of the table's rows; use it with `match`, `rank` and
 * `headline`.
 */
export class SearchColumn extends Column<string, false, true> {
  declare readonly searchColumn: true
  /** The source columns, in the order of `source` (set by `table()`). */
  sources: AnyColumn[] = []
  /** The integer primary key that the FTS5 table follows on SQLite (set by `table()`). */
  rowid: AnyColumn | undefined
}

export interface TsvectorOptions {
  /** Text search configuration (PostgreSQL `regconfig`): `simple` (default), `english`, … */
  config?: string
}

export interface SearchColumnOptions<K extends string> extends TsvectorOptions {
  /** Keys of the text columns of the table the search column is generated from. */
  source: readonly K[]
  /** Weight per source column: `A` (highest) to `D` (the default). */
  weights?: Partial<Record<K, SearchWeight>>
  /**
   * The FTS5 tokenizer on SQLite. Default: `porter unicode61 remove_diacritics 0` for
   * `english`, `unicode61 remove_diacritics 0` otherwise.
   */
  tokenize?: string
}

/**
 * A full-text search column.
 *
 * - With `source`: generated from text columns of the table, on SQLite and PostgreSQL alike;
 *   not part of rows.
 * - Without: a plain PostgreSQL `tsvector` column that the application writes (PostgreSQL only).
 *
 * Every `tsvector` column gets a GIN index on PostgreSQL unless the table declares an index on it.
 */
export function tsvector(name?: string, options?: TsvectorOptions): Column<string, false, false>
export function tsvector<const K extends string>(
  name: string | undefined,
  options: SearchColumnOptions<K>,
): SearchColumn
export function tsvector(
  name?: string,
  options: TsvectorOptions & Partial<SearchColumnOptions<string>> = {},
): AnyColumn {
  const config = options.config ?? "simple"
  if (!CONFIG.test(config)) throw new StrataError(`tsvector: invalid text search config ${config}`)
  const search: SearchDef = { config }
  if (!options.source) {
    return new Column<string, false, false>(name, { kind: "tsvector", search, dialect: "postgres" })
  }
  if (options.source.length === 0) throw new StrataError("tsvector: source is empty")
  search.source = [...options.source]
  if (options.weights) {
    const weights: Record<string, SearchWeight> = {}
    for (const [key, weight] of Object.entries(options.weights)) {
      if (weight === undefined) continue
      if (!(weight in WEIGHTS)) throw new StrataError(`tsvector: invalid weight ${weight}`)
      weights[key] = weight
    }
    search.weights = weights
  }
  if (options.tokenize !== undefined) search.tokenize = options.tokenize
  return new SearchColumn(name, { kind: "tsvector", search })
}

export function isSearchColumn(column: AnyColumn): column is SearchColumn {
  return column instanceof SearchColumn
}

/** Resolves the sources and the rowid of a table's search columns; called by `table()`. */
export function resolveSearchColumns(
  tableName: string,
  columns: Record<string, AnyColumn>,
  primaryKey: AnyColumn[],
): void {
  for (const [key, column] of Object.entries(columns)) {
    if (!(column instanceof SearchColumn)) continue
    const def = column.def.search!
    column.sources = (def.source ?? []).map((source) => {
      const c = columns[source]
      if (!c || c instanceof SearchColumn)
        throw new StrataError(`table ${tableName}: search column ${key}: no text column ${source}`)
      if (!SOURCE_KINDS.has(c.def.kind) || c.def.array)
        throw new StrataError(
          `table ${tableName}: search column ${key}: ${source} is ${c.def.kind}, not text`,
        )
      return c
    })
    for (const source of Object.keys(def.weights ?? {}))
      if (!def.source?.includes(source))
        throw new StrataError(
          `table ${tableName}: search column ${key}: weight for ${source}, which is no source`,
        )
    const [pk] = primaryKey
    column.rowid =
      primaryKey.length === 1 && (pk!.def.kind === "integer" || pk!.def.kind === "bigint")
        ? pk
        : undefined
  }
}

// --- naming and DDL --------------------------------------------------------------------------

/** The FTS5 table of a search column on SQLite. */
export function ftsTableName(column: AnyColumn): string {
  return `${column.tableName}_${column.name}_fts`
}

/** The FTS5 tokenizer of a search column. */
export function ftsTokenizer(def: SearchDef): string {
  if (def.tokenize !== undefined) return def.tokenize
  return def.config === "english"
    ? "porter unicode61 remove_diacritics 0"
    : "unicode61 remove_diacritics 0"
}

/** The weight label of each source column (`D` when none is given). */
export function sourceWeights(column: SearchColumn): SearchWeight[] {
  const weights = column.def.search!.weights
  return column.sources.map((s) => weights?.[s.key] ?? "D")
}

const quoteIdent = (name: string) => `"${name.replaceAll('"', '""')}"`
const quoteString = (value: string) => `'${value.replaceAll("'", "''")}'`

/** The expression of a generated search column on PostgreSQL. */
export function pgSearchExpression(column: SearchColumn): string {
  const config = `${quoteString(column.def.search!.config)}::regconfig`
  const text = (c: AnyColumn) => `coalesce(${quoteIdent(c.name)}, '')`
  if (!column.def.search!.weights) {
    return `to_tsvector(${config}, ${column.sources.map(text).join(" || ' ' || ")})`
  }
  const weights = sourceWeights(column)
  return column.sources
    .map((c, i) => `setweight(to_tsvector(${config}, ${text(c)}), '${weights[i]!}')`)
    .join(" || ")
}

/**
 * The SQLite statements of a search column: the FTS5 table with external content and the
 * triggers that keep it in sync with the table.
 */
export function sqliteSearchStatements(column: SearchColumn): string[] {
  const table = column.tableName
  if (!column.rowid)
    throw new StrataError(
      `table ${table}: search column ${column.name} needs a single integer primary key on SQLite (the FTS5 table follows the rowid)`,
    )
  const fts = ftsTableName(column)
  const f = quoteIdent(fts)
  const t = quoteIdent(table)
  const id = quoteIdent(column.rowid.name)
  const cols = column.sources.map((c) => quoteIdent(c.name))
  const list = cols.join(", ")
  const values = (row: string) => cols.map((c) => `${row}.${c}`).join(", ")
  const insert = `INSERT INTO ${f} (rowid, ${list}) VALUES (new.${id}, ${values("new")});`
  const remove = `INSERT INTO ${f} (${f}, rowid, ${list}) VALUES ('delete', old.${id}, ${values("old")});`
  return [
    `CREATE VIRTUAL TABLE ${f} USING fts5(${list}, content=${quoteString(table)}, content_rowid=${quoteString(column.rowid.name)}, tokenize=${quoteString(ftsTokenizer(column.def.search!))})`,
    `CREATE TRIGGER ${quoteIdent(`${fts}_ai`)} AFTER INSERT ON ${t} BEGIN\n  ${insert}\nEND`,
    `CREATE TRIGGER ${quoteIdent(`${fts}_ad`)} AFTER DELETE ON ${t} BEGIN\n  ${remove}\nEND`,
    `CREATE TRIGGER ${quoteIdent(`${fts}_au`)} AFTER UPDATE ON ${t} BEGIN\n  ${remove}\n  ${insert}\nEND`,
  ]
}

// --- queries ---------------------------------------------------------------------------------

/**
 * Translates web search syntax (PostgreSQL's `websearch_to_tsquery`: words, "quoted phrases",
 * `or`, `-word`) into an FTS5 query of quoted terms, so user input never is FTS5 syntax. Words
 * are ANDed, `or` binds weaker than AND, `-` excludes. Negations need a positive term in their
 * group (FTS5's NOT is binary); terms without letters or digits are dropped. Returns "" when no
 * term is left (the query matches nothing).
 */
export function websearchToFts5(query: string): string {
  type Term = { text: string; neg: boolean; phrase: boolean }
  const items: (Term | "or")[] = []
  let i = 0
  while (i < query.length) {
    if (/\s/.test(query[i]!)) {
      i++
      continue
    }
    let neg = false
    if (query[i] === "-") {
      neg = true
      i++
    }
    let text: string
    let phrase = false
    if (query[i] === '"') {
      const end = query.indexOf('"', i + 1)
      text = query.slice(i + 1, end < 0 ? undefined : end)
      i = end < 0 ? query.length : end + 1
      phrase = true
    } else {
      const start = i
      while (i < query.length && !/\s/.test(query[i]!) && query[i] !== '"') i++
      text = query.slice(start, i)
    }
    if (!neg && !phrase && text.toLowerCase() === "or") items.push("or")
    else if (/[\p{L}\p{N}]/u.test(text)) items.push({ text, neg, phrase })
  }
  const groups: Term[][] = [[]]
  for (const item of items) {
    if (item === "or") groups.push([])
    else groups[groups.length - 1]!.push(item)
  }
  const quote = (t: Term) => `"${t.text.replaceAll('"', '""')}"`
  const parts = groups
    .map((g) => {
      const positive = g.filter((t) => !t.neg).map(quote)
      if (positive.length === 0) return ""
      let out = positive.length > 1 ? `(${positive.join(" AND ")})` : positive[0]!
      for (const t of g.filter((t) => t.neg)) out += ` NOT ${quote(t)}`
      return out
    })
    .filter(Boolean)
  return parts.length > 1 ? parts.map((p) => `(${p})`).join(" OR ") : (parts[0] ?? "")
}

interface Searchable {
  column: AnyColumn
  def: SearchDef
}

function searchable(column: AnyColumn, what: string): Searchable {
  const def = column.def.search
  if (column.def.kind !== "tsvector" || !def)
    throw new StrataError(`${what}: ${column.tableName}.${column.name} is no tsvector column`)
  return { column, def }
}

function pgQuery(s: Searchable, query: string): SQL {
  return sql`websearch_to_tsquery(${sql.raw(`${quoteString(s.def.config)}::regconfig`)}, ${query})`
}

/** The FTS5 table of a search column and its rowid column, for SQLite; throws otherwise. */
function sqliteFts(
  s: Searchable,
  what: string,
): { fts: string; rowid: AnyColumn; column: SearchColumn } {
  if (!(s.column instanceof SearchColumn))
    throw new StrataError(
      `${what}: ${s.column.tableName}.${s.column.name} is a plain tsvector column (PostgreSQL only)`,
    )
  if (!s.column.rowid)
    throw new StrataError(
      `${what}: ${s.column.tableName} needs a single integer primary key for full-text search on SQLite`,
    )
  return { fts: ftsTableName(s.column), rowid: s.column.rowid, column: s.column }
}

/** `"table"."column"`, also inside a subquery of an unqualified statement. */
function qualified(column: AnyColumn): SQL {
  return sql`${sql.identifier(column.tableName)}.${sql.identifier(column.name)}`
}

/** A correlated FTS5 subquery: `expression` for the outer row, when it matches. */
function ftsLookup(fts: string, rowid: AnyColumn, expression: SQL, fts5: string): SQL {
  const f = sql.identifier(fts)
  return sql`(SELECT ${expression} FROM ${f} WHERE ${f} MATCH ${fts5} AND ${f}."rowid" = ${qualified(rowid)})`
}

/**
 * Rows whose search column matches the query (web search syntax: words, "quoted phrases", `or`,
 * `-word`). PostgreSQL: `column @@ websearch_to_tsquery(config, query)`; SQLite: the rowid is in
 * the FTS5 table's matches.
 */
export function match(column: AnyColumn, query: string): SQL<boolean> {
  const s = searchable(column, "match")
  return new SQL<boolean>([
    new DialectSwitch((dialect) => {
      if (dialect.name === "postgres") return sql`${column} @@ ${pgQuery(s, query)}`
      const { fts, rowid } = sqliteFts(s, "match")
      const fts5 = websearchToFts5(query)
      if (!fts5) return sql`1 = 0`
      const f = sql.identifier(fts)
      return sql`${rowid} IN (SELECT ${f}."rowid" FROM ${f} WHERE ${f} MATCH ${fts5})`
    }),
  ])
}

/**
 * How well a row matches the query; higher is better on both databases, so order with
 * `desc(rank(…))`. PostgreSQL: `ts_rank`; SQLite: `-bm25` with the source weights (A 1.0, B 0.4,
 * C 0.2, D 0.1), 0 for rows that do not match. The scales differ: compare ranks of one query only.
 */
export function rank(column: AnyColumn, query: string): SQL<number> {
  const s = searchable(column, "rank")
  return new SQL<number>([
    new DialectSwitch((dialect) => {
      if (dialect.name === "postgres") return sql`ts_rank(${column}, ${pgQuery(s, query)})`
      const { fts, rowid, column: searchColumn } = sqliteFts(s, "rank")
      const fts5 = websearchToFts5(query)
      if (!fts5) return sql`0`
      const weights = s.def.weights
        ? `, ${sourceWeights(searchColumn)
            .map((w) => String(WEIGHTS[w]))
            .join(", ")}`
        : ""
      const score = sql`-bm25(${sql.identifier(fts)}${sql.raw(weights)})`
      return sql`coalesce(${ftsLookup(fts, rowid, score, fts5)}, 0)`
    }),
  ]).mapWith(Number)
}

export interface HeadlineOptions {
  /** Inserted before every match (default `<b>`). */
  start?: string
  /** Inserted after every match (default `</b>`). */
  stop?: string
  /** Marks text left out at a cut start or end (default `…`; SQLite only, `ts_headline` marks none). */
  ellipsis?: string
  /** Length of the fragment in words (default 35, at most 64). */
  maxWords?: number
}

/**
 * A fragment of a source text column with the matches marked. PostgreSQL: `ts_headline`;
 * SQLite: `snippet` of the FTS5 table (the whole text for rows that do not match). The text is
 * not escaped: escape it before rendering it as HTML, except for the markers.
 */
export function headline<C extends AnyColumn>(
  column: AnyColumn,
  text: C,
  query: string,
  options: HeadlineOptions = {},
): SQL<ColumnValue<C>> {
  const s = searchable(column, "headline")
  const start = options.start ?? "<b>"
  const stop = options.stop ?? "</b>"
  const ellipsis = options.ellipsis ?? "…"
  const maxWords = options.maxWords ?? 35
  if (!Number.isInteger(maxWords) || maxWords < 2 || maxWords > 64)
    throw new StrataError("headline: maxWords is a whole number from 2 to 64")
  for (const v of [start, stop, ellipsis])
    if (v.includes('"')) throw new StrataError('headline: markers must not contain "')
  let index = -1
  if (column instanceof SearchColumn) {
    index = column.sources.indexOf(text)
    if (index < 0)
      throw new StrataError(
        `headline: ${text.tableName}.${text.name} is no source of ${column.tableName}.${column.name}`,
      )
  }
  return new SQL<ColumnValue<C>>([
    new DialectSwitch((dialect) => {
      if (dialect.name === "postgres") {
        const minWords = Math.max(1, Math.min(15, Math.floor(maxWords / 2)))
        const opts = `StartSel="${start}", StopSel="${stop}", MaxWords=${maxWords}, MinWords=${minWords}`
        return sql`ts_headline(${sql.raw(`${quoteString(s.def.config)}::regconfig`)}, ${text}, ${pgQuery(s, query)}, ${opts})`
      }
      const { fts, rowid } = sqliteFts(s, "headline")
      const fts5 = websearchToFts5(query)
      if (!fts5) return sql`${text}`
      const snippet = sql`snippet(${sql.identifier(fts)}, ${sql.raw(String(index))}, ${start}, ${stop}, ${ellipsis}, ${sql.raw(String(maxWords))})`
      return sql`coalesce(${ftsLookup(fts, rowid, snippet, fts5)}, ${text})`
    }),
  ])
}
