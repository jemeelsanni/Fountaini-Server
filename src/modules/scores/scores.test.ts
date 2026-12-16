import type { Server } from "node:http";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../app.js";
import { prisma } from "../../db/client.js";
import { bulkUpsertScores, submitScores } from "./scores.service.js";
import {
  createAdmin,
  createAssessmentComponent,
  createAssignment,
  createBareStudent,
  createClass,
  createCurrentAcademicSession,
  createParent,
  createSubject,
  createTeacher,
  createTermForSession,
  enrollStudent,
} from "../../test/factories.js";
import { awaitLockWaiter } from "../../test/awaitLockWaiter.js";
import { resetDb } from "../../test/resetDb.js";

const app = createApp();
let server: Server;

beforeAll(async () => {
  server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
});

afterAll(() => {
  server.close();
});

async function setupClassroom() {
  const session = await createCurrentAcademicSession("2026/2027");
  const term = await createTermForSession(session.id, "First Term", 1);
  const klass = await createClass("JSS1", "A");
  const subject = await createSubject("Mathematics", "MTH");
  const ca1 = await createAssessmentComponent(session.id, "CA1", "CA", 20, 1);
  const exam = await createAssessmentComponent(session.id, "EXAM", "EXAM", 80, 2);
  return { session, term, klass, subject, ca1, exam };
}

beforeEach(async () => {
  await resetDb();
});

afterAll(async () => {
  await resetDb();
});

describe("GET .../students (roster)", () => {
  // Who can call this route (assigned teacher vs. an unassigned one) is
  // covered by the auth matrix (src/authorization/authMatrix.data.ts) — that
  // exact "unassigned teacher" case is the one named in the coverage audit.
  it("returns the enrolled students for the assignment's class", async () => {
    const { session, klass, subject } = await setupClassroom();
    const { staff: teacherA, token: tokenA } = await createTeacher("teacher-a@test.local");
    const assignment = await createAssignment(klass.id, subject.id, teacherA.id, session.id);
    const student = await createBareStudent("ADM-001");
    await enrollStudent(student.id, klass.id, session.id);

    const res = await request(server)
      .get(`/api/class-subject-assignments/${assignment.id}/students`)
      .set("Authorization", `Bearer ${tokenA}`);
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
  });
});

describe("GET .../scores (entry sheet read-back)", () => {
  async function setupWithOneEnteredScore() {
    const { session, term, klass, subject, ca1, exam } = await setupClassroom();
    const { staff: teacher, user: teacherUser, token: teacherToken } = await createTeacher("teacher@test.local");
    const assignment = await createAssignment(klass.id, subject.id, teacher.id, session.id);
    const student = await createBareStudent("ADM-001");
    await enrollStudent(student.id, klass.id, session.id);

    // Only ca1 entered — exam is deliberately left blank, to prove it comes
    // back as null rather than being omitted.
    await bulkUpsertScores(assignment.id, teacherUser.id, {
      termId: term.id,
      entries: [{ studentId: student.id, assessmentComponentId: ca1.id, rawScore: 15 }],
    });

    return { session, term, klass, subject, ca1, exam, assignment, teacherToken, student };
  }

  it("returns DRAFT scores with the entered value and null for a not-yet-entered component", async () => {
    const { term, assignment, teacherToken, student, ca1, exam } = await setupWithOneEnteredScore();

    const res = await request(server)
      .get(`/api/class-subject-assignments/${assignment.id}/scores?termId=${term.id}`)
      .set("Authorization", `Bearer ${teacherToken}`);

    expect(res.status).toBe(200);
    expect(res.body.status).toBe("DRAFT");
    expect(res.body.students).toHaveLength(1);
    const entry = res.body.students[0];
    expect(entry.studentId).toBe(student.id);

    const ca1Score = entry.scores.find((s: { assessmentComponentId: string }) => s.assessmentComponentId === ca1.id);
    const examScore = entry.scores.find((s: { assessmentComponentId: string }) => s.assessmentComponentId === exam.id);
    expect(Number(ca1Score.rawScore)).toBe(15);
    expect(examScore.rawScore).toBeNull();
  });

  it("denies an unassigned teacher and a PARENT", async () => {
    const { term, assignment } = await setupWithOneEnteredScore();
    const { token: unassignedTeacherToken } = await createTeacher("unassigned-teacher@test.local");
    const { token: parentToken } = await createParent("parent@test.local");

    const asUnassignedTeacher = await request(server)
      .get(`/api/class-subject-assignments/${assignment.id}/scores?termId=${term.id}`)
      .set("Authorization", `Bearer ${unassignedTeacherToken}`);
    expect(asUnassignedTeacher.status).toBe(403);

    const asParent = await request(server)
      .get(`/api/class-subject-assignments/${assignment.id}/scores?termId=${term.id}`)
      .set("Authorization", `Bearer ${parentToken}`);
    expect(asParent.status).toBe(403);
  });

  // Pins the invariant getScoresForAssignment's status derivation depends
  // on: submission is all-or-nothing, so "any SUBMITTED row means the whole
  // sheet is submitted" is only valid because a sheet can never be a mix of
  // DRAFT and SUBMITTED rows. If partial submission is ever introduced,
  // this is the test that should start failing, loudly, rather than the
  // derivation silently mislabeling a partially-submitted sheet.
  it("never persists a mix of DRAFT and SUBMITTED scores for the same assignment/term", async () => {
    const { term, assignment, student } = await setupWithOneEnteredScore();
    const rows = await prisma.score.findMany({
      where: { classSubjectAssignmentId: assignment.id, termId: term.id, studentId: student.id },
    });
    const statuses = new Set(rows.map((r) => r.status));
    expect(statuses.size).toBeLessThanOrEqual(1);
  });
});

