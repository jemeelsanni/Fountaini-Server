import { Prisma } from "../../../generated/prisma/index.js";
import { prisma } from "../../db/client.js";
import { AppError } from "../../errors/AppError.js";
import type {
  CreateAcademicSessionBody,
  CreateClassBody,
  CreateClassFormTeacherBody,
  CreateClassSubjectAssignmentBody,
  CreateSubjectBody,
  UpdateClassBody,
  UpdateSubjectBody,
  CreateTermBody,
  SetClassSubjectScholarsBody,
} from "./academic-structure.schemas.js";
import { takingSubject } from "./optionalSubjects.js";

function isUniqueConstraintError(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";
}

// ---------------------------------------------------------------------------
// Academic sessions
// ---------------------------------------------------------------------------

export async function createAcademicSession(input: CreateAcademicSessionBody) {
  try {
    return await prisma.academicSession.create({ data: input });
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      throw AppError.conflict("An academic session with this name already exists");
    }
    throw err;
  }
}

export function listAcademicSessions() {
  return prisma.academicSession.findMany({ orderBy: { startDate: "desc" } });
}

export async function setCurrentAcademicSession(id: string) {
  const session = await prisma.academicSession.findUnique({ where: { id } });
  if (!session) {
    throw AppError.notFound("Academic session not found");
  }

  return prisma.$transaction(async (tx) => {
    // Transaction-scoped advisory lock (released automatically at commit or
    // rollback) fully serializes set-current calls — needed because a plain
    // updateMany(clear others)-then-update(set self), even inside one
    // transaction, has a real gap under 3-or-more-way concurrency: an
    // updateMany's candidate rows are fixed by its snapshot taken BEFORE it
    // blocks on a row lock. If it blocks waiting for the previously-current
    // row and only unblocks after a DIFFERENT concurrent switch has already
    // committed a new current row, it never re-scans to catch that new row
    // — verified empirically (reliably reproducible with 4 concurrent
    // switches; not reliably with 2, which is why this stayed unnoticed).
    // Serializing here means only one switch is ever actually in flight, so
    // the partial unique index below never trips on a legitimate switch.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('academic_session_set_current'))`;

    await tx.academicSession.updateMany({
      where: { isCurrent: true, NOT: { id } },
      data: { isCurrent: false },
    });
    return tx.academicSession.update({ where: { id }, data: { isCurrent: true } });
  });
}

// ---------------------------------------------------------------------------
// Terms
// ---------------------------------------------------------------------------

export async function createTerm(academicSessionId: string, input: CreateTermBody) {
  const session = await prisma.academicSession.findUnique({ where: { id: academicSessionId } });
  if (!session) {
    throw AppError.notFound("Academic session not found");
  }

  try {
    return await prisma.term.create({ data: { ...input, academicSessionId } });
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      throw AppError.conflict("A term with this order already exists in this session");
    }
    throw err;
  }
}

export function listTermsForSession(academicSessionId: string) {
  return prisma.term.findMany({ where: { academicSessionId }, orderBy: { order: "asc" } });
}

export async function setCurrentTerm(id: string) {
  const term = await prisma.term.findUnique({ where: { id } });
  if (!term) {
    throw AppError.notFound("Term not found");
  }

  return prisma.$transaction(async (tx) => {
    // See setCurrentAcademicSession()'s comment for why this lock is
    // necessary, not just the partial unique index. Scoped to this specific
    // academicSessionId (two-key advisory lock) rather than globally, so
    // concurrent term switches in different sessions don't serialize
    // against each other unnecessarily.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('term_set_current'), hashtext(${term.academicSessionId}))`;

    await tx.term.updateMany({
      where: { academicSessionId: term.academicSessionId, isCurrent: true, NOT: { id } },
      data: { isCurrent: false },
    });
    return tx.term.update({ where: { id }, data: { isCurrent: true } });
  });
}

// ---------------------------------------------------------------------------
// Classes
// ---------------------------------------------------------------------------

export async function createClass(input: CreateClassBody) {
  try {
    return await prisma.class.create({ data: input });
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      throw AppError.conflict("A class with this grade name and arm already exists");
    }
    throw err;
  }
}

