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
  createSubject,
  createTeacher,
  createTermForSession,
  enrollStudent,
} from "../../test/factories.js";
import { resetDb } from "../../test/resetDb.js";

const app = createApp();
let server: Server;

beforeAll(async () => {
  server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
});

afterAll(async () => {
  server.close();
  await resetDb();
});

beforeEach(async () => {
  await resetDb();
});

/// Basic 4 with two scholars: both take Mathematics; only Aisha takes French.
async function setup() {
  const session = await createCurrentAcademicSession("2026/2027");
  const term = await createTermForSession(session.id, "First Term", 1);
  const klass = await createClass("Basic 4", "A");
  const maths = await createSubject("Mathematics", "MTH");
  const french = await createSubject("French", "FRE");
  const ca = await createAssessmentComponent(session.id, "CA1", "CA", 40, 1);
  const exam = await createAssessmentComponent(session.id, "EXAM", "EXAM", 60, 2);
  const { staff: teacher, user: teacherUser, token: teacherToken } = await createTeacher("teacher@test.local");
  const { token: adminToken } = await createAdmin("admin@test.local");
  const mathsAssignment = await createAssignment(klass.id, maths.id, teacher.id, session.id);
  const frenchAssignment = await createAssignment(klass.id, french.id, teacher.id, session.id);
  const aisha = await createBareStudent("ADM-001");
  const bala = await createBareStudent("ADM-002");
  await enrollStudent(aisha.id, klass.id, session.id);
  await enrollStudent(bala.id, klass.id, session.id);
  return {
    session, term, klass, ca, exam, teacherUser, teacherToken, adminToken,
    mathsAssignment, frenchAssignment, aisha, bala,
  };
}

function setScholars(token: string, assignmentId: string, body: { optional: boolean; studentIds: string[] }) {
  return request(server)
    .put(`/api/class-subject-assignments/${assignmentId}/scholars`)
    .set("Authorization", `Bearer ${token}`)
    .send(body);
}

async function enterAndSubmit(
  assignmentId: string,
  actorUserId: string,
  termId: string,
  marks: Array<{ studentId: string; ca: string; exam: string; caScore: number; examScore: number }>,
) {
  await bulkUpsertScores(assignmentId, actorUserId, {
    termId,
    entries: marks.flatMap((m) => [
      { studentId: m.studentId, assessmentComponentId: m.ca, rawScore: m.caScore },
      { studentId: m.studentId, assessmentComponentId: m.exam, rawScore: m.examScore },
    ]),
  });
  return submitScores(assignmentId, actorUserId, termId);
}