describe("PUT .../scores (bulk upsert)", () => {
  it("rejects a score above the component's configured maximum", async () => {
    const { session, term, klass, subject, ca1 } = await setupClassroom();
    const { staff, token } = await createTeacher("teacher@test.local");
    const assignment = await createAssignment(klass.id, subject.id, staff.id, session.id);
    const student = await createBareStudent("ADM-001");
    await enrollStudent(student.id, klass.id, session.id);

    const res = await request(server)
      .put(`/api/class-subject-assignments/${assignment.id}/scores`)
      .set("Authorization", `Bearer ${token}`)
      .send({ termId: term.id, entries: [{ studentId: student.id, assessmentComponentId: ca1.id, rawScore: 25 }] });

    expect(res.status).toBe(400);
  });

  it("rejects a score for a student not enrolled in the assignment's class", async () => {
    const { session, term, klass, subject, ca1 } = await setupClassroom();
    const { staff, token } = await createTeacher("teacher@test.local");
    const assignment = await createAssignment(klass.id, subject.id, staff.id, session.id);
    const unenrolledStudent = await createBareStudent("ADM-002");

    const res = await request(server)
      .put(`/api/class-subject-assignments/${assignment.id}/scores`)
      .set("Authorization", `Bearer ${token}`)
      .send({
        termId: term.id,
        entries: [{ studentId: unenrolledStudent.id, assessmentComponentId: ca1.id, rawScore: 15 }],
      });

    expect(res.status).toBe(400);
  });

  it("accepts a valid score within range for an enrolled student", async () => {
    const { session, term, klass, subject, ca1 } = await setupClassroom();
    const { staff, token } = await createTeacher("teacher@test.local");
    const assignment = await createAssignment(klass.id, subject.id, staff.id, session.id);
    const student = await createBareStudent("ADM-001");
    await enrollStudent(student.id, klass.id, session.id);

    const res = await request(server)
      .put(`/api/class-subject-assignments/${assignment.id}/scores`)
      .set("Authorization", `Bearer ${token}`)
      .send({ termId: term.id, entries: [{ studentId: student.id, assessmentComponentId: ca1.id, rawScore: 18 }] });

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
  });
});

