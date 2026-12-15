import type { Server } from "node:http";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../app.js";
import { prisma } from "../../db/client.js";
import { setCurrentAcademicSession, setCurrentTerm } from "./academic-structure.service.js";
import {
  createAdmin,
  createAssessmentComponent,
  createAssignment,
  createBursar,
  createClass,
  createCurrentAcademicSession,
  createParent,
  createStudentWithLogin,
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

afterAll(() => {
  server.close();
});

beforeEach(async () => {
  await resetDb();
});

afterAll(async () => {
  await resetDb();
});

describe("academic sessions", () => {
  it("allows an admin to create a session", async () => {
    const { token: adminToken } = await createAdmin("admin@test.local");

    const asAdmin = await request(server)
      .post("/api/academic-sessions")
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ name: "2026/2027", startDate: "2026-09-01", endDate: "2027-07-31" });
    expect(asAdmin.status).toBe(201);
  });

  it("rejects endDate before startDate", async () => {
    const { token } = await createAdmin("admin@test.local");

    const res = await request(server)
      .post("/api/academic-sessions")
      .set("Authorization", `Bearer ${token}`)
      .send({ name: "2026/2027", startDate: "2027-07-31", endDate: "2026-09-01" });

    expect(res.status).toBe(400);
  });

  it("rejects a duplicate session name", async () => {
    const { token } = await createAdmin("admin@test.local");
    const body = { name: "2026/2027", startDate: "2026-09-01", endDate: "2027-07-31" };

    await request(server).post("/api/academic-sessions").set("Authorization", `Bearer ${token}`).send(body);
    const res = await request(server)
      .post("/api/academic-sessions")
      .set("Authorization", `Bearer ${token}`)
      .send(body);

    expect(res.status).toBe(409);
  });

  it("set-current clears isCurrent on every other session", async () => {
    const { token } = await createAdmin("admin@test.local");
    const a = await prisma.academicSession.create({
      data: { name: "A", startDate: new Date("2025-09-01"), endDate: new Date("2026-07-31"), isCurrent: true },
    });
    const b = await prisma.academicSession.create({
      data: { name: "B", startDate: new Date("2026-09-01"), endDate: new Date("2027-07-31") },
    });

    const res = await request(server)
      .patch(`/api/academic-sessions/${b.id}/set-current`)
      .set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);

    const refreshedA = await prisma.academicSession.findUniqueOrThrow({ where: { id: a.id } });
    const refreshedB = await prisma.academicSession.findUniqueOrThrow({ where: { id: b.id } });
    expect(refreshedA.isCurrent).toBe(false);
    expect(refreshedB.isCurrent).toBe(true);
  });

  it("switching current session to several different targets concurrently leaves exactly one current row", async () => {
    // A plain updateMany(clear others)-then-update(set self) has a real gap
    // under 3-or-more-way concurrency (see the fix's comment in
    // academic-structure.service.ts) that isn't reliably exposed by only 2
    // concurrent switches — this uses 4 to reproduce it consistently.
    await prisma.academicSession.create({
      data: { name: "A", startDate: new Date("2025-09-01"), endDate: new Date("2026-07-31"), isCurrent: true },
    });
    const targets = await Promise.all(
      ["B", "C", "D", "E"].map((name, i) =>
        prisma.academicSession.create({
          data: {
            name,
            startDate: new Date(2026 + i, 8, 1),
            endDate: new Date(2027 + i, 6, 31),
          },
        }),
      ),
    );

    await Promise.all(targets.map((t) => setCurrentAcademicSession(t.id)));

    const current = await prisma.academicSession.findMany({ where: { isCurrent: true } });
    expect(current).toHaveLength(1);
    // Whichever target committed last legitimately wins — not asserting
    // which, only that there's exactly one, and it's one of the four that
    // was actually raced for (never the untouched A).
    expect(targets.map((t) => t.id)).toContain(current[0]?.id);
  });
});

