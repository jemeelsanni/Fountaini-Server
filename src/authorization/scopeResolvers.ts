import type { Programme } from "../../generated/prisma/index.js";
import { prisma } from "../db/client.js";
import { isEarlyYearsGrade, subjectRatesSection } from "../modules/ratings/earlyYearsSections.js";
import type { Principal } from "./types.js";

/// Shared by resolveStudentAccessLevel's TEACHER branch and
/// canReadStudentParents: "is this staff member currently assigned (via
/// ClassSubjectAssignment, scoped to the CURRENT academic session) to a
/// class this student is actively enrolled in." One DB round trip, one
/// place the assignment-lookup logic lives.
async function isTeacherAssignedToStudent(staffId: string, studentId: string): Promise<boolean> {
  const enrollments = await prisma.enrollment.findMany({
    where: { studentId, status: "ACTIVE", academicSession: { isCurrent: true } },
    select: { classId: true, academicSessionId: true },
  });
  if (enrollments.length === 0) {
    return false;
  }
  const assignment = await prisma.classSubjectAssignment.findFirst({
    where: {
      teacherId: staffId,
      OR: enrollments.map((e) => ({ classId: e.classId, academicSessionId: e.academicSessionId })),
    },
    select: { id: true },
  });
  return assignment !== null;
}

/// Shared by canWriteClassTeacherComment and canReadClassResults: "is this
/// staff member the FORM teacher (ClassFormTeacher, not any subject
/// teacher) of this class for this academic session." Both resolvers reach
/// this from different inputs — one from a resultId, one from a bare
/// classId+termId — so the outer functions can't literally be the same
/// call, but the actual form-teacher check is one place.
export async function isFormTeacherOfClass(
  staffId: string,
  classId: string,
  academicSessionId: string,
): Promise<boolean> {
  const formTeacher = await prisma.classFormTeacher.findUnique({
    where: { classId_academicSessionId: { classId, academicSessionId } },
    select: { teacherId: true },
  });
  return formTeacher?.teacherId === staffId;
}

/// "Does this staff member teach an Islamiyyah subject (SubjectType
/// MADRASSAH) in this class this session" — who is in charge of a regular
/// class's Islamiyyah card: they view and print it, write its comment and
/// ratings, and submit it for review, the way the form teacher does for
/// the Western card.
async function isIslamiyyahTeacherOfClass(
  staffId: string,
  classId: string,
  academicSessionId: string,
): Promise<boolean> {
  const assignment = await prisma.classSubjectAssignment.findFirst({
    where: { teacherId: staffId, classId, academicSessionId, subject: { type: "MADRASSAH" } },
    select: { id: true },
  });
  return assignment !== null;
}

/// Who runs one report card of a class: a Madrasa group's only card, and a
/// regular class's Western card, are the form teacher's; a regular class's
/// Islamiyyah card belongs to its Islamiyyah subject teachers.
async function isInChargeOfCard(
  staffId: string,
  classId: string,
  academicSessionId: string,
  programme: Programme | undefined,
): Promise<boolean> {
  const klass = await prisma.class.findUnique({ where: { id: classId }, select: { programme: true } });
  if (!klass) {
    return false;
  }
  if ((programme ?? klass.programme) === klass.programme) {
    return isFormTeacherOfClass(staffId, classId, academicSessionId);
  }
  // A Madrasa group has no Western card to be in charge of.
  return programme === "MADRASSAH" && isIslamiyyahTeacherOfClass(staffId, classId, academicSessionId);
}

/// Distinguishes not just WHETHER a principal may read a student's record
/// (see canReadStudent, which this backs) but the LEVEL of access: "FULL"
/// (any ADMIN, or a teacher currently assigned — via ClassSubjectAssignment,
/// scoped to the CURRENT academic session — to the class the student is
/// actively enrolled in this session) sees a student's records at every
/// lifecycle stage; "RESTRICTED" (the student themself, or a parent linked
/// via StudentParent) is meant for resources with a draft/in-progress phase
/// that shouldn't be visible until finalized (see
/// getResultForStudentTerm's status filter — the only caller of this
/// distinction today). `null` means no access at all.
///
/// A principal can hold more than one of these roles at once (a
/// staff-parent, say) for the SAME student — every applicable path is
/// checked, not just the first match, and FULL wins if any FULL-granting
/// path applies even when a RESTRICTED path also would (e.g. a staff-parent
/// whose own child happens to sit in their own assigned class). TEACHER is
/// checked last and returns immediately on a match so that case is never
/// masked by an earlier RESTRICTED match.
export async function resolveStudentAccessLevel(
  principal: Principal,
  studentId: string,
): Promise<"FULL" | "RESTRICTED" | null> {
  if (principal.roles.has("ADMIN")) {
    return "FULL";
  }

  let restricted = false;

  if (principal.roles.has("STUDENT") && principal.studentId === studentId) {
    restricted = true;
  }

  if (principal.roles.has("PARENT") && principal.parentId) {
    const link = await prisma.studentParent.findUnique({
      where: { studentId_parentId: { studentId, parentId: principal.parentId } },
      select: { id: true },
    });
    if (link !== null) {
      restricted = true;
    }
  }

  if (principal.roles.has("TEACHER") && principal.staffId) {
    if (await isTeacherAssignedToStudent(principal.staffId, studentId)) {
      return "FULL";
    }
  }

  return restricted ? "RESTRICTED" : null;
}

