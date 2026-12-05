import type { AnyColumn, ColumnDef } from "../columns.js"
import type { DialectName } from "../dialect.js"
import { StrataError } from "../errors.js"
import type { GeneratorName } from "../generators.js"
import { schemaTables, snapshotSchema } from "../migrate/snapshot.js"
import { Relations, resolveRelation } from "../relations.js"
import { isSearchColumn, sourceWeights } from "../search.js"
import { primaryKeyColumns, tableMeta, type AnyTable } from "../table.js"

/** Import path of the Go runtime (a package of the opngw Go SDK module). */
export const GO_RUNTIME = "github.com/benouarets-dev/opngw-sdk/strata"

/** Name of the generated file in the output folder. */
export const GO_FILE = "strata_gen.go"

export interface GoOptions {
  /** Go package name of the generated file. */
  package: string
  /** Checks the schema for this dialect first, like `strata generate` does for migrations. */
  dialect?: DialectName
  /** Go names of row types by SQL table name, where the singular Strata derives is wrong. */
  names?: Record<string, string>
}

const GO_KEYWORDS = new Set(
  "break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var".split(
    " ",
  ),
)

// Initialisms written in capitals, as Go's naming conventions want them (golint's list).
const INITIALISMS = new Set(
  "acl api ascii cpu css dns eof guid html http https id ip json lhs qps ram rhs rpc sla smtp sql ssh tcp tls ttl udp ui uid uuid uri url utf8 vm xml xmpp xsrf xss".split(
    " ",
  ),
)

function words(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
}

function pascalWord(word: string): string {
  const lower = word.toLowerCase()
  if (INITIALISMS.has(lower)) return lower.toUpperCase()
  return lower.charAt(0).toUpperCase() + lower.slice(1)
}

/** `created_at`, `createdAt` → `CreatedAt`; `user_id` → `UserID`. */
export function goName(name: string): string {
  const out = words(name).map(pascalWord).join("")
  if (!out) return "X"
  return /^[0-9]/.test(out) ? `X${out}` : out
}

/** The singular of an English plural, for row types (`order_items` → `order_item`). */
export function singular(word: string): string {
  const w = word.toLowerCase()
  const keep = (n: number, add = "") => word.slice(0, word.length - n) + add
  if (w.length > 3 && w.endsWith("ies")) return keep(3, "y")
  if (/(ss|sh|ch|x|z)es$/.test(w)) return keep(2)
  if (/(t|b)uses$/.test(w)) return keep(2)
  if (w.endsWith("s") && !/(ss|us|is)$/.test(w)) return keep(1)
  return word
}

function rowName(tableName: string): string {
  const parts = words(tableName)
  if (!parts.length) return "X"
  parts[parts.length - 1] = singular(parts[parts.length - 1]!)
  const name = goName(parts.join("_"))
  return name === goName(tableName) ? `${name}Row` : name
}

function quote(s: string): string {
  return JSON.stringify(s)
}

interface GoColumn {
  column: AnyColumn
  field: string
  /** The Go type without the pointer of a nullable column. */
  base: string
  /** The type of the row's field. */
  row: string
  /** Whether an insert may leave the column out. */
  optional: boolean
  kind: string
  /** A user type of a JSON column (goType). */
  custom: boolean
}

interface GoRelation {
  name: string
  field: string
  many: boolean
  target: GoTable
  sourceColumn: number
  targetColumn: number
  through?: { table: GoTable; source: number; target: number }
}

interface GoTarget {
  name: string
  columns: number[]
}

interface GoEnum {
  type: string
  values: readonly string[]
  doc: string
}

/** A tsvector column: a strata.Search of the typed columns, no field of the row. */
interface GoSearch {
  field: string
  column: AnyColumn
  /** Indexes of the source columns in GoTable.columns. */
  source: number[]
  /** One weight letter per source column, "" without weights. */
  weights: string
}

/** A pgvector index (vectorIndex, or hnsw/ivfflat on one vector column): a strata.VectorIndex. */
interface GoVectorIndex {
  /** The Go variable. */
  name: string
  index: string
  /** Index of the column in GoTable.columns. */
  column: number
  method: string
  ops: string
  with: [string, string][]
}