export function listClasses() {
  return prisma.class.findMany({ orderBy: [{ order: "asc" }, { arm: "asc" }] });
}

/// Renaming a class's grade level has to carry the fee items that bill that
/// grade by name (FeeStructure.gradeName matches Class.gradeName exactly),
/// or the class silently drops out of them. When it's the last class of
/// that programme still at the old name — the whole grade is being renamed
/// — those fee items are renamed with it, in the same transaction. When
/// other classes stay at the old name, this class would be leaving the
/// grade's fees behind, so it's refused while any fee item bills that grade.
export async function updateClass(id: string, input: UpdateClassBody) {
  const klass = await prisma.class.findUnique({ where: { id } });
  if (!klass) throw AppError.notFound("Class not found");
  const renamingGrade = input.gradeName !== undefined && input.gradeName !== klass.gradeName;
  try {
    return await prisma.$transaction(async (tx) => {
      if (renamingGrade) {
        const gradeFees = { gradeName: klass.gradeName, programme: klass.programme };
        const feeItems = await tx.feeStructure.count({ where: gradeFees });
        if (feeItems > 0) {
          const others = await tx.class.count({
            where: { gradeName: klass.gradeName, programme: klass.programme, id: { not: id } },
          });
          if (others > 0) {
            throw AppError.conflict(
              `${plural(feeItems, "fee item")} bill grade ${klass.gradeName} by name, and other classes stay at ` +
                `that grade — renaming just this class would quietly take it out of those fees. Rename every ` +
                `${klass.gradeName} class, or retarget the fee items first.`,
            );
          }
          await tx.feeStructure.updateMany({ where: gradeFees, data: { gradeName: input.gradeName } });
        }
      }
      return tx.class.update({ where: { id }, data: input });
    });
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      throw AppError.conflict("A class with this grade name and arm already exists");
    }
    throw err;
  }
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/// What makes a class part of the school's record, so it can only be
/// disabled, never deleted: anyone ever enrolled in it, attendance taken,
/// scores or results recorded, or a fee item for it that has billed anyone.
async function classHistory(client: Prisma.TransactionClient, classId: string) {
  const [enrollments, attendance, scores, results, billedFees] = await Promise.all([
    client.enrollment.count({ where: { classId } }),
    client.attendanceSession.count({ where: { classId } }),
    client.score.count({ where: { classSubjectAssignment: { classId } } }),
    client.subjectResult.count({ where: { classSubjectAssignment: { classId } } }),
    client.feeStructure.count({ where: { classId, feeObligations: { some: {} } } }),
  ]);
  return [
    enrollments && plural(enrollments, "enrollment"),
    attendance && plural(attendance, "day of attendance", "days of attendance"),
    (scores || results) && "recorded scores",
    billedFees && plural(billedFees, "fee item that has billed students", "fee items that have billed students"),
  ].filter((x): x is string => Boolean(x));
}

/// Deletes a class with no history (see classHistory) along with what only
/// set it up: its subject and form-teacher assignments, timetable, and fee
/// items that never billed anyone. Admission enquiries that named it as
/// the desired class just lose that preference. One transaction, so a class
/// is never left half-removed.
export async function deleteClass(id: string) {
  await prisma.$transaction(async (tx) => {
    const klass = await tx.class.findUnique({ where: { id } });
    if (!klass) throw AppError.notFound("Class not found");
    const history = await classHistory(tx, id);
    if (history.length > 0) {
      throw AppError.conflict(
        `This class has ${history.join(", ")}, so it can't be deleted — disable it instead. ` +
          "A disabled class keeps its history but takes no new students.",
        { reasons: history },
      );
    }
    await tx.timetableEntry.deleteMany({ where: { classId: id } });
    await tx.classSubjectAssignment.deleteMany({ where: { classId: id } });
    await tx.classFormTeacher.deleteMany({ where: { classId: id } });
    await tx.feeStructure.deleteMany({ where: { classId: id } });
    await tx.admissionEnquiry.updateMany({ where: { desiredClassId: id }, data: { desiredClassId: null } });
    await tx.class.delete({ where: { id } });
  });
}

