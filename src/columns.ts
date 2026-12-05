import type { Dialect, DialectName } from "./dialect.js"
import { StrataError } from "./errors.js"
import { GENERATOR_NAMES, type GeneratorName } from "./generators.js"
import { ColumnRef, SQL, type SQLWrapper } from "./sql.js"

export type ColumnKind =
  | "text"
  | "varchar"
  | "integer"
  | "bigint"
  | "real"
  | "boolean"
  | "timestamp"
  | "json"
  | "jsonb"
  | "uuid"
  | "enum"
  | "pgEnum"
  | "blob"
  | "vector"
  | "tsvector"

/** A Go type for a JSON column in generated Go code (`strata generate go`). */
export interface GoType {
  /** A Go type expression: `Settings`, `model.Settings`, `map[string]any`, `[]string`. */
  type: string
  /** Import path of the package the type comes from (`example.com/app/model`). */
  import?: string
}

const GENERATOR_KINDS: Record<GeneratorName, readonly ColumnKind[]> = {
  uuid: ["uuid", "text", "varchar"],
  uuidv7: ["uuid", "text", "varchar"],
  ulid: ["text", "varchar"],
  nanoid: ["text", "varchar"],
  now: ["timestamp"],
}

export type ReferentialAction = "cascade" | "restrict" | "no action" | "set null" | "set default"

/** A native PostgreSQL enum type (`CREATE TYPE … AS ENUM`). */
export interface PgEnum<T extends string = string> {
  readonly enumName: string
  readonly values: readonly T[]
}

/** Everything Strata knows about a column at run time. */
export interface ColumnDef {
  kind: ColumnKind
  length?: number
  bigintMode?: "number" | "bigint"
  withTimezone?: boolean
  enumValues?: readonly string[]
  pgEnum?: PgEnum
  dimensions?: number
  array: boolean
  notNull: boolean
  primaryKey: boolean
  unique: boolean
  identity: boolean
  default?: { sql: SQL } | { value: unknown }
  defaultFn?: () => unknown
  /** `uuid().defaultRandom()`: `gen_random_uuid()` on PostgreSQL, filled in by Strata on SQLite. */
  defaultRandom?: boolean
  /** `timestamp().defaultNow()`. */
  defaultNow?: boolean
  /** `defaultGenerator(name)`: a portable generator both runtimes (TypeScript and Go) run. */
  generator?: GeneratorName
  /** `goType(type, importPath)`: the Go type of a JSON column in generated Go code. */
  go?: GoType
  references?: {
    column: () => Column
    onDelete?: ReferentialAction
    onUpdate?: ReferentialAction
  }
  /** Set when the type exists in one dialect only. */
  dialect?: DialectName
  /** `tsvector(name, options)`: full-text search (src/search.ts). */
  search?: SearchDef
}

/** A weight of a source column of a search column (PostgreSQL `setweight`, SQLite `bm25`). */
export type SearchWeight = "A" | "B" | "C" | "D"

/** The full-text search options of a `tsvector` column. */
export interface SearchDef {
  /** Text search configuration (PostgreSQL `regconfig`): `simple` (default), `english`, … */
  config: string
  /**
   * Keys of the text columns the search column is generated from. Without them the column is a
   * plain PostgreSQL `tsvector` the application writes.
   */
  source?: readonly string[]
  /** Weight per source column key. */
  weights?: Readonly<Record<string, SearchWeight>>
  /** FTS5 tokenizer on SQLite; derived from `config` when not given. */
  tokenize?: string
}

/**
 * A column. The type parameters drive inference: `TData` is the JS type, `TNotNull` whether
 * `null` is excluded, `THasDefault` whether an insert may leave it out.
 */
export class Column<
  TData = unknown,
  TNotNull extends boolean = boolean,
  THasDefault extends boolean = boolean,