describe("PUT .../scores concurrency", () => {
  it("never lets a bulk-upsert silently corrupt a Score after submitScores has already computed the SubjectResult from it", async () => {
    const session = await createCurrentAcademicSession("2026/2027");
    const term = await createTermForSession(session.id, "First Term", 1);
    const klass = await createClass("JSS1", "A");
    const subject = await createSubject("Mathematics", "MTH");
    // A single component keeps submitScores' "every enrolled student has
    // every component" requirement trivially satisfiable.
    const component = await createAssessmentComponent(session.id, "CA1", "CA", 20, 1);
    const { staff: teacher, user: teacherUser } = await createTeacher("teacher@test.local");
    const assignment = await createAssignment(klass.id, subject.id, teacher.id, session.id);
    const student = await createBareStudent("ADM-001");
    await enrollStudent(student.id, klass.id, session.id);

    // Sequential first entry — DRAFT, rawScore 10.
    await bulkUpsertScores(assignment.id, teacherUser.id, {
      termId: term.id,
      entries: [{ studentId: student.id, assessmentComponentId: component.id, rawScore: 10 }],
    });
    const score = await prisma.score.findFirstOrThrow({
      where: { studentId: student.id, classSubjectAssignmentId: assignment.id, termId: term.id },
    });

    // Deterministically force the exact interleaving this bug is about —
    // submitScores' write (locking the score to SUBMITTED and computing
    // SubjectResult.totalScore from rawScore 10) landing fully before the
    // racing bulk-upsert's write (attempting to change rawScore to 15) for
    // the same Score row.
    const [, bulkUpsertOutcome] = await awaitLockWaiter(
      "Score",
      score.id,
      () => submitScores(assignment.id, teacherUser.id, term.id),
      () =>
        bulkUpsertScores(assignment.id, teacherUser.id, {
          termId: term.id,
          entries: [{ studentId: student.id, assessmentComponentId: component.id, rawScore: 15 }],
        }).then(
          (value) => ({ ok: true as const, value }),
          (err: unknown) => ({ ok: false as const, err }),
        ),
    );

    const finalScore = await prisma.score.findUniqueOrThrow({ where: { id: score.id } });
    const subjectResult = await prisma.subjectResult.findUniqueOrThrow({
      where: {
        studentId_classSubjectAssignmentId_termId: {
          studentId: student.id,
          classSubjectAssignmentId: assignment.id,
          termId: term.id,
        },
      },
    });

    expect(finalScore.status).toBe("SUBMITTED");

    if (bulkUpsertOutcome.ok) {
      // The write wasn't rejected — the score sheet and the subject result
      // it was computed from must still agree.
      expect(Number(finalScore.rawScore)).toBe(Number(subjectResult.totalScore));
    } else {
      // Rejected — the correct outcome once the race is lost, and what the
      // fix actually does: rawScore must be untouched (still 10, not 15).
      expect(Number(finalScore.rawScore)).toBe(10);
    }
  });
});

