import { bigint, bigserial, boolean, check, integer, jsonb, pgTable, primaryKey, real, serial, text, timestamp, unique, uniqueIndex, index } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
export * from '../../shared/tables';

export const applicantSeq = pgTable('applicant_counter', { id: serial('id').primaryKey() });

export const applicants = pgTable('applicants', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  dob: text('dob').notNull(),
  phone: text('phone').notNull(),
  email: text('email').notNull(),
  prefs: jsonb('prefs').$type<string[]>().notNull(),
  appliedAt: bigint('applied_at', { mode: 'number' }).notNull(),
  needsGround: boolean('needs_ground').notNull(),
  needsScribe: boolean('needs_scribe').notNull(),
  waiver: boolean('waiver').notNull(),
  photoKey: text('photo_key').notNull(),
  photoVersion: integer('photo_version').notNull().default(1),
  feePaid: boolean('fee_paid').notNull().default(false),
});
