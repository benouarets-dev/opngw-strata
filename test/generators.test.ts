import { describe, expect, expectTypeOf, test } from "vitest"
import {
  integer,
  json,
  nanoid,
  StrataError,
  table,
  text,
  timestamp,
  ulid,
  uuid,
  uuidv4,
  uuidv7,
  type InferInsert,
} from "../src/index.js"

describe("portable generators", () => {
  test("uuidv4 and uuidv7 are RFC 9562 UUIDs; v7 starts with the time", () => {
    expect(uuidv4()).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    )
    const v7 = uuidv7(0x017f22e279b0)
    expect(v7).toMatch(/^017f22e2-79b0-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(uuidv7(1) < uuidv7(2)).toBe(true)
  })

  test("ulid encodes the time like the ULID spec", () => {
    // The spec's example: 01ARYZ6S41… is 1469918176385.
    expect(ulid(1469918176385).slice(0, 10)).toBe("01ARYZ6S41")
    expect(ulid(0)).toMatch(/^0{10}[0-9A-HJKMNP-TV-Z]{16}$/)
    expect(ulid(1000) < ulid(1001)).toBe(true)
  })

  test("nanoid has 21 URL-safe characters", () => {
    const ids = new Set(Array.from({ length: 1000 }, () => nanoid()))
    expect(ids.size).toBe(1000)
    for (const id of ids) expect(id).toMatch(/^[A-Za-z0-9_-]{21}$/)
  })

  test("a generator fits the column type", () => {
    expect(() => integer().defaultGenerator("uuid")).toThrow(StrataError)
    expect(() => uuid().defaultGenerator("ulid")).toThrow(/text, varchar/)
    expect(() => text().array().defaultGenerator("nanoid")).toThrow(StrataError)
    expect(() => timestamp().defaultGenerator("now")).not.toThrow()
    expect(() => text().defaultGenerator("bogus" as "uuid")).toThrow(/unknown generator/)
  })

  test("goType is for JSON columns", () => {
    expect(json().goType("Settings").def.go).toEqual({ type: "Settings" })
    expect(json().goType("model.S", "example.com/model").def.go).toEqual({
      type: "model.S",
      import: "example.com/model",
    })
    expect(() => text().goType("string")).toThrow(/json and jsonb/)
  })

  test("a generated column is optional in inserts", () => {
    const things = table("things", {
      id: text().primaryKey().defaultGenerator("ulid"),
      name: text().notNull(),
      data: json<{ a: number }>().notNull().goType("Data"),
    })
    expectTypeOf<InferInsert<typeof things>>().toEqualTypeOf<{
      name: string
      data: { a: number }
      id?: string
    }>()
  })
})