describe("terms", () => {
  // A PARENT needs a termId to call GET /api/results/:studentId/:termId —
  // this route was already open to every authenticated role before this
  // pass (requireRole(...ALL_ROLES)), so this is added coverage for an
  // already-correct path, not a fail-before/pass-after regression test.
  it("is readable by a PARENT, not just staff roles", async () => {
    const { token: adminToken } = await createAdmin("admin@test.local");
    const { token: parentToken } = await createParent("parent@test.local");
    const session = await createCurrentSessionViaApi(server, adminToken);
    await request(server)
      .post(`/api/academic-sessions/${session.id}/terms`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ name: "First Term", order: 1, startDate: "2026-09-01", endDate: "2026-12-15" });

    const res = await request(server)
      .get(`/api/academic-sessions/${session.id}/terms`)
      .set("Authorization", `Bearer ${parentToken}`);

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
  });

  it("rejects a duplicate order within the same session", async () => {
    const { token } = await createAdmin("admin@test.local");
    const session = await createCurrentSessionViaApi(server, token);

    const body = { name: "First Term", order: 1, startDate: "2026-09-01", endDate: "2026-12-15" };
    await request(server)
      .post(`/api/academic-sessions/${session.id}/terms`)
      .set("Authorization", `Bearer ${token}`)
      .send(body);
    const res = await request(server)
      .post(`/api/academic-sessions/${session.id}/terms`)
      .set("Authorization", `Bearer ${token}`)
      .send({ ...body, name: "Also First Term" });

    expect(res.status).toBe(409);
  });

  it("set-current only clears isCurrent within the same session", async () => {
    const { token } = await createAdmin("admin@test.local");
    const sessionA = await createCurrentSessionViaApi(server, token, "A");
    const sessionB = await createCurrentSessionViaApi(server, token, "B");

    const termA = await prisma.term.create({
      data: {
        academicSessionId: sessionA.id,
        name: "Term A1",
        order: 1,
        startDate: new Date("2026-09-01"),
        endDate: new Date("2026-12-01"),
        isCurrent: true,
      },
    });
    const termB = await prisma.term.create({
      data: {
        academicSessionId: sessionB.id,
        name: "Term B1",
        order: 1,
        startDate: new Date("2026-09-01"),
        endDate: new Date("2026-12-01"),
        isCurrent: true,
      },
    });
    const termA2 = await prisma.term.create({
      data: {
        academicSessionId: sessionA.id,
        name: "Term A2",
        order: 2,
        startDate: new Date("2027-01-01"),
        endDate: new Date("2027-04-01"),
      },
    });

    const res = await request(server)
      .patch(`/api/terms/${termA2.id}/set-current`)
      .set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);

    const refreshedTermA = await prisma.term.findUniqueOrThrow({ where: { id: termA.id } });
    const refreshedTermA2 = await prisma.term.findUniqueOrThrow({ where: { id: termA2.id } });
    const refreshedTermB = await prisma.term.findUniqueOrThrow({ where: { id: termB.id } });

    expect(refreshedTermA.isCurrent).toBe(false);
    expect(refreshedTermA2.isCurrent).toBe(true);
    expect(refreshedTermB.isCurrent).toBe(true); // untouched — different session
  });

  it("switching current term to several different targets concurrently leaves exactly one current row per session", async () => {
    const session = await prisma.academicSession.create({
      data: { name: "2026/2027", startDate: new Date("2026-09-01"), endDate: new Date("2027-07-31") },
    });
    await prisma.term.create({
      data: {
        academicSessionId: session.id,
        name: "Term 0",
        order: 0,
        startDate: new Date("2026-08-01"),
        endDate: new Date("2026-08-31"),
        isCurrent: true,
      },
    });
    const targets = await Promise.all(
      [1, 2, 3, 4].map((order) =>
        prisma.term.create({
          data: {
            academicSessionId: session.id,
            name: `Term ${order}`,
            order,
            startDate: new Date(2026, order, 1),
            endDate: new Date(2026, order + 1, 0),
          },
        }),
      ),
    );

    await Promise.all(targets.map((t) => setCurrentTerm(t.id)));

    const current = await prisma.term.findMany({ where: { academicSessionId: session.id, isCurrent: true } });
    expect(current).toHaveLength(1);
    expect(targets.map((t) => t.id)).toContain(current[0]?.id);
  });
});

describe("classes and subjects", () => {
  it("rejects a duplicate (gradeName, arm) class", async () => {
    const { token } = await createAdmin("admin@test.local");
    await createClass("JSS1", "A");

    const res = await request(server)
      .post("/api/classes")
      .set("Authorization", `Bearer ${token}`)
      .send({ gradeName: "JSS1", arm: "A", order: 1, category: "SECONDARY" });

    expect(res.status).toBe(409);
  });

  it("requires a category on an academic class, and refuses one on an Islamiyyah group", async () => {
    const { token } = await createAdmin("admin@test.local");
    const post = (body: object) =>
      request(server).post("/api/classes").set("Authorization", `Bearer ${token}`).send(body);

    expect((await post({ gradeName: "Basic 1", order: 1 })).status).toBe(400);
    expect(
      (await post({ gradeName: "Islamiyyah 1", order: 1, programme: "MADRASSAH", category: "BASIC" })).status,
    ).toBe(400);

    const created = await post({ gradeName: "Nursery 1", order: 1, category: "EARLY_YEARS" });
    expect(created.status).toBe(201);
    expect(created.body.category).toBe("EARLY_YEARS");

    const group = await post({ gradeName: "Islamiyyah 1", order: 2, programme: "MADRASSAH" });
    expect(group.status).toBe(201);
    expect(group.body.category).toBeNull();
  });

  it("rejects a duplicate subject code", async () => {
    const { token } = await createAdmin("admin@test.local");
    await createSubject("Mathematics", "MTH");

    const res = await request(server)
      .post("/api/subjects")
      .set("Authorization", `Bearer ${token}`)
      .send({ name: "Maths (again)", code: "MTH" });

    expect(res.status).toBe(409);
  });

  it("rejects a subject whose name matches an existing one, ignoring case and spacing", async () => {
    const { token } = await createAdmin("admin@test.local");
    await createSubject("Social Studies", "SOS");
    const post = (body: object) =>
      request(server).post("/api/subjects").set("Authorization", `Bearer ${token}`).send(body);

    const shouted = await post({ name: "SOCIAL  STUDIES ", code: "SST" });
    expect(shouted.status).toBe(409);
    expect(shouted.body.error.message).toContain('"Social Studies"');

    const islamiyyah = await post({ name: "social studies", code: "ISL-SOS", type: "MADRASSAH" });
    expect(islamiyyah.status).toBe(201);

    const tidied = await post({ name: "  Basic   Science ", code: "BSC" });
    expect(tidied.status).toBe(201);
    expect(tidied.body.name).toBe("Basic Science");
  });
});

