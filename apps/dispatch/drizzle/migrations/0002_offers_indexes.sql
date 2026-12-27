CREATE INDEX IF NOT EXISTS "offers_ride_status_idx" ON "offers" ("ride_id", "status");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "offers_driver_status_idx" ON "offers" ("driver_id", "status");
