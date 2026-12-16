import { z } from "zod";
import { MUST_CHANGE_PASSWORD_EXEMPT_ROUTES } from "../authorization/middleware.js";
import type { DiscoveredRoute } from "../authorization/routeInventory.js";
import {
  ConflictErrorSchema,
  CredentialExpiredErrorSchema,
  ForbiddenErrorSchema,
  IncompleteRoleLinkErrorSchema,
  MustChangePasswordErrorSchema,
  NoRolesAssignedErrorSchema,
  NotFoundErrorSchema,
  PaymentRequiredErrorSchema,
  UnauthorizedErrorSchema,
  ValidationErrorSchema,
} from "./errorSchemas.js";
import type { ResponseSpec } from "./routeSpecs.js";

/// Routes whose service layer can throw AppError.conflict(...) — built by
/// grepping every AppError.conflict( call site under src/modules and
/// mapping each one to the route(s) that reach it. Kept as an explicit
/// list rather than derived from anything on DiscoveredRoute/RouteSpec:
/// unlike method/path/roles, "can this route 409" isn't a runtime-visible
/// property of the route — there's no tag for it the way requireRole's
/// allowlist is tagged. Re-run the grep and update this list if a new
/// AppError.conflict( call site is added anywhere.
export const CONFLICT_ROUTE_KEYS: ReadonlySet<string> = new Set([
  "POST /api/academic-sessions",
  "POST /api/academic-sessions/:id/terms",
  "POST /api/classes",
  "PATCH /api/classes/:id",
  "DELETE /api/classes/:id",
  "DELETE /api/subjects/:id",
  "POST /api/subjects",
  "PATCH /api/subjects/:id",
  "POST /api/class-subject-assignments",
  "POST /api/class-form-teachers",
  "POST /api/attendance-sessions",
  "POST /api/attendance-sessions/:id/close",
  "POST /api/academic-sessions/:id/assessment-components",
  "POST /api/academic-sessions/:id/grading-scale",
  "POST /api/grading-scales/:id/bands",
  "POST /api/parents",
  "POST /api/parents/:id/children",
  "POST /api/fee-obligations/:id/payments",
  "POST /api/payments/:id/confirm",
  "POST /api/payments/:id/reject",
  "PUT /api/class-subject-assignments/:id/scores",
  // The report cards a sheet feeds have left the form teacher (sent to the
  // admin, or published) — see cardsLockedReason.
  "POST /api/class-subject-assignments/:id/scores/submit",
  "POST /api/class-subject-assignments/:id/scores/return",
  "POST /api/students",
  "PATCH /api/students/:id",
  "DELETE /api/students/:id",
  "POST /api/students/:id/reissue-credentials",
  "POST /api/students/:id/enrollments",
  "POST /api/results/:id/finalize",
  "POST /api/users",
  "POST /api/admission-enquiries/:id/convert",
  "POST /api/staff",
  "PATCH /api/staff/:id",
  "POST /api/timetable-entries",
  "POST /api/school",
  "DELETE /api/fee-structures/:id",
  // Changing programme/audience/gender after the structure has billed anyone.
  "PATCH /api/fee-structures/:id",
  "PUT /api/classes/:id/results/:termId/ratings",
  "POST /api/academic-sessions/:id/traits",
  "DELETE /api/class-subject-assignments/:id",
  // Changing who takes a subject while one of its sheets is submitted.
  "PUT /api/class-subject-assignments/:id/scholars",
  "PATCH /api/assessment-components/:id",
  "DELETE /api/assessment-components/:id",
  "PATCH /api/grade-bands/:id",
  "PATCH /api/traits/:id",
  "PATCH /api/users/:id/email",
]);

/// Routes whose service layer can throw AppError.paymentRequired(...) — see
/// PaymentRequiredErrorSchema's own comment on why this status is worth
/// documenting explicitly rather than leaving it to fall out of a generic
/// error handler. Kept as its own explicit list for the same reason
/// CONFLICT_ROUTE_KEYS is: "can this route 402" isn't a runtime-visible
/// property of the route itself.
export const PAYMENT_REQUIRED_ROUTE_KEYS: ReadonlySet<string> = new Set([
  "GET /api/results/:studentId/:termId",
  "GET /api/results/:studentId/:termId/class-teacher-signature",
  "GET /api/session-results/:studentId/:academicSessionId",
]);

/// login/refresh are PUBLIC (no requireRole in front to ever produce an
/// ordinary FORBIDDEN) — the two 403s either can throw both come from
/// buildAccessTokenPayload()'s account-provisioning boundary checks
/// (zero roles, or a role missing its linked profile record), never the
/// generic ForbiddenError every guarded route gets.
const ISSUANCE_BOUNDARY_ROUTE_KEYS: ReadonlySet<string> = new Set([
  "POST /api/auth/login",
  "POST /api/auth/refresh",
]);

