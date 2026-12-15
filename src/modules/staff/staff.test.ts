import type { Server } from "node:http";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../app.js";
import { prisma } from "../../db/client.js";
import { createAdmin, createCurrentAcademicSession, createTeacher } from "../../test/factories.js";
import { resetDb } from "../../test/resetDb.js";
import { waitForAuditLog } from "../../test/waitForAuditLog.js";
import { waitForNotification } from "../../test/waitForNotification.js";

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

// This block replaces the previous batch's "linking to a PARENT-role user"
// and "userId"-based tests — POST /api/staff no longer links a
// pre-existing user (see the report: it now creates the User atomically,
// choosing its role directly via an enum that excludes PARENT/STUDENT at
// the schema level, so "wrong role" is no longer a reachable business-
// logic case, just an ordinary 400 on an invalid enum value).
describe("POST /api/staff", () => {
  it("creates a staff profile with a generated staff number and an atomically-created login", async () => {
    const { token } = await createAdmin("admin@test.local");
    await createCurrentAcademicSession("2026/2027");

    const res = await request(server)
      .post("/api/staff")
      .set("Authorization", `Bearer ${token}`)
      .send({ role: "TEACHER", email: "rosalind@test.local", firstName: "Rosalind", lastName: "Franklin" });

    expect(res.status).toBe(201);
    expect(res.body.staffNumber).toBe("FIA/ST2026/001");
    expect(res.body.temporaryPassword).toBeUndefined();

    const user = await prisma.user.findUniqueOrThrow({ where: { id: res.body.userId as string } });
    expect(user.loginId).toBe("FIA/ST2026/001");
    expect(user.email).toBe("rosalind@test.local");
    expect(user.mustChangePassword).toBe(true);

    const notification = await waitForNotification(user.id, "Staff", res.body.id as string);
    expect(notification).not.toBeNull();
    expect(notification?.type).toBe("CREDENTIALS_ISSUED");
  });

  it("rejects PARENT/STUDENT as a role — every staff record is ADMIN, TEACHER, or BURSAR", async () => {
    const { token } = await createAdmin("admin@test.local");
    await createCurrentAcademicSession("2026/2027");

    const res = await request(server)
      .post("/api/staff")
      .set("Authorization", `Bearer ${token}`)
      .send({ role: "PARENT", email: "x@test.local", firstName: "X", lastName: "Y" });

    expect(res.status).toBe(400);
  });

  it("rejects a duplicate email with 409", async () => {
    const { token } = await createAdmin("admin@test.local");
    await createCurrentAcademicSession("2026/2027");

    const first = await request(server)
      .post("/api/staff")
      .set("Authorization", `Bearer ${token}`)
      .send({ role: "TEACHER", email: "dupe@test.local", firstName: "A", lastName: "One" });
    await waitForNotification(first.body.userId as string, "Staff", first.body.id as string);

    const res = await request(server)
      .post("/api/staff")
      .set("Authorization", `Bearer ${token}`)
      .send({ role: "BURSAR", email: "dupe@test.local", firstName: "B", lastName: "Two" });

    expect(res.status).toBe(409);
  });

  it("rejects a duplicate staffNumber override with 409", async () => {
    const { token } = await createAdmin("admin@test.local");
    await createCurrentAcademicSession("2026/2027");

    const first = await request(server)
      .post("/api/staff")
      .set("Authorization", `Bearer ${token}`)
      .send({ role: "TEACHER", email: "a@test.local", staffNumber: "FIA/ST2019/010", firstName: "A", lastName: "One" });
    await waitForNotification(first.body.userId as string, "Staff", first.body.id as string);

    const res = await request(server)
      .post("/api/staff")
      .set("Authorization", `Bearer ${token}`)
      .send({ role: "TEACHER", email: "b@test.local", staffNumber: "FIA/ST2019/010", firstName: "B", lastName: "Two" });

    expect(res.status).toBe(409);
  });
});

