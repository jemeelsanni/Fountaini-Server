-- Where a subject prints on the Islamiyyah report sheet.
ALTER TABLE "Subject" ADD COLUMN "reportOrder" INTEGER;

-- One-off backfill of the order the sheet used to hard-code. Editable afterwards.
UPDATE "Subject" SET "reportOrder" = 1
  WHERE "type" = 'MADRASSAH' AND regexp_replace(lower("name"), '[^a-z]', '', 'g') IN ('quranmemorisation', 'quranmemorization', 'hifz');
UPDATE "Subject" SET "reportOrder" = 2
  WHERE "type" = 'MADRASSAH' AND regexp_replace(lower("name"), '[^a-z]', '', 'g') IN ('arabiyyah', 'arabic', 'arabiclanguage');
UPDATE "Subject" SET "reportOrder" = 3
  WHERE "type" = 'MADRASSAH' AND regexp_replace(lower("name"), '[^a-z]', '', 'g') IN ('hadith');
UPDATE "Subject" SET "reportOrder" = 4
  WHERE "type" = 'MADRASSAH' AND regexp_replace(lower("name"), '[^a-z]', '', 'g') IN ('fiqh');
UPDATE "Subject" SET "reportOrder" = 5
  WHERE "type" = 'MADRASSAH' AND regexp_replace(lower("name"), '[^a-z]', '', 'g') IN ('tawheed', 'tawhid');
UPDATE "Subject" SET "reportOrder" = 6
  WHERE "type" = 'MADRASSAH' AND regexp_replace(lower("name"), '[^a-z]', '', 'g') IN ('muhaadathah', 'muhadathah');
UPDATE "Subject" SET "reportOrder" = 7
  WHERE "type" = 'MADRASSAH' AND regexp_replace(lower("name"), '[^a-z]', '', 'g') IN ('seerah', 'sirah');
UPDATE "Subject" SET "reportOrder" = 8
  WHERE "type" = 'MADRASSAH' AND regexp_replace(lower("name"), '[^a-z]', '', 'g') IN ('tajweed', 'tajwid');
