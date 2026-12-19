import { bigint, bigserial, boolean, check, integer, jsonb, pgTable, primaryKey, real, serial, text, timestamp, unique, uniqueIndex, index } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
export * from '../../shared/tables';

export const uploads = pgTable('uploads', {
  sha: text('sha').primaryKey(),
  size: integer('size').notNull(),
  chunkSize: integer('chunk_size').notNull(),
});
export const chunks = pgTable('chunks', {
  sha: text('sha').notNull(),
  n: integer('n').notNull(),
}, (t) => [primaryKey({ columns: [t.sha, t.n] })]);

// What each hub sent in each batch, including repeats of a sheet already received.
export const batchItems = pgTable('batch_items', {
  hubId: text('hub_id').notNull(),
  batchId: text('batch_id').notNull(),
  sha: text('sha').notNull(),
  times: integer('times').notNull().default(1),
}, (t) => [primaryKey({ columns: [t.hubId, t.batchId, t.sha] })]);

export const sheets = pgTable('sheets', {
  sheetId: text('sheet_id').primaryKey(), // SHA-256 of the image
  hubId: text('hub_id').notNull(),
  imageKey: text('image_key').notNull(),
  status: text('status').notNull().default('RECEIVED'), // RECEIVED | ACCEPTED | REVIEW | REJECTED | DISCARDED
  applicantId: text('applicant_id'),
  answers: jsonb('answers').$type<number[][]>(),
  reason: text('reason'),
}, (t) => [uniqueIndex('one_accepted_sheet_per_candidate').on(t.applicantId).where(sql`${t.status} = 'ACCEPTED'`)]);
