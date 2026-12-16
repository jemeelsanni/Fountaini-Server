import type { Prisma } from "../../../generated/prisma/index.js";

/// The scholars who take a class subject, out of the given enrollments of
/// its class: all of them, unless the subject is optional, in which case
/// only those listed in ClassSubjectStudent. Everything that asks "who is
/// on this subject's score sheet" goes through here, so a scholar who
/// doesn't take an optional subject never needs a score for it and never
/// gets a subject result, report-card line or average contribution from it.
export async function takingSubject<T extends { studentId: string }>(
  db: Prisma.TransactionClient,
  assignment: { id: string; optional: boolean },
  enrollments: T[],
): Promise<T[]> {
  if (!assignment.optional) {
    return enrollments;
  }
  const rows = await db.classSubjectStudent.findMany({
    where: { classSubjectAssignmentId: assignment.id },
    select: { studentId: true },
  });
  const takers = new Set(rows.map((r) => r.studentId));
  return enrollments.filter((e) => takers.has(e.studentId));
}
