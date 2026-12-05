// pgvector indexes: `vectorIndex(name).on(column).hnsw({ metric })` / `.ivfflat({ metric, lists })`,
// a typed shorthand for `index(name).on(column).using(method).ops(opclass).with(params)` that
// produces the same DDL (opngw ADR-0126 §3). The distance operators are in src/operators.ts.
//
// HNSW is the default choice: it needs no training data, so it can be created on an empty table
// (the normal case in a migration) and keeps its recall as rows arrive. IVFFlat's lists are fixed
// from the rows present when it is built; it suits large, mostly static tables.

import type { AnyColumn } from "./columns.js"
import { StrataError } from "./errors.js"
import { IndexBuilder } from "./table.js"

/** How a vector index measures distance; the query must use the matching operator. */
export type VectorMetric = "cosine" | "l2" | "euclidean" | "innerProduct" | "l1"

/** The operator class of each metric (`euclidean` is an alias of `l2`). */
export const VECTOR_OPS: Readonly<Record<VectorMetric, string>> = {
  cosine: "vector_cosine_ops",
  l2: "vector_l2_ops",
  euclidean: "vector_l2_ops",
  innerProduct: "vector_ip_ops",
  l1: "vector_l1_ops",
}

/** The metric of an operator class, undefined for one pgvector's `vector` type does not have. */
export function vectorMetric(operatorClass: string | undefined): VectorMetric | undefined {
  switch (operatorClass) {
    case "vector_cosine_ops":
      return "cosine"
    case "vector_l2_ops":
      return "l2"
    case "vector_ip_ops":
      return "innerProduct"
    case "vector_l1_ops":
      return "l1"
  }
  return undefined
}

export interface HnswOptions {
  metric: VectorMetric
  /** Connections per layer (pgvector's default 16; 2–100). Left out of `WITH` unless set. */
  m?: number
  /** Candidate list size while building (default 64; 4–1000, at least 2·m). */
  efConstruction?: number
}

export interface IvfflatOptions {
  /** IVFFlat has no `l1` operator class. */
  metric: Exclude<VectorMetric, "l1">
  /** Number of lists (1–32768); rows / 1000 is the usual starting point up to 1M rows. */
  lists: number
}

/** pgvector indexes `vector` columns of up to 2,000 dimensions. */
const MAX_INDEX_DIMENSIONS = 2000

function integer(index: string, what: string, value: number, min: number, max: number): number {
  if (!Number.isInteger(value) || value < min || value > max)
    throw new StrataError(`vectorIndex ${index}: ${what} must be an integer from ${min} to ${max}`)
  return value
}

function opsOf(index: string, metric: string): string {
  if (!Object.hasOwn(VECTOR_OPS, metric))
    throw new StrataError(
      `vectorIndex ${index}: unknown metric ${metric} (cosine, l2, euclidean, innerProduct, l1)`,
    )
  return VECTOR_OPS[metric as VectorMetric]
}

/** The column of a vector index, before its method. */
export class VectorIndexColumn {
  constructor(
    private readonly name: string,
    private readonly column: AnyColumn,
  ) {}

  private build(using: string, ops: string, params: Record<string, number>): IndexBuilder {
    const builder = new IndexBuilder(this.name, false).on(this.column).using(using).ops(ops)
    if (Object.keys(params).length) builder.with(params)
    builder.def.vector = true
    return builder
  }

  /** An HNSW index (the default choice): no training, works on an empty table. */
  hnsw(options: HnswOptions): IndexBuilder {
    const ops = opsOf(this.name, options.metric)
    const params: Record<string, number> = {}
    if (options.m !== undefined) params.m = integer(this.name, "m", options.m, 2, 100)
    if (options.efConstruction !== undefined) {
      const ef = integer(this.name, "efConstruction", options.efConstruction, 4, 1000)
      if (ef < 2 * (options.m ?? 16))
        throw new StrataError(`vectorIndex ${this.name}: efConstruction must be at least 2·m`)
      params.ef_construction = ef
    }
    return this.build("hnsw", ops, params)
  }

  /** An IVFFlat index: lists are fixed from the rows present when it is built. */
  ivfflat(options: IvfflatOptions): IndexBuilder {
    if ((options.metric as string) === "l1")
      throw new StrataError(`vectorIndex ${this.name}: IVFFlat has no l1 metric (use hnsw)`)
    const ops = opsOf(this.name, options.metric)
    if ((options.lists as number | undefined) === undefined)
      throw new StrataError(`vectorIndex ${this.name}: ivfflat needs lists`)
    return this.build("ivfflat", ops, {
      lists: integer(this.name, "lists", options.lists, 1, 32768),
    })
  }
}

/** A vector index, before its column. */
export class VectorIndexBuilder {
  constructor(private readonly name: string) {}

  /** The `vector` column to index (one, with dimensions). */
  on(column: AnyColumn): VectorIndexColumn {
    const def = column.def
    if (def.kind !== "vector" || def.array)
      throw new StrataError(
        `vectorIndex ${this.name}: ${column.tableName}.${column.name} is no vector column`,
      )
    if (!def.dimensions || def.dimensions > MAX_INDEX_DIMENSIONS)
      throw new StrataError(
        `vectorIndex ${this.name}: pgvector indexes vectors of 1 to ${MAX_INDEX_DIMENSIONS} dimensions`,
      )
    return new VectorIndexColumn(this.name, column)
  }
}

/**
 * A pgvector index (PostgreSQL only):
 *
 * ```ts
 * vectorIndex("docs_embedding_idx").on(t.embedding).hnsw({ metric: "cosine" })
 * // CREATE INDEX "docs_embedding_idx" ON "docs" USING hnsw ("embedding" vector_cosine_ops)
 * ```
 *
 * Queries use it when they order by the metric's distance ascending: `cosineDistance` for
 * `cosine`, `l2Distance` for `l2`, `innerProduct` for `innerProduct`, `l1Distance` for `l1`.
 */
export function vectorIndex(name: string): VectorIndexBuilder {
  return new VectorIndexBuilder(name)
}
