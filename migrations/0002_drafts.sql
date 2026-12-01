CREATE TABLE "drafts" (
	"node" text NOT NULL,
	"owner" text NOT NULL,
	"base_hash" text NOT NULL,
	"doc" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "drafts_node_owner_key" ON "drafts" USING btree ("node","owner");