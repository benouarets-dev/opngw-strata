import { sql } from "../src/index.js"
import {
  boolean,
  index,
  integer,
  primaryKey,
  json,
  real,
  relations,
  table,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "../src/index.js"

export const customers = table(
  "customers",
  {
    id: integer().primaryKey().identity(),
    name: text().notNull(),
    email: text().notNull(),
    vip: boolean().notNull().default(false),
    createdAt: timestamp().notNull().defaultNow(),
  },
  (t) => [uniqueIndex("customers_email_key").on(t.email)],
)

export const orders = table(
  "orders",
  {
    id: integer().primaryKey().identity(),
    ref: uuid().notNull().defaultRandom(),
    customerId: integer()
      .notNull()
      .references(() => customers.id, { onDelete: "cascade" }),
    status: text(undefined, { enum: ["open", "paid", "cancelled"] })
      .notNull()
      .default("open"),
    meta: json<{ source: string }>(),
  },
  (t) => [index("orders_customer_idx").on(t.customerId)],
)

export const orderLines = table("order_lines", {
  id: integer().primaryKey().identity(),
  orderId: integer()
    .notNull()
    .references(() => orders.id, { onDelete: "cascade" }),
  sku: text().notNull(),
  quantity: integer().notNull().default(1),
  price: real().notNull(),
})

/** Ids from portable generators; `code` has a JS default and a portable one. */
export const tags = table("tags", {
  id: text().primaryKey().defaultGenerator("ulid"),
  name: text().notNull().unique(),
  uid: uuid().notNull().defaultGenerator("uuidv7"),
  code: text()
    .notNull()
    .$defaultFn(() => "js-code")
    .defaultGenerator("nanoid"),
  slug: text().notNull().defaultGenerator("nanoid"),
  seenAt: timestamp().defaultGenerator("now"),
  hits: integer().notNull().default(0),
})

/** Join table of orders and tags (many-to-many). */
export const orderTags = table(
  "order_tags",
  {
    orderId: integer()
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    tagId: text()
      .notNull()
      .references(() => tags.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey(t.orderId, t.tagId)],
)

export const customersRelations = relations(customers, ({ many }) => ({
  orders: many(orders),
}))

export const ordersRelations = relations(orders, ({ one, many }) => ({
  customer: one(customers, { fields: [orders.customerId], references: [customers.id] }),
  lines: many(orderLines),
  tags: many(tags, { through: orderTags }),
}))

export const tagsRelations = relations(tags, ({ many }) => ({
  orders: many(orders, {
    through: { table: orderTags, source: orderTags.tagId, target: orderTags.orderId },
  }),
}))

export const orderLinesRelations = relations(orderLines, ({ one }) => ({
  order: one(orders),
}))

export const totalExpr = sql<number>`sum(${orderLines.quantity} * ${orderLines.price})`