describe("renaming a subject", () => {
  it("renames it and moves its Early Years checklist items to the new name", async () => {
    const { token } = await createAdmin("admin@test.local");
    const subject = await createSubject("Literacy", "LIT");
    await createSubject("Numeracy", "NUM");
    const session = await prisma.academicSession.create({
      data: { name: "2026/2027", startDate: new Date("2026-09-01"), endDate: new Date("2027-07-31") },
    });
    await prisma.trait.createMany({
      data: [
        { academicSessionId: session.id, category: "EARLY_YEARS", section: "LITERACY", name: "Blends sounds", order: 1 },
        { academicSessionId: session.id, category: "EARLY_YEARS", section: "Numeracy", name: "Counts to 10", order: 2 },
      ],
    });
    const patch = (id: string, body: object) =>
      request(server).patch(`/api/subjects/${id}`).set("Authorization", `Bearer ${token}`).send(body);

    const renamed = await patch(subject.id, { name: "  Literacy   and Phonics " });
    expect(renamed.status).toBe(200);
    expect(renamed.body.name).toBe("Literacy and Phonics");

    const sections = await prisma.trait.findMany({ orderBy: { order: "asc" }, select: { section: true } });
    expect(sections.map((t) => t.section)).toEqual(["Literacy and Phonics", "Numeracy"]);

    expect((await patch(subject.id, { name: "NUMERACY" })).status).toBe(409);
    expect((await patch(subject.id, { name: "LITERACY AND PHONICS" })).status).toBe(200);
    expect((await patch("missing-id", { name: "Anything" })).status).toBe(404);
    expect((await patch(subject.id, { code: "LTP" })).status).toBe(400);
  });
});

describe("class-subject-teacher assignments", () => {
  it("assigns a teacher and rejects a non-teaching staff role", async () => {
    const { token } = await createAdmin("admin@test.local");
    const { staff: teacherStaff } = await createTeacher("teacher@test.local");
    const { staff: bursarStaff } = await createBursar("bursar@test.local");
    const klass = await createClass("JSS1", "A");
    const subject = await createSubject("Mathematics", "MTH");
    const session = await prisma.academicSession.create({
      data: { name: "2026/2027", startDate: new Date("2026-09-01"), endDate: new Date("2027-07-31") },
    });

    const validAssignment = await request(server)
      .post("/api/class-subject-assignments")
      .set("Authorization", `Bearer ${token}`)
      .send({
        classId: klass.id,
        subjectId: subject.id,
        teacherId: teacherStaff.id,
        academicSessionId: session.id,
      });
    expect(validAssignment.status).toBe(201);

    const bursarAssignment = await request(server)
      .post("/api/class-subject-assignments")
      .set("Authorization", `Bearer ${token}`)
      .send({
        classId: klass.id,
        subjectId: subject.id,
        teacherId: bursarStaff.id,
        academicSessionId: session.id,
      });
    expect(bursarAssignment.status).toBe(400);
  });

  it("rejects a duplicate class/subject/session assignment", async () => {
    const { token } = await createAdmin("admin@test.local");
    const { staff } = await createTeacher("teacher@test.local");
    const klass = await createClass("JSS1", "A");
    const subject = await createSubject("Mathematics", "MTH");
    const session = await prisma.academicSession.create({
      data: { name: "2026/2027", startDate: new Date("2026-09-01"), endDate: new Date("2027-07-31") },
    });
    const body = {
      classId: klass.id,
      subjectId: subject.id,
      teacherId: staff.id,
      academicSessionId: session.id,
    };

    await request(server).post("/api/class-subject-assignments").set("Authorization", `Bearer ${token}`).send(body);
    const res = await request(server)
      .post("/api/class-subject-assignments")
      .set("Authorization", `Bearer ${token}`)
      .send(body);

    expect(res.status).toBe(409);
  });

  it("scopes a teacher's assignment list to their own assignments regardless of the query param", async () => {
    const { token: adminToken } = await createAdmin("admin@test.local");
    const { staff: teacherA, token: teacherAToken } = await createTeacher("teacher-a@test.local");
    const { staff: teacherB } = await createTeacher("teacher-b@test.local");
    const klass = await createClass("JSS1", "A");
    const subject = await createSubject("Mathematics", "MTH");
    const session = await prisma.academicSession.create({
      data: { name: "2026/2027", startDate: new Date("2026-09-01"), endDate: new Date("2027-07-31") },
    });

    await prisma.classSubjectAssignment.create({
      data: { classId: klass.id, subjectId: subject.id, teacherId: teacherA.id, academicSessionId: session.id },
    });
    const subject2 = await createSubject("English", "ENG");
    await prisma.classSubjectAssignment.create({
      data: { classId: klass.id, subjectId: subject2.id, teacherId: teacherB.id, academicSessionId: session.id },
    });

    // Teacher A tries to peek at teacher B's assignments via the query param.
    const res = await request(server)
      .get(`/api/class-subject-assignments?teacherId=${teacherB.id}`)
      .set("Authorization", `Bearer ${teacherAToken}`);

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].teacherId).toBe(teacherA.id);

    // Sanity: admin sees everything.
    const asAdmin = await request(server)
      .get("/api/class-subject-assignments")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(asAdmin.body).toHaveLength(2);
  });
});

