import { Prisma, type Programme } from "../../../generated/prisma/index.js";
import { prisma } from "../../db/client.js";
import { AppError } from "../../errors/AppError.js";
import { earlyYearsSectionsTaughtBy, isFormTeacherOfClass } from "../../authorization/scopeResolvers.js";
import {
  type BulkUpsertRatingsBody,
  type CreateTraitBody,
  EARLY_YEARS_MAX_RATING,
  type UpdateTraitBody,
} from "./ratings.schemas.js";

function isUniqueConstraintError(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";
}

export async function createTrait(academicSessionId: string, input: CreateTraitBody) {
  const session = await prisma.academicSession.findUnique({ where: { id: academicSessionId } });
  if (!session) {
    throw AppError.notFound("Academic session not found");
  }

  try {
    return await prisma.trait.create({ data: { ...input, academicSessionId } });
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      throw AppError.conflict("A trait with this name already exists in this category for this session");
    }
    throw err;
  }
}

export function listTraits(academicSessionId: string) {
  return prisma.trait.findMany({
    where: { academicSessionId },
    orderBy: [{ category: "asc" }, { order: "asc" }],
  });
}

export async function updateTrait(id: string, input: UpdateTraitBody) {
  const trait = await prisma.trait.findUnique({ where: { id } });
  if (!trait) {
    throw AppError.notFound("Trait not found");
  }

  try {
    return await prisma.trait.update({ where: { id }, data: input });
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      throw AppError.conflict("A trait with this name already exists in this category for this session");
    }
    throw err;
  }
}

/// Soft, not a delete — see Trait.isActive's own comment (schema.prisma).
/// Idempotent: deactivating an already-inactive trait is still a 200, not
/// an error — the caller wanted it off, and it already is.
export async function deactivateTrait(id: string) {
  const trait = await prisma.trait.findUnique({ where: { id } });
  if (!trait) {
    throw AppError.notFound("Trait not found");
  }
  return prisma.trait.update({ where: { id }, data: { isActive: false } });
}

export function listRatingScale() {
  return prisma.ratingScaleLevel.findMany({ orderBy: { value: "desc" } });
}

interface LockedResult {
  studentId: string;
  status: string;
}

/// Locks whichever of the targeted students' Results for this term already
/// exist (a student with no Result row yet simply isn't returned — ratings
/// don't require the report card compute to have run first). Mirrors
/// attendance.service.ts's lockSessionForUpdate: the guard ("only while
/// DRAFT") lives on a DIFFERENT table than the one being written (Rating),
/// so the only way to make the check-then-write genuinely race-safe against
/// a concurrent finalizeResult() is to hold a row lock on Result for the
/// whole transaction, not just read its status beforehand.
async function lockResultsForUpdate(
  tx: Prisma.TransactionClient,
  studentIds: string[],
  termId: string,
  programme: Programme,
): Promise<LockedResult[]> {
  return tx.$queryRaw<LockedResult[]>`
    SELECT "studentId", "status"
    FROM "Result"
    WHERE "studentId" IN (${Prisma.join(studentIds)}) AND "termId" = ${termId}
      AND "programme" = ${programme}::"Programme"
    FOR UPDATE
  `;
}

