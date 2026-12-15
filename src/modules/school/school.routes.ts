import { Router } from "express";
import { parseSignatureBody } from "../../http/middleware/parseSignatureBody.js";
import { requireAuth, requireRole } from "../../authorization/middleware.js";
import { ALL_ROLES } from "../../authorization/types.js";
import { auditMutation } from "../../http/middleware/auditMutation.js";
import { validate } from "../../http/middleware/validate.js";
import * as controller from "./school.controller.js";
import { createSchoolSchema, setHeadSignatureSchema, updateSchoolSchema } from "./school.schemas.js";

export const schoolRouter = Router();

// Public — the sign-in pages show the office's phone numbers before anyone
// can sign in. Registered ABOVE the blanket requireAuth below so it answers
// first; everything after that line still needs a token. Listed in
// PUBLIC_ROUTES. Returns only name/address/phone/email (getSchoolContact).
schoolRouter.get("/contact", controller.getSchoolContact);

schoolRouter.use(requireAuth);

// Every authenticated role, not just ADMIN — the response is the school's
// own name/address/contact info plus createdAt/updatedAt/
// currentAcademicSessionId (an internal FK nothing else in this codebase
// reads — see school.schemas.ts's own comment). None of that is anything a
// parent or student shouldn't see, so there's no need for a separate
// public projection here.
schoolRouter.get("/", requireRole(...ALL_ROLES), controller.getSchool);
// The signature image on its own, so GET / stays small — same audience,
// since every role prints report cards (parents and students their child's).
schoolRouter.get("/signature", requireRole(...ALL_ROLES), controller.getHeadSignature);
schoolRouter.post(
  "/",
  requireRole("ADMIN"),
  validate({ body: createSchoolSchema }),
  auditMutation("School", "SCHOOL_CREATED"),
  controller.createSchool,
);
schoolRouter.patch(
  "/",
  requireRole("ADMIN"),
  validate({ body: updateSchoolSchema }),
  auditMutation("School", "SCHOOL_UPDATED"),
  controller.updateSchool,
);

// Its body is over the app-wide 100 KB JSON limit, so app.ts's global
// parser skips it (SIGNATURE_PATHS) and parseSignatureBody reads it.
// Audited like PATCH /. The responses carry hasHeadSignature, not the image,
// and auditMutation would summarize headSignature to "[set]"/null anyway.
schoolRouter.put(
  "/signature",
  requireRole("ADMIN"),
  parseSignatureBody,
  validate({ body: setHeadSignatureSchema }),
  auditMutation("School", "SCHOOL_SIGNATURE_SET"),
  controller.setHeadSignature,
);
schoolRouter.delete(
  "/signature",
  requireRole("ADMIN"),
  auditMutation("School", "SCHOOL_SIGNATURE_CLEARED"),
  controller.clearHeadSignature,
);