/// A student's record is readable by: any ADMIN; the student themself; a
/// parent linked via StudentParent; or a teacher currently assigned to the
/// class the student is actively enrolled in this session — i.e. either
/// access level resolveStudentAccessLevel can return.
export async function canReadStudent(principal: Principal, studentId: string): Promise<boolean> {
  return (await resolveStudentAccessLevel(principal, studentId)) !== null;
}

/// Narrower than canReadStudent: ADMIN, the assigned teacher, or the
/// student themself — deliberately NOT a linked parent (this is the
/// resolver behind GET /api/students/:id/parents; a parent doesn't need
/// this route to see their own household, and it isn't the place for a
/// second parent's contact details to leak to). A genuinely new resolver
/// rather than a reuse: no existing one keeps TEACHER+ADMIN+self while
/// excluding PARENT.
export async function canReadStudentParents(principal: Principal, studentId: string): Promise<boolean> {
  if (principal.roles.has("ADMIN")) {
    return true;
  }
  if (principal.roles.has("STUDENT") && principal.studentId === studentId) {
    return true;
  }
  if (principal.roles.has("TEACHER") && principal.staffId) {
    return isTeacherAssignedToStudent(principal.staffId, studentId);
  }
  return false;
}

/// Self-access only (plus ADMIN) — no DB lookup needed since Staff.id is
/// already carried on the Principal, but routed through the same requireScope
/// mechanism as everything else so ownership checks stay in one place.
export function canReadStaff(principal: Principal, staffId: string): Promise<boolean> {
  return Promise.resolve(principal.roles.has("ADMIN") || principal.staffId === staffId);
}

/// The Parent-record analog of canReadStaff: self-access only (plus ADMIN),
/// no DB lookup needed since Parent.id is already carried on the Principal.
/// TEACHER is deliberately not consulted here — a teacher must not be able
/// to enumerate a family's structure (which children belong to which
/// parent) starting from a parent id, unlike canReadStudent's TEACHER
/// branch, which is about a specific already-known student.
export function canReadParent(principal: Principal, parentId: string): Promise<boolean> {
  return Promise.resolve(principal.roles.has("ADMIN") || principal.parentId === parentId);
}

/// "Teachers can only enter scores for classes/subjects assigned to them" —
/// this is the resolver that enforces it, shared by the roster, bulk score
/// upsert, and submit routes.
export async function canActOnAssignment(principal: Principal, assignmentId: string): Promise<boolean> {
  if (principal.roles.has("ADMIN")) {
    return true;
  }
  if (principal.roles.has("TEACHER") && principal.staffId) {
    const assignment = await prisma.classSubjectAssignment.findUnique({
      where: { id: assignmentId },
      select: { teacherId: true },
    });
    return assignment?.teacherId === principal.staffId;
  }
  return false;
}

/// "Who reviews this subject sheet": ADMIN, or whoever runs the report card
/// its marks count towards — the form teacher for the class's own card, the
/// class's Islamiyyah subject teachers for a regular class's Islamiyyah
/// card (same split as canWriteClassTeacherComment). They may send a
/// submitted sheet back to its subject teacher. The card rule is
/// subjectCardWhere's (results/reportCards.ts), inlined to avoid importing
/// the scores module here.
export async function canReviewAssignmentScores(principal: Principal, assignmentId: string): Promise<boolean> {
  if (principal.roles.has("ADMIN")) {
    return true;
  }
  if (!principal.roles.has("TEACHER") || !principal.staffId) {
    return false;
  }
  const assignment = await prisma.classSubjectAssignment.findUnique({
    where: { id: assignmentId },
    select: {
      classId: true,
      academicSessionId: true,
      subject: { select: { type: true } },
      class: { select: { programme: true } },
    },
  });
  if (!assignment) {
    return false;
  }
  const programme: Programme =
    assignment.subject.type === "MADRASSAH" || assignment.class.programme === "MADRASSAH" ? "MADRASSAH" : "ACADEMIC";
  return isInChargeOfCard(principal.staffId, assignment.classId, assignment.academicSessionId, programme);
}