/// { student, enrollment }[] rather than bare students — same shape as
/// scores.service.ts's getRoster's underlying query (actively-enrolled
/// students, matching enrollment.status: "ACTIVE" exactly), just returning
/// the enrollment alongside instead of mapping it away, and parameterized
/// directly by classId+academicSessionId rather than derived from a
/// ClassSubjectAssignment. Defaults to the current session when
/// academicSessionId is omitted, via the same academicSession: {isCurrent}
/// relation filter used elsewhere (e.g. isTeacherAssignedToStudent) rather
/// than a separate resolve-then-query round trip.
export async function listActiveStudentsForClass(classId: string, academicSessionId?: string) {
  const klass = await prisma.class.findUnique({ where: { id: classId } });
  if (!klass) {
    throw AppError.notFound("Class not found");
  }

  const enrollments = await prisma.enrollment.findMany({
    where: {
      classId,
      status: "ACTIVE",
      ...(academicSessionId ? { academicSessionId } : { academicSession: { isCurrent: true } }),
    },
    include: { student: true },
    orderBy: { student: { lastName: "asc" } },
  });

  return enrollments.map(({ student, ...enrollment }) => ({ student, enrollment }));
}

// ---------------------------------------------------------------------------
// Subjects
// ---------------------------------------------------------------------------

/// Two subject names are the same subject when they differ only in case or
/// spacing: "SOCIAL STUDIES" and "Social  studies" are both "Social Studies".
/// Compared within one type only: an Islamiyyah subject may share a regular
/// subject's name (see subject-templates.test.ts).
function subjectNameKey(name: string) {
  return name.trim().replace(/\s+/g, " ").toLowerCase();
}

/// Not a DB constraint: existing data may already hold such duplicates, and
/// a unique index would block the migration until they're merged by hand.
/// Returns the 409 message when the name is taken, else null. Callers throw
/// AppError.conflict themselves so openapi.test.ts's call-site scan maps the
/// 409 to their route.
async function subjectNameClash(
  name: string,
  type: "ACADEMIC" | "MADRASSAH",
  exceptId?: string,
): Promise<string | null> {
  const key = subjectNameKey(name);
  const sameType = await prisma.subject.findMany({
    where: { type, ...(exceptId ? { id: { not: exceptId } } : {}) },
    select: { name: true },
  });
  const existing = sameType.find((s) => subjectNameKey(s.name) === key);
  if (!existing) return null;
  const kind = type === "MADRASSAH" ? "an Islamiyyah" : "a";
  return `There is already ${kind} subject named "${existing.name}"`;
}

export async function createSubject(input: CreateSubjectBody) {
  const clash = await subjectNameClash(input.name, input.type);
  if (clash) throw AppError.conflict(clash);

  try {
    return await prisma.subject.create({ data: input });
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      throw AppError.conflict("A subject with this code already exists");
    }
    throw err;
  }
}

/// Renames a subject. Early Years checklist items are tied to their subject
/// by heading text (Trait.section), not by FK, so an ACADEMIC subject's items
/// in every session move to the new name in the same transaction — otherwise
/// a rename would silently strand them. Islamiyyah subjects have no checklist,
/// and may share an academic subject's name, so theirs are left alone.
export async function updateSubject(id: string, input: UpdateSubjectBody) {
  const subject = await prisma.subject.findUnique({ where: { id } });
  if (!subject) throw AppError.notFound("Subject not found");
  const rename = input.name !== undefined && input.name !== subject.name ? input.name : undefined;
  const plain = {
    ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
    ...(input.arabicName !== undefined ? { arabicName: input.arabicName } : {}),
    ...(input.reportOrder !== undefined ? { reportOrder: input.reportOrder } : {}),
  };
  if (rename === undefined) {
    if (Object.keys(plain).length === 0) return subject;
    return prisma.subject.update({ where: { id }, data: plain });
  }

  const clash = await subjectNameClash(rename, subject.type, id);
  if (clash) throw AppError.conflict(clash);

  return prisma.$transaction(async (tx) => {
    const updated = await tx.subject.update({
      where: { id },
      data: { name: rename, ...plain },
    });
    if (subject.type === "ACADEMIC") {
      await tx.trait.updateMany({
        where: {
          category: "EARLY_YEARS",
          section: { equals: subject.name.trim(), mode: "insensitive" },
        },
        data: { section: rename },
      });
    }
    return updated;
  });
}

