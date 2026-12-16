import {
  type Enrollment,
  Prisma,
  type Programme,
  type Result,
  type ResultStatus,
  type SessionAverageMethod,
} from "../../../generated/prisma/index.js";
import { resolveStudentAccessLevel } from "../../authorization/scopeResolvers.js";
import type { Principal } from "../../authorization/types.js";
import { logger } from "../../config/logger.js";
import { prisma } from "../../db/client.js";
import { AppError } from "../../errors/AppError.js";
import { fireAndForget } from "../../lib/fireAndForget.js";
import { writeAuditLog } from "../audit/audit.service.js";
import { dueObligationWhere } from "../fees/feeDue.js";
import { nextTermFeesKobo, withBalance } from "../fees/fees.service.js";
import { commentBankAverage, pickPrincipalComment } from "./principalComments.js";
import { cardsForClass, enrollmentsForCard, subjectCardWhere } from "./reportCards.js";
import type {
  ComputeResultsBody,
  ComputeSessionResultsBody,
  FinalizeAllBody,
  OverrideResultBody,
  TermSummaryQuery,
  WriteEarlyYearsBody,
} from "./results.schemas.js";

// ---------------------------------------------------------------------------
// Fee withholding (Feature D)
// ---------------------------------------------------------------------------

interface Withholding {
  outstandingKobo: number;
  feeObligationIds: string[];
}

/// Batched version of the per-term withholding check, used by
/// listResultsForStudent so an N-term list does one query, not N. A term is
/// withheld by an obligation whose termId matches it directly, OR whose
/// termId is null (session-wide, e.g. a registration levy) and whose
/// academicSessionId matches the term's session — a session-wide debt
/// withholds every term's result in that session, not just one (see
/// decision log: the alternative would let a parent dodge a session-wide fee
/// more easily than a term-specific one).
async function buildWithholdingMap(
  studentId: string,
  terms: Array<{ id: string; academicSessionId: string }>,
): Promise<Map<string, Withholding>> {
  const map = new Map<string, Withholding>();
  if (terms.length === 0) {
    return map;
  }

  const termIds = terms.map((t) => t.id);
  const sessionIds = [...new Set(terms.map((t) => t.academicSessionId))];

  const obligations = await prisma.feeObligation.findMany({
    where: {
      studentId,
      status: { notIn: ["PAID", "WAIVED"] },
      OR: [{ termId: { in: termIds } }, { termId: null, academicSessionId: { in: sessionIds } }],
    },
    include: { payments: { where: { status: "CONFIRMED" } } },
  });
  if (obligations.length === 0) {
    return map;
  }
  const withBalances = obligations.map(withBalance);

  for (const term of terms) {
    const matching = withBalances.filter(
      (o) => o.termId === term.id || (o.termId === null && o.academicSessionId === term.academicSessionId),
    );
    const outstandingKobo = matching.reduce((sum, o) => sum + o.outstandingKobo, 0);
    if (outstandingKobo > 0) {
      map.set(term.id, { outstandingKobo, feeObligationIds: matching.map((o) => o.id) });
    }
  }
  return map;
}

async function getOutstandingWithholding(
  studentId: string,
  termId: string,
  academicSessionId: string,
): Promise<Withholding | null> {
  const map = await buildWithholdingMap(studentId, [{ id: termId, academicSessionId }]);
  return map.get(termId) ?? null;
}

/// Session-level analog: ANY outstanding obligation anywhere in the session
/// (term-specific or session-wide) withholds the session rollup. Release is
/// explicitly per-term (see releaseWithholding below) — releasing one term's
/// result does not affect this check. The session-result read has no
/// release path of its own; that's a deliberate scope limit, not an
/// oversight (see report).
async function getOutstandingWithholdingForSession(
  studentId: string,
  academicSessionId: string,
): Promise<Withholding | null> {
  const obligations = await prisma.feeObligation.findMany({
    // Due bills only: a term that hasn't begun yet doesn't hold back the
    // year's result (see dueObligationWhere).
    where: { studentId, academicSessionId, status: { notIn: ["PAID", "WAIVED"] }, ...dueObligationWhere() },
    include: { payments: { where: { status: "CONFIRMED" } } },
  });
  if (obligations.length === 0) {
    return null;
  }
  const withBalances = obligations.map(withBalance);
  const outstandingKobo = withBalances.reduce((sum, o) => sum + o.outstandingKobo, 0);
  if (outstandingKobo <= 0) {
    return null;
  }
  return { outstandingKobo, feeObligationIds: withBalances.map((o) => o.id) };
}

function throwWithheld(info: Withholding): never {
  throw AppError.paymentRequired("This result is withheld pending payment of an outstanding balance.", {
    outstandingKobo: info.outstandingKobo,
    feeObligationIds: info.feeObligationIds,
  });
}

/// Computes/refreshes DRAFT Results for every actively-enrolled student in a
/// class for a term, from whatever SubjectResults have been submitted so far
/// (partial subjects allowed — see decision log). Ranking (position/outOf) is
/// only assigned among students who have at least one submitted subject.
/// Already-FINALIZED results are never touched by a recompute — they're
/// immutable except via overrideResult().
///
/// One pass per report card the class owns (see cardsForClass): a regular
/// class with Islamiyyah subjects computes each student's Western result
/// from their Western subjects and, separately, their Islamiyyah result
/// from their Islamiyyah subjects — each with its own total, average and
/// position, so the two cards never blend. Which card a subject counts
/// towards is decided by the subject (subjectCardWhere), not the class.
export async function computeResultsForClass(input: ComputeResultsBody) {
  const term = await prisma.term.findUnique({ where: { id: input.termId } });
  if (!term) {
    throw AppError.notFound("Term not found");
  }

  const klass = await prisma.class.findUnique({ where: { id: input.classId } });
  if (!klass) {
    throw AppError.notFound("Class not found");
  }

  const enrollments = await prisma.enrollment.findMany({
    where: { classId: input.classId, academicSessionId: term.academicSessionId, status: "ACTIVE" },
  });
  if (enrollments.length === 0) {
    throw AppError.badRequest("No students are actively enrolled in this class for this session");
  }

  const results: Result[] = [];
  for (const programme of await cardsForClass(prisma, klass, term.academicSessionId)) {
    const cardEnrollments = await enrollmentsForCard(prisma, klass, programme, enrollments, term.academicSessionId);
    if (cardEnrollments.length > 0) {
      results.push(...(await computeCardForClass(cardEnrollments, term, programme)));
    }
  }
  return results;
}

