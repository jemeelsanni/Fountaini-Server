import { Router } from "express";
import { requireAuth, requireRole, requireScope } from "../../authorization/middleware.js";
import { canReadStaff } from "../../authorization/scopeResolvers.js";
import { auditMutation } from "../../http/middleware/auditMutation.js";
import { parseSignatureBody } from "../../http/middleware/parseSignatureBody.js";
import { validate } from "../../http/middleware/validate.js";
import { setHeadSignatureSchema } from "../school/school.schemas.js";
import * as controller from "./staff.controller.js";
import { createStaffSchema, idParamsSchema, type IdParams, updateStaffSchema } from "./staff.schemas.js";

export const staffRouter = Router();

staffRouter.use(requireAuth);

staffRouter.post(
  "/",
  requireRole("ADMIN"),
  validate({ body: createStaffSchema }),
  auditMutation("Staff", "STAFF_CREATED"),
  controller.createStaff,
);
staffRouter.get("/", requireRole("ADMIN"), controller.listStaff);
// The caller's own signature, from their profile page — printed on report
// cards they sign. Registered before "/:id" so "me" isn't read as an id.
// No image in any response but the GET; audited without it.
staffRouter.get("/me/signature", requireRole("ADMIN", "TEACHER", "BURSAR"), controller.getMySignature);
staffRouter.put(
  "/me/signature",
  requireRole("ADMIN", "TEACHER", "BURSAR"),
  parseSignatureBody,
  validate({ body: setHeadSignatureSchema }),
  auditMutation("StaffSignature", "STAFF_SIGNATURE_SET"),
  controller.setMySignature,
);
staffRouter.delete(
  "/me/signature",
  requireRole("ADMIN", "TEACHER", "BURSAR"),
  auditMutation("StaffSignature", "STAFF_SIGNATURE_CLEARED"),
  controller.clearMySignature,
);
staffRouter.get(
  "/:id",
  validate({ params: idParamsSchema }),
  requireScope((principal, req) => canReadStaff(principal, (req.params as unknown as IdParams).id)),
  controller.getStaff,
);
staffRouter.patch(
  "/:id",
  requireRole("ADMIN"),
  validate({ params: idParamsSchema, body: updateStaffSchema }),
  auditMutation("Staff", "STAFF_UPDATED"),
  controller.updateStaff,
);
