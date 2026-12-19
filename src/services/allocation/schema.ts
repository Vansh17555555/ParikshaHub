import { bigint, bigserial, boolean, check, integer, jsonb, pgTable, primaryKey, real, serial, text, timestamp, unique, uniqueIndex, index } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
export * from '../../shared/tables';

export const applicants = pgTable('applicants', {
  applicantId: text('applicant_id').primaryKey(),
  prefs: jsonb('prefs').$type<string[]>(),
  appliedAt: bigint('applied_at', { mode: 'number' }),
  needsGround: boolean('needs_ground').notNull().default(false),
  needsScribe: boolean('needs_scribe').notNull().default(false),
  paid: boolean('paid').notNull().default(false),
});

export const centres = pgTable('centres', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  district: text('district').notNull(),
  cancelled: boolean('cancelled').notNull().default(false),
});

export const centreShifts = pgTable('centre_shifts', {
  centreId: text('centre_id').notNull().references(() => centres.id, { onDelete: 'cascade' }),
  shift: integer('shift').notNull(),
  capacity: integer('capacity').notNull(),
  groundCapacity: integer('ground_capacity').notNull(),
  scribeCapacity: integer('scribe_capacity').notNull(),
  allocated: integer('allocated').notNull().default(0),
  scribeAllocated: integer('scribe_allocated').notNull().default(0),
}, (t) => [
  primaryKey({ columns: [t.centreId, t.shift] }),
  check('never_overfilled', sql`${t.allocated} >= 0 AND ${t.allocated} <= ${t.capacity}`),
  check('scribes_not_overbooked', sql`${t.scribeAllocated} >= 0 AND ${t.scribeAllocated} <= ${t.scribeCapacity}`),
]);

// The counters above are maintained by a trigger (see migrations), so the check cannot be bypassed.
export const allocations = pgTable('allocations', {
  applicantId: text('applicant_id').primaryKey(), // exactly one seat per candidate
  centreId: text('centre_id').notNull(),
  shift: integer('shift').notNull(),
  seatNo: integer('seat_no').notNull(),
  scribe: boolean('scribe').notNull(),
}, (t) => [unique('one_candidate_per_seat').on(t.centreId, t.shift, t.seatNo)]);

export const seatVersions = pgTable('seat_versions', {
  applicantId: text('applicant_id').primaryKey(),
  version: integer('version').notNull(),
});

export const unallocated = pgTable('unallocated', {
  applicantId: text('applicant_id').primaryKey(),
  reason: text('reason').notNull(),
});
