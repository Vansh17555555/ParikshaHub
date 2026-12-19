import { bigint, bigserial, boolean, check, integer, jsonb, pgTable, primaryKey, real, serial, text, timestamp, unique, uniqueIndex, index } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
export * from '../../shared/tables';

export const candidates = pgTable('candidates', {
  applicantId: text('applicant_id').primaryKey(),
  shift: integer('shift'),
  seatVersion: integer('seat_version').notNull(),
});

export const sheets = pgTable('sheets', {
  sheetId: text('sheet_id').primaryKey(),
  applicantId: text('applicant_id').notNull().unique(),
  imageKey: text('image_key').notNull(),
  answers: jsonb('answers').$type<number[][]>().notNull(),
});

export const reviews = pgTable('reviews', {
  sheetId: text('sheet_id').primaryKey(),
  resolved: boolean('resolved').notNull(),
});

// Versioned data, not code. One version covers all three shifts, so it cannot be applied to only two.
export const answerKeys = pgTable('answer_keys', {
  version: serial('version').primaryKey(),
  kind: text('kind').notNull(), // provisional | final
  keys: jsonb('keys').$type<Record<string, { accept: number[]; dropped?: boolean }[]>>().notNull(),
});

export const rawScores = pgTable('raw_scores', {
  sheetId: text('sheet_id').notNull(),
  keyVersion: integer('key_version').notNull(),
  raw: real('raw').notNull(),
  wrong: integer('wrong').notNull(),
}, (t) => [primaryKey({ columns: [t.sheetId, t.keyVersion] })]);

export const normRuns = pgTable('norm_runs', {
  version: serial('version').primaryKey(),
  keyVersion: integer('key_version').notNull(),
  total: integer('total').notNull(),
});

export const marks = pgTable('normalised_marks', {
  sheetId: text('sheet_id').notNull(),
  normVersion: integer('norm_version').notNull(),
  keyVersion: integer('key_version').notNull(),
  applicantId: text('applicant_id').notNull(),
  shift: integer('shift').notNull(),
  raw: real('raw').notNull(),
  wrong: integer('wrong').notNull(),
  normalised: real('normalised').notNull(),
}, (t) => [primaryKey({ columns: [t.sheetId, t.normVersion] })]);

export const objections = pgTable('objections', {
  id: text('id').primaryKey(),
  applicantId: text('applicant_id').notNull(),
  shift: integer('shift').notNull(),
  question: integer('question').notNull(),
  status: text('status').notNull().default('FILED'), // FILED | PAID | UPHELD | REJECTED
}, (t) => [unique('one_objection_per_question').on(t.applicantId, t.question)]);