export function listSubjects() {
  return prisma.subject.findMany({ orderBy: { name: "asc" } });
}

/// Deletes a subject with nothing recorded against it — no scores, results
/// or session averages — along with its class assignments (and their
/// timetable slots), its place in subject templates and its Early Years
/// checklist items (deactivated). Recorded work
/// blocks it: disable the subject instead. Clears up duplicate subjects.
export async function deleteSubject(id: string) {
  await prisma.$transaction(async (tx) => {
    const subject = await tx.subject.findUnique({ where: { id } });
    if (!subject) throw AppError.notFound("Subject not found");
    const [scores, results, averages] = await Promise.all([
      tx.score.count({ where: { classSubjectAssignment: { subjectId: id } } }),
      tx.subjectResult.count({ where: { classSubjectAssignment: { subjectId: id } } }),
      tx.sessionSubjectAverage.count({ where: { subjectId: id } }),
    ]);
    if (scores + results + averages > 0) {
      throw AppError.conflict(
        `"${subject.name}" has scores or results recorded against it, so it can't be deleted — ` +
          "disable it instead. A disabled subject keeps its history but can't be assigned to a class again.",
      );
    }
    await tx.timetableEntry.deleteMany({ where: { classSubjectAssignment: { subjectId: id } } });
    await tx.classSubjectAssignment.deleteMany({ where: { subjectId: id } });
    await tx.subjectTemplateSubject.deleteMany({ where: { subjectId: id } });
    await tx.subject.delete({ where: { id } });
    // Its Early Years checklist items follow it by heading text, the same
    // tie updateSubject renames — unless another academic subject still
    // carries that name. Deactivated, not deleted: a rating may already
    // reference one (see Trait.isActive).
    if (subject.type === "ACADEMIC") {
      const name = subject.name.trim();
      const section = { equals: name, mode: "insensitive" } as const;
      // Compared trimmed: a legacy duplicate may carry stray whitespace.
      const lookalikes = await tx.subject.findMany({
        where: { type: "ACADEMIC", name: { contains: name, mode: "insensitive" } },
        select: { name: true },
      });
      if (!lookalikes.some((s) => s.name.trim().toLowerCase() === name.toLowerCase())) {
        await tx.trait.updateMany({ where: { category: "EARLY_YEARS", section }, data: { isActive: false } });
      }
    }
  });
}

// ---------------------------------------------------------------------------
// Class-subject-teacher assignments
// ---------------------------------------------------------------------------

export async function createClassSubjectAssignment(input: CreateClassSubjectAssignmentBody) {
  const [klass, subject, session, teacher] = await Promise.all([
    prisma.class.findUnique({ where: { id: input.classId } }),
    prisma.subject.findUnique({ where: { id: input.subjectId } }),
    prisma.academicSession.findUnique({ where: { id: input.academicSessionId } }),
    prisma.staff.findUnique({ where: { id: input.teacherId }, include: { user: { include: { roles: true } } } }),
  ]);

  if (!klass) throw AppError.notFound("Class not found");
  if (!subject) throw AppError.notFound("Subject not found");
  if (!session) throw AppError.notFound("Academic session not found");
  if (!teacher) throw AppError.notFound("Teacher (staff) not found");
  if (!klass.isActive) throw AppError.badRequest("This class is disabled — re-enable it to assign subjects");
  if (!subject.isActive) throw AppError.badRequest("This subject is disabled — re-enable it to assign it");
  const teacherRoles = new Set(teacher.user.roles.map((ur) => ur.role));
  if (!teacherRoles.has("TEACHER") && !teacherRoles.has("ADMIN")) {
    throw AppError.badRequest("The assigned staff member must have the TEACHER (or ADMIN) role");
  }

  try {
    return await prisma.classSubjectAssignment.create({ data: input });
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      throw AppError.conflict("This class/subject already has a teacher assigned for this session");
    }
    throw err;
  }
}

export async function listClassSubjectAssignments(filter: { teacherId?: string; classId?: string }) {
  const assignments = await prisma.classSubjectAssignment.findMany({
    where: {
      teacherId: filter.teacherId,
      classId: filter.classId,
    },
    include: {
      class: true,
      subject: true,
      teacher: true,
      academicSession: true,
      takers: { select: { studentId: true } },
    },
  });
  return assignments.map(({ takers, ...a }) => ({
    ...a,
    studentIds: a.optional ? takers.map((t) => t.studentId) : [],
  }));
}