interface GoTable {
  table: AnyTable
  searches: GoSearch[]
  vectorIndexes: GoVectorIndex[]
  name: string
  plural: string
  row: string
  columns: GoColumn[]
  key: { type: string; columns: GoColumn[]; composite: boolean } | undefined
  tenant: GoColumn | undefined
  dialect: DialectName | undefined
  relations: GoRelation[]
  targets: GoTarget[]
}

const GENERATORS: Record<GeneratorName, string> = {
  uuid: "strata.GenerateUUID",
  uuidv7: "strata.GenerateUUIDv7",
  ulid: "strata.GenerateULID",
  nanoid: "strata.GenerateNanoID",
  now: "strata.GenerateNow",
}

/** The package qualifier a Go type expression uses (`model` in `[]model.Item`). */
function qualifier(type: string): string | undefined {
  return /(?:^|[^A-Za-z0-9_.])([A-Za-z_][A-Za-z0-9_]*)\.[A-Za-z_]/.exec(type)?.[1]
}

/** The name a package gets by default: the last path element without a /vN suffix. */
function packageOf(path: string): string {
  const parts = path.split("/")
  let last = parts[parts.length - 1]!
  if (/^v[0-9]+$/.test(last) && parts.length > 1) last = parts[parts.length - 2]!
  return last.replace(/^go-/, "").replace(/[-.]/g, "_")
}

function kindConst(def: ColumnDef): string {
  const names: Record<ColumnDef["kind"], string> = {
    text: "KindText",
    varchar: "KindVarchar",
    enum: "KindEnum",
    pgEnum: "KindPgEnum",
    integer: "KindInteger",
    bigint: "KindBigint",
    real: "KindReal",
    boolean: "KindBoolean",
    timestamp: "KindTimestamp",
    json: "KindJSON",
    jsonb: "KindJSONB",
    uuid: "KindUUID",
    blob: "KindBlob",
    vector: "KindVector",
    tsvector: "KindText",
  }
  return `strata.${names[def.kind]}`
}

function isSlice(type: string): boolean {
  return type.startsWith("[]") || type === "json.RawMessage"
}

/**
 * Generates the Go source of a schema module (`import * as schema`) for the Go runtime of the
 * opngw SDK: a struct per table, typed columns, insert, update and key types and `Queries`.
 * The output is gofmt-formatted and deterministic (tables in the order of their SQL names).
 */