/// "ADMIN, BURSAR, or a teacher assigned to teach ANY subject in this class,
/// for this session" — the class roster route (GET /api/classes/:id/students).
/// Neither existing class-scoped resolver fits: canReadClassResults is
/// narrower (the form teacher only, not any subject teacher), and
/// canReadClassTimetable is broader (any teacher at all, unconditionally —
/// a known, deliberate gap per that resolver's own comment, not a precedent
/// to extend here). This reuses canActOnAssignment's exact
/// classSubjectAssignment-by-teacherId lookup, just scoped by classId
/// instead of one specific assignment id — the same underlying "is this
/// teacher assigned here" check, not a new shape. academicSessionId
/// defaults to the current session (matching the route's own default) when
/// the caller didn't pass one explicitly.
export async function canReadClassRoster(
  principal: Principal,
  classId: string,
  academicSessionId?: string,
): Promise<boolean> {
  if (principal.roles.has("ADMIN") || principal.roles.has("BURSAR")) {
    return true;
  }
  if (!principal.roles.has("TEACHER") || !principal.staffId) {
    return false;
  }
  const assignment = await prisma.classSubjectAssignment.findFirst({
    where: {
      classId,
      teacherId: principal.staffId,
      ...(academicSessionId ? { academicSessionId } : { academicSession: { isCurrent: true } }),
    },
    select: { id: true },
  });
  return assignment !== null;
}

/// Financial data gets its own, narrower scope than canReadStudent: BURSAR
/// instead of TEACHER. Nothing in the PRD gives teachers visibility into fee
/// records, so this deliberately does NOT reuse canReadStudent.
export async function canReadStudentFinancials(principal: Principal, studentId: string): Promise<boolean> {
  if (principal.roles.has("ADMIN") || principal.roles.has("BURSAR")) {
    return true;
  }
  if (principal.roles.has("STUDENT") && principal.studentId === studentId) {
    return true;
  }
  if (principal.roles.has("PARENT") && principal.parentId) {
    const link = await prisma.studentParent.findUnique({
      where: { studentId_parentId: { studentId, parentId: principal.parentId } },
      select: { id: true },
    });
    if (link !== null) {
      return true;
    }
  }
  return false;
}

export async function canReadPayment(principal: Principal, paymentId: string): Promise<boolean> {
  if (principal.roles.has("ADMIN") || principal.roles.has("BURSAR")) {
    return true;
  }
  const payment = await prisma.payment.findUnique({
    where: { id: paymentId },
    select: { feeObligation: { select: { studentId: true } } },
  });
  if (!payment) {
    return false;
  }
  return canReadStudentFinancials(principal, payment.feeObligation.studentId);
}

/// Same shape as canReadPayment: ADMIN/BURSAR always; anyone else only via
/// canReadStudentFinancials on the obligation's own student (a linked
/// parent, or the student themself).
export async function canReadFeeObligation(principal: Principal, feeObligationId: string): Promise<boolean> {
  if (principal.roles.has("ADMIN") || principal.roles.has("BURSAR")) {
    return true;
  }
  const obligation = await prisma.feeObligation.findUnique({
    where: { id: feeObligationId },
    select: { studentId: true },
  });
  if (!obligation) {
    return false;
  }
  return canReadStudentFinancials(principal, obligation.studentId);
}

/// Deliberately narrower than canReadFeeObligation, not a reuse of it:
/// logging a payment is ADMIN, BURSAR, or a parent linked to the
/// obligation's student — never the student themself. canReadFeeObligation
/// (via canReadStudentFinancials) grants STUDENT self-access too, which is
/// right for reading a balance but not specified anywhere for creating a
/// payment claim, so this doesn't just delegate to it.
export async function canCreatePaymentForObligation(
  principal: Principal,
  feeObligationId: string,
): Promise<boolean> {
  if (principal.roles.has("ADMIN") || principal.roles.has("BURSAR")) {
    return true;
  }
  if (!principal.roles.has("PARENT") || !principal.parentId) {
    return false;
  }
  const obligation = await prisma.feeObligation.findUnique({
    where: { id: feeObligationId },
    select: { studentId: true },
  });
  if (!obligation) {
    return false;
  }
  const link = await prisma.studentParent.findUnique({
    where: { studentId_parentId: { studentId: obligation.studentId, parentId: principal.parentId } },
    select: { id: true },
  });
  return link !== null;
}

