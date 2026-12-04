import type { AnyColumn } from "./columns.js"
import { StrataError } from "./errors.js"
import { isTable, primaryKeyColumns, tableMeta, type AnyTable } from "./table.js"

export interface RelationConfig {
  /** Columns of the source table. */
  fields: AnyColumn[]
  /** Columns of the target table they match. */
  references: AnyColumn[]
}

export class One<TTarget extends AnyTable = AnyTable> {
  readonly kind = "one" as const
  constructor(
    readonly target: TTarget,
    readonly config: RelationConfig | undefined,
  ) {}
}

/** A many-to-many relation's join table and its two keys. */
export interface ThroughConfig {
  /** The join table. */
  table: AnyTable
  /** Its column that references the source table. */
  source: AnyColumn
  /** Its column that references the target table. */
  target: AnyColumn
}

/** `many(target, …)`: a key on the target (`fields`/`references`) or a join table (`through`). */
export type ManyConfig = RelationConfig | { through: AnyTable | ThroughConfig }

export class Many<TTarget extends AnyTable = AnyTable> {
  readonly kind = "many" as const
  /** The relation's keys on the target, when given. */
  readonly config: RelationConfig | undefined
  /** Many-to-many: the join table, when given. */
  readonly through: AnyTable | ThroughConfig | undefined
  constructor(
    readonly target: TTarget,
    config: ManyConfig | undefined,
  ) {
    if (config && "through" in config) {
      this.config = undefined
      this.through = config.through
    } else {
      this.config = config
      this.through = undefined
    }
  }
}

export type Relation = One | Many

export class Relations<
  TName extends string = string,
  TConfig extends Record<string, Relation> = Record<string, Relation>,
> {
  declare readonly _name: TName
  constructor(
    readonly table: AnyTable,
    readonly config: TConfig,
  ) {}
}

export interface RelationHelpers {
  /** To-one. With `fields`/`references` the source holds the key; without, it is inferred. */
  one: <T extends AnyTable>(target: T, config?: RelationConfig) => One<T>
  /**
   * To-many: the target holds a key referencing the source (inferred unless given), or, with
   * `{ through: joinTable }`, many-to-many over a join table whose foreign keys reference both
   * (or `{ through: { table, source, target } }` naming its two columns).
   */
  many: <T extends AnyTable>(target: T, config?: ManyConfig) => Many<T>
}

/**
 * Declares the relations of a table for relational queries.
 *
 * ```ts
 * export const ordersRelations = relations(orders, ({ one, many }) => ({
 *   customer: one(customers, { fields: [orders.customerId], references: [customers.id] }),
 *   lines: many(orderLines),
 * }))
 * ```
 */
export function relations<T extends AnyTable, TConfig extends Record<string, Relation>>(
  table: T,
  define: (helpers: RelationHelpers) => TConfig,
): Relations<T["_"]["name"], TConfig> {
  const helpers: RelationHelpers = {
    one: (target, config) => new One(target, config),
    many: (target, config) => new Many(target, config),
  }
  return new Relations(table, define(helpers))
}

/**
 * The join keys of a relation: `sourceColumns[i]` matches `targetColumns[i]`. A many-to-many
 * relation also has `through`: `source` holds the values of `sourceColumns`, `target` those of
 * `targetColumns`.
 */
export interface ResolvedRelation {
  sourceColumns: AnyColumn[]
  targetColumns: AnyColumn[]
  through?: { table: AnyTable; source: AnyColumn[]; target: AnyColumn[] }
}

function foreignKeysFrom(from: AnyTable, to: AnyTable): ResolvedRelation[] {
  const toName = tableMeta(to).name
  const out: ResolvedRelation[] = []
  for (const column of Object.values(tableMeta(from).columns)) {
    const ref = column.def.references?.column()
    if (ref && ref.tableName === toName) out.push({ sourceColumns: [column], targetColumns: [ref] })
  }
  for (const fk of tableMeta(from).foreignKeys) {
    const refs = fk.references()
    if (refs[0]?.tableName === toName) out.push({ sourceColumns: fk.columns, targetColumns: refs })
  }
  return out
}