describe("deleting a class-subject-teacher assignment", () => {
  async function buildAssignment() {
    const { token } = await createAdmin("admin@test.local");
    const { staff } = await createTeacher("teacher@test.local");
    const klass = await createClass("JSS1", "A");
    const subject = await createSubject("Mathematics", "MTH");
    const session = await createCurrentAcademicSession("2026/2027");
    const term = await createTermForSession(session.id, "First Term", 1);
    const assignment = await createAssignment(klass.id, subject.id, staff.id, session.id);
    return { token, staff, klass, subject, session, term, assignment };
  }

  async function attachTimetableEntry(assignment: { id: string; classId: string; teacherId: string }, sessionId: string) {
    const timeSlot = await prisma.timeSlot.create({
      data: { name: "Period 1", startTime: "08:00", endTime: "08:40", order: 1 },
    });
    return prisma.timetableEntry.create({
      data: {
        classSubjectAssignmentId: assignment.id,
        classId: assignment.classId,
        teacherId: assignment.teacherId,
        academicSessionId: sessionId,
        timeSlotId: timeSlot.id,
        dayOfWeek: "MONDAY",
      },
    });
  }

  it("204s and removes the assignment when nothing is attached", async () => {
    const { token, assignment } = await buildAssignment();

    const res = await request(server)
      .delete(`/api/class-subject-assignments/${assignment.id}`)
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(204);
    expect(await prisma.classSubjectAssignment.findUnique({ where: { id: assignment.id } })).toBeNull();
  });

  it("204s and removes its timetable entries along with it when only timetable entries are attached", async () => {
    const { token, assignment, session } = await buildAssignment();
    const entry = await attachTimetableEntry(assignment, session.id);

    const res = await request(server)
      .delete(`/api/class-subject-assignments/${assignment.id}`)
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(204);
    expect(await prisma.classSubjectAssignment.findUnique({ where: { id: assignment.id } })).toBeNull();
    expect(await prisma.timetableEntry.findUnique({ where: { id: entry.id } })).toBeNull();
  });

  it("409s naming the blocker when scores exist, even alongside timetable entries — and deletes nothing", async () => {
    const { token, staff, assignment, session, term } = await buildAssignment();
    const entry = await attachTimetableEntry(assignment, session.id);
    const component = await createAssessmentComponent(session.id, "CA1", "CA", 40, 1);
    const { student } = await createStudentWithLogin("scored-student@test.local", "STU-DEL-001");
    await prisma.score.create({
      data: {
        studentId: student.id,
        classSubjectAssignmentId: assignment.id,
        termId: term.id,
        assessmentComponentId: component.id,
        rawScore: 30,
        enteredByUserId: staff.userId,
      },
    });

    const res = await request(server)
      .delete(`/api/class-subject-assignments/${assignment.id}`)
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(409);
    expect(res.body.error.message).toContain("1 recorded score");
    // The whole operation aborted — nothing was cleaned up, not even the
    // timetable entry that would otherwise be deleted on its own.
    expect(await prisma.classSubjectAssignment.findUnique({ where: { id: assignment.id } })).not.toBeNull();
    expect(await prisma.timetableEntry.findUnique({ where: { id: entry.id } })).not.toBeNull();
  });

  it("rejects a non-admin caller", async () => {
    const { assignment } = await buildAssignment();
    const { token: otherTeacherToken } = await createTeacher("other-teacher@test.local");

    const res = await request(server)
      .delete(`/api/class-subject-assignments/${assignment.id}`)
      .set("Authorization", `Bearer ${otherTeacherToken}`);

    expect(res.status).toBe(403);
  });
});