/// Timetable data isn't sensitive the way scores/fees are — "Maths is taught
/// in JSS1A at 10am Monday" carries no privacy concern — so any staff member
/// can view any class's timetable. Students/parents are scoped to classes
/// they (or their linked children) are actually, currently enrolled in.
export async function canReadClassTimetable(principal: Principal, classId: string): Promise<boolean> {
  if (principal.roles.has("ADMIN") || principal.roles.has("TEACHER")) {
    return true;
  }

  if (principal.roles.has("STUDENT") && principal.studentId) {
    const enrollment = await prisma.enrollment.findFirst({
      where: {
        studentId: principal.studentId,
        classId,
        status: "ACTIVE",
        academicSession: { isCurrent: true },
      },
      select: { id: true },
    });
    if (enrollment !== null) {
      return true;
    }
  }

  if (principal.roles.has("PARENT") && principal.parentId) {
    const links = await prisma.studentParent.findMany({
      where: { parentId: principal.parentId },
      select: { studentId: true },
    });
    if (links.length > 0) {
      const enrollment = await prisma.enrollment.findFirst({
        where: {
          studentId: { in: links.map((l) => l.studentId) },
          classId,
          status: "ACTIVE",
          academicSession: { isCurrent: true },
        },
        select: { id: true },
      });
      if (enrollment !== null) {
        return true;
      }
    }
  }

  return false;
}

/// "The form teacher may write classTeacherComment on a DRAFT result for
/// their own class" — this is the resolver that enforces WHO. Deliberately
/// does not check Result.status (DRAFT vs FINALIZED): that's business state,
/// not identity, and belongs to writeClassTeacherComment()'s own 400, the
/// same split canActOnAssignment/canReadPayment already draw for their own
/// resolvers (see canReadPayment's "payment not found -> false" below for
/// the same not-found-collapses-to-denied precedent this mirrors).
export async function canWriteClassTeacherComment(
  principal: Principal,
  resultId: string,
): Promise<boolean> {
  if (principal.roles.has("ADMIN")) {
    return true;
  }
  if (!principal.roles.has("TEACHER") || !principal.staffId) {
    return false;
  }

  const result = await prisma.result.findUnique({
    where: { id: resultId },
    select: {
      programme: true,
      enrollment: { select: { classId: true } },
      term: { select: { academicSessionId: true } },
    },
  });
  if (!result) {
    return false;
  }

  // The card's own teacher: the form teacher for the Western card, the
  // Islamiyyah subject teachers for a regular class's Islamiyyah card.
  return isInChargeOfCard(
    principal.staffId,
    result.enrollment.classId,
    result.term.academicSessionId,
    result.programme,
  );
}

/// "The form teacher may read their own class's results for a term" — the
/// GET analog of canWriteClassTeacherComment, reached from a bare
/// classId+termId (a class-results listing, not one already-known result)
/// rather than a resultId, so it derives academicSessionId from the term
/// itself before calling the same shared form-teacher check. A SUBJECT
/// teacher assigned to this class is deliberately still denied — that
/// distinction (form teacher vs. subject teacher) is the whole point of
/// the ClassFormTeacher table, same as canWriteClassTeacherComment.
///
/// `programme` picks the card, and only whoever runs that card reads it:
/// the form teacher for the class's own card, the Islamiyyah subject
/// teachers for a regular class's Islamiyyah card. Islamiyyah runs across
/// classes, so its results bypass the form teacher entirely — the
/// Islamiyyah teacher is its form teacher.
export async function canReadClassResults(
  principal: Principal,
  classId: string,
  termId: string,
  programme?: Programme,
): Promise<boolean> {
  if (principal.roles.has("ADMIN")) {
    return true;
  }
  if (!principal.roles.has("TEACHER") || !principal.staffId) {
    return false;
  }

  const term = await prisma.term.findUnique({ where: { id: termId }, select: { academicSessionId: true } });
  if (!term) {
    return false;
  }

  return isInChargeOfCard(principal.staffId, classId, term.academicSessionId, programme);
}

