import type { ClassCategory, Programme } from "../../../generated/prisma/index.js";

/// Which Early Years checklist section a subject's teacher rates. On the
/// school's Early Years report (fia-frontend/pdf/Fountain-I Early Years
/// Report.pdf) children aren't scored per subject: they're rated 1-4 stars
/// on checklist items grouped in sections. A subject teacher rates the
/// section their subject matches (the Literacy teacher rates the Literacy
/// items); every other section stays with the form teacher.
///
/// Matched on names, since a Subject has no link to a checklist section:
/// the same name, or one of the aliases below. Mirrored on the frontend
/// (packages/ui/components/results/report-sheet.tsx) — keep them in step.

/// Lowercase, apostrophes dropped, "&" read as "and", everything else
/// non-alphanumeric collapsed to single spaces: "Qur'an" → "quran",
/// "Social & Living Habits" → "social and living habits".
function normalise(name: string): string {
  return name
    .toLowerCase()
    .replace(/['’`]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/// Subject name (normalised) → the section it rates (normalised), where
/// the two aren't spelled the same.
const SECTION_ALIASES: Record<string, string> = {
  "practical life": "montessori practical life",
  "quran memorisation": "quran",
  "quran memorization": "quran",
  arabic: "arabic language",
  "social habits": "social and living habits",
};

export function subjectRatesSection(subjectName: string, section: string): boolean {
  const subject = normalise(subjectName);
  const target = normalise(section);
  return subject === target || SECTION_ALIASES[subject] === target;
}

/// An Early Years academic class. The stored category is the only source
/// of truth: a class is Early Years exactly when it's academic and its
/// category is EARLY_YEARS. The grade name is never consulted — a class
/// with no category gets the normal Basic report. Same rule as the
/// frontend's isEarlyYearsClass.
export function isEarlyYearsClass(klass: { programme: Programme; category: ClassCategory | null }): boolean {
  return klass.programme === "ACADEMIC" && klass.category === "EARLY_YEARS";
}