async function computeCardForClass(
  enrollments: Enrollment[],
  term: { id: string; academicSessionId: string },
  programme: Programme,
) {
  const studentIds = enrollments.map((e) => e.studentId);

  // Scoped by studentId + termId, not by "this class's own assignment ids"
  // — the latter was a latent bug on its own, not just a transfer-support
  // gap: it can only ever see subject work computed against THIS class's
  // assignments, so a student who did any of their scored work through a
  // different class's assignment this term (a mid-term arm transfer being
  // the concrete case that surfaced it) has that work silently excluded
  // from their total/average here, in both the old and the new class's
  // compute — not double-counted, just gone. Still scoped to the right
  // academic session (via the assignment's own academicSessionId, joined
  // through the relation rather than pre-fetched into an id list) so a
  // stale SubjectResult from a different session's assignment can't leak
  // in.
  const subjectResults = await prisma.subjectResult.findMany({
    where: {
      studentId: { in: studentIds },
      termId: term.id,
      status: "SUBMITTED",
      classSubjectAssignment: { academicSessionId: term.academicSessionId, ...subjectCardWhere(programme) },
    },
  });

  const byStudent = new Map<string, typeof subjectResults>();
  for (const sr of subjectResults) {
    const list = byStudent.get(sr.studentId) ?? [];
    list.push(sr);
    byStudent.set(sr.studentId, list);
  }

  const computed = enrollments.map((enrollment) => {
    const studentSubjectResults = byStudent.get(enrollment.studentId) ?? [];
    const totalScore = studentSubjectResults.reduce((sum, sr) => sum + sr.totalScore.toNumber(), 0);
    const averageScore = studentSubjectResults.length > 0 ? totalScore / studentSubjectResults.length : null;
    return { enrollment, totalScore, averageScore };
  });

  const ranked = computed
    .filter((c): c is typeof c & { averageScore: number } => c.averageScore !== null)
    .sort((a, b) => b.averageScore - a.averageScore);
  const outOf = ranked.length;
  const positionByStudentId = new Map(ranked.map((c, index) => [c.enrollment.studentId, index + 1]));

  // The existing-results read and the writes it decides now happen inside
  // one transaction, and — more importantly — each write's own WHERE clause
  // re-checks status at write time, not at this read's time. Without that,
  // a finalizeResult() committing between this read and the write below
  // would go unnoticed: the plain upsert() this replaced had no way to
  // express "skip this row if it's since become FINALIZED," so it would
  // silently overwrite a finalized result's scores while leaving status
  // FINALIZED untouched — the DB refuses that now instead of app logic
  // merely trying to remember to check.
  await prisma.$transaction(async (tx) => {
    const existingResults = await tx.result.findMany({
      where: { studentId: { in: studentIds }, termId: term.id, programme },
      select: { studentId: true },
    });
    const existingStudentIds = new Set(existingResults.map((r) => r.studentId));

    const toCreate = computed.filter((c) => !existingStudentIds.has(c.enrollment.studentId));
    const toUpdate = computed.filter((c) => existingStudentIds.has(c.enrollment.studentId));

    if (toCreate.length > 0) {
      await tx.result.createMany({
        data: toCreate.map((c) => ({
          studentId: c.enrollment.studentId,
          enrollmentId: c.enrollment.id,
          termId: term.id,
          programme,
          status: "DRAFT" as const,
          totalScore: c.totalScore,
          averageScore: c.averageScore,
          position: positionByStudentId.get(c.enrollment.studentId) ?? null,
          outOf: c.averageScore !== null ? outOf : null,
        })),
        // Two concurrent computes racing to create the same never-before-
        // computed student's first result row — the loser's row is simply
        // dropped rather than erroring; the winner's values stand until the
        // next recompute.
        skipDuplicates: true,
      });
    }

    for (const c of toUpdate) {
      await tx.result.updateMany({
        where: {
          studentId: c.enrollment.studentId,
          termId: term.id,
          programme,
          status: { not: "FINALIZED" },
        },
        data: {
          totalScore: c.totalScore,
          averageScore: c.averageScore,
          position: positionByStudentId.get(c.enrollment.studentId) ?? null,
          outOf: c.averageScore !== null ? outOf : null,
        },
      });
    }
  });

  return prisma.result.findMany({ where: { studentId: { in: studentIds }, termId: term.id, programme } });
}

/// The result row, if this principal may see it: the finalized-only and
/// fee-withholding rules getResultForStudentTerm's own comment describes,
/// and nothing more — for reads (like the class teacher's signature) that
/// need the same gate but none of the card's other data.
async function visibleResult(studentId: string, termId: string, programme: Programme, principal: Principal) {
  const result = await prisma.result.findUnique({
    where: { studentId_termId_programme: { studentId, termId, programme } },
  });
  if (!result) {
    throw AppError.notFound("No result found for this student/term");
  }

  const accessLevel = await resolveStudentAccessLevel(principal, studentId);
  if (accessLevel !== "FULL" && result.status !== "FINALIZED") {
    throw AppError.notFound("No result found for this student/term");
  }

  if (accessLevel !== "FULL" && !result.feeWithholdingReleased) {
    const term = await prisma.term.findUniqueOrThrow({
      where: { id: termId },
      select: { academicSessionId: true },
    });
    const withholding = await getOutstandingWithholding(studentId, termId, term.academicSessionId);
    if (withholding) {
      throwWithheld(withholding);
    }
  }
  return result;
}

/// The finalized-only filter below is deliberately not an authorization
/// check: the route's requireScope(canReadStudent(...)) already decided
/// this principal may read this student's records at all. This is a
/// visibility filter on top of that — a caller whose access to this
/// specific student is RESTRICTED (PARENT or STUDENT-self; see
/// resolveStudentAccessLevel) simply doesn't have a non-finalized result in
/// their visible set, which reads as the same 404 as asking before compute
/// ever ran. FULL access (ADMIN, or a TEACHER assigned to this student's
/// class) sees every status.
export async function getResultForStudentTerm(
  studentId: string,
  termId: string,
  programme: Programme,
  principal: Principal,
) {
  const result = await visibleResult(studentId, termId, programme, principal);

  const ratings = await prisma.rating.findMany({
    where: { studentId, termId, programme },
    include: { trait: { select: { id: true, category: true, name: true, section: true, order: true } } },
    orderBy: [{ trait: { category: "asc" } }, { trait: { order: "asc" } }],
  });

  // The card's programme is its class's: a Madrasa group's card bills
  // Madrasa fees, a regular class's cards the regular ones.
  const enrollment = await prisma.enrollment.findUniqueOrThrow({
    where: { id: result.enrollmentId },
    select: { classId: true, academicSessionId: true, class: { select: { programme: true } } },
  });
  // The subjects this card covers in the student's class: the Early Years
  // sheet prints a checklist section per subject, graded or not, and a
  // parent can't read the class's subject list any other way. An optional
  // subject counts only for the scholars who take it.
  const assignments = await prisma.classSubjectAssignment.findMany({
    where: {
      classId: enrollment.classId,
      academicSessionId: enrollment.academicSessionId,
      ...(enrollment.class.programme === "MADRASSAH"
        ? {}
        : { subject: { type: result.programme === "MADRASSAH" ? "MADRASSAH" : "ACADEMIC" } }),
      OR: [{ optional: false }, { takers: { some: { studentId } } }],
    },
    select: { subject: { select: { name: true } } },
  });
  return {
    ...(await withAttendanceOne(result)),
    nextTermFeesKobo: await nextTermFeesKobo(studentId, termId, enrollment.class.programme),
    subjectNames: [...new Set(assignments.map((a) => a.subject.name))].sort((a, b) => a.localeCompare(b)),
    ratings,
  };
}

/// Same finalized-only visibility rule as getResultForStudentTerm above,
/// pushed into the query's WHERE clause instead of filtered after the fact
/// — a list endpoint should just omit rows a RESTRICTED caller can't see,
/// not 404 the whole request over one non-finalized entry among others.
export async function listResultsForStudent(
  studentId: string,
  academicSessionId: string | undefined,
  principal: Principal,
) {
  return listResultsForStudentAtLevel(studentId, academicSessionId, await resolveStudentAccessLevel(principal, studentId));
}

/// The report cards a RESTRICTED caller (parent or student) may see subject
/// marks for: published, and not withheld for unpaid fees — the same two
/// rules getResultForStudentTerm applies to the card itself. Keys are
/// `${termId}:${programme}`. Used by GET /students/:id/scores so a subject
/// teacher's submitted marks don't reach a family before the admin
/// publishes the card they sit on.
export async function publishedCardKeysForStudent(studentId: string): Promise<Set<string>> {
  const finalized = await prisma.result.findMany({
    where: { studentId, status: "FINALIZED" },
    select: {
      termId: true,
      programme: true,
      feeWithholdingReleased: true,
      term: { select: { academicSessionId: true } },
    },
  });
  const withholdingMap = await buildWithholdingMap(
    studentId,
    finalized
      .filter((r) => !r.feeWithholdingReleased)
      .map((r) => ({ id: r.termId, academicSessionId: r.term.academicSessionId })),
  );
  return new Set(
    finalized
      .filter((r) => r.feeWithholdingReleased || !withholdingMap.has(r.termId))
      .map((r) => `${r.termId}:${r.programme}`),
  );
}

