import { bigserial, jsonb, pgTable, primaryKey, text, timestamp, uuid, index } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

// Every service database has these two tables.
// outbox: written in the same transaction as the state change; also the service's event history.
export const outbox = pgTable('outbox', {
  seq: bigserial('seq', { mode: 'number' }).primaryKey(),
  id: uuid('id').notNull().unique(),
  type: text('type').notNull(),
  correlationId: text('correlation_id').notNull(),
  envelope: jsonb('envelope').notNull(),
  publishedAt: timestamp('published_at', { withTimezone: true }),
}, (t) => [
  index('outbox_unpublished').on(t.seq).where(sql`${t.publishedAt} IS NULL`),
  index('outbox_cid').on(t.correlationId),
]);

// processed_events: the inbox that makes consumers idempotent.
export const processedEvents = pgTable('processed_events', {
  consumer: text('consumer').notNull(),
  eventId: uuid('event_id').notNull(),
  type: text('type').notNull(),
  correlationId: text('correlation_id').notNull(),
  processedAt: timestamp('processed_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.consumer, t.eventId] })]);
