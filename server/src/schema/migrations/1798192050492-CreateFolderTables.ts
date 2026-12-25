import { Kysely, sql } from 'kysely';

export async function up(db: Kysely<any>): Promise<void> {
  await sql`CREATE TABLE "folder" (
  "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
  "ownerId" uuid NOT NULL,
  "libraryId" uuid,
  "parentId" uuid,
  "name" character varying NOT NULL,
  "path" character varying NOT NULL,
  "ancestors" uuid[] NOT NULL,
  "createdAt" timestamp with time zone NOT NULL DEFAULT now(),
  "updatedAt" timestamp with time zone NOT NULL DEFAULT now(),
  "updateId" uuid NOT NULL DEFAULT immich_uuid_v7(),
  CONSTRAINT "folder_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "user" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT "folder_libraryId_fkey" FOREIGN KEY ("libraryId") REFERENCES "library" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT "folder_pkey" PRIMARY KEY ("id")
);`.execute(db);
  await sql`CREATE INDEX "folder_ancestors_idx" ON "folder" USING gin (ancestors);`.execute(db);
  await sql`CREATE UNIQUE INDEX "folder_libraryId_path_idx" ON "folder" ("libraryId", "path") WHERE ("libraryId" IS NOT NULL);`.execute(db);
  await sql`CREATE UNIQUE INDEX "folder_ownerId_path_idx" ON "folder" ("ownerId", "path") WHERE ("libraryId" IS NULL);`.execute(db);
  await sql`CREATE INDEX "folder_parentId_idx" ON "folder" ("parentId");`.execute(db);
  await sql`CREATE INDEX "folder_updateId_idx" ON "folder" ("updateId");`.execute(db);
  await sql`CREATE OR REPLACE TRIGGER "folder_updatedAt"
  BEFORE UPDATE ON "folder"
  FOR EACH ROW
  EXECUTE FUNCTION updated_at();`.execute(db);
  await sql`ALTER TABLE "folder" ADD CONSTRAINT "folder_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "folder" ("id") ON UPDATE CASCADE ON DELETE CASCADE;`.execute(db);
  await sql`CREATE TABLE "folder_asset" (
  "assetId" uuid NOT NULL,
  "folderId" uuid NOT NULL,
  CONSTRAINT "folder_asset_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "asset" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT "folder_asset_folderId_fkey" FOREIGN KEY ("folderId") REFERENCES "folder" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT "folder_asset_pkey" PRIMARY KEY ("assetId")
);`.execute(db);
  await sql`CREATE INDEX "folder_asset_folderId_idx" ON "folder_asset" ("folderId");`.execute(db);
  await sql`CREATE TABLE "folder_user" (
  "folderId" uuid NOT NULL,
  "userId" uuid NOT NULL,
  "sharedById" uuid,
  "canDownload" boolean NOT NULL DEFAULT false,
  "canAdd" boolean NOT NULL DEFAULT false,
  "canEdit" boolean NOT NULL DEFAULT false,
  "canShare" boolean NOT NULL DEFAULT false,
  "inTimeline" boolean NOT NULL DEFAULT false,
  "createdAt" timestamp with time zone NOT NULL DEFAULT now(),
  "createId" uuid NOT NULL DEFAULT immich_uuid_v7(),
  "updatedAt" timestamp with time zone NOT NULL DEFAULT now(),
  "updateId" uuid NOT NULL DEFAULT immich_uuid_v7(),
  CONSTRAINT "folder_user_folderId_fkey" FOREIGN KEY ("folderId") REFERENCES "folder" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT "folder_user_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user" ("id") ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT "folder_user_sharedById_fkey" FOREIGN KEY ("sharedById") REFERENCES "user" ("id") ON UPDATE CASCADE ON DELETE SET NULL,
  CONSTRAINT "folder_user_pkey" PRIMARY KEY ("folderId", "userId")
);`.execute(db);
  await sql`CREATE INDEX "folder_user_userId_idx" ON "folder_user" ("userId");`.execute(db);
  await sql`CREATE INDEX "folder_user_createId_idx" ON "folder_user" ("createId");`.execute(db);
  await sql`CREATE INDEX "folder_user_updateId_idx" ON "folder_user" ("updateId");`.execute(db);
  await sql`CREATE OR REPLACE TRIGGER "folder_user_updatedAt"
  BEFORE UPDATE ON "folder_user"
  FOR EACH ROW
  EXECUTE FUNCTION updated_at();`.execute(db);
  await sql`INSERT INTO "migration_overrides" ("name", "value") VALUES ('trigger_folder_updatedAt', '{"type":"trigger","name":"folder_updatedAt","sql":"CREATE OR REPLACE TRIGGER \\"folder_updatedAt\\"\\n  BEFORE UPDATE ON \\"folder\\"\\n  FOR EACH ROW\\n  EXECUTE FUNCTION updated_at();"}'::jsonb);`.execute(db);
  await sql`INSERT INTO "migration_overrides" ("name", "value") VALUES ('index_folder_ancestors_idx', '{"type":"index","name":"folder_ancestors_idx","sql":"CREATE INDEX \\"folder_ancestors_idx\\" ON \\"folder\\" USING gin (ancestors);"}'::jsonb);`.execute(db);
  await sql`INSERT INTO "migration_overrides" ("name", "value") VALUES ('index_folder_libraryId_path_idx', '{"type":"index","name":"folder_libraryId_path_idx","sql":"CREATE UNIQUE INDEX \\"folder_libraryId_path_idx\\" ON \\"folder\\" (\\"libraryId\\", \\"path\\") WHERE (\\"libraryId\\" IS NOT NULL);"}'::jsonb);`.execute(db);
  await sql`INSERT INTO "migration_overrides" ("name", "value") VALUES ('index_folder_ownerId_path_idx', '{"type":"index","name":"folder_ownerId_path_idx","sql":"CREATE UNIQUE INDEX \\"folder_ownerId_path_idx\\" ON \\"folder\\" (\\"ownerId\\", \\"path\\") WHERE (\\"libraryId\\" IS NULL);"}'::jsonb);`.execute(db);
  await sql`INSERT INTO "migration_overrides" ("name", "value") VALUES ('trigger_folder_user_updatedAt', '{"type":"trigger","name":"folder_user_updatedAt","sql":"CREATE OR REPLACE TRIGGER \\"folder_user_updatedAt\\"\\n  BEFORE UPDATE ON \\"folder_user\\"\\n  FOR EACH ROW\\n  EXECUTE FUNCTION updated_at();"}'::jsonb);`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE "folder" DROP CONSTRAINT "folder_parentId_fkey";`.execute(db);
  await sql`DROP TABLE "folder_asset";`.execute(db);
  await sql`DROP TABLE "folder_user";`.execute(db);
  await sql`DROP TABLE "folder";`.execute(db);
  await sql`DROP TRIGGER "folder_updatedAt" ON "folder";`.execute(db);
  await sql`DROP TRIGGER "folder_user_updatedAt" ON "folder_user";`.execute(db);
  await sql`DELETE FROM "migration_overrides" WHERE "name" = 'trigger_folder_updatedAt';`.execute(db);
  await sql`DELETE FROM "migration_overrides" WHERE "name" = 'index_folder_ancestors_idx';`.execute(db);
  await sql`DELETE FROM "migration_overrides" WHERE "name" = 'index_folder_libraryId_path_idx';`.execute(db);
  await sql`DELETE FROM "migration_overrides" WHERE "name" = 'index_folder_ownerId_path_idx';`.execute(db);
  await sql`DELETE FROM "migration_overrides" WHERE "name" = 'trigger_folder_user_updatedAt';`.execute(db);
}