/// The body of listResultsForStudent with the access level passed in
/// rather than resolved from a principal — so listMyResults can pin it to
/// RESTRICTED (published-only, withholding applied) even for a caller who'd
/// otherwise resolve to FULL, e.g. a staff-parent teaching their own child.
async function listResultsForStudentAtLevel(
  studentId: string,
  academicSessionId: string | undefined,
  accessLevel: "FULL" | "RESTRICTED" | null,
) {
  const results = await prisma.result.findMany({
    where: {
      studentId,
      ...(academicSessionId ? { term: { academicSessionId } } : {}),
      ...(accessLevel !== "FULL" ? { status: "FINALIZED" } : {}),
    },
    include: {
      term: {
        select: {
          id: true,
          name: true,
          order: true,
          academicSession: { select: { id: true, name: true } },
        },
      },
    },
    orderBy: [{ term: { academicSession: { startDate: "desc" } } }, { term: { order: "desc" } }],
  }).then(withAttendance);

  // Batched, not per-row: one query for every term in this list rather than
  // N. A withheld term is represented as a reduced marker object (status:
  // "WITHHELD" + the outstanding amount/obligation ids) in place of the full
  // Result fields — distinguishable from a normal row by its `status`, so a
  // RESTRICTED caller can tell "not published yet" (simply absent from this
  // list, same as before) from "withheld pending payment" (present, but
  // marked) without a second round-trip per term.
  const withholdingMap =
    accessLevel === "FULL"
      ? new Map<string, Withholding>()
      : await buildWithholdingMap(
          studentId,
          results
            .filter((r) => !r.feeWithholdingReleased)
            .map((r) => ({ id: r.termId, academicSessionId: r.term.academicSession.id })),
        );

  return results.map(({ term, ...result }) => {
    const withholding = withholdingMap.get(result.termId);
    const termSummary = { id: term.id, name: term.name, order: term.order };
    if (withholding) {
      return {
        termId: result.termId,
        // A student with both cards gets two rows per term — the marker
        // keeps the programme so they stay distinguishable.
        programme: result.programme,
        term: termSummary,
        session: term.academicSession,
        status: "WITHHELD" as const,
        outstandingKobo: withholding.outstandingKobo,
        feeObligationIds: withholding.feeObligationIds,
      };
    }
    return { ...result, term: termSummary, session: term.academicSession };
  });
}

/// GET /api/results/me — every published result the caller is entitled to,
/// in one request: a STUDENT's own, and a PARENT's for every linked child
/// (a user holding both gets both). Always RESTRICTED, whatever else the
/// caller holds: FINALIZED results only, and a term withheld for unpaid
/// fees comes back as the same WITHHELD marker GET /students/:id/results
/// uses. Grouped per student, children ordered by name.
export async function listMyResults(principal: Principal, academicSessionId: string | undefined) {
  const studentIds = new Set<string>();
  if (principal.roles.has("STUDENT") && principal.studentId) {
    studentIds.add(principal.studentId);
  }
  if (principal.roles.has("PARENT") && principal.parentId) {
    const links = await prisma.studentParent.findMany({
      where: { parentId: principal.parentId },
      select: { studentId: true },
    });
    for (const link of links) {
      studentIds.add(link.studentId);
    }
  }

  const students = await prisma.student.findMany({
    where: { id: { in: [...studentIds] }, deletedAt: null },
    select: { id: true, admissionNumber: true, firstName: true, lastName: true, otherNames: true },
    orderBy: [{ lastName: "asc" }, { firstName: "asc" }],
  });
  return Promise.all(
    students.map(async (student) => ({
      student,
      results: await listResultsForStudentAtLevel(student.id, academicSessionId, "RESTRICTED"),
    })),
  );
}

/// One card's results for the class — the class's own programme by
/// default (a regular class's Western card, a Madrasa group's Islamiyyah
/// one), or `programme` to pick a regular class's Islamiyyah card.
export async function listResultsForClass(classId: string, termId: string, programme?: Programme) {
  const klass = await prisma.class.findUnique({ where: { id: classId }, select: { programme: true } });
  if (!klass) {
    throw AppError.notFound("Class not found");
  }
  return withAttendance(
    await prisma.result.findMany({
      where: { termId, enrollment: { classId }, programme: programme ?? klass.programme },
      include: { student: true },
      orderBy: [{ position: "asc" }],
    }),
  );
}

/// Per-subject class statistics for a term: the highest, average and lowest
/// SubjectResult.totalScore across the class, one row per subject (ordered by
/// subject name). Backs a report card's "Class Highest / Class Average /
/// Class Lowest" columns. `programme` selects the card — a regular class's
/// Western card reports its ACADEMIC subjects, a Madrasa group's (or a
/// regular class's) Islamiyyah card its MADRASSAH subjects — defaulting to
/// the class's own programme. Only the term's own session's assignments
/// count — a Class row is reused every year, with fresh assignments each
/// session. Figures are over SUBMITTED SubjectResults only, the same rule as
/// the per-student classHighest/Average/Lowest (scores.service.ts
/// getScoresForStudent), so the two never disagree; a subject with none
/// gets nulls and count 0.
export async function classSubjectStats(classId: string, termId: string, programme?: Programme) {
  const klass = await prisma.class.findUnique({ where: { id: classId }, select: { programme: true } });
  if (!klass) {
    throw AppError.notFound("Class not found");
  }
  const term = await prisma.term.findUnique({ where: { id: termId }, select: { academicSessionId: true } });
  if (!term) {
    throw AppError.notFound("Term not found");
  }
  const subjectType = (programme ?? klass.programme) === "MADRASSAH" ? "MADRASSAH" : "ACADEMIC";
  const assignments = await prisma.classSubjectAssignment.findMany({
    where: { classId, academicSessionId: term.academicSessionId, subject: { type: subjectType } },
    select: { id: true, subject: { select: { id: true, name: true } } },
    orderBy: { subject: { name: "asc" } },
  });

  return Promise.all(
    assignments.map(async (a) => {
      const agg = await prisma.subjectResult.aggregate({
        where: { classSubjectAssignmentId: a.id, termId, status: "SUBMITTED" },
        _max: { totalScore: true },
        _min: { totalScore: true },
        _avg: { totalScore: true },
        _count: { _all: true },
      });
      return {
        subjectId: a.subject.id,
        subjectName: a.subject.name,
        classSubjectAssignmentId: a.id,
        count: agg._count._all,
        highest: agg._max.totalScore?.toNumber() ?? null,
        lowest: agg._min.totalScore?.toNumber() ?? null,
        average: agg._avg.totalScore === null ? null : Number(agg._avg.totalScore.toFixed(2)),
      };
    }),
  );
}

// ---------------------------------------------------------------------------
// Report-card snapshot fields + class-relative position (Feature B)
// ---------------------------------------------------------------------------