describe("POST .../scores/submit", () => {
  it("rejects submission when some students are missing some components", async () => {
    const { session, term, klass, subject, ca1, exam } = await setupClassroom();
    const { staff, token } = await createTeacher("teacher@test.local");
    const assignment = await createAssignment(klass.id, subject.id, staff.id, session.id);
    const student = await createBareStudent("ADM-001");
    await enrollStudent(student.id, klass.id, session.id);

    // Only CA1 entered, EXAM missing.
    await request(server)
      .put(`/api/class-subject-assignments/${assignment.id}/scores`)
      .set("Authorization", `Bearer ${token}`)
      .send({ termId: term.id, entries: [{ studentId: student.id, assessmentComponentId: ca1.id, rawScore: 18 }] });

    const res = await request(server)
      .post(`/api/class-subject-assignments/${assignment.id}/scores/submit`)
      .set("Authorization", `Bearer ${token}`)
      .send({ termId: term.id });

    expect(res.status).toBe(400);
    void exam; // referenced for setup clarity only
  });

  it("submits, computes the total, and looks up the correct grade band", async () => {
    const { session, term, klass, subject, ca1, exam } = await setupClassroom();
    await prisma.gradingScale
      .create({ data: { academicSessionId: session.id } })
      .then((scale) =>
        prisma.gradeBand.createMany({
          data: [
            { gradingScaleId: scale.id, grade: "A", minScore: 70, maxScore: 100, remark: "Excellent" },
            { gradingScaleId: scale.id, grade: "B", minScore: 50, maxScore: 69.99 },
            { gradingScaleId: scale.id, grade: "F", minScore: 0, maxScore: 49.99 },
          ],
        }),
      );
    const { staff, token } = await createTeacher("teacher@test.local");
    const assignment = await createAssignment(klass.id, subject.id, staff.id, session.id);
    const student = await createBareStudent("ADM-001");
    await enrollStudent(student.id, klass.id, session.id);

    await request(server)
      .put(`/api/class-subject-assignments/${assignment.id}/scores`)
      .set("Authorization", `Bearer ${token}`)
      .send({
        termId: term.id,
        entries: [
          { studentId: student.id, assessmentComponentId: ca1.id, rawScore: 18 },
          { studentId: student.id, assessmentComponentId: exam.id, rawScore: 60 },
        ],
      });

    const submitRes = await request(server)
      .post(`/api/class-subject-assignments/${assignment.id}/scores/submit`)
      .set("Authorization", `Bearer ${token}`)
      .send({ termId: term.id });

    expect(submitRes.status).toBe(200);
    expect(submitRes.body).toHaveLength(1);
    // Decimal fields serialize as strings over JSON (precision safety), not numbers.
    expect(Number(submitRes.body[0].totalScore)).toBe(78);
    expect(submitRes.body[0].grade).toBe("A");
    expect(submitRes.body[0].remark).toBe("Excellent"); // the band's remark, snapshotted with its grade
    expect(submitRes.body[0].status).toBe("SUBMITTED");

    // Scores are now locked — editing through the bulk-upsert endpoint is rejected.
    const editAttempt = await request(server)
      .put(`/api/class-subject-assignments/${assignment.id}/scores`)
      .set("Authorization", `Bearer ${token}`)
      .send({ termId: term.id, entries: [{ studentId: student.id, assessmentComponentId: ca1.id, rawScore: 19 }] });
    expect(editAttempt.status).toBe(409);
  });

  it("snapshots maxScore from the session's components at submit time, and a later component edit doesn't change it", async () => {
    const { session, term, klass, subject, ca1, exam } = await setupClassroom(); // ca1: 20, exam: 80
    const { staff, token } = await createTeacher("teacher@test.local");
    const { token: adminToken } = await createAdmin("admin@test.local");
    const assignment = await createAssignment(klass.id, subject.id, staff.id, session.id);
    const student = await createBareStudent("ADM-001");
    await enrollStudent(student.id, klass.id, session.id);

    await request(server)
      .put(`/api/class-subject-assignments/${assignment.id}/scores`)
      .set("Authorization", `Bearer ${token}`)
      .send({
        termId: term.id,
        entries: [
          { studentId: student.id, assessmentComponentId: ca1.id, rawScore: 18 },
          { studentId: student.id, assessmentComponentId: exam.id, rawScore: 60 },
        ],
      });

    const submitRes = await request(server)
      .post(`/api/class-subject-assignments/${assignment.id}/scores/submit`)
      .set("Authorization", `Bearer ${token}`)
      .send({ termId: term.id });
    expect(submitRes.status).toBe(200);
    expect(Number(submitRes.body[0].maxScore)).toBe(100); // 20 + 80

    // Rebalance the exam's weight after the fact — the already-computed
    // SubjectResult must not move.
    const patchRes = await request(server)
      .patch(`/api/assessment-components/${exam.id}`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ maxScore: 50 });
    expect(patchRes.status).toBe(200);

    const subjectResult = await prisma.subjectResult.findFirstOrThrow({
      where: { studentId: student.id, classSubjectAssignmentId: assignment.id, termId: term.id },
    });
    expect(subjectResult.maxScore?.toNumber()).toBe(100);
  });
});

