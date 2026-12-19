import { bigint, bigserial, boolean, check, integer, jsonb, pgTable, primaryKey, real, serial, text, timestamp, unique, uniqueIndex, index } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
export * from '../../shared/tables';

export const people = pgTable('people', { applicantId: text('applicant_id').primaryKey(), name: text('name').notNull(), dob: text('dob').notNull() });
export const sheetsSeen = pgTable('sheets_seen', { sheetId: text('sheet_id').primaryKey() });
export const reviews = pgTable('reviews', { sheetId: text('sheet_id').primaryKey(), resolved: boolean('resolved').notNull() });

export const normRuns = pgTable('norm_runs', {
  normVersion: integer('norm_version').primaryKey(),
  keyVersion: integer('key_version').notNull(),
  keyKind: text('key_kind').notNull(),
  total: integer('total').notNull(),
});

export const keysSeen = pgTable('keys_seen', { version: integer('version').primaryKey() });

// Results computed ahead of time. No public path reads this table.
export const staged = pgTable('staged', {
  normVersion: integer('norm_version').notNull(),
  applicantId: text('applicant_id').notNull(),
  sheetId: text('sheet_id').notNull(),
  data: jsonb('data').$type<any>().notNull(),
}, (t) => [primaryKey({ columns: [t.normVersion, t.applicantId] })]);

export const publications = pgTable('publications', {
  revision: integer('revision').primaryKey(),
  normVersion: integer('norm_version').notNull(),
  reason: text('reason').notNull(),
  publishAt: bigint('publish_at', { mode: 'number' }).notNull(),
  announced: boolean('announced').notNull().default(false),
});

// Append-only: a correction is a new revision, rows are never updated.
export const resultRows = pgTable('result_rows', {
  revision: integer('revision').notNull(),
  applicantId: text('applicant_id').notNull(),
  data: jsonb('data').$type<any>().notNull(),
}, (t) => [primaryKey({ columns: [t.revision, t.applicantId] }), index('result_rows_applicant').on(t.applicantId)]);

export const posts = pgTable('posts', { deptId: text('dept_id').primaryKey(), vacancies: integer('vacancies').notNull() });

// Read model for admit card status and QR checks.
export const cardView = pgTable('card_view', {
  applicantId: text('applicant_id').primaryKey(),
  current: integer('current').notNull().default(0),
  invalidUpto: integer('invalid_upto').notNull().default(0),
  data: jsonb('data').$type<any>(),
});