/// Makes a class subject optional (taken only by `studentIds`, each an
/// active scholar of the class) or back to whole-class. A scholar who stops
/// taking it loses their unsubmitted marks for it; submitted work from a
/// term whose report cards are published is history and stays.
///
/// Refused while a sheet for this subject is submitted and its term's report
/// cards aren't all published: adding a scholar would leave that submitted
/// sheet without her marks, and dropping one would leave her submitted mark
/// on a card she no longer takes the subject for. The form teacher returns
/// the sheet to the subject teacher first.
export async function setClassSubjectScholars(id: string, input: SetClassSubjectScholarsBody) {
  const assignment = await prisma.classSubjectAssignment.findUnique({
    where: { id },
    include: { subject: true, class: true },
  });
  if (!assignment) {
    throw AppError.notFound("Assignment not found");
  }

  const enrollments = await prisma.enrollment.findMany({
    where: { classId: assignment.classId, academicSessionId: assignment.academicSessionId, status: "ACTIVE" },
    select: { studentId: true },
  });
  const enrolled = new Set(enrollments.map((e) => e.studentId));
  const wanted = new Set(input.optional ? input.studentIds : []);
  const strangers = [...wanted].filter((studentId) => !enrolled.has(studentId));
  if (strangers.length > 0) {
    throw AppError.badRequest("Every scholar must be actively enrolled in this class", strangers);
  }

  const before = new Set((await takingSubject(prisma, assignment, enrollments)).map((e) => e.studentId));
  const after = input.optional ? wanted : enrolled;
  const dropped = [...before].filter((studentId) => !after.has(studentId));
  const changed = dropped.length > 0 || [...after].some((studentId) => !before.has(studentId));

  if (changed) {
    const programme =
      assignment.subject.type === "MADRASSAH" || assignment.class.programme === "MADRASSAH" ? "MADRASSAH" : "ACADEMIC";
    const submittedTerms = await prisma.subjectResult.findMany({
      where: { classSubjectAssignmentId: id, status: "SUBMITTED" },
      select: { termId: true, term: { select: { name: true } } },
      distinct: ["termId"],
    });
    for (const { termId, term } of submittedTerms) {
      const [published, unpublished] = await Promise.all([
        prisma.result.count({ where: { termId, programme, studentId: { in: [...enrolled] }, status: "FINALIZED" } }),
        prisma.result.count({
          where: { termId, programme, studentId: { in: [...enrolled] }, status: { not: "FINALIZED" } },
        }),
      ]);
      if (published === 0 || unpublished > 0) {
        throw AppError.conflict(
          `The ${term.name} ${assignment.subject.name} sheet has been submitted — ask the form teacher to return ` +
            "it to the subject teacher before changing who takes this subject.",
        );
      }
    }
  }

  await prisma.$transaction(async (tx) => {
    await tx.classSubjectAssignment.update({ where: { id }, data: { optional: input.optional } });
    await tx.classSubjectStudent.deleteMany({ where: { classSubjectAssignmentId: id } });
    if (input.optional && wanted.size > 0) {
      await tx.classSubjectStudent.createMany({
        data: [...wanted].map((studentId) => ({ classSubjectAssignmentId: id, studentId })),
      });
    }
    if (dropped.length > 0) {
      await tx.score.deleteMany({
        where: { classSubjectAssignmentId: id, studentId: { in: dropped }, status: { not: "SUBMITTED" } },
      });
      await tx.subjectResult.deleteMany({
        where: { classSubjectAssignmentId: id, studentId: { in: dropped }, status: { not: "SUBMITTED" } },
      });
    }
  });

  return { optional: input.optional, studentIds: [...wanted] };
}

