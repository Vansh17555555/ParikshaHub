CREATE TABLE "batch_items" (
	"hub_id" text NOT NULL,
	"batch_id" text NOT NULL,
	"sha" text NOT NULL,
	"times" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "batch_items_hub_id_batch_id_sha_pk" PRIMARY KEY("hub_id","batch_id","sha")
);
--> statement-breakpoint
CREATE TABLE "chunks" (
	"sha" text NOT NULL,
	"n" integer NOT NULL,
	CONSTRAINT "chunks_sha_n_pk" PRIMARY KEY("sha","n")
);
--> statement-breakpoint
CREATE TABLE "sheets" (
	"sheet_id" text PRIMARY KEY NOT NULL,
	"hub_id" text NOT NULL,
	"image_key" text NOT NULL,
	"status" text DEFAULT 'RECEIVED' NOT NULL,
	"applicant_id" text,
	"answers" jsonb,
	"reason" text
);
--> statement-breakpoint
CREATE TABLE "uploads" (
	"sha" text PRIMARY KEY NOT NULL,
	"size" integer NOT NULL,
	"chunk_size" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "outbox" (
	"seq" bigserial PRIMARY KEY NOT NULL,
	"id" uuid NOT NULL,
	"type" text NOT NULL,
	"correlation_id" text NOT NULL,
	"envelope" jsonb NOT NULL,
	"published_at" timestamp with time zone,
	CONSTRAINT "outbox_id_unique" UNIQUE("id")
);
--> statement-breakpoint
CREATE TABLE "processed_events" (
	"consumer" text NOT NULL,
	"event_id" uuid NOT NULL,
	"type" text NOT NULL,
	"correlation_id" text NOT NULL,
	"processed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "processed_events_consumer_event_id_pk" PRIMARY KEY("consumer","event_id")
);
--> statement-breakpoint
CREATE UNIQUE INDEX "one_accepted_sheet_per_candidate" ON "sheets" USING btree ("applicant_id") WHERE "sheets"."status" = 'ACCEPTED';--> statement-breakpoint
CREATE INDEX "outbox_unpublished" ON "outbox" USING btree ("seq") WHERE "outbox"."published_at" IS NULL;--> statement-breakpoint
CREATE INDEX "outbox_cid" ON "outbox" USING btree ("correlation_id");