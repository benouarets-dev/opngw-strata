import { StrataError } from "./errors.js"

/**
 * Portable value generators for `defaultGenerator(name)`: Strata's TypeScript runtime and the Go
 * runtime (`github.com/benouarets-dev/opngw-sdk/strata`) implement each of them the same way, so
 * an insert that leaves the column out gets the same kind of value in both languages.
 *
 * - `uuid`: a random version 4 UUID (`crypto.randomUUID()`).
 * - `uuidv7`: a time-ordered version 7 UUID (RFC 9562): 48 bits of Unix milliseconds, then
 *   random bits. Sorts by creation time, which keeps B-tree inserts local.
 * - `ulid`: a ULID: 26 characters of Crockford base32, 48 bits of Unix milliseconds and 80
 *   random bits. Sorts by creation time as text.
 * - `nanoid`: 21 URL-safe characters (`A-Za-z0-9_-`), 126 random bits, like nanoid's default.
 * - `now`: the current time (timestamp columns).
 */
export type GeneratorName = "uuid" | "uuidv7" | "ulid" | "nanoid" | "now"

export const GENERATOR_NAMES: readonly GeneratorName[] = ["uuid", "uuidv7", "ulid", "nanoid", "now"]

function randomBytes(n: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(n))
}

function hex(bytes: Uint8Array): string {
  let out = ""
  for (const b of bytes) out += b.toString(16).padStart(2, "0")
  return out
}

/** A random version 4 UUID. */
export function uuidv4(): string {
  return crypto.randomUUID()
}

/** A version 7 UUID (RFC 9562): Unix milliseconds in the first 48 bits, then random bits. */
export function uuidv7(now: number = Date.now()): string {
  const b = randomBytes(16)
  let ms = Math.floor(now)
  for (let i = 5; i >= 0; i--) {
    b[i] = ms % 256
    ms = Math.floor(ms / 256)
  }
  b[6] = (b[6]! & 0x0f) | 0x70
  b[8] = (b[8]! & 0x3f) | 0x80
  const h = hex(b)
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"

/** A ULID: 10 characters of time (Unix milliseconds) and 16 of randomness, Crockford base32. */
export function ulid(now: number = Date.now()): string {
  let out = ""
  let ms = Math.floor(now)
  for (let i = 0; i < 10; i++) {
    out = CROCKFORD[ms % 32]! + out
    ms = Math.floor(ms / 32)
  }
  // 80 random bits as 16 characters of 5 bits each.
  const bytes = randomBytes(10)
  let bits = 0
  let value = 0
  for (const byte of bytes) {
    value = (value << 8) | byte
    bits += 8
    while (bits >= 5) {
      bits -= 5
      out += CROCKFORD[(value >> bits) & 31]!
    }
    value &= (1 << bits) - 1
  }
  return out
}

const NANOID = "useandom-26T198340PX75pxJACKVERYMINDBUSHWOLF_GQZbfghjklqvwyzrict"

/** 21 characters of nanoid's URL-safe alphabet. */
export function nanoid(): string {
  let out = ""
  for (const byte of randomBytes(21)) out += NANOID[byte & 63]!
  return out
}

/** Runs a generator by name. */
export function generate(name: GeneratorName): unknown {
  switch (name) {
    case "uuid":
      return uuidv4()
    case "uuidv7":
      return uuidv7()
    case "ulid":
      return ulid()
    case "nanoid":
      return nanoid()
    case "now":
      return new Date()
  }
  throw new StrataError(`unknown generator ${String(name)}`)
}
