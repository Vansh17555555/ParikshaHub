import { bigint, bigserial, boolean, check, integer, jsonb, pgTable, primaryKey, real, serial, text, timestamp, unique, uniqueIndex, index } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
export * from '../../shared/tables';

export const inputs = pgTable('inputs', {
  applicantId: text('applicant_id').primaryKey(),
  name: text('name'),
  photoKey: text('photo_key'),
  photoVersion: integer('photo_version').notNull().default(0),
  seat: jsonb('seat').$type<{ centreName: string; shift: number; seatNo: number } | null>(),
  seatVersion: integer('seat_version').notNull().default(0),
});

export const cards = pgTable('cards', {
  applicantId: text('applicant_id').primaryKey(),
  wanted: integer('wanted').notNull(), // the version that should exist
  issued: integer('issued').notNull().default(0), // the version that does exist
  urgent: boolean('urgent').notNull().default(false),
  reason: text('reason').notNull(),
}, (t) => [index('cards_pending').on(t.urgent, t.applicantId).where(sql`${t.issued} < ${t.wanted}`)]);

export const cardVersions = pgTable('card_versions', {
  applicantId: text('applicant_id').notNull(),
  version: integer('version').notNull(),
  pdfKey: text('pdf_key').notNull(),
  status: text('status').notNull(),
}, (t) => [primaryKey({ columns: [t.applicantId, t.version] })]);

export const settings = pgTable('settings', { key: text('key').primaryKey(), value: text('value').notNull() });