/// PRESENT + LATE both count as "the student was at school that day" — only
/// ABSENT doesn't. Scoped to CLOSED AttendanceSessions only: an OPEN session
/// that never closed is an incomplete record, not a real school day.
///
/// Scoped by studentId, not classId — deliberately not "every CLOSED
/// session in this ONE class," which would silently drop every day a
/// student attended under a DIFFERENT class this term (the concrete case:
/// a mid-term arm transfer). This works precisely BECAUSE of how
/// closeSession() (attendance.service.ts) works: closing a session gives
/// every student actively enrolled in that class AT CLOSE TIME exactly one
/// AttendanceRecord (scanned, or auto-filled ABSENT) — so "how many CLOSED-
/// session records does this student have this term" is already the
/// correct per-student day count, however many different classes' sessions
/// contributed to it, with no risk of double-counting a single calendar
/// day the way summing multiple classes' own AttendanceSession rows
/// directly would (two classes each closing their own session on the same
/// day are two different records for two different students, not two
/// records for the same one).
///
/// Also scoped to a programme — the programme of the class the result
/// belongs to, not the card's: Madrasa days are taken in the Madrasa
/// group's own sessions and belong on that group's Islamiyyah card only,
/// not added to the regular class's school days (or vice versa), while a
/// regular class's Islamiyyah card shows the same school days as its
/// Western card — the student sat both in the same school days.
async function computeAttendanceSnapshot(
  studentId: string,
  termId: string,
  programme: Programme,
): Promise<{ daysPresent: number; daysSchoolOpened: number }> {
  const records = await prisma.attendanceRecord.findMany({
    where: { studentId, attendanceSession: { termId, status: "CLOSED", class: { programme } } },
    select: { status: true },
  });
  const daysSchoolOpened = records.length;
  const daysPresent = records.filter((r) => r.status === "PRESENT" || r.status === "LATE").length;
  return { daysPresent, daysSchoolOpened };
}

/// The report card's attendance block: days school opened, days present,
/// days absent and attendance %. Absent and % are always derived from the
/// other two, never stored, so they can't drift from them.
export type AttendanceSummary = {
  daysPresent: number | null;
  daysSchoolOpened: number | null;
  daysAbsent: number | null;
  attendancePercentage: number | null;
};

type AttendanceSource = {
  studentId: string;
  termId: string;
  enrollmentId: string;
  status: ResultStatus;
  daysPresent: number | null;
  daysSchoolOpened: number | null;
};

function summarizeAttendance(daysPresent: number | null, daysSchoolOpened: number | null): AttendanceSummary {
  if (daysPresent === null || daysSchoolOpened === null) {
    return { daysPresent, daysSchoolOpened, daysAbsent: null, attendancePercentage: null };
  }
  return {
    daysPresent,
    daysSchoolOpened,
    daysAbsent: daysSchoolOpened - daysPresent,
    // One decimal place; null rather than 0% (or NaN) before any day is closed.
    attendancePercentage: daysSchoolOpened > 0 ? Math.round((daysPresent / daysSchoolOpened) * 1000) / 10 : null,
  };
}

/// Adds the attendance block to results on their way out. A FINALIZED
/// result keeps its finalize-time snapshot untouched; any other status gets
/// the live count so far (same rule as computeAttendanceSnapshot — it's what
/// would be snapshotted if it were finalized now), so a draft report card
/// shows attendance too. Batched: two queries for the whole list, not N.
export async function withAttendance<T extends AttendanceSource>(results: T[]): Promise<(T & AttendanceSummary)[]> {
  const live = results.filter((r) => r.status !== "FINALIZED");
  const liveCounts = new Map<string, { daysPresent: number; daysSchoolOpened: number }>();
  if (live.length > 0) {
    const enrollments = await prisma.enrollment.findMany({
      where: { id: { in: [...new Set(live.map((r) => r.enrollmentId))] } },
      select: { id: true, class: { select: { programme: true } } },
    });
    const programmeByEnrollment = new Map(enrollments.map((e) => [e.id, e.class.programme]));
    const records = await prisma.attendanceRecord.findMany({
      where: {
        studentId: { in: [...new Set(live.map((r) => r.studentId))] },
        attendanceSession: { termId: { in: [...new Set(live.map((r) => r.termId))] }, status: "CLOSED" },
      },
      select: { studentId: true, status: true, attendanceSession: { select: { termId: true, class: { select: { programme: true } } } } },
    });
    for (const record of records) {
      const key = `${record.studentId}:${record.attendanceSession.termId}:${record.attendanceSession.class.programme}`;
      const counts = liveCounts.get(key) ?? { daysPresent: 0, daysSchoolOpened: 0 };
      counts.daysSchoolOpened += 1;
      if (record.status === "PRESENT" || record.status === "LATE") {
        counts.daysPresent += 1;
      }
      liveCounts.set(key, counts);
    }
    return results.map((r) => {
      if (r.status === "FINALIZED") {
        return { ...r, ...summarizeAttendance(r.daysPresent, r.daysSchoolOpened) };
      }
      const key = `${r.studentId}:${r.termId}:${programmeByEnrollment.get(r.enrollmentId)}`;
      const counts = liveCounts.get(key) ?? { daysPresent: 0, daysSchoolOpened: 0 };
      return { ...r, ...summarizeAttendance(counts.daysPresent, counts.daysSchoolOpened) };
    });
  }
  return results.map((r) => ({ ...r, ...summarizeAttendance(r.daysPresent, r.daysSchoolOpened) }));
}

export async function withAttendanceOne<T extends AttendanceSource>(result: T): Promise<T & AttendanceSummary> {
  const [withSummary] = await withAttendance([result]);
  return withSummary!;
}

/// "Every actively-enrolled student in this class+term already has a
/// FINALIZED result" on this card — the gate for the automatic
/// position-fill pass. Deliberately absolute: a class with one student
/// whose data is permanently incomplete never satisfies this, which is why
/// the admin escape hatch (rankClassResults) exists as an unconditional
/// alternative. For a regular class's Islamiyyah card, "every student" is
/// every student the compute gave that card to (see enrollmentsForCard) —
/// a student whose Islamiyyah card belongs to their Madrasa group has none
/// here and isn't waited for.
async function isClassFullyFinalized(
  tx: Prisma.TransactionClient,
  klass: { id: string; programme: Programme },
  termId: string,
  academicSessionId: string,
  programme: Programme,
): Promise<boolean> {
  const inClass = { classId: klass.id, academicSessionId, status: "ACTIVE" as const };
  const [expected, finalizedCount] = await Promise.all([
    programme === klass.programme
      ? tx.enrollment.count({ where: inClass })
      : tx.result.count({ where: { termId, programme, enrollment: inClass } }),
    tx.result.count({ where: { termId, programme, status: "FINALIZED", enrollment: inClass } }),
  ]);
  return expected > 0 && expected === finalizedCount;
}

/// Ranks whatever's currently FINALIZED for this class+term, strictly among
/// those peers (never against a still-DRAFT classmate). Standard competition
/// ranking: ties share a position, the next position skips (1, 2, 2, 4, ...).
/// Results with a null averageScore (never had a submitted subject) are
/// excluded from ranking entirely, same as computeResultsForClass's own
/// live ranking.
/// Returns, per Result it actually updated, both its prior position/outOf
/// (read as part of computing the new ranking, not a separate query — this
/// is the "before" half rankClassResults' audit trail uses) and the full
/// updated row (Prisma's update() already returns it — collected here
/// rather than re-queried, the "after" half). Callers that need to know
/// exactly what changed, not just "ranking ran," use this instead of
/// guessing it from a separate read.
///
/// Per card: a class's Western and Islamiyyah results are ranked separately.
async function rankFinalizedResults(
  tx: Prisma.TransactionClient,
  classId: string,
  termId: string,
  programme: Programme,
): Promise<Array<{ before: { id: string; position: number | null; outOf: number | null }; after: Result }>> {
  const finalized = await tx.result.findMany({
    where: { termId, programme, status: "FINALIZED", enrollment: { classId }, averageScore: { not: null } },
    select: { id: true, averageScore: true, position: true, outOf: true },
    orderBy: { averageScore: "desc" },
  });

  const outOf = finalized.length;
  let lastScore: string | null = null;
  let lastPosition = 0;
  const updated: Array<{ before: { id: string; position: number | null; outOf: number | null }; after: Result }> = [];
  for (const [i, row] of finalized.entries()) {
    const scoreKey = row.averageScore?.toString() ?? null;
    const position = scoreKey === lastScore ? lastPosition : i + 1;
    lastScore = scoreKey;
    lastPosition = position;
    const after = await tx.result.update({ where: { id: row.id }, data: { position, outOf } });
    updated.push({ before: { id: row.id, position: row.position, outOf: row.outOf }, after });
  }
  return updated;
}