export function generateGo(schema: Record<string, unknown>, options: GoOptions): string {
  if (!/^[a-z_][a-z0-9_]*$/.test(options.package) || GO_KEYWORDS.has(options.package))
    throw new StrataError(`"${options.package}" is not a Go package name`)
  if (options.dialect) snapshotSchema(schema, options.dialect)
  const tables = schemaTables(schema).sort((a, b) =>
    tableMeta(a).name < tableMeta(b).name ? -1 : tableMeta(a).name > tableMeta(b).name ? 1 : 0,
  )
  if (!tables.length) throw new StrataError("the schema has no tables")

  const taken = new Map<string, string>()
  const claim = (name: string, what: string) => {
    const owner = taken.get(name)
    if (owner)
      throw new StrataError(
        `Go name ${name} for ${what} is taken by ${owner}; rename it with go.names in strata.config`,
      )
    taken.set(name, what)
  }
  for (const reserved of ["Queries", "New", "tenantSettings", "Batch"])
    claim(reserved, "the runtime")
  const imports = new Map<string, string | undefined>()

  const enums: GoEnum[] = []
  const pgEnums = new Map<string, GoEnum>()
  const goTables: GoTable[] = []

  for (const table of tables) {
    const meta = tableMeta(table)
    const plural = goName(meta.name)
    const row = options.names?.[meta.name] ?? rowName(meta.name)
    if (!/^[A-Z][A-Za-z0-9]*$/.test(row))
      throw new StrataError(`go.names: ${row} is not an exported Go name`)
    if (["DB", "WithTenant", "Transaction", "Batch"].includes(plural))
      throw new StrataError(`table ${meta.name}: ${plural} is a method of Queries`)
    claim(row, `the rows of ${meta.name}`)
    claim(`${row}Insert`, `the inserts of ${meta.name}`)
    claim(`${row}Update`, `the updates of ${meta.name}`)
    claim(plural, `the columns of ${meta.name}`)
    claim(`${plural}Columns`, `the columns of ${meta.name}`)
    claim(`${plural}Table`, `the name of ${meta.name}`)
    claim(`spec${plural}`, `the spec of ${meta.name}`)

    const fields = new Set<string>()
    const columns: GoColumn[] = []
    const searchColumns: { field: string; column: AnyColumn }[] = []
    for (const column of Object.values(meta.columns)) {
      const def = column.def
      const field = goName(column.key)
      if (fields.has(field))
        throw new StrataError(`table ${meta.name}: two columns are named ${field} in Go`)
      fields.add(field)
      claim(`${plural}Column${field}`, `the name of ${meta.name}.${column.name}`)
      if (def.kind === "tsvector") {
        // Search columns are kept by the database: no field of rows, a strata.Search instead.
        searchColumns.push({ field, column })
        continue
      }
      let base: string
      switch (def.kind) {
        case "text":
        case "varchar":
        case "uuid":
          base = "string"
          break
        case "enum": {
          if (!def.enumValues?.length) {
            base = "string"
            break
          }
          base = `${row}${field}`
          claim(base, `the values of ${meta.name}.${column.name}`)
          enums.push({
            type: base,
            values: def.enumValues,
            doc: `the column "${column.name}" of "${meta.name}"`,
          })
          break
        }
        case "pgEnum": {
          const pg = def.pgEnum!
          const known = pgEnums.get(pg.enumName)
          if (known) {
            if (known.values.join("\0") !== pg.values.join("\0"))
              throw new StrataError(`enum ${pg.enumName} declared with different values`)
            base = known.type
            break
          }
          base = goName(pg.enumName)
          claim(base, `the PostgreSQL enum ${pg.enumName}`)
          const e = { type: base, values: pg.values, doc: `the PostgreSQL enum "${pg.enumName}"` }
          pgEnums.set(pg.enumName, e)
          break
        }
        case "integer":
          base = "int32"
          break
        case "bigint":
          base = "int64"
          break
        case "real":
          base = "float64"
          break
        case "boolean":
          base = "bool"
          break
        case "timestamp":
          base = "time.Time"
          break
        case "json":
        case "jsonb":
          base = def.go?.type ?? "json.RawMessage"
          if (def.go) {
            const q = qualifier(def.go.type)
            if (def.go.import) {
              if (!q)
                throw new StrataError(
                  `${meta.name}.${column.name}: goType ${def.go.type} names no package of ${def.go.import}`,
                )
              const name = q === packageOf(def.go.import) ? undefined : q
              const known = imports.get(def.go.import)
              if (imports.has(def.go.import) && known !== name)
                throw new StrataError(`${def.go.import} is imported under two names`)
              imports.set(def.go.import, name)
            }
          }
          break
        case "blob":
          base = "[]byte"
          break
        case "vector":
          base = "[]float32"
          break
      }
      if (def.array) {
        if (def.kind === "blob" || def.kind === "vector")
          throw new StrataError(
            `${meta.name}.${column.name}: ${def.kind} arrays are not supported in Go`,
          )
        base = `[]${base}`
      }
      const custom = !!def.go
      const rowType = def.notNull || (!custom && isSlice(base)) ? base : `*${base}`
      const hasDefault =
        def.default !== undefined ||
        !!def.defaultNow ||
        !!def.defaultRandom ||
        !!def.generator ||
        def.identity
      const isTenant = meta.tenant?.column === column
      columns.push({
        column,
        field,
        base,
        row: rowType,
        optional: !def.notNull || hasDefault || isTenant,
        kind: def.kind,
        custom,
      })
    }
    const pkColumns = primaryKeyColumns(table)
    const keyColumns = pkColumns.map((c) => columns.find((g) => g.column === c)!)
    let key: GoTable["key"]
    if (keyColumns.length === 1) {
      key = { type: keyColumns[0]!.base, columns: keyColumns, composite: false }
    } else if (keyColumns.length > 1) {
      claim(`${row}Key`, `the primary key of ${meta.name}`)
      key = { type: `${row}Key`, columns: keyColumns, composite: true }
    }
    const tenant = meta.tenant ? columns.find((g) => g.column === meta.tenant!.column) : undefined
    const searches = searchColumns.map(({ field, column }): GoSearch => {
      const sources = isSearchColumn(column) ? column.sources : []
      return {
        field,
        column,
        source: sources.map((c) => columns.findIndex((g) => g.column === c)),
        weights:
          isSearchColumn(column) && column.def.search!.weights
            ? sourceWeights(column).join("")
            : "",
      }
    })
    const vectorIndexes = meta.indexes.flatMap((i): GoVectorIndex[] => {
      const [column] = i.columns
      if (i.columns.length !== 1 || column?.def.kind !== "vector" || column.def.array) return []
      if ((i.using !== "hnsw" && i.using !== "ivfflat") || !i.ops) return []
      const local = i.name.startsWith(`${meta.name}_`) ? i.name.slice(meta.name.length + 1) : i.name
      const name = `${plural}Index${goName(local)}`
      claim(name, `the vector index ${i.name}`)
      return [
        {
          name,
          index: i.name,
          column: columns.findIndex((g) => g.column === column),
          method: i.using,
          ops: i.ops,
          with: Object.entries(i.with ?? {}).map(([k, v]) => [k, String(v)]),
        },
      ]
    })
    goTables.push({
      table,
      searches,
      vectorIndexes,
      name: meta.name,
      plural,
      row,
      columns,
      key,
      tenant,
      dialect: meta.dialect,
      relations: [],
      targets: [],
    })
  }

  // Conflict targets for upserts: the primary key, unique columns, constraints and indexes.
  for (const t of goTables) {
    const meta = tableMeta(t.table)
    const index = (c: AnyColumn) => t.columns.findIndex((g) => g.column === c)
    const sets: AnyColumn[][] = []
    const pk = primaryKeyColumns(t.table)
    if (pk.length) sets.push(pk)
    for (const c of Object.values(meta.columns)) if (c.def.unique) sets.push([c])
    for (const u of meta.uniques) sets.push(u.columns)
    for (const i of meta.indexes) if (i.unique && !i.where) sets.push(i.columns)
    const seen = new Set<string>()
    for (const set of sets) {
      const columns = set.map(index)
      if (columns.some((i) => i < 0)) continue
      const id = columns.join(",")
      if (seen.has(id)) continue
      seen.add(id)
      const name = `${t.plural}On${columns.map((i) => t.columns[i]!.field).join("")}`
      claim(name, `a conflict target of ${t.name}`)
      t.targets.push({ name, columns })
    }
  }

  // Relations (relations() in the schema), single-column keys like relational queries.
  const allRelations = Object.values(schema).filter((v): v is Relations => v instanceof Relations)
  const byName = new Map(goTables.map((t) => [t.name, t]))
  for (const t of goTables) {
    const declared = new Map<string, Relations["config"][string]>()
    for (const r of allRelations)
      if (tableMeta(r.table).name === t.name)
        for (const [k, v] of Object.entries(r.config)) declared.set(k, v)
    for (const name of [...declared.keys()].sort()) {
      const relation = declared.get(name)!
      const resolved = resolveRelation(t.table, name, relation, allRelations)
      if (resolved.sourceColumns.length !== 1 || resolved.targetColumns.length !== 1) continue
      const target = byName.get(tableMeta(relation.target).name)
      if (!target)
        throw new StrataError(
          `relation ${t.name}.${name}: ${tableMeta(relation.target).name} is not in the schema`,
        )
      const col = (g: GoTable, c: AnyColumn) => g.columns.findIndex((x) => x.column === c)
      const field = goName(name)
      const goRelation: GoRelation = {
        name,
        field,
        many: relation.kind === "many",
        target,
        sourceColumn: col(t, resolved.sourceColumns[0]!),
        targetColumn: col(target, resolved.targetColumns[0]!),
      }
      if (resolved.through) {
        const through = byName.get(tableMeta(resolved.through.table).name)
        if (!through)
          throw new StrataError(
            `relation ${t.name}.${name}: ${tableMeta(resolved.through.table).name} is not in the schema`,
          )
        goRelation.through = {
          table: through,
          source: col(through, resolved.through.source[0]!),
          target: col(through, resolved.through.target[0]!),
        }
      }
      claim(`rel${t.plural}${field}`, `the relation ${t.name}.${name}`)
      t.relations.push(goRelation)
    }
    if (t.relations.length) {
      if (t.columns.some((c) => c.field === "With"))
        throw new StrataError(
          `table ${t.name}: a column is named With in Go, as the relations field`,
        )
      claim(`${t.row}With`, `the loaded relations of ${t.name}`)
      claim(`${t.plural}Relations`, `the relations of ${t.name}`)
      claim(`${t.plural}Rel`, `the relations of ${t.name}`)
    }
  }

  const all = [...[...pgEnums.values()].sort((a, b) => (a.type < b.type ? -1 : 1)), ...enums]
  for (const e of all) {
    const seen = new Set<string>()
    for (const value of e.values) {
      const name = `${e.type}${goName(value)}`
      if (seen.has(name)) throw new StrataError(`${e.doc}: two values are named ${name} in Go`)
      seen.add(name)
      claim(name, `a value of ${e.doc}`)
    }
  }

  const kinds = new Set(goTables.flatMap((t) => t.columns.map((c) => c.kind)))
  imports.set("context", undefined)
  if (goTables.some((t) => t.columns.some((c) => c.base === "json.RawMessage")))
    imports.set("encoding/json", undefined)
  if (kinds.has("timestamp")) imports.set("time", undefined)
  imports.set(GO_RUNTIME, undefined)
  const isStd = (path: string) => !path.split("/")[0]!.includes(".")
  const spec = (path: string) => {
    const name = imports.get(path)
    return name ? `${name} ${quote(path)}` : quote(path)
  }
  const paths = [...imports.keys()].sort()
  const std = paths.filter(isStd)
  const other = paths.filter((p) => !isStd(p))

  const out: string[] = []
  const line = (s = "") => out.push(s)
  line("// Code generated by strata generate go. DO NOT EDIT.")
  line("// Source: the Strata schema; change it and run `strata generate go` again.")
  line()
  line(`package ${options.package}`)
  line()
  line("import (")
  for (const i of std) line(`\t${spec(i)}`)
  line()
  for (const i of other) line(`\t${spec(i)}`)
  line(")")

  for (const e of all) {
    line()
    line(`// ${e.type} is the type of ${e.doc}.`)
    line(`type ${e.type} string`)
    line()
    line(`// The values of ${e.type}.`)
    line("const (")
    for (const l of aligned(
      e.values.map((v) => [`${e.type}${goName(v)}`, `${e.type} = ${quote(v)}`]),
    ))
      line(`\t${l}`)
    line(")")
  }

  for (const t of goTables) emitTable(t, line)

  const settings = [
    ...new Set(goTables.flatMap((t) => (t.tenant ? [tableMeta(t.table).tenant!.setting] : []))),
  ].sort()
  if (!settings.length) settings.push("app.tenant_id")

  line()
  line("// Queries runs the typed queries of the schema on a strata.DB.")
  line("type Queries struct {")
  for (const l of aligned([
    ["db", "*strata.DB"],
    ...goTables.map((t): [string, string] => [t.plural, `strata.Table[${tableTypes(t)}]`]),
  ]))
    line(`\t${l}`)
  line("}")
  line()
  line("// New returns the queries of the schema on db.")
  line("func New(db *strata.DB) *Queries {")
  line("\tq := &Queries{db: db}")
  for (const t of goTables) line(`\tq.${t.plural} = spec${t.plural}.On(db)`)
  line("\treturn q")
  line("}")
  line()
  line("// DB returns the database the queries run on.")
  line("func (q *Queries) DB() *strata.DB {")
  line("\treturn q.db")
  line("}")
  line()
  line("// tenantSettings are the PostgreSQL settings of the schema's tenant columns.")
  line(`var tenantSettings = []string{${settings.map(quote).join(", ")}}`)
  line()
  line("// WithTenant runs fn with queries scoped to one tenant (strata.DB.WithTenant): tables")
  line("// with a tenant column read and write only its rows; on PostgreSQL in a transaction")
  line("// that sets the tenant for row-level security.")
  line(
    "func (q *Queries) WithTenant(ctx context.Context, id any, fn func(q *Queries) error) error {",
  )
  line("\treturn q.db.WithTenantSettings(ctx, id, tenantSettings, func(db *strata.DB) error {")
  line("\t\treturn fn(New(db))")
  line("\t})")
  line("}")
  line()
  line("// Batch queues statements of the schema's tables and runs them atomically: on the SQLite")
  line("// binding as one request (one transaction), on database/sql in a transaction.")
  line("type Batch struct {")
  for (const l of aligned([
    ["b", "*strata.Batch"],
    ...goTables.map((t): [string, string] => [t.plural, `strata.BatchTable[${tableTypes(t)}]`]),
  ]))
    line(`\t${l}`)
  line("}")
  line()
  line("// Batch returns an empty batch on the queries' database: queue statements, Run it, then")
  line("// read every result with its Pending.Get.")
  line("func (q *Queries) Batch() *Batch {")
  line("\tb := &Batch{b: q.db.Batch()}")
  for (const t of goTables) line(`\tb.${t.plural} = q.${t.plural}.In(b.b)`)
  line("\treturn b")
  line("}")
  line()
  line("// Run runs the queued statements (strata.Batch.Run).")
  line("func (b *Batch) Run(ctx context.Context) error {")
  line("\treturn b.b.Run(ctx)")
  line("}")
  line()
  line("// Transaction runs fn in a transaction (strata.DB.Transaction; the SQLite binding has")
  line("// none: strata.ErrUnsupported).")
  line("func (q *Queries) Transaction(ctx context.Context, fn func(q *Queries) error) error {")
  line("\treturn q.db.Transaction(ctx, func(db *strata.DB) error {")
  line("\t\treturn fn(New(db))")
  line("\t})")
  line("}")
  return out.join("\n") + "\n"
}

