CREATE TABLE "card_view" (
	"applicant_id" text PRIMARY KEY NOT NULL,
	"current" integer DEFAULT 0 NOT NULL,
	"invalid_upto" integer DEFAULT 0 NOT NULL,
	"data" jsonb
);
--> statement-breakpoint
CREATE TABLE "norm_runs" (
	"norm_version" integer PRIMARY KEY NOT NULL,
	"key_version" integer NOT NULL,
	"key_kind" text NOT NULL,
	"total" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "people" (
	"applicant_id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"dob" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "posts" (
	"dept_id" text PRIMARY KEY NOT NULL,
	"vacancies" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "publications" (
	"revision" integer PRIMARY KEY NOT NULL,
	"norm_version" integer NOT NULL,
	"reason" text NOT NULL,
	"publish_at" bigint NOT NULL,
	"announced" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "result_rows" (
	"revision" integer NOT NULL,
	"applicant_id" text NOT NULL,
	"data" jsonb NOT NULL,
	CONSTRAINT "result_rows_revision_applicant_id_pk" PRIMARY KEY("revision","applicant_id")
);
--> statement-breakpoint
CREATE TABLE "reviews" (
	"sheet_id" text PRIMARY KEY NOT NULL,
	"resolved" boolean NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sheets_seen" (
	"sheet_id" text PRIMARY KEY NOT NULL
);
--> statement-breakpoint
CREATE TABLE "staged" (
	"norm_version" integer NOT NULL,
	"applicant_id" text NOT NULL,
	"sheet_id" text NOT NULL,
	"data" jsonb NOT NULL,
	CONSTRAINT "staged_norm_version_applicant_id_pk" PRIMARY KEY("norm_version","applicant_id")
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
CREATE INDEX "result_rows_applicant" ON "result_rows" USING btree ("applicant_id");--> statement-breakpoint
CREATE INDEX "outbox_unpublished" ON "outbox" USING btree ("seq") WHERE "outbox"."published_at" IS NULL;--> statement-breakpoint
CREATE INDEX "outbox_cid" ON "outbox" USING btree ("correlation_id");