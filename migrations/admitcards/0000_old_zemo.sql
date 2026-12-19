CREATE TABLE "card_versions" (
	"applicant_id" text NOT NULL,
	"version" integer NOT NULL,
	"pdf_key" text NOT NULL,
	"status" text NOT NULL,
	CONSTRAINT "card_versions_applicant_id_version_pk" PRIMARY KEY("applicant_id","version")
);
--> statement-breakpoint
CREATE TABLE "cards" (
	"applicant_id" text PRIMARY KEY NOT NULL,
	"wanted" integer NOT NULL,
	"issued" integer DEFAULT 0 NOT NULL,
	"urgent" boolean DEFAULT false NOT NULL,
	"reason" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "inputs" (
	"applicant_id" text PRIMARY KEY NOT NULL,
	"name" text,
	"photo_key" text,
	"photo_version" integer DEFAULT 0 NOT NULL,
	"seat" jsonb,
	"seat_version" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "settings" (
	"key" text PRIMARY KEY NOT NULL,
	"value" text NOT NULL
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
CREATE INDEX "cards_pending" ON "cards" USING btree ("urgent","applicant_id") WHERE "cards"."issued" < "cards"."wanted";--> statement-breakpoint
CREATE INDEX "outbox_unpublished" ON "outbox" USING btree ("seq") WHERE "outbox"."published_at" IS NULL;--> statement-breakpoint
CREATE INDEX "outbox_cid" ON "outbox" USING btree ("correlation_id");