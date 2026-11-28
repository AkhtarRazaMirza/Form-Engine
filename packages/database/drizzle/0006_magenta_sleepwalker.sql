CREATE TABLE "rate_limit_buckets" (
	"bucket_key" varchar(128) PRIMARY KEY NOT NULL,
	"count" integer NOT NULL,
	"window_expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE INDEX "rate_limit_buckets_expires_at_idx" ON "rate_limit_buckets" USING btree ("window_expires_at");