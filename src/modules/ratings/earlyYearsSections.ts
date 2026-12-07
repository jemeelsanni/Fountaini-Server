import type { ClassCategory, Programme } from "../../../generated/prisma/index.js";

/// An Early Years academic class. The stored category is the only source
/// of truth: a class is Early Years exactly when it's academic and its
/// category is EARLY_YEARS. The grade name is never consulted — a class
/// with no category gets the normal Basic report. Same rule as the
/// frontend's isEarlyYearsClass.
export function isEarlyYearsClass(klass: { programme: Programme; category: ClassCategory | null }): boolean {
  return klass.programme === "ACADEMIC" && klass.category === "EARLY_YEARS";
}
