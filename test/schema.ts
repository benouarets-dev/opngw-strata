import { sql } from "../src/index.js"
import {
  boolean,
  index,
  integer,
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

export const customersRelations = relations(customers, ({ many }) => ({
  orders: many(orders),
}))

export const ordersRelations = relations(orders, ({ one, many }) => ({
  customer: one(customers, { fields: [orders.customerId], references: [customers.id] }),
  lines: many(orderLines),
}))

export const orderLinesRelations = relations(orderLines, ({ one }) => ({
  order: one(orders),
}))

export const totalExpr = sql<number>`sum(${orderLines.quantity} * ${orderLines.price})`
