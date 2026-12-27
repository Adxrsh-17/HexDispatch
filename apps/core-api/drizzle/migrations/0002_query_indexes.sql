CREATE INDEX IF NOT EXISTS "rides_rider_status_idx" ON "rides" ("rider_id", "status");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "rides_status_created_idx" ON "rides" ("status", "created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "outbox_unpublished_idx" ON "outbox" ("created_at") WHERE "published_at" IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ride_events_ride_id_idx" ON "ride_events" ("ride_id", "version");