> implements SQLWrapper {
  declare readonly _: { data: TData; notNull: TNotNull; hasDefault: THasDefault }
  /** SQL name; set by `table()` from the key (snake_case) unless given. */
  name: string
  /** Name of the table; set by `table()`. */
  tableName = ""
  /** Property key in the table definition; set by `table()`. */
  key = ""
  readonly def: ColumnDef

  constructor(
    name: string | undefined,
    def: Omit<ColumnDef, "array" | "notNull" | "primaryKey" | "unique" | "identity">,
  ) {
    this.name = name ?? ""
    this.def = {
      array: false,
      notNull: false,
      primaryKey: false,
      unique: false,
      identity: false,
      ...def,
    }
  }

  getSQL(): SQL {
    return new SQL([new ColumnRef(this)])
  }

  /** Encodes a JS value for the dialect's driver. */
  encode(value: unknown, dialect: Dialect): unknown {
    return value === null || value === undefined ? null : dialect.encode(this.def, value)
  }

  /** Decodes a driver value (set once a dialect is known). */
  decode(value: unknown, dialect: Dialect): unknown {
    return value === null || value === undefined ? null : dialect.decode(this.def, value)
  }

  /** Decodes without knowing the dialect (used by `sql.mapWith(column)`). */
  decodeAny(value: unknown): unknown {
    return value
  }

  notNull(): Column<TData, true, THasDefault> {
    this.def.notNull = true
    return this as unknown as Column<TData, true, THasDefault>
  }

  /** Primary key (implies not null). Composite keys: `primaryKey()` in the table's extras. */
  primaryKey(): Column<TData, true, THasDefault> {
    this.def.primaryKey = true
    this.def.notNull = true
    return this as unknown as Column<TData, true, THasDefault>
  }

  unique(): this {
    this.def.unique = true
    return this
  }

  /** A default: a value (inlined as a literal in DDL) or a `sql` expression. */
  default(value: TData | SQL): Column<TData, TNotNull, true> {
    this.def.default = value instanceof SQL ? { sql: value } : { value }
    return this as unknown as Column<TData, TNotNull, true>
  }

  /**
   * A default computed in JS at insert time (not in the database). It runs in TypeScript only:
   * generated Go code requires the column unless it also has a portable default
   * (`defaultGenerator`, `default`, `defaultNow`, `defaultRandom`), which Go then uses.
   */
  $defaultFn(fn: () => TData): Column<TData, TNotNull, true> {
    this.def.defaultFn = fn
    return this as unknown as Column<TData, TNotNull, true>
  }

  /**
   * A portable default: a named generator that Strata runs at insert time in TypeScript and in
   * generated Go code alike (`uuid`, `uuidv7`, `ulid`, `nanoid` for text and uuid columns, `now`
   * for timestamps). Nothing changes in the database's DDL. A `$defaultFn` on the same column
   * wins in TypeScript.
   */
  defaultGenerator(name: GeneratorName): Column<TData, TNotNull, true> {
    if (!GENERATOR_NAMES.includes(name))
      throw new StrataError(`unknown generator ${name as string}`)
    if (this.def.array || !GENERATOR_KINDS[name].includes(this.def.kind))
      throw new StrataError(
        `generator ${name} makes ${GENERATOR_KINDS[name].join(", ")} values, not ${this.def.kind}${this.def.array ? "[]" : ""}`,
      )
    this.def.generator = name
    return this as unknown as Column<TData, TNotNull, true>
  }

  /**
   * The Go type of a JSON column in generated Go code (default `json.RawMessage`): values are
   * written with `encoding/json` and read back into it. Pass the package's import path when the
   * type lives in another package: `goType("model.Settings", "example.com/app/model")`.
   */
  goType(type: string, importPath?: string): this {
    if (this.def.kind !== "json" && this.def.kind !== "jsonb")
      throw new StrataError(`goType is for json and jsonb columns, not ${this.def.kind}`)
    if (this.def.array) throw new StrataError("goType is not supported on arrays")
    if (!type.trim()) throw new StrataError("goType needs a type")
    this.def.go = importPath === undefined ? { type } : { type, import: importPath }
    return this
  }

  /** Narrows the JS type, e.g. `text().$type<"a" | "b">()` or `json().$type<Settings>()`. */
  $type<T extends TData>(): Column<T, TNotNull, THasDefault> {
    return this as unknown as Column<T, TNotNull, THasDefault>
  }

  /** A foreign key to another column. */
  references(
    column: () => Column,
    actions: { onDelete?: ReferentialAction; onUpdate?: ReferentialAction } = {},
  ): this {
    this.def.references = { column, ...actions }
    return this
  }

  /** PostgreSQL array of this type (`text[]`). */
  array(): Column<TData[], TNotNull, THasDefault> {
    this.def.array = true
    this.def.dialect = "postgres"
    return this as unknown as Column<TData[], TNotNull, THasDefault>
  }
}

export type AnyColumn = Column<any> // eslint-disable-line @typescript-eslint/no-explicit-any

/** The JS type a column yields when selected. */
export type ColumnValue<C> =
  C extends Column<infer D, infer N> ? (N extends true ? D : D | null) : never

class IntegerColumn<TNotNull extends boolean, THasDefault extends boolean> extends Column<
  number,
  TNotNull,
  THasDefault
> {
  /** Auto-generated: `GENERATED BY DEFAULT AS IDENTITY` on PostgreSQL, the rowid alias on SQLite. */
  identity(): IntegerColumn<true, true> {
    this.def.identity = true
    this.def.notNull = true
    return this as unknown as IntegerColumn<true, true>
  }
  override primaryKey(): IntegerColumn<true, THasDefault> {
    super.primaryKey()
    return this as unknown as IntegerColumn<true, THasDefault>
  }
}

class TimestampColumn<TNotNull extends boolean, THasDefault extends boolean> extends Column<
  Date,
  TNotNull,
  THasDefault
> {
  /** Defaults to the current time in the database. */
  defaultNow(): TimestampColumn<TNotNull, true> {
    this.def.defaultNow = true
    return this as unknown as TimestampColumn<TNotNull, true>
  }
  override notNull(): TimestampColumn<true, THasDefault> {
    super.notNull()
    return this as unknown as TimestampColumn<true, THasDefault>
  }
}