describe("optional class subjects", () => {
  it("only the chosen scholars are on the sheet, and the others' totals and averages are untouched", async () => {
    const w = await setup();
    const set = await setScholars(w.adminToken, w.frenchAssignment.id, { optional: true, studentIds: [w.aisha.id] });
    expect(set.status).toBe(200);
    expect(set.body).toEqual({ optional: true, studentIds: [w.aisha.id] });

    const sheet = await request(server)
      .get(`/api/class-subject-assignments/${w.frenchAssignment.id}/scores?termId=${w.term.id}`)
      .set("Authorization", `Bearer ${w.teacherToken}`);
    expect(sheet.body.students.map((s: { studentId: string }) => s.studentId)).toEqual([w.aisha.id]);

    const roster = await request(server)
      .get(`/api/class-subject-assignments/${w.frenchAssignment.id}/students`)
      .set("Authorization", `Bearer ${w.teacherToken}`);
    expect(roster.body.map((s: { id: string }) => s.id)).toEqual([w.aisha.id]);

    // A mark for a scholar who doesn't take it is refused.
    await expect(
      bulkUpsertScores(w.frenchAssignment.id, w.teacherUser.id, {
        termId: w.term.id,
        entries: [{ studentId: w.bala.id, assessmentComponentId: w.ca.id, rawScore: 10 }],
      }),
    ).rejects.toThrow(/doesn't take this optional subject/);

    await enterAndSubmit(w.mathsAssignment.id, w.teacherUser.id, w.term.id, [
      { studentId: w.aisha.id, ca: w.ca.id, exam: w.exam.id, caScore: 30, examScore: 50 },
      { studentId: w.bala.id, ca: w.ca.id, exam: w.exam.id, caScore: 30, examScore: 40 },
    ]);
    // Bala has no French marks, and French still submits.
    const submitted = await enterAndSubmit(w.frenchAssignment.id, w.teacherUser.id, w.term.id, [
      { studentId: w.aisha.id, ca: w.ca.id, exam: w.exam.id, caScore: 20, examScore: 40 },
    ]);
    expect(submitted.map((r) => r.studentId)).toEqual([w.aisha.id]);

    const results = await prisma.result.findMany({ where: { termId: w.term.id } });
    const byStudent = new Map(results.map((r) => [r.studentId, r]));
    expect(Number(byStudent.get(w.aisha.id)!.totalScore)).toBe(140);
    expect(byStudent.get(w.aisha.id)!.averageScore!.toNumber()).toBe(70);
    expect(Number(byStudent.get(w.bala.id)!.totalScore)).toBe(70);
    expect(byStudent.get(w.bala.id)!.averageScore!.toNumber()).toBe(70);

    const sheets = await request(server)
      .get(`/api/classes/${w.klass.id}/score-sheets/${w.term.id}`)
      .set("Authorization", `Bearer ${w.adminToken}`);
    const french = sheets.body.find(
      (s: { classSubjectAssignmentId: string }) => s.classSubjectAssignmentId === w.frenchAssignment.id,
    );
    expect(french).toMatchObject({ status: "SUBMITTED", enteredCount: 2, expectedCount: 2 });

    // The report card lists French only for the scholar who takes it.
    const names = async (studentId: string): Promise<string[]> => {
      const res = await request(server)
        .get(`/api/results/${studentId}/${w.term.id}`)
        .set("Authorization", `Bearer ${w.adminToken}`);
      return (res.body as { subjectNames: string[] }).subjectNames;
    };
    expect(await names(w.aisha.id)).toEqual(["French", "Mathematics"]);
    expect(await names(w.bala.id)).toEqual(["Mathematics"]);

    const list = await request(server)
      .get(`/api/class-subject-assignments?classId=${w.klass.id}`)
      .set("Authorization", `Bearer ${w.adminToken}`);
    const frenchRow = list.body.find((a: { id: string }) => a.id === w.frenchAssignment.id);
    expect(frenchRow).toMatchObject({ optional: true, studentIds: [w.aisha.id] });
  });

  it("an optional subject nobody takes can't be submitted", async () => {
    const w = await setup();
    await setScholars(w.adminToken, w.frenchAssignment.id, { optional: true, studentIds: [] });
    await expect(submitScores(w.frenchAssignment.id, w.teacherUser.id, w.term.id)).rejects.toThrow(
      /No scholar takes this optional subject/,
    );
  });

  it("dropping a scholar removes her unsubmitted marks; whole-class again puts everyone back", async () => {
    const w = await setup();
    await bulkUpsertScores(w.frenchAssignment.id, w.teacherUser.id, {
      termId: w.term.id,
      entries: [
        { studentId: w.aisha.id, assessmentComponentId: w.ca.id, rawScore: 10 },
        { studentId: w.bala.id, assessmentComponentId: w.ca.id, rawScore: 12 },
      ],
    });
    expect((await setScholars(w.adminToken, w.frenchAssignment.id, { optional: true, studentIds: [w.aisha.id] })).status).toBe(200);
    const left = await prisma.score.findMany({ where: { classSubjectAssignmentId: w.frenchAssignment.id } });
    expect(left.map((s) => s.studentId)).toEqual([w.aisha.id]);

    const back = await setScholars(w.adminToken, w.frenchAssignment.id, { optional: false, studentIds: [w.aisha.id] });
    expect(back.body).toEqual({ optional: false, studentIds: [] });
    const sheet = await request(server)
      .get(`/api/class-subject-assignments/${w.frenchAssignment.id}/scores?termId=${w.term.id}`)
      .set("Authorization", `Bearer ${w.teacherToken}`);
    expect(sheet.body.students).toHaveLength(2);
  });

  it("refuses a scholar from another class, and a change while a submitted sheet is unpublished", async () => {
    const w = await setup();
    const stranger = await createBareStudent("ADM-009");
    const bad = await setScholars(w.adminToken, w.frenchAssignment.id, { optional: true, studentIds: [stranger.id] });
    expect(bad.status).toBe(400);

    await setScholars(w.adminToken, w.frenchAssignment.id, { optional: true, studentIds: [w.aisha.id] });
    await enterAndSubmit(w.frenchAssignment.id, w.teacherUser.id, w.term.id, [
      { studentId: w.aisha.id, ca: w.ca.id, exam: w.exam.id, caScore: 20, examScore: 40 },
    ]);
    const locked = await setScholars(w.adminToken, w.frenchAssignment.id, {
      optional: true,
      studentIds: [w.aisha.id, w.bala.id],
    });
    expect(locked.status).toBe(409);
    expect(locked.body.error.message).toMatch(/First Term French sheet has been submitted/);

    // Resending the same scholars changes nothing, so it isn't refused.
    const same = await setScholars(w.adminToken, w.frenchAssignment.id, { optional: true, studentIds: [w.aisha.id] });
    expect(same.status).toBe(200);
  });

  it("a subject can be assigned as optional, with nobody taking it until chosen", async () => {
    const w = await setup();
    const art = await createSubject("Fine Art", "ART");
    const res = await request(server)
      .post("/api/class-subject-assignments")
      .set("Authorization", `Bearer ${w.adminToken}`)
      .send({
        classId: w.klass.id,
        subjectId: art.id,
        teacherId: w.mathsAssignment.teacherId,
        academicSessionId: w.session.id,
        optional: true,
      });
    expect(res.status).toBe(201);
    expect(res.body.optional).toBe(true);
    const sheet = await request(server)
      .get(`/api/class-subject-assignments/${res.body.id as string}/scores?termId=${w.term.id}`)
      .set("Authorization", `Bearer ${w.teacherToken}`);
    expect(sheet.body.students).toEqual([]);
  });

  it("is ADMIN-only", async () => {
    const w = await setup();
    const res = await setScholars(w.teacherToken, w.frenchAssignment.id, { optional: true, studentIds: [] });
    expect(res.status).toBe(403);
  });
});