/// Serializes the "check completeness, then rank" sequence against a racing
/// finalize/rank for the SAME class+term — the exact transaction-scoped
/// pg_advisory_xact_lock pattern already used for AcademicSession/Term
/// "current" switching (academic-structure.service.ts), keyed the same
/// two-argument way (a fixed name hash + a hash of the varying key).
async function withPositionFillLock<T>(
  classId: string,
  termId: string,
  programme: Programme,
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('result_position_fill'), hashtext(${`${classId}:${termId}:${programme}`}))`;
    return fn(tx);
  });
}

/// Publishing is the last of three hand-offs: subject teacher → form
/// teacher (scores submitted), form teacher → admin (result SUBMITTED),
/// admin → families (FINALIZED). Only a SUBMITTED result can be published;
/// a DRAFT is still with its form teacher.
export async function finalizeResult(id: string, actorUserId: string) {
  const outcome = await finalizeResultIfStatus(id, actorUserId, ["SUBMITTED"]);
  if ("statusChangedTo" in outcome) {
    if (outcome.statusChangedTo === "DRAFT") {
      throw AppError.badRequest(
        "This result is still with the form teacher — it can be published once they submit it for review",
      );
    }
    throw AppError.conflict("This result is already finalized");
  }
  return outcome.finalized;
}

/// The one finalize path, for a single publish and the whole-school
/// release alike. The status precondition is re-checked by the write's own
/// WHERE, not just the read before it — so a result returned to draft (or
/// finalized by someone else) after it was picked can never be published
/// on stale information: finalize-all passes ["SUBMITTED"] and a concurrent
/// return-to-draft wins cleanly. A status outside `allowed` comes back as
/// `statusChangedTo` for the caller to decide on, not as an error.
async function finalizeResultIfStatus(
  id: string,
  actorUserId: string,
  allowed: ResultStatus[],
): Promise<{ finalized: Result } | { statusChangedTo: ResultStatus }> {
  const result = await prisma.result.findUnique({
    where: { id },
    include: {
      enrollment: {
        select: { classId: true, academicSessionId: true, class: { select: { programme: true, category: true } } },
      },
    },
  });
  if (!result) {
    throw AppError.notFound("Result not found");
  }

  const { daysPresent, daysSchoolOpened } = await computeAttendanceSnapshot(
    result.studentId,
    result.termId,
    result.enrollment.class.programme,
  );

  const { count } = await prisma.result.updateMany({
    where: { id, status: { in: allowed } },
    data: {
      status: "FINALIZED",
      finalizedByUserId: actorUserId,
      finalizedAt: new Date(),
      daysPresent,
      daysSchoolOpened,
    },
  });
  if (count === 0) {
    const current = await prisma.result.findUniqueOrThrow({ where: { id }, select: { status: true } });
    return { statusChangedTo: current.status };
  }

  // Published with no head-of-school comment: take the comment bank's pick
  // for this card's average (an Early Years card's star rating as a %, see
  // commentBankAverage), as part of publishing (not an override). After
  // the status write, so publishing stays one atomic step that a racing
  // recompute can't slip into; conditional on the comment still being
  // empty, so nothing the admin wrote is ever replaced.
  // Best-effort: the result is already published, so a failure here is
  // logged rather than failing the request (and skipping the ranking pass
  // below) — the admin can still add the comment via override.
  if (result.principalComment === null) {
    try {
      const average = await commentBankAverage(prisma, {
        studentId: result.studentId,
        termId: result.termId,
        programme: result.programme,
        averageScore: result.averageScore,
        klass: result.enrollment.class,
      });
      const picked = await pickPrincipalComment(prisma, average);
      if (picked) {
        await prisma.result.updateMany({
          where: { id, status: "FINALIZED", principalComment: null },
          data: { principalComment: picked },
        });
      }
    } catch (err) {
      logger.error({ err, resultId: id }, "Couldn't fill the principal comment from the comment bank");
    }
  }
  const finalized = await prisma.result.findUniqueOrThrow({ where: { id } });

  const { classId, academicSessionId } = result.enrollment;
  const klass = { id: classId, programme: result.enrollment.class.programme };
  await withPositionFillLock(classId, result.termId, result.programme, async (tx) => {
    if (await isClassFullyFinalized(tx, klass, result.termId, academicSessionId, result.programme)) {
      await rankFinalizedResults(tx, classId, result.termId, result.programme);
    }
  });

  return { finalized };
}

/// Admin escape hatch for a class that never reaches 100% finalized (e.g. a
/// student withdrew mid-term with incomplete data) — ranks whatever's
/// currently FINALIZED unconditionally, without waiting for every
/// actively-enrolled student to be done. Shares the same advisory lock key
/// as finalizeResult's automatic pass, so the two can never race each other
/// into an inconsistent double-write.
/// Not wrapped in the generic auditMutation() middleware, unlike every other
/// Result action — that middleware writes exactly one row, keyed by
/// req.params.id or the response body's own id, and neither fits here: this
/// route's :id is the CLASS being ranked, and the response is an array with
/// no id of its own (redact()'s {...body} spread would also mangle it into
/// a numeric-keyed object, not a JSON array). A History panel keyed by
/// Result id could never find a RESULT_RANKED entry written that way.
/// Instead, one audit row is written explicitly per Result this pass
/// actually updated — not per Result in the class; most of a class's
/// Results (still DRAFT, or FINALIZED with no submitted subject and so
/// excluded from ranking) are untouched and get no entry. Fire-and-forget,
/// same posture as auditMutation itself: a slow or failing audit write must
/// not hold up or fail the request.
export async function rankClassResults(classId: string, termId: string, principal: Principal) {
  const klass = await prisma.class.findUnique({ where: { id: classId } });
  if (!klass) {
    throw AppError.notFound("Class not found");
  }
  const term = await prisma.term.findUnique({ where: { id: termId } });
  if (!term) {
    throw AppError.notFound("Term not found");
  }

  // Each card the class has results on this term, ranked on its own.
  const cards = await prisma.result.findMany({
    where: { termId, enrollment: { classId } },
    distinct: ["programme"],
    select: { programme: true },
  });
  const ranked: Awaited<ReturnType<typeof rankFinalizedResults>> = [];
  for (const { programme } of cards) {
    ranked.push(
      ...(await withPositionFillLock(classId, termId, programme, (tx) =>
        rankFinalizedResults(tx, classId, termId, programme),
      )),
    );
  }

  if (ranked.length > 0) {
    fireAndForget(
      Promise.all(
        ranked.map(({ before, after }) =>
          writeAuditLog({
            actorUserId: principal.userId,
            actorRoles: [...principal.roles],
            action: "RESULT_RANKED",
            entityType: "Result",
            entityId: after.id,
            // Unlike every route wired through auditMutation's fetchBefore
            // (a fresh read before the mutation), this "before" comes free
            // as a side effect of the ranking pass itself — it already had
            // to read each Result's prior position/outOf to compute the
            // new one, so no extra query is spent capturing it. No
            // redaction needed on either side (unlike a User row, nothing
            // on Result is password-shaped) — round-tripped through JSON
            // regardless, same as every other action's afterData, since a
            // raw Result row's Decimal fields aren't themselves a valid
            // Prisma.InputJsonValue.
            beforeData: JSON.parse(JSON.stringify(before)) as Prisma.InputJsonValue,
            afterData: JSON.parse(JSON.stringify(after)) as Prisma.InputJsonValue,
          }),
        ),
      ),
      (err) => logger.error({ err, classId, termId }, "Failed to write RESULT_RANKED audit log"),
    );
  }

  return prisma.result.findMany({ where: { termId, enrollment: { classId } }, orderBy: [{ position: "asc" }] });
}

/// Admin release of fee withholding for one term's result — an override of a
/// computed rule, following ResultOverride's exact pattern (fieldName
/// "feeWithholdingReleased", required reason). The conditional updateMany on
/// false -> true gives idempotency: a second release call is a no-op, no
/// duplicate audit row, still 200.
export async function releaseWithholding(id: string, actorUserId: string, reason: string) {
  const { count } = await prisma.result.updateMany({
    where: { id, status: "FINALIZED", feeWithholdingReleased: false },
    data: { feeWithholdingReleased: true },
  });

  if (count === 0) {
    const result = await prisma.result.findUnique({ where: { id } });
    if (!result) {
      throw AppError.notFound("Result not found");
    }
    if (result.status !== "FINALIZED") {
      throw AppError.badRequest("Only finalized results can have their fee withholding released");
    }
    return result;
  }

  await prisma.resultOverride.create({
    data: {
      targetType: "RESULT",
      resultId: id,
      fieldName: "feeWithholdingReleased",
      oldValue: false,
      newValue: true,
      reason,
      performedByUserId: actorUserId,
    },
  });

  return prisma.result.findUniqueOrThrow({ where: { id } });
}

// ---------------------------------------------------------------------------
// Session results (Feature A)
// ---------------------------------------------------------------------------

async function getSessionAverageMethod(academicSessionId: string): Promise<SessionAverageMethod> {
  const gradingScale = await prisma.gradingScale.findUnique({
    where: { academicSessionId },
    select: { sessionAverageMethod: true },
  });
  return gradingScale?.sessionAverageMethod ?? "SESSION_AVERAGE";
}

/// Rolls up a student's FINALIZED term Results for a class+session into one
/// SessionResult, per subject then overall — averaged (SESSION_AVERAGE) or
/// carried forward from the latest term (FINAL_TERM_CARRIES), per
/// GradingScale.sessionAverageMethod. A missing (never-finalized) term is
/// never counted as zero — it's simply excluded from that subject's average.
/// A student with zero FINALIZED terms gets no row at all yet. Purely
/// derived from already-finalized inputs, so every row this writes goes
/// straight to FINALIZED — there's no separate human review/finalize step
/// for the rollup itself. One rollup per report card, the same way
/// computeResultsForClass splits them.
export async function computeSessionResultsForClass(input: ComputeSessionResultsBody, actorUserId: string) {
  const session = await prisma.academicSession.findUnique({ where: { id: input.academicSessionId } });
  if (!session) {
    throw AppError.notFound("Academic session not found");
  }
  const klass = await prisma.class.findUnique({ where: { id: input.classId } });
  if (!klass) {
    throw AppError.notFound("Class not found");
  }

  const enrollments = await prisma.enrollment.findMany({
    where: { classId: input.classId, academicSessionId: input.academicSessionId, status: "ACTIVE" },
  });
  if (enrollments.length === 0) {
    throw AppError.badRequest("No students are actively enrolled in this class for this session");
  }

  const rows = [];
  for (const programme of await cardsForClass(prisma, klass, input.academicSessionId)) {
    const cardEnrollments = await enrollmentsForCard(prisma, klass, programme, enrollments, input.academicSessionId);
    if (cardEnrollments.length > 0) {
      rows.push(...(await computeSessionCardForClass(cardEnrollments, input.academicSessionId, programme, actorUserId)));
    }
  }
  return rows;
}

async function computeSessionCardForClass(
  enrollments: Enrollment[],
  academicSessionId: string,
  programme: Programme,
  actorUserId: string,
) {
  const input = { academicSessionId };
  const studentIds = enrollments.map((e) => e.studentId);

  const terms = await prisma.term.findMany({ where: { academicSessionId: input.academicSessionId } });
  const termOrderById = new Map(terms.map((t) => [t.id, t.order]));
  const method = await getSessionAverageMethod(input.academicSessionId);

  const finalizedResults = await prisma.result.findMany({
    where: {
      studentId: { in: studentIds },
      termId: { in: terms.map((t) => t.id) },
      programme,
      status: "FINALIZED",
    },
    select: { studentId: true, termId: true },
  });
  const finalizedTermIdsByStudent = new Map<string, Set<string>>();
  for (const r of finalizedResults) {
    const set = finalizedTermIdsByStudent.get(r.studentId) ?? new Set<string>();
    set.add(r.termId);
    finalizedTermIdsByStudent.set(r.studentId, set);
  }

  const allFinalizedTermIds = [...new Set(finalizedResults.map((r) => r.termId))];
  const subjectResults =
    allFinalizedTermIds.length > 0
      ? await prisma.subjectResult.findMany({
          where: {
            studentId: { in: studentIds },
            termId: { in: allFinalizedTermIds },
            classSubjectAssignment: subjectCardWhere(programme),
          },
          include: { classSubjectAssignment: { select: { subjectId: true } } },
        })
      : [];

  interface ComputedSubject {
    subjectId: string;
    averageScore: number;
    termsCounted: number;
  }
  const computed: Array<{
    enrollmentId: string;
    studentId: string;
    subjects: ComputedSubject[];
    overallAverage: number | null;
  }> = [];

  for (const enrollment of enrollments) {
    const finalizedTermIds = finalizedTermIdsByStudent.get(enrollment.studentId);
    if (!finalizedTermIds || finalizedTermIds.size === 0) {
      continue;
    }

    const studentSubjectResults = subjectResults.filter(
      (sr) => sr.studentId === enrollment.studentId && finalizedTermIds.has(sr.termId),
    );
    const bySubject = new Map<string, typeof studentSubjectResults>();
    for (const sr of studentSubjectResults) {
      const list = bySubject.get(sr.classSubjectAssignment.subjectId) ?? [];
      list.push(sr);
      bySubject.set(sr.classSubjectAssignment.subjectId, list);
    }

    const subjects: ComputedSubject[] = [];
    for (const [subjectId, srs] of bySubject) {
      if (method === "FINAL_TERM_CARRIES") {
        const latest = srs.reduce((best, sr) =>
          (termOrderById.get(sr.termId) ?? -1) > (termOrderById.get(best.termId) ?? -1) ? sr : best,
        );
        subjects.push({ subjectId, averageScore: latest.totalScore.toNumber(), termsCounted: 1 });
      } else {
        const sum = srs.reduce((acc, sr) => acc + sr.totalScore.toNumber(), 0);
        subjects.push({ subjectId, averageScore: sum / srs.length, termsCounted: srs.length });
      }
    }

    const overallAverage =
      subjects.length > 0 ? subjects.reduce((acc, s) => acc + s.averageScore, 0) / subjects.length : null;

    computed.push({ enrollmentId: enrollment.id, studentId: enrollment.studentId, subjects, overallAverage });
  }

  await prisma.$transaction(async (tx) => {
    for (const c of computed) {
      const sessionResult = await tx.sessionResult.upsert({
        where: {
          studentId_academicSessionId_programme: {
            studentId: c.studentId,
            academicSessionId: input.academicSessionId,
            programme,
          },
        },
        create: {
          studentId: c.studentId,
          enrollmentId: c.enrollmentId,
          academicSessionId: input.academicSessionId,
          programme,
          status: "FINALIZED",
          averageScore: c.overallAverage,
          finalizedByUserId: actorUserId,
          finalizedAt: new Date(),
        },
        update: {
          status: "FINALIZED",
          averageScore: c.overallAverage,
          finalizedByUserId: actorUserId,
          finalizedAt: new Date(),
        },
      });

      await tx.sessionSubjectAverage.deleteMany({ where: { sessionResultId: sessionResult.id } });
      if (c.subjects.length > 0) {
        await tx.sessionSubjectAverage.createMany({
          data: c.subjects.map((s) => ({
            sessionResultId: sessionResult.id,
            subjectId: s.subjectId,
            averageScore: s.averageScore,
            termsCounted: s.termsCounted,
          })),
        });
      }
    }
  });

  return prisma.sessionResult.findMany({
    where: { studentId: { in: studentIds }, academicSessionId: input.academicSessionId, programme },
    include: { subjectAverages: true },
  });
}

/// The session-result analog of getResultForStudentTerm: same
/// finalized-only visibility gate and the same fee-withholding rule
/// (Feature D), checked session-wide (see getOutstandingWithholdingForSession)
/// rather than against one term.
export async function getSessionResultForStudent(
  studentId: string,
  academicSessionId: string,
  programme: Programme,
  principal: Principal,
) {
  const result = await prisma.sessionResult.findUnique({
    where: { studentId_academicSessionId_programme: { studentId, academicSessionId, programme } },
    include: { subjectAverages: { include: { subject: true } } },
  });
  if (!result) {
    throw AppError.notFound("No session result found for this student/session");
  }

  const accessLevel = await resolveStudentAccessLevel(principal, studentId);
  if (accessLevel !== "FULL" && result.status !== "FINALIZED") {
    throw AppError.notFound("No session result found for this student/session");
  }

  if (accessLevel !== "FULL") {
    const withholding = await getOutstandingWithholdingForSession(studentId, academicSessionId);
    if (withholding) {
      throwWithheld(withholding);
    }
  }

  return result;
}

export async function overrideResult(id: string, actorUserId: string, input: OverrideResultBody) {
  const result = await prisma.result.findUnique({ where: { id } });
  if (!result) {
    throw AppError.notFound("Result not found");
  }
  if (result.status !== "FINALIZED") {
    throw AppError.badRequest("Only finalized results can be overridden");
  }

  return prisma.$transaction(async (tx) => {
    let oldValue: Prisma.JsonNullValueInput | Prisma.InputJsonValue;
    let updated;

    switch (input.fieldName) {
      case "totalScore":
        oldValue = result.totalScore ? result.totalScore.toNumber() : Prisma.JsonNull;
        updated = await tx.result.update({ where: { id }, data: { totalScore: Number(input.newValue) } });
        break;
      case "averageScore":
        oldValue = result.averageScore ? result.averageScore.toNumber() : Prisma.JsonNull;
        updated = await tx.result.update({ where: { id }, data: { averageScore: Number(input.newValue) } });
        break;
      case "position":
        oldValue = result.position ?? Prisma.JsonNull;
        updated = await tx.result.update({ where: { id }, data: { position: Number(input.newValue) } });
        break;
      case "outOf":
        oldValue = result.outOf ?? Prisma.JsonNull;
        updated = await tx.result.update({ where: { id }, data: { outOf: Number(input.newValue) } });
        break;
      case "classTeacherComment":
        oldValue = result.classTeacherComment ?? Prisma.JsonNull;
        updated = await tx.result.update({
          where: { id },
          data: { classTeacherComment: input.newValue },
        });
        break;
      case "principalComment":
        oldValue = result.principalComment ?? Prisma.JsonNull;
        updated = await tx.result.update({ where: { id }, data: { principalComment: input.newValue } });
        break;
    }

    await tx.resultOverride.create({
      data: {
        targetType: "RESULT",
        resultId: id,
        fieldName: input.fieldName,
        oldValue,
        newValue: input.newValue,
        reason: input.reason,
        performedByUserId: actorUserId,
      },
    });

    return updated;
  });
}

/// Rejects with 404 (no such result) or 400 (not DRAFT) — never silently
/// writes a comment that's no longer supposed to be writable this way. The
/// `updateMany({ where: { id, status: "DRAFT" } })` + `count === 0` shape is
/// the project's standard fix for the read-then-write race documented in
/// docs/concurrency.md: without the status re-check baked into the WRITE's
/// own WHERE clause, a concurrent finalizeResult() landing between a plain
/// read and a plain write here could let a routine comment silently land on
/// an already-FINALIZED result — exactly the "backwards" bug this whole
/// feature exists to close, just moved one race window over.
///
/// `writableWhile` widens the DRAFT-only rule for the one field that
/// belongs to the review stage itself: the principal's comment is the
/// admin's, written while a form teacher's SUBMITTED card awaits release.
async function writeDraftResultField(
  id: string,
  data: Prisma.ResultUpdateManyMutationInput,
  what = "Comments",
  writableWhile: ResultStatus[] = ["DRAFT"],
) {
  const { count } = await prisma.result.updateMany({
    where: { id, status: { in: writableWhile } },
    data,
  });

  if (count === 0) {
    const result = await prisma.result.findUnique({ where: { id }, select: { status: true } });
    if (!result) {
      throw AppError.notFound("Result not found");
    }
    throw AppError.badRequest(
      result.status === "SUBMITTED"
        ? `${what} can't be changed while the result is submitted for review — return it to draft first`
        : `${what} can only be written directly before the result is published — once finalized, use the override endpoint`,
    );
  }

  return prisma.result.findUniqueOrThrow({ where: { id } });
}