class UuidColumn<TNotNull extends boolean, THasDefault extends boolean> extends Column<
  string,
  TNotNull,
  THasDefault
> {
  /** A random v4 UUID: `gen_random_uuid()` on PostgreSQL, `crypto.randomUUID()` on SQLite. */
  defaultRandom(): UuidColumn<TNotNull, true> {
    this.def.defaultRandom = true
    return this as unknown as UuidColumn<TNotNull, true>
  }
  override primaryKey(): UuidColumn<true, THasDefault> {
    super.primaryKey()
    return this as unknown as UuidColumn<true, THasDefault>
  }
  override notNull(): UuidColumn<true, THasDefault> {
    super.notNull()
    return this as unknown as UuidColumn<true, THasDefault>
  }
}

// --- portable types -----------------------------------------------------------------------

/** `text` on both dialects. With `enum`, a `CHECK` constraint limits the values. */
export function text(name?: string): Column<string, false, false>
export function text<const T extends string>(
  name: string | undefined,
  options: { enum: readonly T[] },
): Column<T, false, false>
export function text(
  name?: string,
  options?: { enum: readonly string[] },
): Column<string, false, false> {
  return options
    ? new Column(name, { kind: "enum", enumValues: options.enum })
    : new Column(name, { kind: "text" })
}

/** `varchar(n)` on PostgreSQL, `text` on SQLite. */
export function varchar(
  name?: string,
  options: { length?: number } = {},
): Column<string, false, false> {
  const def: Omit<ColumnDef, "array" | "notNull" | "primaryKey" | "unique" | "identity"> = {
    kind: "varchar",
  }
  if (options.length !== undefined) def.length = options.length
  return new Column(name, def)
}

/** A portable enumeration: `text` with a `CHECK` constraint on both dialects. */
export function enumeration<const T extends string>(
  values: readonly T[],
  name?: string,
): Column<T, false, false> {
  return new Column(name, { kind: "enum", enumValues: values })
}

/** 32-bit integer (`integer`). */
export function integer(name?: string): IntegerColumn<false, false> {
  return new IntegerColumn(name, { kind: "integer" })
}

/** 64-bit integer: `bigint` on PostgreSQL, `integer` on SQLite; JS `number` or `bigint`. */
export function bigint(name?: string, options?: { mode: "number" }): Column<number, false, false>
export function bigint(
  name: string | undefined,
  options: { mode: "bigint" },
): Column<bigint, false, false>
export function bigint(
  name?: string,
  options: { mode: "number" | "bigint" } = { mode: "number" },
): Column<number | bigint, false, false> {
  return new Column(name, { kind: "bigint", bigintMode: options.mode })
}

/** Floating point: `double precision` on PostgreSQL, `real` on SQLite. */
export function real(name?: string): Column<number, false, false> {
  return new Column(name, { kind: "real" })
}

/** `boolean` on PostgreSQL, `integer` 0/1 on SQLite. */
export function boolean(name?: string): Column<boolean, false, false> {
  return new Column(name, { kind: "boolean" })
}

/** `timestamptz` (default) or `timestamp` on PostgreSQL, ISO 8601 `text` on SQLite. */
export function timestamp(
  name?: string,
  options: { withTimezone?: boolean } = {},
): TimestampColumn<false, false> {
  return new TimestampColumn(name, {
    kind: "timestamp",
    withTimezone: options.withTimezone ?? true,
  })
}

/** JSON: `json` on PostgreSQL, `text` on SQLite. Narrow with `$type<T>()`. */
export function json<T = unknown>(name?: string): Column<T, false, false> {
  return new Column(name, { kind: "json" })
}

/** `uuid` on PostgreSQL, `text` on SQLite. */
export function uuid(name?: string): UuidColumn<false, false> {
  return new UuidColumn(name, { kind: "uuid" })
}

/** Binary: `bytea` on PostgreSQL, `blob` on SQLite. */
export function blob(name?: string): Column<Uint8Array, false, false> {
  return new Column(name, { kind: "blob" })
}

// --- PostgreSQL only ----------------------------------------------------------------------

/** `jsonb` (PostgreSQL only). */
export function jsonb<T = unknown>(name?: string): Column<T, false, false> {
  return new Column(name, { kind: "jsonb", dialect: "postgres" })
}

/** Declares a native PostgreSQL enum type; call the result to make a column of it. */
export function pgEnum<const T extends string>(
  enumName: string,
  values: readonly T[],
): PgEnum<T> & ((name?: string) => Column<T, false, false>) {
  const type: PgEnum<T> = { enumName, values }
  const make = (name?: string) =>
    new Column<T, false, false>(name, { kind: "pgEnum", pgEnum: type, dialect: "postgres" })
  return Object.assign(make, type)
}

/** A pgvector `vector(dimensions)` (PostgreSQL only); JS `number[]`. */
export function vector(
  name: string | undefined,
  options: { dimensions: number },
): Column<number[], false, false> {
  return new Column(name, { kind: "vector", dimensions: options.dimensions, dialect: "postgres" })
}