/// Score, SubjectResult and TimetableEntry all reference a
/// ClassSubjectAssignment with ON DELETE RESTRICT (see schema.prisma) — a
/// plain delete with dependents still pointing at it throws an unhandled
/// Postgres FK violation (P2003), not the P2025 the old deleteMany-then-
/// count-only version guarded against (that pattern only ever covered a
/// concurrent double-delete race, a different bug — see
/// concurrency500Cluster.test.ts, which never touched this case).
///
/// Timetable entries are pure scheduling — recreated in seconds — so they're
/// deleted along with the assignment rather than blocking it. Scores and
/// subject results are a teacher's recorded work, so those block deletion
/// with a 409 naming the actual counts; the whole thing (existence check,
/// score/result check, timetable cleanup, delete) happens in one
/// transaction so an assignment is never left half-cleaned-up.
export async function deleteClassSubjectAssignment(id: string) {
  await prisma.$transaction(async (tx) => {
    const assignment = await tx.classSubjectAssignment.findUnique({
      where: { id },
      include: { subject: true, class: true },
    });
    if (!assignment) {
      throw AppError.notFound("Assignment not found");
    }

    const [scoreCount, subjectResultCount, timetableCount] = await Promise.all([
      tx.score.count({ where: { classSubjectAssignmentId: id } }),
      tx.subjectResult.count({ where: { classSubjectAssignmentId: id } }),
      tx.timetableEntry.count({ where: { classSubjectAssignmentId: id } }),
    ]);

    if (scoreCount > 0 || subjectResultCount > 0) {
      const className = `${assignment.class.gradeName}${assignment.class.arm ? ` ${assignment.class.arm}` : ""}`;
      const blockers = [
        scoreCount > 0 ? `${scoreCount} recorded score${scoreCount === 1 ? "" : "s"}` : undefined,
        subjectResultCount > 0
          ? `${subjectResultCount} computed subject result${subjectResultCount === 1 ? "" : "s"}`
          : undefined,
      ].filter((part): part is string => part !== undefined);
      throw AppError.conflict(
        `${assignment.subject.name} for ${className} still has ${blockers.join(" and ")} — ` +
          "remove them before deleting this assignment.",
      );
    }

    if (timetableCount > 0) {
      await tx.timetableEntry.deleteMany({ where: { classSubjectAssignmentId: id } });
    }

    // deleteMany + count re-check, same reasoning as the old version: turns
    // a concurrent double-delete into the same 404 instead of an unhandled
    // P2025, now just alongside the FK-dependent checks above rather than
    // being the only guard in the function.
    const { count } = await tx.classSubjectAssignment.deleteMany({ where: { id } });
    if (count === 0) {
      throw AppError.notFound("Assignment not found");
    }
  });
}

// ---------------------------------------------------------------------------
// Class form teachers
// ---------------------------------------------------------------------------

export async function createClassFormTeacher(input: CreateClassFormTeacherBody) {
  const [klass, session, teacher] = await Promise.all([
    prisma.class.findUnique({ where: { id: input.classId } }),
    prisma.academicSession.findUnique({ where: { id: input.academicSessionId } }),
    prisma.staff.findUnique({ where: { id: input.teacherId }, include: { user: { include: { roles: true } } } }),
  ]);

  if (!klass) throw AppError.notFound("Class not found");
  if (!session) throw AppError.notFound("Academic session not found");
  if (!teacher) throw AppError.notFound("Teacher (staff) not found");
  const teacherRoles = new Set(teacher.user.roles.map((ur) => ur.role));
  if (!teacherRoles.has("TEACHER") && !teacherRoles.has("ADMIN")) {
    throw AppError.badRequest("The assigned staff member must have the TEACHER (or ADMIN) role");
  }

  try {
    return await prisma.classFormTeacher.create({ data: input });
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      throw AppError.conflict("This class already has a form teacher assigned for this session");
    }
    throw err;
  }
}

export function listClassFormTeachers(filter: { teacherId?: string; classId?: string }) {
  return prisma.classFormTeacher.findMany({
    where: {
      teacherId: filter.teacherId,
      classId: filter.classId,
    },
    include: { class: true, teacher: true, academicSession: true },
  });
}

export async function deleteClassFormTeacher(id: string) {
  // Same deleteMany-then-count reasoning as deleteClassSubjectAssignment
  // above: avoids an unhandled P2025 on a concurrent double-delete.
  const { count } = await prisma.classFormTeacher.deleteMany({ where: { id } });
  if (count === 0) {
    throw AppError.notFound("Form teacher assignment not found");
  }
}
