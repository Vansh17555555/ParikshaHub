CREATE TABLE "allocations" (
	"applicant_id" text PRIMARY KEY NOT NULL,
	"centre_id" text NOT NULL,
	"shift" integer NOT NULL,
	"seat_no" integer NOT NULL,
	"scribe" boolean NOT NULL,
	CONSTRAINT "one_candidate_per_seat" UNIQUE("centre_id","shift","seat_no")
);
--> statement-breakpoint
CREATE TABLE "applicants" (
	"applicant_id" text PRIMARY KEY NOT NULL,
	"prefs" jsonb,
	"applied_at" bigint,
	"needs_ground" boolean DEFAULT false NOT NULL,
	"needs_scribe" boolean DEFAULT false NOT NULL,
	"paid" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "centre_shifts" (
	"centre_id" text NOT NULL,
	"shift" integer NOT NULL,
	"capacity" integer NOT NULL,
	"ground_capacity" integer NOT NULL,
	"scribe_capacity" integer NOT NULL,
	"allocated" integer DEFAULT 0 NOT NULL,
	"scribe_allocated" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "centre_shifts_centre_id_shift_pk" PRIMARY KEY("centre_id","shift"),
	CONSTRAINT "never_overfilled" CHECK ("centre_shifts"."allocated" >= 0 AND "centre_shifts"."allocated" <= "centre_shifts"."capacity"),
	CONSTRAINT "scribes_not_overbooked" CHECK ("centre_shifts"."scribe_allocated" >= 0 AND "centre_shifts"."scribe_allocated" <= "centre_shifts"."scribe_capacity")
);
--> statement-breakpoint
CREATE TABLE "centres" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"district" text NOT NULL,
	"cancelled" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "seat_versions" (
	"applicant_id" text PRIMARY KEY NOT NULL,
	"version" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "unallocated" (
	"applicant_id" text PRIMARY KEY NOT NULL,
	"reason" text NOT NULL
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
ALTER TABLE "centre_shifts" ADD CONSTRAINT "centre_shifts_centre_id_centres_id_fk" FOREIGN KEY ("centre_id") REFERENCES "public"."centres"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "outbox_unpublished" ON "outbox" USING btree ("seq") WHERE "outbox"."published_at" IS NULL;--> statement-breakpoint
CREATE INDEX "outbox_cid" ON "outbox" USING btree ("correlation_id");