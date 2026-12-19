CREATE TABLE "answer_keys" (
	"version" serial PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"keys" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "candidates" (
	"applicant_id" text PRIMARY KEY NOT NULL,
	"shift" integer,
	"seat_version" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "normalised_marks" (
	"sheet_id" text NOT NULL,
	"norm_version" integer NOT NULL,
	"key_version" integer NOT NULL,
	"applicant_id" text NOT NULL,
	"shift" integer NOT NULL,
	"raw" real NOT NULL,
	"wrong" integer NOT NULL,
	"normalised" real NOT NULL,
	CONSTRAINT "normalised_marks_sheet_id_norm_version_pk" PRIMARY KEY("sheet_id","norm_version")
);
--> statement-breakpoint
CREATE TABLE "norm_runs" (
	"version" serial PRIMARY KEY NOT NULL,
	"key_version" integer NOT NULL,
	"total" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "objections" (
	"id" text PRIMARY KEY NOT NULL,
	"applicant_id" text NOT NULL,
	"shift" integer NOT NULL,
	"question" integer NOT NULL,
	"status" text DEFAULT 'FILED' NOT NULL,
	CONSTRAINT "one_objection_per_question" UNIQUE("applicant_id","question")
);
--> statement-breakpoint
CREATE TABLE "raw_scores" (
	"sheet_id" text NOT NULL,
	"key_version" integer NOT NULL,
	"raw" real NOT NULL,
	"wrong" integer NOT NULL,
	CONSTRAINT "raw_scores_sheet_id_key_version_pk" PRIMARY KEY("sheet_id","key_version")
);
--> statement-breakpoint
CREATE TABLE "reviews" (
	"sheet_id" text PRIMARY KEY NOT NULL,
	"resolved" boolean NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sheets" (
	"sheet_id" text PRIMARY KEY NOT NULL,
	"applicant_id" text NOT NULL,
	"image_key" text NOT NULL,
	"answers" jsonb NOT NULL,
	CONSTRAINT "sheets_applicant_id_unique" UNIQUE("applicant_id")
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
CREATE INDEX "outbox_unpublished" ON "outbox" USING btree ("seq") WHERE "outbox"."published_at" IS NULL;--> statement-breakpoint
CREATE INDEX "outbox_cid" ON "outbox" USING btree ("correlation_id");