/// "The form teacher may write affective/psychomotor ratings for their own
/// class's students, for a term" — same shape as canReadClassResults (ADMIN,
/// or the form teacher of this class+term specifically, not any subject
/// teacher), kept as its own named resolver rather than reusing
/// canReadClassResults directly so a reader of authMatrix.data.ts or the
/// route definition sees a write-shaped name, matching how
/// canWriteClassTeacherComment is its own function even though it also
/// ultimately calls isFormTeacherOfClass.
///
/// Per card, like canWriteClassTeacherComment: a regular class's Islamiyyah
/// card is rated by its Islamiyyah subject teachers, not the form teacher.
///
/// One exception to "form teacher only": on an Early Years class's Western
/// card, a subject teacher may rate the checklist section their subject
/// matches (earlyYearsSectionsTaughtBy) — every trait in the batch must be
/// in one of those sections, or the whole batch is refused.
export async function canWriteClassRatings(
  principal: Principal,
  classId: string,
  termId: string,
  programme: Programme | undefined,
  traitIds: string[],
): Promise<boolean> {
  if (principal.roles.has("ADMIN")) {
    return true;
  }
  if (!principal.roles.has("TEACHER") || !principal.staffId) {
    return false;
  }
  const term = await prisma.term.findUnique({ where: { id: termId }, select: { academicSessionId: true } });
  if (!term) {
    return false;
  }
  if (await isInChargeOfCard(principal.staffId, classId, term.academicSessionId, programme)) {
    return true;
  }
  if (programme === "MADRASSAH") {
    return false;
  }
  const sections = await earlyYearsSectionsTaughtBy(principal.staffId, classId, term.academicSessionId);
  if (sections.length === 0) {
    return false;
  }
  const ids = [...new Set(traitIds)];
  const traits = await prisma.trait.findMany({
    where: { id: { in: ids }, academicSessionId: term.academicSessionId },
    select: { category: true, section: true },
  });
  return (
    traits.length === ids.length &&
    traits.every((t) => t.category === "EARLY_YEARS" && t.section !== null && sections.includes(t.section))
  );
}

/// Reading a class's Early Years checklist ratings for a term: whoever may
/// rate any of it — the form teacher, or a subject teacher with a section
/// of their own (they see the other sections too, read-only).
export async function canReadClassEarlyYearsRatings(
  principal: Principal,
  classId: string,
  termId: string,
): Promise<boolean> {
  if (principal.roles.has("ADMIN")) {
    return true;
  }
  if (!principal.roles.has("TEACHER") || !principal.staffId) {
    return false;
  }
  const term = await prisma.term.findUnique({ where: { id: termId }, select: { academicSessionId: true } });
  if (!term) {
    return false;
  }
  if (await isInChargeOfCard(principal.staffId, classId, term.academicSessionId, "ACADEMIC")) {
    return true;
  }
  return (await earlyYearsSectionsTaughtBy(principal.staffId, classId, term.academicSessionId)).length > 0;
}

/// The Early Years checklist sections a subject teacher rates in a class
/// this session: one per Western subject they teach there whose name
/// matches a section (subjectRatesSection). Empty unless the class is a
/// regular Early Years class.
export async function earlyYearsSectionsTaughtBy(
  staffId: string,
  classId: string,
  academicSessionId: string,
): Promise<string[]> {
  const klass = await prisma.class.findUnique({ where: { id: classId }, select: { programme: true, gradeName: true } });
  if (!klass || klass.programme !== "ACADEMIC" || !isEarlyYearsGrade(klass.gradeName)) {
    return [];
  }
  const assignments = await prisma.classSubjectAssignment.findMany({
    where: { teacherId: staffId, classId, academicSessionId, subject: { type: "ACADEMIC" } },
    select: { subject: { select: { name: true } } },
  });
  if (assignments.length === 0) {
    return [];
  }
  const sectionRows = await prisma.trait.findMany({
    where: { academicSessionId, category: "EARLY_YEARS", section: { not: null } },
    distinct: ["section"],
    select: { section: true },
  });
  return sectionRows
    .map((r) => r.section!)
    .filter((section) => assignments.some((a) => subjectRatesSection(a.subject.name, section)));
}

/// Self-access only (plus ADMIN) — the Student-record analog of
/// canReadStaff/canReadParent. No DB lookup needed: Student.id is already
/// carried on the Principal as studentId. Backs QR code self-rotation/read.
export function canManageStudentQrCode(principal: Principal, studentId: string): Promise<boolean> {
  return Promise.resolve(principal.roles.has("ADMIN") || principal.studentId === studentId);
}

/// A notification is manageable only by ADMIN or the user it was actually
/// sent to — there's no role-based path into someone else's notifications
/// at all, so this is a DB lookup, not a role check with a self-only
/// shortcut like canReadStaff/canReadParent/canManageStudentQrCode above.
export async function canManageOwnNotification(
  principal: Principal,
  notificationId: string,
): Promise<boolean> {
  if (principal.roles.has("ADMIN")) {
    return true;
  }
  const notification = await prisma.notificationEvent.findUnique({
    where: { id: notificationId },
    select: { recipientUserId: true },
  });
  return notification?.recipientUserId === principal.userId;
}
