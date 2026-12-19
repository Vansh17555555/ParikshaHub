import { bigint, bigserial, boolean, check, integer, jsonb, pgTable, primaryKey, real, serial, text, timestamp, unique, uniqueIndex, index } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
export * from '../../shared/tables';

// What an applicant owes. Also the lock that serialises everything about one payment.
export const dues = pgTable('dues', {
  applicantId: text('applicant_id').notNull(),
  purpose: text('purpose').notNull(),
  amount: integer('amount').notNull(),
}, (t) => [primaryKey({ columns: [t.applicantId, t.purpose] })]);

export const orders = pgTable('orders', {
  id: text('id').primaryKey(),
  applicantId: text('applicant_id').notNull(),
  purpose: text('purpose').notNull(),
  amount: integer('amount').notNull(),
  status: text('status').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex('one_pending_order').on(t.applicantId, t.purpose).where(sql`${t.status} = 'PENDING'`)]);

export const ledger = pgTable('ledger', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  applicantId: text('applicant_id').notNull(),
  purpose: text('purpose').notNull(),
  kind: text('kind').notNull(), // charge | refund | waiver
  amount: integer('amount').notNull(),
  orderId: text('order_id').notNull(),
}, (t) => [unique('one_entry_per_purpose').on(t.applicantId, t.purpose, t.kind)]);

export const refunds = pgTable('refunds', {
  key: text('key').primaryKey(), // idempotency key sent to the gateway
  applicantId: text('applicant_id').notNull(),
  purpose: text('purpose').notNull(),
  orderId: text('order_id').notNull(),
  amount: integer('amount').notNull(),
  status: text('status').notNull().default('PENDING'),
});

export const callbacks = pgTable('callbacks', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  orderId: text('order_id').notNull(),
  claimed: text('claimed').notNull(),
  outcome: text('outcome').notNull(),
  receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
});