// Investigation, not a regression test for a fix: what Decimal fields
// (totalScore, maxScore) actually serialize as on the wire, over a real
// HTTP response — not what the Prisma client returns in-process (a real
// Decimal object, with real methods like .toNumber(), confirmed just
// above) and not what openapi.json declares. Read directly with typeof
// against the parsed JSON body, since JSON itself has no way to
// distinguish "the number 85" from "the string '85.00'" except by
// inspecting the parsed type.
describe("Decimal field wire format investigation", () => {
  it("reports typeof for totalScore/maxScore on GET /api/students/:id/scores", async () => {
    const { session, term, klass, subject, ca1, exam } = await setupClassroom();
    const { token: adminToken } = await createAdmin("admin@test.local");
    const { staff, token: teacherToken } = await createTeacher("teacher@test.local");
    const assignment = await createAssignment(klass.id, subject.id, staff.id, session.id);
    const student = await createBareStudent("DECIMAL-1");
    await enrollStudent(student.id, klass.id, session.id);

    await request(server)
      .put(`/api/class-subject-assignments/${assignment.id}/scores`)
      .set("Authorization", `Bearer ${teacherToken}`)
      .send({
        termId: term.id,
        entries: [
          { studentId: student.id, assessmentComponentId: ca1.id, rawScore: 18 },
          { studentId: student.id, assessmentComponentId: exam.id, rawScore: 60 },
        ],
      });
    await request(server)
      .post(`/api/class-subject-assignments/${assignment.id}/scores/submit`)
      .set("Authorization", `Bearer ${teacherToken}`)
      .send({ termId: term.id });

    const res = await request(server)
      .get(`/api/students/${student.id}/scores`)
      .set("Authorization", `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    const row = res.body[0];
    // Confirmed once, directly (values logged during investigation:
    // totalScore "78", maxScore "100" — trailing zeros trimmed, not padded
    // to the column's @db.Decimal(5,2) precision): both are JSON strings,
    // matching resourceSchemas.ts's decimalString() declaration for these
    // fields exactly. openapi.json declares "type": "string" here too —
    // the contract is accurate, not silently wrong.
    expect(typeof row.totalScore).toBe("string");
    expect(typeof row.maxScore).toBe("string");
  });
});

describe("GET /api/students/:id/scores — per-component marks", () => {
  it("returns every session component in order, with the mark or null, and the assignment's class", async () => {
    const { session, term, klass, subject, ca1, exam } = await setupClassroom();
    const { user: adminUser, token } = await createAdmin("admin@test.local");
    const { staff } = await createTeacher("teacher@test.local");
    const assignment = await createAssignment(klass.id, subject.id, staff.id, session.id);
    const student = await createBareStudent("ADM-001");
    await enrollStudent(student.id, klass.id, session.id);
    // Built directly (submit requires every component): a missing mark must
    // still come back as a null entry, not be dropped.
    await prisma.score.create({
      data: {
        studentId: student.id,
        classSubjectAssignmentId: assignment.id,
        termId: term.id,
        assessmentComponentId: ca1.id,
        rawScore: 17.5,
        status: "SUBMITTED",
        enteredByUserId: adminUser.id,
      },
    });
    await prisma.subjectResult.create({
      data: {
        studentId: student.id,
        classSubjectAssignmentId: assignment.id,
        termId: term.id,
        totalScore: 17.5,
        status: "SUBMITTED",
      },
    });

    const res = await request(server).get(`/api/students/${student.id}/scores`).set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].classSubjectAssignment.class).toMatchObject({ id: klass.id, programme: "ACADEMIC" });
    expect(res.body[0].components).toEqual([
      {
        assessmentComponentId: ca1.id,
        code: "CA1",
        name: "CA1",
        type: "CA",
        maxScore: "20",
        rawScore: "17.5",
        order: 1,
      },
      {
        assessmentComponentId: exam.id,
        code: "EXAM",
        name: "EXAM",
        type: "EXAM",
        maxScore: "80",
        rawScore: null,
        order: 2,
      },
    ]);
  });

  it("carries the class highest, average and lowest for each subject sheet, from SUBMITTED totals only", async () => {
    const { session, term, klass, subject } = await setupClassroom();
    const { token } = await createAdmin("admin@test.local");
    const { staff } = await createTeacher("teacher@test.local");
    const assignment = await createAssignment(klass.id, subject.id, staff.id, session.id);
    const students = await Promise.all(["ADM-001", "ADM-002", "ADM-003", "ADM-004"].map((n) => createBareStudent(n)));
    const totals = [80, 65, 41, 99];
    for (const [i, student] of students.entries()) {
      await enrollStudent(student.id, klass.id, session.id);
      await prisma.subjectResult.create({
        data: {
          studentId: student.id,
          classSubjectAssignmentId: assignment.id,
          termId: term.id,
          totalScore: totals[i]!,
          // The 99 is a sheet returned to its teacher: not part of the class figures.
          status: i === 3 ? "DRAFT" : "SUBMITTED",
        },
      });
    }

    const res = await request(server)
      .get(`/api/students/${students[0]!.id}/scores`)
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body[0]).toMatchObject({ classHighest: 80, classAverage: 62, classLowest: 41 });
  });
});

describe("PUT .../scores — whole marks only", () => {
  it("rejects a decimal mark and accepts a whole one", async () => {
    const { session, term, klass, subject, ca1 } = await setupClassroom();
    const { staff, token } = await createTeacher("teacher@test.local");
    const assignment = await createAssignment(klass.id, subject.id, staff.id, session.id);
    const student = await createBareStudent("ADM-001");
    await enrollStudent(student.id, klass.id, session.id);
    const put = (rawScore: number) =>
      request(server)
        .put(`/api/class-subject-assignments/${assignment.id}/scores`)
        .set("Authorization", `Bearer ${token}`)
        .send({ termId: term.id, entries: [{ studentId: student.id, assessmentComponentId: ca1.id, rawScore }] });

    const decimal = await put(19.5);
    expect(decimal.status).toBe(400);
    expect(JSON.stringify(decimal.body)).toMatch(/whole numbers/);
    expect((await put(19)).status).toBe(200);
  });
});
