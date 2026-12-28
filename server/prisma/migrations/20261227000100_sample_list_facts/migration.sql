-- Samples page speed (27 Dec 2026): small facts about each sample, kept by triggers, so the Samples
-- list and the Kobo check learn what changed without reading the large metadata columns.
-- legacyHeld is sampleHoldService.heldSql without the SampleHold table; withheld is the test of
-- koboValidationSync.notWithheldWhere. Installed by scripts/install_sample_list_facts.js.
CREATE TABLE "SampleListFact" (
    "sampleId" TEXT NOT NULL PRIMARY KEY,
    "version" INTEGER NOT NULL,
    "updatedAt" DATETIME,
    "legacyHeld" INTEGER NOT NULL DEFAULT 0,
    "withheld" INTEGER NOT NULL DEFAULT 0,
    "deleted" INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE "SampleListFactCounter" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "value" INTEGER NOT NULL
);
CREATE INDEX "SampleListFact_version_idx" ON "SampleListFact"("version");

CREATE TRIGGER "SampleListFact_sample_insert" AFTER INSERT ON "Sample"
BEGIN
    UPDATE "SampleListFactCounter" SET "value" = "value" + 1 WHERE "id" = 'samples';
    INSERT INTO "SampleListFact" ("sampleId", "version", "updatedAt", "legacyHeld", "withheld", "deleted")
    VALUES (NEW."id", (SELECT "value" FROM "SampleListFactCounter" WHERE "id" = 'samples'), NEW."updatedAt",
        CASE WHEN ((CASE WHEN NEW."metadata" IS NULL OR NEW."metadata" = '' THEN 0 WHEN NOT json_valid(NEW."metadata") THEN 1 WHEN json_type(NEW."metadata") != 'object' THEN 1 WHEN json_type(NEW."metadata", '$.provenanceHold') IS NULL THEN 0 WHEN json_type(NEW."metadata", '$.provenanceHold') != 'object' THEN 1 WHEN COALESCE(json_extract(NEW."metadata", '$.provenanceHold.status'), json_extract(NEW."metadata", '$.provenanceHold.status'), '') != 'RESOLVED' THEN 1 ELSE 0 END = 1) OR (CASE WHEN NEW."fieldMetadata" IS NULL OR NEW."fieldMetadata" = '' THEN 0 WHEN NOT json_valid(NEW."fieldMetadata") THEN 1 WHEN json_type(NEW."fieldMetadata") != 'object' THEN 1 WHEN json_type(NEW."fieldMetadata", '$.provenanceHold') IS NULL THEN 0 WHEN json_type(NEW."fieldMetadata", '$.provenanceHold') != 'object' THEN 1 WHEN COALESCE(json_extract(NEW."fieldMetadata", '$.provenanceHold.value'), json_extract(NEW."fieldMetadata", '$.provenanceHold.status'), '') != 'RESOLVED' THEN 1 ELSE 0 END = 1)) THEN 1 ELSE 0 END,
        CASE WHEN NEW."status" = 'EXPECTED' AND NEW."metadata" LIKE '%"koboWithheld"%' THEN 1 ELSE 0 END, 0)
    ON CONFLICT ("sampleId") DO UPDATE SET "version" = excluded."version", "updatedAt" = excluded."updatedAt",
        "legacyHeld" = excluded."legacyHeld", "withheld" = excluded."withheld", "deleted" = 0;
END;

