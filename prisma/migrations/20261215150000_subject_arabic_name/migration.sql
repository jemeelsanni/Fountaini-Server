-- A subject's Arabic name, printed on the Islamiyyah report sheet.
ALTER TABLE "Subject" ADD COLUMN "arabicName" TEXT;

-- One-off backfill of the names the sheet used to hard-code, matched the
-- way it matched them (lowercase, letters only). Editable afterwards.
UPDATE "Subject" SET "arabicName" = 'حفظ القرآن الكريم'
  WHERE "type" = 'MADRASSAH' AND regexp_replace(lower("name"), '[^a-z]', '', 'g') IN ('quranmemorisation', 'quranmemorization', 'hifz');
UPDATE "Subject" SET "arabicName" = 'اللغة العربية'
  WHERE "type" = 'MADRASSAH' AND regexp_replace(lower("name"), '[^a-z]', '', 'g') IN ('arabiyyah', 'arabic', 'arabiclanguage');
UPDATE "Subject" SET "arabicName" = 'الحديث'
  WHERE "type" = 'MADRASSAH' AND regexp_replace(lower("name"), '[^a-z]', '', 'g') IN ('hadith');
UPDATE "Subject" SET "arabicName" = 'الفقه'
  WHERE "type" = 'MADRASSAH' AND regexp_replace(lower("name"), '[^a-z]', '', 'g') IN ('fiqh');
UPDATE "Subject" SET "arabicName" = 'التوحيد'
  WHERE "type" = 'MADRASSAH' AND regexp_replace(lower("name"), '[^a-z]', '', 'g') IN ('tawheed', 'tawhid');
UPDATE "Subject" SET "arabicName" = 'المحادثة'
  WHERE "type" = 'MADRASSAH' AND regexp_replace(lower("name"), '[^a-z]', '', 'g') IN ('muhaadathah', 'muhadathah');
UPDATE "Subject" SET "arabicName" = 'السيرة النبوية'
  WHERE "type" = 'MADRASSAH' AND regexp_replace(lower("name"), '[^a-z]', '', 'g') IN ('seerah', 'sirah');
UPDATE "Subject" SET "arabicName" = 'التجويد'
  WHERE "type" = 'MADRASSAH' AND regexp_replace(lower("name"), '[^a-z]', '', 'g') IN ('tajweed', 'tajwid');