function tableTypes(t: GoTable): string {
  return `${t.row}, ${t.row}Insert, ${t.row}Update, ${t.key?.type ?? "strata.NoKey"}`
}

/** Width of a cell as gofmt's tabwriter counts it: in code points. */
function width(s: string): number {
  return Array.from(s).length
}

/** Lines of cells aligned the way gofmt aligns them (each cell padded to the widest + 1). */
function aligned(rows: string[][]): string[] {
  const widths: number[] = []
  for (const r of rows)
    r.forEach((cell, i) => {
      if (i < r.length - 1) widths[i] = Math.max(widths[i] ?? 0, width(cell))
    })
  return rows.map((r) =>
    r
      .map((cell, i) => (i < r.length - 1 ? cell + " ".repeat(widths[i]! - width(cell) + 1) : cell))
      .join(""),
  )
}

function columnDef(t: GoTable, c: GoColumn, keyPosition: number): string {
  const def = c.column.def
  const parts = [`Name: ${quote(c.column.name)}`, `Kind: ${kindConst(def)}`]
  if (def.array) parts.push("Array: true")
  if (def.notNull) parts.push("NotNull: true")
  if (keyPosition > 0) parts.push(`PrimaryKey: ${keyPosition}`)
  if (def.identity) parts.push("Identity: true")
  if (def.default !== undefined || def.defaultNow || def.defaultRandom) parts.push("Default: true")
  if (def.defaultRandom) parts.push("DefaultRandom: true")
  if (def.generator) parts.push(`Generate: ${GENERATORS[def.generator]}`)
  if (t.tenant === c) parts.push(`Tenant: ${quote(tableMeta(t.table).tenant!.setting)}`)
  return `{${parts.join(", ")}}`
}