export function writeClassTeacherComment(id: string, comment: string) {
  return writeDraftResultField(id, { classTeacherComment: comment });
}

export function writePrincipalComment(id: string, comment: string) {
  return writeDraftResultField(id, { principalComment: comment }, "The principal's comment", ["DRAFT", "SUBMITTED"]);
}

/// The Early Years report's extra fields, under the same DRAFT-only rule as
/// the class-teacher comment (and the same form-teacher/ADMIN scope, at the
/// route). Omitted fields are left alone; null clears one.
export function writeEarlyYearsDetails(id: string, input: WriteEarlyYearsBody) {
  return writeDraftResultField(id, input, "Early Years details");
}

// ---------------------------------------------------------------------------
// Review: form teacher submits, admin publishes
// ---------------------------------------------------------------------------

/// The form teacher's hand-off: DRAFT -> SUBMITTED, "my remarks and ratings
/// are done — ready for an admin to publish". Publishing (finalizeResult)
/// stays ADMIN-only and accepts DRAFT or SUBMITTED. A SUBMITTED result is
/// locked like a FINALIZED one for comments and ratings (both DRAFT-only)
/// until it's returned to draft. The status re-check in the write's own
/// WHERE is the same race guard as writeDraftResultField.
export async function submitResultForReview(id: string, actorUserId: string) {
  const { count } = await prisma.result.updateMany({
    where: { id, status: "DRAFT" },
    data: { status: "SUBMITTED", submittedByUserId: actorUserId, submittedAt: new Date() },
  });
  if (count === 0) {
    const result = await prisma.result.findUnique({ where: { id }, select: { status: true } });
    if (!result) {
      throw AppError.notFound("Result not found");
    }
    throw AppError.badRequest(
      result.status === "SUBMITTED"
        ? "This result has already been submitted for review"
        : "This result has already been published",
    );
  }
  return prisma.result.findUniqueOrThrow({ where: { id } });
}