describe("class form teachers", () => {
  it("assigns a form teacher and rejects a non-teaching staff role", async () => {
    const { token } = await createAdmin("admin@test.local");
    const { staff: teacherStaff } = await createTeacher("teacher@test.local");
    const { staff: bursarStaff } = await createBursar("bursar@test.local");
    const klass = await createClass("JSS1", "A");
    const session = await prisma.academicSession.create({
      data: { name: "2026/2027", startDate: new Date("2026-09-01"), endDate: new Date("2027-07-31") },
    });

    const validAssignment = await request(server)
      .post("/api/class-form-teachers")
      .set("Authorization", `Bearer ${token}`)
      .send({ classId: klass.id, teacherId: teacherStaff.id, academicSessionId: session.id });
    expect(validAssignment.status).toBe(201);

    const bursarAssignment = await request(server)
      .post("/api/class-form-teachers")
      .set("Authorization", `Bearer ${token}`)
      .send({ classId: klass.id, teacherId: bursarStaff.id, academicSessionId: session.id });
    expect(bursarAssignment.status).toBe(400);
  });

  it("rejects a second form teacher for the same class/session (one form teacher per class per session)", async () => {
    const { token } = await createAdmin("admin@test.local");
    const { staff: teacherA } = await createTeacher("teacher-a@test.local");
    const { staff: teacherB } = await createTeacher("teacher-b@test.local");
    const klass = await createClass("JSS1", "A");
    const session = await prisma.academicSession.create({
      data: { name: "2026/2027", startDate: new Date("2026-09-01"), endDate: new Date("2027-07-31") },
    });

    await request(server)
      .post("/api/class-form-teachers")
      .set("Authorization", `Bearer ${token}`)
      .send({ classId: klass.id, teacherId: teacherA.id, academicSessionId: session.id });
    const res = await request(server)
      .post("/api/class-form-teachers")
      .set("Authorization", `Bearer ${token}`)
      .send({ classId: klass.id, teacherId: teacherB.id, academicSessionId: session.id });

    expect(res.status).toBe(409);
  });

  it("allows a class to have a different form teacher in a different session", async () => {
    const { token } = await createAdmin("admin@test.local");
    const { staff: teacherA } = await createTeacher("teacher-a@test.local");
    const { staff: teacherB } = await createTeacher("teacher-b@test.local");
    const klass = await createClass("JSS1", "A");
    const sessionA = await prisma.academicSession.create({
      data: { name: "2025/2026", startDate: new Date("2025-09-01"), endDate: new Date("2026-07-31") },
    });
    const sessionB = await prisma.academicSession.create({
      data: { name: "2026/2027", startDate: new Date("2026-09-01"), endDate: new Date("2027-07-31") },
    });

    const resA = await request(server)
      .post("/api/class-form-teachers")
      .set("Authorization", `Bearer ${token}`)
      .send({ classId: klass.id, teacherId: teacherA.id, academicSessionId: sessionA.id });
    const resB = await request(server)
      .post("/api/class-form-teachers")
      .set("Authorization", `Bearer ${token}`)
      .send({ classId: klass.id, teacherId: teacherB.id, academicSessionId: sessionB.id });

    expect(resA.status).toBe(201);
    expect(resB.status).toBe(201);
  });

  it("scopes a teacher's form-teacher list to their own assignments regardless of the query param", async () => {
    const { token: adminToken } = await createAdmin("admin@test.local");
    const { staff: teacherA, token: teacherAToken } = await createTeacher("teacher-a@test.local");
    const { staff: teacherB } = await createTeacher("teacher-b@test.local");
    const klassA = await createClass("JSS1", "A");
    const klassB = await createClass("JSS1", "B");
    const session = await prisma.academicSession.create({
      data: { name: "2026/2027", startDate: new Date("2026-09-01"), endDate: new Date("2027-07-31") },
    });

    await prisma.classFormTeacher.create({
      data: { classId: klassA.id, teacherId: teacherA.id, academicSessionId: session.id },
    });
    await prisma.classFormTeacher.create({
      data: { classId: klassB.id, teacherId: teacherB.id, academicSessionId: session.id },
    });

    const res = await request(server)
      .get(`/api/class-form-teachers?teacherId=${teacherB.id}`)
      .set("Authorization", `Bearer ${teacherAToken}`);

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].teacherId).toBe(teacherA.id);

    const asAdmin = await request(server)
      .get("/api/class-form-teachers")
      .set("Authorization", `Bearer ${adminToken}`);
    expect(asAdmin.body).toHaveLength(2);
  });

  it("deletes a form teacher assignment", async () => {
    const { token } = await createAdmin("admin@test.local");
    const { staff } = await createTeacher("teacher@test.local");
    const klass = await createClass("JSS1", "A");
    const session = await prisma.academicSession.create({
      data: { name: "2026/2027", startDate: new Date("2026-09-01"), endDate: new Date("2027-07-31") },
    });
    const assignment = await prisma.classFormTeacher.create({
      data: { classId: klass.id, teacherId: staff.id, academicSessionId: session.id },
    });

    const res = await request(server)
      .delete(`/api/class-form-teachers/${assignment.id}`)
      .set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(204);

    const stillThere = await prisma.classFormTeacher.findUnique({ where: { id: assignment.id } });
    expect(stillThere).toBeNull();
  });
});