function searchDef(s: GoSearch): string {
  const search = s.column.def.search!
  const parts = [`Column: ${quote(s.column.name)}`, `Config: ${quote(search.config)}`]
  if (s.source.length) parts.push(`Source: []int{${s.source.join(", ")}}`)
  if (s.weights) parts.push(`Weights: ${quote(s.weights)}`)
  return `strata.SearchDef{${parts.join(", ")}}`
}

function vectorIndexDef(x: GoVectorIndex): string {
  const parts = [
    `Name: ${quote(x.index)}`,
    `Column: ${x.column}`,
    `Method: ${quote(x.method)}`,
    `Ops: ${quote(x.ops)}`,
  ]
  if (x.with.length)
    parts.push(
      `With: []strata.IndexParam{${x.with.map(([k, v]) => `{Name: ${quote(k)}, Value: ${quote(v)}}`).join(", ")}}`,
    )
  return `strata.VectorIndexDef{${parts.join(", ")}}`
}

function emitTable(t: GoTable, line: (s?: string) => void): void {
  const { row, plural, name } = t
  const jsOnly = t.columns.filter((c) => c.column.def.defaultFn && !c.optional)

  line()
  line(`// ${row} is a row of the table "${name}".`)
  line(`type ${row} struct {`)
  const rowFields = t.columns.map((c) => [c.field, c.row, `\`json:${quote(c.column.key)}\``])
  if (t.relations.length) rowFields.push(["With", `*${row}With`, '`json:"with,omitempty"`'])
  for (const l of aligned(rowFields)) line(`\t${l}`)
  line("}")

  line()
  line(`// ${row}Insert is a new row of "${name}": columns that are NOT NULL without a default are`)
  line("// plain fields, the others strata.Opt (unset: the database default or NULL).")
  if (t.tenant) line(`// Inside WithTenant an unset ${t.tenant.field} gets the tenant.`)
  if (jsOnly.length)
    line(
      `// JavaScript defaults ($defaultFn) do not run in Go: ${jsOnly.map((c) => c.field).join(", ")}.`,
    )
  line(`type ${row}Insert struct {`)
  for (const l of aligned(
    t.columns.map((c) => [c.field, c.optional ? `strata.Opt[${c.row}]` : c.row]),
  ))
    line(`\t${l}`)
  line("}")

  line()
  line(`// ${row}Update changes a row of "${name}": set fields are written, unset ones kept.`)
  line(`type ${row}Update struct {`)
  for (const l of aligned(t.columns.map((c) => [c.field, `strata.Opt[${c.row}]`]))) line(`\t${l}`)
  line("}")

  if (t.key?.composite) {
    line()
    line(`// ${row}Key is the primary key of "${name}".`)
    line(`type ${row}Key struct {`)
    for (const l of aligned(t.key.columns.map((c) => [c.field, c.base]))) line(`\t${l}`)
    line("}")
  }

  line()
  line(`// SQL names of the table "${name}" and its columns.`)
  line("const (")
  for (const l of aligned([
    [`${plural}Table`, `= ${quote(name)}`],
    ...t.columns.map((c) => [`${plural}Column${c.field}`, `= ${quote(c.column.name)}`]),
    ...t.searches.map((s) => [`${plural}Column${s.field}`, `= ${quote(s.column.name)}`]),
  ]))
    line(`\t${l}`)
  line(")")

  line()
  line(`// ${plural}Columns are the typed columns of "${name}", for conditions and ordering.`)
  if (t.searches.length)
    line("// Search columns (tsvector) are for Match, Rank and Headline; rows do not hold them.")
  line(`type ${plural}Columns struct {`)
  for (const l of aligned([
    ...t.columns.map((c) => [c.field, `strata.Col[${c.base}]`]),
    ...t.searches.map((s) => [s.field, "strata.Search"]),
  ]))
    line(`\t${l}`)
  line("}")
  line()
  line(`// ${plural} holds the typed columns of "${name}".`)
  line(`var ${plural} = ${plural}Columns{`)
  t.columns.forEach((c, i) => line(`\tstrata.NewCol[${c.base}](spec${plural}.Def(), ${i}),`))
  for (const s of t.searches) line(`\tstrata.NewSearch(spec${plural}.Def(), ${searchDef(s)}),`)
  line("}")

  if (t.vectorIndexes.length) {
    line()
    line(`// Vector indexes of "${name}" (pgvector): Distance orders by the index's metric.`)
    line("var (")
    for (const l of aligned(
      t.vectorIndexes.map((x) => [
        x.name,
        `= strata.NewVectorIndex(spec${plural}.Def(), ${vectorIndexDef(x)})`,
      ]),
    ))
      line(`\t${l}`)
    line(")")
  }

  const dialect =
    t.dialect === "postgres" ? "strata.Postgres" : t.dialect === "sqlite" ? "strata.SQLite" : '""'
  line()
  line(`var spec${plural} = strata.Define[${tableTypes(t)}](`)
  line(`\t${plural}Table, ${dialect},`)
  line("\t[]strata.ColumnDef{")
  for (const c of t.columns) {
    const position = t.key ? t.key.columns.indexOf(c) + 1 : 0
    line(`\t\t${columnDef(t, c, position)},`)
  }
  line("\t},")
  line(`\tfunc(r *${row}) []any {`)
  line(`\t\treturn []any{${t.columns.map((c) => `&r.${c.field}`).join(", ")}}`)
  line("\t},")
  line(`\tfunc(v *${row}Insert) []any {`)
  line(`\t\treturn []any{${t.columns.map((c) => `v.${c.field}`).join(", ")}}`)
  line("\t},")
  line(`\tfunc(v *${row}Update) []any {`)
  line(`\t\treturn []any{${t.columns.map((c) => `v.${c.field}`).join(", ")}}`)
  line("\t},")
  if (!t.key) line("\tnil,")
  else if (t.key.composite) {
    line(`\tfunc(k ${t.key.type}) []any {`)
    line(`\t\treturn []any{${t.key.columns.map((c) => `k.${c.field}`).join(", ")}}`)
    line("\t},")
  } else {
    line(`\tfunc(k ${t.key.type}) []any {`)
    line("\t\treturn []any{k}")
    line("\t},")
  }
  line(")")

  if (t.targets.length) {
    line()
    line(`// Conflict targets of "${name}" for Upsert: its primary key and unique columns.`)
    line("var (")
    for (const l of aligned(
      t.targets.map((g) => [
        g.name,
        `= strata.NewTarget[${row}, ${row}Update](spec${plural}.Def(), ${g.columns.join(", ")})`,
      ]),
    ))
      line(`\t${l}`)
    line(")")
  }

  if (!t.relations.length) return
  line()
  line(`// ${row}With holds the relations of "${name}" that With loaded (${plural}Rel).`)
  line(`type ${row}With struct {`)
  for (const l of aligned(
    t.relations.map((r) => [
      r.field,
      r.many ? `[]${r.target.row}` : `*${r.target.row}`,
      `\`json:${quote(r.name)}\``,
    ]),
  ))
    line(`\t${l}`)
  line("}")
  line()
  line(`// ${plural}Relations are the relations of "${name}": With loads them (List, First, Get,`)
  line("// Page), strata.Query.JoinRel joins them.")
  line(`type ${plural}Relations struct {`)
  for (const l of aligned(
    t.relations.map((r) => [r.field, `strata.${r.many ? "Many" : "One"}[${row}, ${r.target.row}]`]),
  ))
    line(`\t${l}`)
  line("}")
  line()
  line(`// ${plural}Rel holds the relations of "${name}".`)
  line(
    `var ${plural}Rel = ${plural}Relations{${t.relations.map((r) => `rel${plural}${r.field}`).join(", ")}}`,
  )
  for (const r of t.relations) {
    const target = r.target
    const def = r.through
      ? `strata.RelThrough(${quote(r.name)}, spec${plural}.Def(), ${r.sourceColumn}, spec${r.through.table.plural}.Def(), ${r.through.source}, ${r.through.target}, spec${target.plural}.Def(), ${r.targetColumn})`
      : `strata.Rel(${quote(r.name)}, spec${plural}.Def(), ${r.sourceColumn}, spec${target.plural}.Def(), ${r.targetColumn})`
    const kind = r.many ? "Many" : "One"
    const field = r.many ? `*[]${target.row}` : `**${target.row}`
    line()
    line(`var rel${plural}${r.field} = strata.New${kind}(`)
    line(`\t${def},`)
    line(`\tspec${target.plural},`)
    line(`\tfunc(r *${row}) ${field} {`)
    line("\t\tif r.With == nil {")
    line(`\t\t\tr.With = new(${row}With)`)
    line("\t\t}")
    line(`\t\treturn &r.With.${r.field}`)
    line("\t},")
    line(")")
  }
}
