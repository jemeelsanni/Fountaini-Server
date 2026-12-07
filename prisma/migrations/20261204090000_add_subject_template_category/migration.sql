-- A subject template's category: which classes it's for. Reuses the
-- ClassCategory enum added for Class.category. Null for Weekday Islamiyyah
-- templates, just like those groups have no category.

-- AlterTable
ALTER TABLE "SubjectTemplate" ADD COLUMN "category" "ClassCategory";

-- Backfill existing templates from their names, so nothing already live
-- changes behaviour. Islamic templates (Qur'an/Islamiyyah lists) are matched
-- first: an Early Years or Basic Islamic list gets that category, every other
-- Islamic list (the Weekday Islamiyyah group) stays null.
UPDATE "SubjectTemplate" SET "category" = 'EARLY_YEARS'
WHERE "name" ~* '(islam|madras)' AND "name" ~* 'early';

UPDATE "SubjectTemplate" SET "category" = 'BASIC'
WHERE "name" ~* '(islam|madras)' AND "category" IS NULL AND "name" ~* 'basic';

-- Every other (non-Islamic) template, by its grade band.
UPDATE "SubjectTemplate" SET "category" = 'EARLY_YEARS'
WHERE "category" IS NULL AND "name" !~* '(islam|madras)'
  AND "name" ~* '(cr[eè]che|early|nursery|play\s*group)';

UPDATE "SubjectTemplate" SET "category" = 'BASIC'
WHERE "category" IS NULL AND "name" !~* '(islam|madras)'
  AND "name" ~* '(basic|primary)';

UPDATE "SubjectTemplate" SET "category" = 'SECONDARY'
WHERE "category" IS NULL AND "name" !~* '(islam|madras)'
  AND "name" ~* '(jss|sss|secondary|junior|senior)';