/// login/refresh are also the only PUBLIC routes (no requireAuth) whose own
/// business logic still 401s — on bad credentials or an invalid/expired/
/// already-used/reused refresh token — independent of the auth middleware
/// every other route's 401 comes from.
const PUBLIC_BUT_CAN_401_ROUTE_KEYS: ReadonlySet<string> = new Set([
  "POST /api/auth/login",
  "POST /api/auth/refresh",
]);

/// Login specifically can also 401 with CREDENTIAL_EXPIRED (correct
/// credentials, but a server-generated password past its validity window)
/// — a second, distinct 401 shape alongside UnauthorizedError, unioned in
/// below rather than replacing it.
const CREDENTIAL_EXPIRY_ROUTE_KEYS: ReadonlySet<string> = new Set(["POST /api/auth/login"]);

function hasPathParam(path: string): boolean {
  return path.includes(":");
}

export interface RequestShape {
  requestBody?: unknown;
  requestParams?: unknown;
  requestQuery?: unknown;
}

/// The standard error responses a route gets, mechanically derived from
/// things already visible on the live route (allowedRoles, guardTypes),
/// its RouteSpec (does it validate a body/params/query), and the one
/// explicit list above that nothing else can derive automatically. Callers
/// merge this with the route's own declared success responses (see
/// generateSpec.ts) — success and error status codes never collide, so a
/// plain object merge is safe.
export function commonErrorResponses(
  route: DiscoveredRoute,
  routeKey: string,
  isPublic: boolean,
  request: RequestShape,
): Record<number, ResponseSpec> {
  const out: Record<number, ResponseSpec> = {};

  const hasRequestSchema =
    request.requestBody !== undefined || request.requestParams !== undefined || request.requestQuery !== undefined;
  if (hasRequestSchema) {
    out[400] = { description: "Validation failed", schema: ValidationErrorSchema };
  }

  if (!isPublic || PUBLIC_BUT_CAN_401_ROUTE_KEYS.has(routeKey)) {
    out[401] = CREDENTIAL_EXPIRY_ROUTE_KEYS.has(routeKey)
      ? {
          description:
            "Missing, invalid, or expired credentials — OR, login only, correct credentials " +
            "presented past their server-generated password's validity window (see CredentialExpiredError).",
          schema: z.union([UnauthorizedErrorSchema, CredentialExpiredErrorSchema]),
        }
      : { description: "Missing, invalid, or expired credentials", schema: UnauthorizedErrorSchema };
  }

  // Every non-public route except GET /api/auth/me and
  // POST /api/auth/change-password can 403 with MUST_CHANGE_PASSWORD —
  // requireAuth enforces it itself (authorization/middleware.ts), before
  // the route's own role/scope guard (if any) ever runs. NO_ROLES_ASSIGNED
  // routes are excluded automatically: login/refresh are both public, so
  // this is always false for them.
  const mustChangePasswordApplies = !isPublic && !MUST_CHANGE_PASSWORD_EXEMPT_ROUTES.has(routeKey);

  if (ISSUANCE_BOUNDARY_ROUTE_KEYS.has(routeKey)) {
    out[403] = {
      description:
        "The account authenticates but holds no roles at all, OR holds a role whose linked " +
        "profile record (Parent/Staff) is missing — see NoRolesAssignedError and " +
        "IncompleteRoleLinkError.",
      schema: z.union([NoRolesAssignedErrorSchema, IncompleteRoleLinkErrorSchema]),
    };
  } else if (route.allowedRoles !== undefined || route.guardTypes.has("scope")) {
    out[403] = mustChangePasswordApplies
      ? {
          description:
            "Not permitted to perform this action, OR the caller's account must change its " +
            "password first (see MustChangePasswordError) — requireAuth enforces the second case " +
            "before this route's own guard ever runs.",
          schema: z.union([ForbiddenErrorSchema, MustChangePasswordErrorSchema]),
        }
      : { description: "Not permitted to perform this action", schema: ForbiddenErrorSchema };
  } else if (mustChangePasswordApplies) {
    out[403] = {
      description: "The caller's account must change its password before continuing",
      schema: MustChangePasswordErrorSchema,
    };
  }

  if (hasPathParam(route.path)) {
    out[404] = { description: "No resource exists at this id", schema: NotFoundErrorSchema };
  }

  if (CONFLICT_ROUTE_KEYS.has(routeKey)) {
    out[409] = { description: "Conflicts with the resource's current state", schema: ConflictErrorSchema };
  }

  if (PAYMENT_REQUIRED_ROUTE_KEYS.has(routeKey)) {
    out[402] = {
      description: "Withheld pending payment of an outstanding fee balance — see schema for details",
      schema: PaymentRequiredErrorSchema,
    };
  }

  return out;
}