/** Resolves the join keys, inferring them from foreign keys or the inverse relation. */
export function resolveRelation(
  source: AnyTable,
  name: string,
  relation: Relation,
  all: Relations[],
): ResolvedRelation {
  if (relation.kind === "many" && relation.through) return resolveThrough(source, name, relation)
  if (relation.config) {
    return relation.kind === "one"
      ? { sourceColumns: relation.config.fields, targetColumns: relation.config.references }
      : { sourceColumns: relation.config.references, targetColumns: relation.config.fields }
  }
  const sourceName = tableMeta(source).name
  const targetName = tableMeta(relation.target).name
  // An explicit inverse relation on the target wins.
  for (const r of all) {
    if (tableMeta(r.table).name !== targetName) continue
    for (const inverse of Object.values(r.config)) {
      if (
        !(inverse.kind === "many" && inverse.through) &&
        inverse.config &&
        tableMeta(inverse.target).name === sourceName &&
        inverse.kind !== relation.kind
      ) {
        return { sourceColumns: inverse.config.references, targetColumns: inverse.config.fields }
      }
    }
  }
  const candidates =
    relation.kind === "many"
      ? foreignKeysFrom(relation.target, source).map((fk) => ({
          sourceColumns: fk.targetColumns,
          targetColumns: fk.sourceColumns,
        }))
      : [
          ...foreignKeysFrom(source, relation.target),
          ...foreignKeysFrom(relation.target, source).map((fk) => ({
            sourceColumns: fk.targetColumns,
            targetColumns: fk.sourceColumns,
          })),
        ]
  if (candidates.length !== 1) {
    throw new StrataError(
      `relation ${sourceName}.${name}: ${candidates.length ? "several" : "no"} foreign keys between ${sourceName} and ${targetName}; pass { fields, references }`,
    )
  }
  return candidates[0]!
}

/** The column a foreign key column references, or the single primary key column of `table`. */
function referencedColumn(column: AnyColumn, table: AnyTable, what: string): AnyColumn {
  const name = tableMeta(table).name
  const ref = column.def.references?.column()
  if (ref && ref.tableName === name) return ref
  const pk = primaryKeyColumns(table)
  if (pk.length !== 1)
    throw new StrataError(
      `${what}: ${column.tableName}.${column.name} references no single key of ${name}`,
    )
  return pk[0]!
}

function resolveThrough(source: AnyTable, name: string, relation: Many): ResolvedRelation {
  const sourceName = tableMeta(source).name
  const targetName = tableMeta(relation.target).name
  const what = `relation ${sourceName}.${name}`
  let config: ThroughConfig
  if (isTable(relation.through)) {
    const table = relation.through
    const columnsTo = (to: string) =>
      Object.values(tableMeta(table).columns).filter(
        (c) => c.def.references?.column().tableName === to,
      )
    const fromSource = columnsTo(sourceName)
    const toTarget = columnsTo(targetName)
    if (sourceName === targetName || fromSource.length !== 1 || toTarget.length !== 1) {
      throw new StrataError(
        `${what}: the join table ${tableMeta(table).name} needs exactly one foreign key to ${sourceName} and one to ${targetName}; pass { through: { table, source, target } }`,
      )
    }
    config = { table, source: fromSource[0]!, target: toTarget[0]! }
  } else {
    config = relation.through!
  }
  const throughName = tableMeta(config.table).name
  for (const c of [config.source, config.target]) {
    if (c.tableName !== throughName)
      throw new StrataError(`${what}: ${c.tableName}.${c.name} is not a column of ${throughName}`)
  }
  return {
    sourceColumns: [referencedColumn(config.source, source, what)],
    targetColumns: [referencedColumn(config.target, relation.target, what)],
    through: { table: config.table, source: [config.source], target: [config.target] },
  }
}