/// Undo a submission before it's published — the form teacher spotting a
/// mistake, or an admin sending it back for changes. Never touches a
/// FINALIZED result; that's the override endpoint's job.
export async function returnResultToDraft(id: string) {
  const { count } = await prisma.result.updateMany({
    where: { id, status: "SUBMITTED" },
    data: { status: "DRAFT", submittedByUserId: null, submittedAt: null },
  });
  if (count === 0) {
    const result = await prisma.result.findUnique({ where: { id }, select: { status: true } });
    if (!result) {
      throw AppError.notFound("Result not found");
    }
    throw AppError.badRequest(
      result.status === "DRAFT"
        ? "This result is already a draft"
        : "A published result can't be returned to draft — use the override endpoint",
    );
  }
  return prisma.result.findUniqueOrThrow({ where: { id } });
}

// ---------------------------------------------------------------------------
// Whole-school release for a term (Admin → Results "Publish all")
// ---------------------------------------------------------------------------

async function getTermOrThrow(termId: string) {
  const term = await prisma.term.findUnique({ where: { id: termId }, select: { id: true } });
  if (!term) {
    throw AppError.notFound("Term not found");
  }
  return term;
}

type ClassSummary = {
  classId: string;
  gradeName: string;
  arm: string | null;
  programme: Programme;
  order: number;
  draft: number;
  submitted: number;
  finalized: number;
};