CREATE TRIGGER "SampleListFact_sample_update" AFTER UPDATE ON "Sample"
BEGIN
    UPDATE "SampleListFactCounter" SET "value" = "value" + 1 WHERE "id" = 'samples';
    UPDATE "SampleListFact" SET "deleted" = 1, "version" = (SELECT "value" FROM "SampleListFactCounter" WHERE "id" = 'samples')
    WHERE "sampleId" = OLD."id" AND OLD."id" <> NEW."id";
    INSERT INTO "SampleListFact" ("sampleId", "version", "updatedAt", "legacyHeld", "withheld", "deleted")
    VALUES (NEW."id", (SELECT "value" FROM "SampleListFactCounter" WHERE "id" = 'samples'), NEW."updatedAt",
        CASE WHEN ((CASE WHEN NEW."metadata" IS NULL OR NEW."metadata" = '' THEN 0 WHEN NOT json_valid(NEW."metadata") THEN 1 WHEN json_type(NEW."metadata") != 'object' THEN 1 WHEN json_type(NEW."metadata", '$.provenanceHold') IS NULL THEN 0 WHEN json_type(NEW."metadata", '$.provenanceHold') != 'object' THEN 1 WHEN COALESCE(json_extract(NEW."metadata", '$.provenanceHold.status'), json_extract(NEW."metadata", '$.provenanceHold.status'), '') != 'RESOLVED' THEN 1 ELSE 0 END = 1) OR (CASE WHEN NEW."fieldMetadata" IS NULL OR NEW."fieldMetadata" = '' THEN 0 WHEN NOT json_valid(NEW."fieldMetadata") THEN 1 WHEN json_type(NEW."fieldMetadata") != 'object' THEN 1 WHEN json_type(NEW."fieldMetadata", '$.provenanceHold') IS NULL THEN 0 WHEN json_type(NEW."fieldMetadata", '$.provenanceHold') != 'object' THEN 1 WHEN COALESCE(json_extract(NEW."fieldMetadata", '$.provenanceHold.value'), json_extract(NEW."fieldMetadata", '$.provenanceHold.status'), '') != 'RESOLVED' THEN 1 ELSE 0 END = 1)) THEN 1 ELSE 0 END,
        CASE WHEN NEW."status" = 'EXPECTED' AND NEW."metadata" LIKE '%"koboWithheld"%' THEN 1 ELSE 0 END, 0)
    ON CONFLICT ("sampleId") DO UPDATE SET "version" = excluded."version", "updatedAt" = excluded."updatedAt",
        "legacyHeld" = excluded."legacyHeld", "withheld" = excluded."withheld", "deleted" = 0;
END;

CREATE TRIGGER "SampleListFact_sample_delete" AFTER DELETE ON "Sample"
BEGIN
    UPDATE "SampleListFactCounter" SET "value" = "value" + 1 WHERE "id" = 'samples';
    UPDATE "SampleListFact" SET "deleted" = 1, "version" = (SELECT "value" FROM "SampleListFactCounter" WHERE "id" = 'samples')
    WHERE "sampleId" = OLD."id";
END;

-- Existing samples, filled in once while the lab is stopped.
INSERT INTO "SampleListFactCounter" ("id", "value") VALUES ('samples', 1);
INSERT INTO "SampleListFact" ("sampleId", "version", "updatedAt", "legacyHeld", "withheld", "deleted")
SELECT s."id", 1, s."updatedAt", CASE WHEN ((CASE WHEN s."metadata" IS NULL OR s."metadata" = '' THEN 0 WHEN NOT json_valid(s."metadata") THEN 1 WHEN json_type(s."metadata") != 'object' THEN 1 WHEN json_type(s."metadata", '$.provenanceHold') IS NULL THEN 0 WHEN json_type(s."metadata", '$.provenanceHold') != 'object' THEN 1 WHEN COALESCE(json_extract(s."metadata", '$.provenanceHold.status'), json_extract(s."metadata", '$.provenanceHold.status'), '') != 'RESOLVED' THEN 1 ELSE 0 END = 1) OR (CASE WHEN s."fieldMetadata" IS NULL OR s."fieldMetadata" = '' THEN 0 WHEN NOT json_valid(s."fieldMetadata") THEN 1 WHEN json_type(s."fieldMetadata") != 'object' THEN 1 WHEN json_type(s."fieldMetadata", '$.provenanceHold') IS NULL THEN 0 WHEN json_type(s."fieldMetadata", '$.provenanceHold') != 'object' THEN 1 WHEN COALESCE(json_extract(s."fieldMetadata", '$.provenanceHold.value'), json_extract(s."fieldMetadata", '$.provenanceHold.status'), '') != 'RESOLVED' THEN 1 ELSE 0 END = 1)) THEN 1 ELSE 0 END, CASE WHEN s."status" = 'EXPECTED' AND s."metadata" LIKE '%"koboWithheld"%' THEN 1 ELSE 0 END, 0
FROM "Sample" s;