describe("GET /api/classes/:id/students", () => {
  async function buildClassWithStudents() {
    const session = await createCurrentAcademicSession("2026/2027");
    const klass = await createClass("JSS1", "A");
    const otherClass = await createClass("JSS1", "B");
    const subject = await createSubject("Mathematics", "MTH");
    const { staff: assignedTeacher, token: assignedTeacherToken } = await createTeacher("assigned@test.local");
    await createAssignment(klass.id, subject.id, assignedTeacher.id, session.id);
    const { token: otherTeacherToken } = await createTeacher("other-teacher@test.local");
    await createAssignment(otherClass.id, subject.id, (await createTeacher("filler@test.local")).staff.id, session.id);

    const { student: activeStudent } = await createStudentWithLogin("active@test.local", "ADM-ROSTER-001");
    await enrollStudent(activeStudent.id, klass.id, session.id);

    // A student who transferred out — an Enrollment row exists (so it
    // would show up if the roster query didn't filter by status) but it's
    // not ACTIVE.
    const { student: transferredStudent } = await createStudentWithLogin("transferred@test.local", "ADM-ROSTER-002");
    await prisma.enrollment.create({
      data: { studentId: transferredStudent.id, classId: klass.id, academicSessionId: session.id, status: "TRANSFERRED_OUT" },
    });

    return { session, klass, otherClass, assignedTeacherToken, otherTeacherToken, activeStudent, transferredStudent };
  }

  it("returns only actively-enrolled students — a transferred-out student doesn't appear", async () => {
    const { token: adminToken } = await createAdmin("admin@test.local");
    const { klass, activeStudent, transferredStudent } = await buildClassWithStudents();

    const res = await request(server)
      .get(`/api/classes/${klass.id}/students`)
      .set("Authorization", `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    const studentIds = (res.body as Array<{ student: { id: string } }>).map((row) => row.student.id);
    expect(studentIds).toContain(activeStudent.id);
    expect(studentIds).not.toContain(transferredStudent.id);
    // { student, enrollment }[], not bare students.
    const activeRow = (res.body as Array<{ student: { id: string }; enrollment: { status: string } }>).find(
      (row) => row.student.id === activeStudent.id,
    );
    expect(activeRow?.enrollment.status).toBe("ACTIVE");
  });

  it("200s for an assigned teacher, 403s for a teacher of a different class, 403s for a parent", async () => {
    const { klass, assignedTeacherToken, otherTeacherToken } = await buildClassWithStudents();
    const { token: parentToken } = await createParent("parent@test.local");

    const asAssigned = await request(server)
      .get(`/api/classes/${klass.id}/students`)
      .set("Authorization", `Bearer ${assignedTeacherToken}`);
    expect(asAssigned.status).toBe(200);

    const asOtherTeacher = await request(server)
      .get(`/api/classes/${klass.id}/students`)
      .set("Authorization", `Bearer ${otherTeacherToken}`);
    expect(asOtherTeacher.status).toBe(403);

    const asParent = await request(server)
      .get(`/api/classes/${klass.id}/students`)
      .set("Authorization", `Bearer ${parentToken}`);
    expect(asParent.status).toBe(403);
  });

  it("allows BURSAR too", async () => {
    const { token: bursarToken } = await createBursar("bursar@test.local");
    const { klass } = await buildClassWithStudents();

    const res = await request(server)
      .get(`/api/classes/${klass.id}/students`)
      .set("Authorization", `Bearer ${bursarToken}`);

    expect(res.status).toBe(200);
  });
});

async function createCurrentSessionViaApi(appInstance: Server, token: string, name = "S") {
  const res = await request(appInstance)
    .post("/api/academic-sessions")
    .set("Authorization", `Bearer ${token}`)
    .send({ name: `${name}-${Date.now()}-${Math.random()}`, startDate: "2026-09-01", endDate: "2027-07-31" });
  return res.body as { id: string };
}

describe("editing, disabling and deleting classes", () => {
  it("edits a class's name and arm, and refuses a clash with another class", async () => {
    const { token } = await createAdmin("admin@test.local");
    const klass = await createClass("Islamiyya 1", "A");
    await createClass("Islamiyyah 1", "A");

    const clash = await request(server)
      .patch(`/api/classes/${klass.id}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ gradeName: "Islamiyyah 1" });
    expect(clash.status).toBe(409);

    const res = await request(server)
      .patch(`/api/classes/${klass.id}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ gradeName: "Islamiyyah 2", arm: null });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ gradeName: "Islamiyyah 2", arm: null, isActive: true });
  });

  it("renaming a whole grade renames the fee items that bill it by name", async () => {
    const { token } = await createAdmin("admin@test.local");
    const session = await createCurrentAcademicSession("2026/2027");
    const klass = await createClass("JSS2", "A");
    const fee = await prisma.feeStructure.create({
      data: { name: "Tuition", category: "TUITION", gradeName: "JSS2", academicSessionId: session.id, amountKobo: 50_000 },
    });

    const res = await request(server)
      .patch(`/api/classes/${klass.id}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ gradeName: "JSS 2" });
    expect(res.status).toBe(200);
    expect(await prisma.feeStructure.findUnique({ where: { id: fee.id } })).toMatchObject({ gradeName: "JSS 2" });
  });

  it("refuses to rename one class out of a grade that fee items bill by name, while others stay", async () => {
    const { token } = await createAdmin("admin@test.local");
    const session = await createCurrentAcademicSession("2026/2027");
    const a = await createClass("JSS1", "A");
    await createClass("JSS1", "B");
    const fee = await prisma.feeStructure.create({
      data: { name: "Tuition", category: "TUITION", gradeName: "JSS1", academicSessionId: session.id, amountKobo: 50_000 },
    });

    const res = await request(server)
      .patch(`/api/classes/${a.id}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ gradeName: "JSS 1" });
    expect(res.status).toBe(409);
    expect(await prisma.class.findUnique({ where: { id: a.id } })).toMatchObject({ gradeName: "JSS1" });
    expect(await prisma.feeStructure.findUnique({ where: { id: fee.id } })).toMatchObject({ gradeName: "JSS1" });

    const armOnly = await request(server)
      .patch(`/api/classes/${a.id}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ arm: "C" });
    expect(armOnly.status).toBe(200);
  });

  it("deletes an unused class with its assignments and unbilled fee items", async () => {
    const { token } = await createAdmin("admin@test.local");
    const session = await createCurrentAcademicSession("2026/2027");
    const klass = await createClass("Islamiyyah 1", "A");
    const subject = await createSubject("Qur'an", "QUR");
    const { staff } = await createTeacher("teacher@test.local");
    await createAssignment(klass.id, subject.id, staff.id, session.id);
    await prisma.feeStructure.create({
      data: { name: "Books", category: "OTHER", classId: klass.id, academicSessionId: session.id, amountKobo: 1000 },
    });

    const res = await request(server).delete(`/api/classes/${klass.id}`).set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(204);
    expect(await prisma.class.findUnique({ where: { id: klass.id } })).toBeNull();
    expect(await prisma.classSubjectAssignment.count()).toBe(0);
    expect(await prisma.feeStructure.count()).toBe(0);
    // The subject itself stays.
    expect(await prisma.subject.findUnique({ where: { id: subject.id } })).not.toBeNull();
  });

  it("refuses to delete a class with students and offers to disable it; a disabled class takes no new students", async () => {
    const { token } = await createAdmin("admin@test.local");
    const session = await createCurrentAcademicSession("2026/2027");
    const klass = await createClass("JSS1", "A");
    const { student } = await createStudentWithLogin("student@test.local", "ADM-001");
    await enrollStudent(student.id, klass.id, session.id);

    const del = await request(server).delete(`/api/classes/${klass.id}`).set("Authorization", `Bearer ${token}`);
    expect(del.status).toBe(409);
    expect(del.body.error.message).toMatch(/1 enrollment.*disable it instead/);

    const disable = await request(server)
      .patch(`/api/classes/${klass.id}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ isActive: false });
    expect(disable.status).toBe(200);
    expect(disable.body.isActive).toBe(false);

    const other = await createStudentWithLogin("other@test.local", "ADM-002");
    const enrol = await request(server)
      .post(`/api/students/${other.student.id}/enrollments`)
      .set("Authorization", `Bearer ${token}`)
      .send({ classId: klass.id, academicSessionId: session.id });
    expect(enrol.status).toBe(400);
  });
});

describe("a subject's Arabic name", () => {
  it("is set on create, changed or cleared on PATCH, and returned with the subject", async () => {
    const { token } = await createAdmin("admin@test.local");
    const auth = { Authorization: `Bearer ${token}` };

    const created = await request(server)
      .post("/api/subjects")
      .set(auth)
      .send({ name: "Fiqh", code: "FIQ", type: "MADRASSAH", arabicName: " الفقه " });
    const changed = await request(server)
      .patch(`/api/subjects/${created.body.id}`)
      .set(auth)
      .send({ arabicName: "الفقه الإسلامي" });
    const cleared = await request(server).patch(`/api/subjects/${created.body.id}`).set(auth).send({ arabicName: "" });

    expect(created.status).toBe(201);
    expect(created.body.arabicName).toBe("الفقه");
    expect(changed.body.arabicName).toBe("الفقه الإسلامي");
    expect(cleared.body.arabicName).toBeNull();
  });

  it("sets and clears its Islamiyyah report order, and rejects a non-positive one", async () => {
    const { token } = await createAdmin("admin@test.local");
    const auth = { Authorization: `Bearer ${token}` };
    const created = await request(server)
      .post("/api/subjects")
      .set(auth)
      .send({ name: "Hadith", code: "HAD", type: "MADRASSAH", reportOrder: 3 });

    const moved = await request(server).patch(`/api/subjects/${created.body.id}`).set(auth).send({ reportOrder: 1 });
    const bad = await request(server).patch(`/api/subjects/${created.body.id}`).set(auth).send({ reportOrder: 0 });
    const cleared = await request(server).patch(`/api/subjects/${created.body.id}`).set(auth).send({ reportOrder: null });

    expect(created.body.reportOrder).toBe(3);
    expect(moved.body.reportOrder).toBe(1);
    expect(bad.status).toBe(400);
    expect(cleared.body.reportOrder).toBeNull();
  });
});

describe("disabling and deleting subjects", () => {
  it("deletes a duplicate subject nobody has scored, with its assignments and template links", async () => {
    const { token } = await createAdmin("admin@test.local");
    const session = await createCurrentAcademicSession("2026/2027");
    const klass = await createClass("JSS1", "A");
    const duplicate = await createSubject("Mathematics ", "MTH2");
    const { staff } = await createTeacher("teacher@test.local");
    await createAssignment(klass.id, duplicate.id, staff.id, session.id);

    const res = await request(server).delete(`/api/subjects/${duplicate.id}`).set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(204);
    expect(await prisma.subject.count()).toBe(0);
    expect(await prisma.classSubjectAssignment.count()).toBe(0);
  });

  it("deactivates the deleted subject's Early Years checklist items, unless another subject keeps the name", async () => {
    const { token } = await createAdmin("admin@test.local");
    const session = await createCurrentAcademicSession("2026/2027");
    const literacy = await createSubject("Literacy", "LIT");
    const numeracy = await createSubject("Numeracy", "NUM");
    await createSubject("Numeracy ", "NUM2");
    const trait = (name: string, section: string, order: number) =>
      prisma.trait.create({ data: { academicSessionId: session.id, category: "EARLY_YEARS", name, section, order } });
    const reads = await trait("Reads CVC words", "Literacy", 1);
    const counts = await trait("Counts to 20", "Numeracy", 2);

    for (const id of [literacy.id, numeracy.id]) {
      const res = await request(server).delete(`/api/subjects/${id}`).set("Authorization", `Bearer ${token}`);
      expect(res.status).toBe(204);
    }
    expect(await prisma.trait.findUnique({ where: { id: reads.id } })).toMatchObject({ isActive: false });
    expect(await prisma.trait.findUnique({ where: { id: counts.id } })).toMatchObject({ isActive: true });
  });

  it("refuses to delete a subject with recorded results; a disabled subject can't be assigned", async () => {
    const { token } = await createAdmin("admin@test.local");
    const session = await createCurrentAcademicSession("2026/2027");
    const term = await createTermForSession(session.id, "First Term", 1);
    const klass = await createClass("JSS1", "A");
    const subject = await createSubject("Mathematics", "MTH");
    const { staff } = await createTeacher("teacher@test.local");
    const assignment = await createAssignment(klass.id, subject.id, staff.id, session.id);
    const { student } = await createStudentWithLogin("student@test.local", "ADM-001");
    await prisma.subjectResult.create({
      data: { studentId: student.id, classSubjectAssignmentId: assignment.id, termId: term.id, totalScore: 50, status: "SUBMITTED" },
    });

    const del = await request(server).delete(`/api/subjects/${subject.id}`).set("Authorization", `Bearer ${token}`);
    expect(del.status).toBe(409);
    expect(del.body.error.message).toMatch(/disable it instead/);

    const disable = await request(server)
      .patch(`/api/subjects/${subject.id}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ isActive: false });
    expect(disable.status).toBe(200);
    expect(disable.body).toMatchObject({ name: "Mathematics", isActive: false });

    const other = await createClass("JSS2", "A");
    const assign = await request(server)
      .post("/api/class-subject-assignments")
      .set("Authorization", `Bearer ${token}`)
      .send({ classId: other.id, subjectId: subject.id, teacherId: staff.id, academicSessionId: session.id });
    expect(assign.status).toBe(400);
  });
});