describe("PATCH /api/staff/:id — staffNumber sync", () => {
  it("changing staffNumber updates the linked User.loginId in the same transaction", async () => {
    const { token } = await createAdmin("admin@test.local");
    const { staff } = await createTeacher("teacher@test.local");

    const res = await request(server)
      .patch(`/api/staff/${staff.id}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ staffNumber: "FIA/ST2026/099" });
    expect(res.status).toBe(200);

    const user = await prisma.user.findUniqueOrThrow({ where: { id: staff.userId } });
    expect(user.loginId).toBe("FIA/ST2026/099");
  });
});

// Who can read GET /api/staff/:id (self/admin vs. a colleague) is covered by
// the auth matrix (src/authorization/authMatrix.data.ts).
describe("GET /api/staff/:id", () => {
  it("lets an admin read any staff profile", async () => {
    const { token: adminToken } = await createAdmin("admin@test.local");
    const { staff } = await createTeacher("teacher@test.local");

    const res = await request(server).get(`/api/staff/${staff.id}`).set("Authorization", `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
  });
});

describe("GET/PUT/DELETE /api/staff/me/signature", () => {
  const PNG_HEADER = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const pngDataUrl = (size: number) =>
    `data:image/png;base64,${Buffer.concat([PNG_HEADER, Buffer.alloc(size - PNG_HEADER.length)]).toString("base64")}`;

  it("lets a teacher upload, read, replace and remove their own signature", async () => {
    const { token, staff } = await createTeacher("teacher@test.local");
    const auth = { Authorization: `Bearer ${token}` };

    expect((await request(server).get("/api/staff/me/signature").set(auth)).body).toEqual({ signature: null });

    const big = pngDataUrl(1024 * 1024);
    const put = await request(server).put("/api/staff/me/signature").set(auth).send({ dataUrl: big });
    expect(put.status).toBe(200);
    expect(put.body).toEqual({ id: staff.id, hasSignature: true });
    expect(await waitForAuditLog("StaffSignature", staff.id, "STAFF_SIGNATURE_SET")).not.toBeNull();
    expect((await request(server).get("/api/staff/me/signature").set(auth)).body).toEqual({ signature: big });

    const small = pngDataUrl(2048);
    await request(server).put("/api/staff/me/signature").set(auth).send({ dataUrl: small });
    expect((await request(server).get("/api/staff/me/signature").set(auth)).body).toEqual({ signature: small });

    const del = await request(server).delete("/api/staff/me/signature").set(auth);
    expect(del.body).toEqual({ id: staff.id, hasSignature: false });
    expect(await waitForAuditLog("StaffSignature", staff.id, "STAFF_SIGNATURE_CLEARED")).not.toBeNull();
    expect((await request(server).get("/api/staff/me/signature").set(auth)).body).toEqual({ signature: null });
  });

  it("keeps each teacher's signature separate", async () => {
    const a = await createTeacher("a@test.local");
    const b = await createTeacher("b@test.local");
    await request(server).put("/api/staff/me/signature").set("Authorization", `Bearer ${a.token}`).send({ dataUrl: pngDataUrl(1024) });

    const read = await request(server).get("/api/staff/me/signature").set("Authorization", `Bearer ${b.token}`);
    expect(read.body).toEqual({ signature: null });
  });

  it("rejects something that isn't an image", async () => {
    const { token } = await createTeacher("teacher@test.local");
    const res = await request(server)
      .put("/api/staff/me/signature")
      .set("Authorization", `Bearer ${token}`)
      .send({ dataUrl: `data:image/png;base64,${Buffer.from("not an image").toString("base64")}` });
    expect(res.status).toBe(400);
  });

  it("is 404 for an account with no staff record", async () => {
    const { token } = await createAdmin("admin@test.local");
    const res = await request(server).get("/api/staff/me/signature").set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(404);
  });
});
