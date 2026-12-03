-- A class's category (Early Years, Basic 1-5, Secondary), chosen when an
-- academic class is created. It decides the report: Early Years classes
-- are rated on the star checklist, not CA/exam scores.

-- CreateEnum
CREATE TYPE "ClassCategory" AS ENUM ('EARLY_YEARS', 'BASIC', 'SECONDARY');

-- AlterTable
ALTER TABLE "Class" ADD COLUMN "category" "ClassCategory";

-- Backfill existing academic classes from their names, with the same
-- matches the app used before categories existed. A name that matches none
-- stays null and keeps falling back to name matching.
UPDATE "Class" SET "category" = 'EARLY_YEARS'
WHERE "programme" = 'ACADEMIC'
  AND "gradeName" ~* '(cr[eè]che|play\s*group|pre[-\s]?nursery|nursery|\mkg\M|kindergarten)';

UPDATE "Class" SET "category" = 'BASIC'
WHERE "programme" = 'ACADEMIC' AND "category" IS NULL
  AND "gradeName" ~* '(basic|primary|^\s*pry)';

UPDATE "Class" SET "category" = 'SECONDARY'
WHERE "programme" = 'ACADEMIC' AND "category" IS NULL
  AND "gradeName" ~* '(^\s*j\.?s\.?s?($|[^a-z])|junior|^\s*s\.?s\.?s?($|[^a-z])|senior)';
