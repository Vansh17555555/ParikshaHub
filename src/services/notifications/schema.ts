import { bigint, bigserial, boolean, check, integer, jsonb, pgTable, primaryKey, real, serial, text, timestamp, unique, uniqueIndex, index } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
export * from '../../shared/tables';

export const contacts = pgTable('contacts', { applicantId: text('applicant_id').primaryKey(), phone: text('phone').notNull(), email: text('email').notNull() });

export const notifications = pgTable('notifications', {
  id: text('id').primaryKey(),
  applicantId: text('applicant_id').notNull(),
  kind: text('kind').notNull(), // result | card
  ref: integer('ref').notNull(), // result revision or card version
  channel: text('channel').notNull(),
  text: text('text').notNull(),
  status: text('status').notNull().default('QUEUED'), // QUEUED | SENDING | SENT | DELIVERED | UNREACHED
  sentAt: bigint('sent_at', { mode: 'number' }),
}, (t) => [unique('once_per_channel').on(t.applicantId, t.kind, t.ref, t.channel), index('notifications_status').on(t.status, t.channel)]);

export const departments = pgTable('departments', { id: text('id').primaryKey(), secret: text('secret').notNull(), endpoint: text('endpoint').notNull() });

export const deptMessages = pgTable('dept_messages', {
  seq: bigserial('seq', { mode: 'number' }).primaryKey(),
  deptId: text('dept_id').notNull(),
  revision: integer('revision').notNull(),
  body: jsonb('body').$type<any>().notNull(),
  attempts: integer('attempts').notNull().default(0),
  nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
  deliveredAt: timestamp('delivered_at', { withTimezone: true }),
}, (t) => [unique('one_per_revision').on(t.deptId, t.revision)]);

export const alerts = pgTable('alerts', {
  id: text('id').primaryKey(),
  kind: text('kind').notNull(),
  detail: jsonb('detail').$type<any>().notNull(),
  at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
});