/// Form-teacher-only bulk write of affective/psychomotor ratings for a
/// class+term, mirroring bulkUpsertScores' shape and all-or-nothing
/// rejection: any targeted student whose Result for this term is no longer
/// DRAFT (SUBMITTED or FINALIZED) rejects the WHOLE batch, re-checked at
/// write time inside the same transaction that locks those Result rows —
/// not just at this pre-check read.
///
/// Ratings belong to one report card (`programme`, defaulting to the
/// class's own): a regular class's form teacher rates the Western card and
/// its Islamiyyah subject teachers rate the Islamiyyah card (a Madrasa
/// group's form teacher rates that group's), independently of each other,
/// and only that card's Result gates the write.
export async function bulkUpsertRatings(
  classId: string,
  termId: string,
  actorUserId: string,
  input: BulkUpsertRatingsBody,
  card?: Programme,
) {
  const klass = await prisma.class.findUnique({ where: { id: classId } });
  if (!klass) {
    throw AppError.notFound("Class not found");
  }
  const term = await prisma.term.findUnique({ where: { id: termId } });
  if (!term) {
    throw AppError.notFound("Term not found");
  }
  const programme = card ?? klass.programme;
  if (klass.programme === "MADRASSAH" && programme !== "MADRASSAH") {
    throw AppError.badRequest("A Weekday Islamiyyah group only has an Islamiyyah result to rate");
  }

  const traitIds = [...new Set(input.entries.map((e) => e.traitId))];
  const traits = await prisma.trait.findMany({
    where: { id: { in: traitIds }, academicSessionId: term.academicSessionId },
  });
  const traitById = new Map(traits.map((t) => [t.id, t]));

  const studentIds = [...new Set(input.entries.map((e) => e.studentId))];
  const enrollments = await prisma.enrollment.findMany({
    where: { studentId: { in: studentIds }, classId, academicSessionId: term.academicSessionId, status: "ACTIVE" },
  });
  const enrolledStudentIds = new Set(enrollments.map((e) => e.studentId));

  for (const entry of input.entries) {
    const trait = traitById.get(entry.traitId);
    if (!trait) {
      throw AppError.badRequest(`Trait ${entry.traitId} does not belong to this term's academic session`);
    }
    // Existing ratings against a now-deactivated trait stay exactly as
    // they are (deactivating never touches recorded Rating rows) — this
    // only stops a NEW or updated rating from being entered against it.
    if (!trait.isActive) {
      throw AppError.badRequest(`Trait ${entry.traitId} has been deactivated and can no longer be rated against`);
    }
    if (trait.category === "EARLY_YEARS" && entry.value > EARLY_YEARS_MAX_RATING) {
      throw AppError.badRequest(
        `"${trait.name}" is an Early Years checklist item, rated 1 to ${EARLY_YEARS_MAX_RATING} stars — ${entry.value} is out of range`,
      );
    }
    if (!enrolledStudentIds.has(entry.studentId)) {
      throw AppError.badRequest(`Student ${entry.studentId} is not actively enrolled in this class/session`);
    }
  }

  return prisma.$transaction(async (tx) => {
    const lockedResults = await lockResultsForUpdate(tx, studentIds, termId, programme);
    const nonDraft = lockedResults.filter((r) => r.status !== "DRAFT");
    if (nonDraft.length > 0) {
      throw AppError.conflict(
        "One or more targeted students' results are no longer DRAFT for this term and can no longer have ratings entered",
      );
    }

    const cellKey = (studentId: string, traitId: string) => `${studentId}:${traitId}`;
    const existing = await tx.rating.findMany({
      where: {
        termId,
        programme,
        OR: input.entries.map((e) => ({ studentId: e.studentId, traitId: e.traitId })),
      },
      select: { studentId: true, traitId: true },
    });
    const existingCells = new Set(existing.map((r) => cellKey(r.studentId, r.traitId)));

    const toCreate = input.entries.filter((e) => !existingCells.has(cellKey(e.studentId, e.traitId)));
    const toUpdate = input.entries.filter((e) => existingCells.has(cellKey(e.studentId, e.traitId)));

    if (toCreate.length > 0) {
      await tx.rating.createMany({
        data: toCreate.map((entry) => ({
          studentId: entry.studentId,
          termId,
          traitId: entry.traitId,
          programme,
          value: entry.value,
          note: entry.note ?? null,
          enteredByUserId: actorUserId,
        })),
        skipDuplicates: true,
      });
    }
    for (const entry of toUpdate) {
      await tx.rating.updateMany({
        where: { studentId: entry.studentId, termId, traitId: entry.traitId, programme },
        data: {
          value: entry.value,
          ...(entry.note !== undefined ? { note: entry.note } : {}),
          updatedByUserId: actorUserId,
        },
      });
    }

    return tx.rating.findMany({
      where: { termId, programme, studentId: { in: studentIds }, traitId: { in: traitIds } },
      include: { trait: true },
    });
  });
}

/// A class's Early Years checklist ratings for a term (its Western card),
/// for its actively-enrolled students, plus which sections the caller may
/// rate: every section for an admin or the form teacher, else the sections
/// their subjects match (earlyYearsSectionsTaughtBy). Backs the subject
/// teacher's star-rating sheet, which can't read the class's results.
export async function listEarlyYearsRatings(
  classId: string,
  termId: string,
  caller: { isAdmin: boolean; staffId: string | null },
) {
  const term = await prisma.term.findUnique({ where: { id: termId } });
  if (!term) {
    throw AppError.notFound("Term not found");
  }
  const klass = await prisma.class.findUnique({ where: { id: classId }, select: { id: true } });
  if (!klass) {
    throw AppError.notFound("Class not found");
  }

  const ratesAll =
    caller.isAdmin ||
    (caller.staffId !== null && (await isFormTeacherOfClass(caller.staffId, classId, term.academicSessionId)));
  const sectionRows = await prisma.trait.findMany({
    where: { academicSessionId: term.academicSessionId, category: "EARLY_YEARS", section: { not: null } },
    distinct: ["section"],
    select: { section: true },
  });
  const ratableSections = ratesAll
    ? sectionRows.map((r) => r.section!)
    : await earlyYearsSectionsTaughtBy(caller.staffId!, classId, term.academicSessionId);

  const enrollments = await prisma.enrollment.findMany({
    where: { classId, academicSessionId: term.academicSessionId, status: "ACTIVE" },
    select: { studentId: true },
  });
  const ratings = await prisma.rating.findMany({
    where: {
      termId,
      programme: "ACADEMIC",
      studentId: { in: enrollments.map((e) => e.studentId) },
      trait: { category: "EARLY_YEARS" },
    },
    include: { trait: true },
    orderBy: { trait: { order: "asc" } },
  });
  return { ratableSections, ratings };
}