const STATUS_KEY = { DRAFT: "draft", SUBMITTED: "submitted", FINALIZED: "finalized" } as const;

/// Per-class, per-card DRAFT/SUBMITTED/FINALIZED counts of the term's
/// results — what "Publish all" is about to do, and what it can't (DRAFT:
/// the form teacher hasn't submitted it). A regular class with Islamiyyah
/// subjects has two rows, one per card; `programme` is the card's. Classes
/// with no results this term are left out.
export async function getTermResultsSummary(query: TermSummaryQuery) {
  await getTermOrThrow(query.termId);
  const results = await prisma.result.findMany({
    where: { termId: query.termId, ...(query.programme ? { programme: query.programme } : {}) },
    select: {
      status: true,
      programme: true,
      enrollment: { select: { class: { select: { id: true, gradeName: true, arm: true, order: true } } } },
    },
  });

  const byClass = new Map<string, ClassSummary>();
  for (const { status, programme, enrollment } of results) {
    const klass = enrollment.class;
    const key = `${klass.id}:${programme}`;
    const row = byClass.get(key) ?? {
      classId: klass.id,
      gradeName: klass.gradeName,
      arm: klass.arm,
      programme,
      order: klass.order,
      draft: 0,
      submitted: 0,
      finalized: 0,
    };
    row[STATUS_KEY[status]] += 1;
    byClass.set(key, row);
  }

  const classes = [...byClass.values()]
    .sort(
      (a, b) =>
        a.order - b.order ||
        a.gradeName.localeCompare(b.gradeName) ||
        (a.arm ?? "").localeCompare(b.arm ?? "") ||
        a.programme.localeCompare(b.programme),
    )
    .map(({ order: _order, ...row }) => row);
  const totals = classes.reduce(
    (acc, c) => ({ draft: acc.draft + c.draft, submitted: acc.submitted + c.submitted, finalized: acc.finalized + c.finalized }),
    { draft: 0, submitted: 0, finalized: 0 },
  );
  return { termId: query.termId, classes, totals };
}

/// Publishes every SUBMITTED result for the term (optionally one programme)
/// through finalizeResult itself — same attendance snapshot and automatic
/// class ranking as publishing one by one, never a parallel copy of it.
/// DRAFT results are left alone and only counted. Each result is its own
/// unit: one failing is recorded and the rest carry on, so a stray bad row
/// can't hold up the whole school's release. Not wrapped in auditMutation
/// (one row per request, keyed by one id) — each published result gets its
/// own RESULT_FINALIZED row here, the same shape the single route writes,
/// plus one RESULTS_FINALIZED_IN_BULK row on the term.
export async function finalizeAllForTerm(input: FinalizeAllBody, principal: Principal) {
  await getTermOrThrow(input.termId);
  if (input.classId && !(await prisma.class.findUnique({ where: { id: input.classId }, select: { id: true } }))) {
    throw AppError.notFound("Class not found");
  }
  const where = {
    termId: input.termId,
    ...(input.programme ? { programme: input.programme } : {}),
    ...(input.classId ? { enrollment: { classId: input.classId } } : {}),
  };
  const [submitted, draftCount] = await Promise.all([
    prisma.result.findMany({
      where: { ...where, status: "SUBMITTED" },
      include: {
        student: { select: { firstName: true, lastName: true } },
        enrollment: { select: { classId: true } },
      },
      orderBy: { createdAt: "asc" },
    }),
    prisma.result.count({ where: { ...where, status: "DRAFT" } }),
  ]);

  let skippedDraft = draftCount;
  const finalizedByClass = new Map<string, number>();
  const failed: Array<{ resultId: string; studentName: string; message: string }> = [];
  let returnedToDraft = 0;
  let alreadyPublished = 0;
  for (const result of submitted) {
    const { student, enrollment, ...before } = result;
    try {
      const outcome = await finalizeResultIfStatus(result.id, principal.userId, ["SUBMITTED"]);
      if ("statusChangedTo" in outcome) {
        // Withdrawn by its form teacher while the release ran (now a
        // draft, left alone like every other draft), or published by
        // someone else in the meantime (nothing left to do).
        if (outcome.statusChangedTo === "DRAFT") {
          returnedToDraft += 1;
        } else {
          alreadyPublished += 1;
        }
        continue;
      }
      const after = outcome.finalized;
      finalizedByClass.set(enrollment.classId, (finalizedByClass.get(enrollment.classId) ?? 0) + 1);
      fireAndForget(
        writeAuditLog({
          actorUserId: principal.userId,
          actorRoles: [...principal.roles],
          action: "RESULT_FINALIZED",
          entityType: "Result",
          entityId: result.id,
          beforeData: JSON.parse(JSON.stringify(before)) as Prisma.InputJsonValue,
          afterData: JSON.parse(JSON.stringify(after)) as Prisma.InputJsonValue,
        }),
        (err) => logger.error({ err, resultId: result.id }, "Failed to write RESULT_FINALIZED audit log"),
      );
    } catch (err) {
      logger.error({ err, resultId: result.id }, "Bulk finalize: result failed");
      failed.push({
        resultId: result.id,
        studentName: `${student.firstName} ${student.lastName}`,
        message: err instanceof AppError ? err.message : "Unexpected error publishing this result",
      });
    }
  }

  const finalized = submitted.length - failed.length - returnedToDraft - alreadyPublished;
  skippedDraft += returnedToDraft;
  fireAndForget(
    writeAuditLog({
      actorUserId: principal.userId,
      actorRoles: [...principal.roles],
      action: "RESULTS_FINALIZED_IN_BULK",
      entityType: "Term",
      entityId: input.termId,
      afterData: {
        termId: input.termId,
        programme: input.programme ?? null,
        classId: input.classId ?? null,
        count: finalized,
        skippedDraft,
        failed: failed.length,
      },
    }),
    (err) => logger.error({ err, termId: input.termId }, "Failed to write RESULTS_FINALIZED_IN_BULK audit log"),
  );

  return {
    finalized,
    skippedDraft,
    failed,
    classes: [...finalizedByClass].map(([classId, count]) => ({ classId, finalized: count })),
  };
}


/// The class teacher's signature for a report card: whoever submitted it
/// for review (the form teacher), with the date they did. Same visibility
/// as the result itself — a parent sees it only once the card is published
/// and not withheld — through visibleResult, the same gate the card uses.
export async function getClassTeacherSignature(
  studentId: string,
  termId: string,
  programme: Programme,
  principal: Principal,
) {
  const result = await visibleResult(studentId, termId, programme, principal);
  const select = { firstName: true, lastName: true, signature: { select: { dataUrl: true } } } as const;
  // The teacher who submitted the result signs it. A result an admin
  // published without a submit falls back to the class's form teacher.
  let staff = result.submittedByUserId
    ? await prisma.staff.findUnique({ where: { userId: result.submittedByUserId }, select })
    : null;
  if (!staff) {
    const enrollment = await prisma.enrollment.findUnique({
      where: { id: result.enrollmentId },
      select: { classId: true, academicSessionId: true },
    });
    const formTeacher = enrollment
      ? await prisma.classFormTeacher.findUnique({
          where: {
            classId_academicSessionId: { classId: enrollment.classId, academicSessionId: enrollment.academicSessionId },
          },
          select: { teacher: { select } },
        })
      : null;
    staff = formTeacher?.teacher ?? null;
  }
  return {
    name: staff ? `${staff.firstName} ${staff.lastName}` : null,
    signature: staff?.signature?.dataUrl ?? null,
    signedAt: result.submittedAt,
  };
}
