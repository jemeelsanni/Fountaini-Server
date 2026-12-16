import { z } from "zod";
import "./zodSetup.js";
import { registry } from "./registry.js";

/// One Zod schema per shape a route actually returns, hand-written against
/// prisma/schema.prisma and cross-checked against every controller/service
/// in src/modules — not generated from the Prisma models directly (Prisma's
/// own types don't distinguish "raw model" from "model with this specific
/// include", which is the thing that actually varies route to route here).
/// Grouped in the same order as schema.prisma's own section headers.

// ---------------------------------------------------------------------------
// Primitives
// ---------------------------------------------------------------------------

const id = () => z.string().openapi({ description: "cuid" });
const isoDateTime = () => z.string().openapi({ format: "date-time" });
const isoDate = () => z.string().openapi({ format: "date", description: "YYYY-MM-DD, no time component" });
/// Prisma's Decimal fields (scores, money-adjacent academic values — NOT
/// kobo, which is a plain Int) serialize through res.json() as strings, not
/// JSON numbers: Decimal.prototype.toJSON() returns .toString(). Modeling
/// them as z.number() here would document a shape the API never actually
/// sends.
const decimalString = () => z.string().openapi({ description: "Decimal value, serialized as a string" });
const kobo = () => z.number().int().openapi({ description: "Amount in kobo (1/100 of a naira)" });

// ---------------------------------------------------------------------------
// Enums (mirrors every enum in schema.prisma)
// ---------------------------------------------------------------------------

export const RoleSchema = z.enum(["ADMIN", "TEACHER", "PARENT", "STUDENT", "BURSAR"]).openapi("Role");
const StudentStatusSchema = z.enum(["ACTIVE", "GRADUATED", "WITHDRAWN", "INACTIVE"]).openapi("StudentStatus");
const GenderSchema = z.enum(["MALE", "FEMALE"]).openapi("Gender");
const FamilyRelationshipSchema = z
  .enum(["FATHER", "MOTHER", "GUARDIAN", "OTHER"])
  .openapi("FamilyRelationship");
const SubjectTypeSchema = z.enum(["ACADEMIC", "MADRASSAH"]).openapi("SubjectType");
const ProgrammeSchema = z
  .enum(["ACADEMIC", "MADRASSAH"])
  .openapi("Programme", {
    description:
      "Which report card: ACADEMIC (regular class) or MADRASSAH (Weekday Madrasa — the Islamiyyah sheet). " +
      "A student can hold one enrollment, result and set of ratings per programme.",
  });
const EnrollmentStatusSchema = z
  .enum(["ACTIVE", "TRANSFERRED_OUT", "WITHDRAWN", "GRADUATED"])
  .openapi("EnrollmentStatus");
const AssessmentTypeSchema = z.enum(["CA", "EXAM"]).openapi("AssessmentType");
const ScoreStatusSchema = z.enum(["DRAFT", "SUBMITTED"]).openapi("ScoreStatus");
const ResultStatusSchema = z.enum(["DRAFT", "SUBMITTED", "FINALIZED"]).openapi("ResultStatus");
const SessionAverageMethodSchema = z.enum(["SESSION_AVERAGE", "FINAL_TERM_CARRIES"]).openapi("SessionAverageMethod");
const TraitCategorySchema = z
  .enum(["AFFECTIVE", "PSYCHOMOTOR", "EARLY_YEARS"])
  .openapi("TraitCategory", {
    description: "EARLY_YEARS = the Creche/Early Years report checklist, rated 1-4 (the others are 1-5).",
  });
const MadrassahProgressTypeSchema = z
  .enum(["MEMORIZATION", "REVISION", "TAJWEED_ASSESSMENT"])
  .openapi("MadrassahProgressType");
const MadrassahProgressStatusSchema = z
  .enum(["IN_PROGRESS", "COMPLETED", "NEEDS_REVISION"])
  .openapi("MadrassahProgressStatus");
const DayOfWeekSchema = z
  .enum(["MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY"])
  .openapi("DayOfWeek");
const FeeCategorySchema = z.enum(["TUITION", "REGISTRATION", "EXAM", "UNIFORM", "OTHER"]).openapi("FeeCategory");
const FeeObligationStatusSchema = z
  .enum(["PENDING", "PARTIALLY_PAID", "PAID", "WAIVED"])
  .openapi("FeeObligationStatus");
const FeeAudienceSchema = z
  .enum(["ALL", "NEW_STUDENTS", "RETURNING_STUDENTS"])
  .openapi("FeeAudience", {
    description:
      "NEW_STUDENTS = no enrollment in the structure's programme in any earlier session (any status); " +
      "RETURNING_STUDENTS = has one.",
  });
const PaymentMethodSchema = z.enum(["BANK_TRANSFER"]).openapi("PaymentMethod");
const PaymentStatusSchema = z.enum(["PENDING", "CONFIRMED", "REJECTED"]).openapi("PaymentStatus");
const AttendanceSessionStatusSchema = z.enum(["OPEN", "CLOSED"]).openapi("AttendanceSessionStatus");
const AttendanceStatusSchema = z.enum(["PRESENT", "ABSENT", "LATE"]).openapi("AttendanceStatus");
const AttendanceMethodSchema = z.enum(["QR_SCAN", "MANUAL"]).openapi("AttendanceMethod");
const EnquiryStatusSchema = z.enum(["NEW", "CONTACTED", "CONVERTED", "CLOSED"]).openapi("EnquiryStatus");
const NotificationTypeSchema = z
  .enum([
    "FEE_REMINDER",
    "PAYMENT_CONFIRMATION",
    "ACADEMIC",
    "ADMIN_GENERAL",
    "PASSWORD_RESET",
    "CREDENTIALS_ISSUED",
    "EMAIL_CHANGED",
  ])
  .openapi("NotificationType");
const NotificationChannelSchema = z.enum(["SMS", "EMAIL", "WHATSAPP", "IN_APP"]).openapi("NotificationChannel");
const NotificationDeliveryStatusSchema = z
  .enum(["PENDING", "SENT", "FAILED", "DELIVERED"])
  .openapi("NotificationDeliveryStatus");
const NotificationErrorCategorySchema = z
  .enum(["QUOTA_EXCEEDED", "RATE_LIMITED", "INVALID_RECIPIENT", "PROVIDER_ERROR", "UNKNOWN"])
  .openapi("NotificationErrorCategory");

// ---------------------------------------------------------------------------
// School / auth / users
// ---------------------------------------------------------------------------

export const SchoolSchema = z
  .object({
    id: id(),
    name: z.string(),
    address: z.string().nullable(),
    contactEmail: z.string().nullable(),
    contactPhone: z.string().nullable(),
    hasHeadSignature: z.boolean().openapi({
      description:
        "Whether a head-of-school signature is uploaded. The image itself is GET /api/school/signature — " +
        "kept out of this response because it can be megabytes.",
    }),
    createdAt: isoDateTime(),
    updatedAt: isoDateTime(),
  })
  .openapi("School");

export const SchoolContactSchema = z
  .object({
    name: z.string().nullable(),
    address: z.string().nullable(),
    contactPhone: z.string().nullable().openapi({
      description: "As typed on Settings; may hold several numbers, e.g. \"0810 011 9066, 0806 171 4270\".",
    }),
    contactEmail: z.string().nullable(),
  })
  .openapi("SchoolContact");

export const HeadSignatureSchema = z
  .object({
    headSignature: z.string().nullable().openapi({
      description:
        "The head of school's signature for report cards, as a data URL " +
        "(data:image/png|jpeg|webp;base64,…), at most 2 MB decoded. Null until uploaded.",
    }),
  })
  .openapi("HeadSignature");

export const StaffSignatureSchema = z
  .object({
    signature: z.string().nullable().openapi({
      description:
        "The caller's own signature for report cards, as a data URL " +
        "(data:image/png|jpeg|webp;base64,…), at most 2 MB decoded. Null until uploaded.",
    }),
  })
  .openapi("StaffSignature");

export const StaffSignatureStatusSchema = z
  .object({ id: id().openapi({ description: "The caller's staff id" }), hasSignature: z.boolean() })
  .openapi("StaffSignatureStatus");

export const ClassTeacherSignatureSchema = z
  .object({
    name: z.string().nullable().openapi({ description: "The form teacher who submitted the result." }),
    signature: z.string().nullable().openapi({ description: "Their signature data URL, or null if they never uploaded one." }),
    signedAt: z.string().nullable().openapi({ description: "When they submitted the result (ISO time)." }),
  })
  .openapi("ClassTeacherSignature");

/// The school header printed on every ID card — null until the school
/// record is configured (see id-cards.service.ts).
const IdCardSchoolSchema = z
  .object({
    name: z.string(),
    address: z.string().nullable(),
    contactPhone: z.string().nullable(),
    contactEmail: z.string().nullable(),
  })
  .nullable()
  .openapi("IdCardSchool");

export const StudentIdCardSchema = z
  .object({
    id: id(),
    admissionNumber: z.string(),
    firstName: z.string(),
    lastName: z.string(),
    otherNames: z.string().nullable(),
    fullName: z.string(),
    gender: GenderSchema.nullable(),
    dateOfBirth: isoDateTime().nullable(),
    registeredAt: isoDateTime().openapi({ description: "The student's admissionDate" }),
    status: StudentStatusSchema,
    class: z.object({ id: id(), name: z.string() }).nullable(),
    academicSession: z.object({ id: id(), name: z.string() }).nullable(),
    qrCode: z
      .object({ code: z.string(), version: z.number().int(), issuedAt: isoDateTime() })
      .nullable()
      .openapi({ description: "The active QR code — null until one is issued via POST /api/students/:id/qr-code/rotate" }),
    school: IdCardSchoolSchema,
  })
  .openapi("StudentIdCard");

export const StaffIdCardSchema = z
  .object({
    id: id(),
    staffNumber: z.string(),
    firstName: z.string(),
    lastName: z.string(),
    otherNames: z.string().nullable(),
    fullName: z.string(),
    department: z.string().nullable(),
    roles: z.array(RoleSchema),
    email: z.string().nullable(),
    phone: z.string().nullable(),
    employmentDate: isoDateTime().nullable(),
    registeredAt: isoDateTime().openapi({ description: "When the staff record was created" }),
    isActive: z.boolean(),
    school: IdCardSchoolSchema,
  })
  .openapi("StaffIdCard");

/// The standard User shape (passwordHash/phone/updatedAt never sent). See
/// users.service.ts's userListSelect + flattenRoles(). GET
/// /api/users/pending-activation returns a different, narrower shape
/// instead — PendingActivationUserSchema, below — since it's an onboarding
/// chase list, not a per-account detail view.
export const UserSummarySchema = z
  .object({
    id: id(),
    loginId: z.string().openapi({
      description:
        "What this account actually signs in with — an admission/staff number for a " +
        "Student/Staff-linked user, otherwise their email.",
    }),
    email: z.string().nullable(),
    mustChangePassword: z.boolean().openapi({
      description: "True until this account changes its (admin-generated) password for the first time.",
    }),
    roles: z.array(RoleSchema),
    isActive: z.boolean(),
    createdAt: isoDateTime(),
    lastLoginAt: isoDateTime().nullable(),
  })
  .openapi("UserSummary");

/// GET /api/users/pending-activation's row shape — accounts still on
/// mustChangePassword: true, paired with the latest CREDENTIALS_ISSUED
/// email's delivery status. See listPendingActivation (users.service.ts).
export const PendingActivationUserSchema = z
  .object({
    id: id(),
    loginId: z.string(),
    email: z.string().nullable(),
    roles: z.array(RoleSchema),
    createdAt: isoDateTime(),
    latestCredentialDeliveryStatus: NotificationDeliveryStatusSchema.nullable().openapi({
      description: "null = no CREDENTIALS_ISSUED email was ever recorded for this account at all.",
    }),
    latestCredentialDeliveryError: z.string().nullable(),
    latestCredentialDeliveryErrorCategory: NotificationErrorCategorySchema.nullable(),
    credentialExpired: z.boolean().openapi({
      description:
        "True once this account's server-generated password has outlived PASSWORD_TEMP_EXPIRY_DAYS " +
        "(7) unused — login() rejects it outright at that point (CREDENTIAL_EXPIRED), distinct from " +
        "simply not having signed in yet.",
    }),
  })
  .openapi("PendingActivationUser");

/// POST /api/users/:id/reissue-credentials and
/// POST /api/students/:id/reissue-credentials's shared result shape —
/// temporaryPassword is present ONLY for a student-linked account with
/// nowhere left to deliver to (see reissueCredentialsForUser,
/// users.service.ts); for staff/parent/bare accounts, which always have
/// their own email, it's never present — delivery happens by notification
/// instead.
export const ReissueCredentialsResultSchema = z
  .object({
    id: id(),
    temporaryPassword: z.string().optional().openapi({
      description:
        "Present only when a student-linked account has no primary-contact parent with an email on " +
        "file to deliver to — the one-time generated password, for a paper hand-over. Absent whenever " +
        "a notification was sent instead.",
    }),
  })
  .openapi("ReissueCredentialsResult");

/// PATCH /api/users/:id/email's result shape — ReissueCredentialsResult
/// plus the new address, since this route's whole point is changing it
/// (useful in the audit trail's afterData, not just the live response).
export const UpdateUserEmailResultSchema = ReissueCredentialsResultSchema.extend({
  email: z.string(),
}).openapi("UpdateUserEmailResult");

export const StaffSchema = z
  .object({
    id: id(),
    userId: id(),
    staffNumber: z.string(),
    firstName: z.string(),
    lastName: z.string(),
    otherNames: z.string().nullable(),
    department: z.string().nullable(),
    employmentDate: isoDateTime().nullable(),
    isActive: z.boolean(),
    createdAt: isoDateTime(),
    updatedAt: isoDateTime(),
  })
  .openapi("Staff");

/// staff.service.ts's listStaff()/getStaffById() shape — createStaff()
/// deliberately returns plain StaffSchema instead, with no `user` field.
export const StaffWithUserSchema = StaffSchema.extend({
  user: z.object({ email: z.string().nullable(), roles: z.array(RoleSchema) }),
}).openapi("StaffWithUser");

export const ParentSchema = z
  .object({
    id: id(),
    userId: id(),
    firstName: z.string(),
    lastName: z.string(),
    phone: z.string().nullable(),
    alternatePhone: z.string().nullable(),
    address: z.string().nullable(),
    email: z.string().nullable().openapi({ description: "The parent's login email, from their User account" }),
    deletedAt: isoDateTime().nullable(),
    createdAt: isoDateTime(),
    updatedAt: isoDateTime(),
  })
  .openapi("Parent");

export const DeletedParentSchema = ParentSchema.extend({
  deletedAt: isoDateTime(),
  purgeAt: isoDateTime(),
}).openapi("DeletedParent");

export const StudentSchema = z
  .object({
    id: id(),
    admissionNumber: z.string(),
    userId: id().nullable(),
    firstName: z.string(),
    lastName: z.string(),
    otherNames: z.string().nullable(),
    dateOfBirth: isoDateTime().nullable(),
    gender: GenderSchema.nullable(),
    admissionDate: isoDateTime(),
    status: StudentStatusSchema,
    deletedAt: isoDateTime().nullable(),
    createdAt: isoDateTime(),
    updatedAt: isoDateTime(),
  })
  .openapi("Student");

/// POST /api/students and PATCH /api/students/:id (issueLogin: true) both
/// return this shape — temporaryPassword is present ONLY when a login was
/// just issued and there was nowhere to deliver it (no email of the
/// student's own, no linked parent with one either): see the report,
/// Section C. Whenever a real destination exists, credentials are
/// delivered by notification instead and this field is absent.
export const StudentWithOptionalTemporaryPasswordSchema = StudentSchema.extend({
  temporaryPassword: z.string().optional().openapi({
    description:
      "Present only when issueLogin created a login with no delivery destination (no own email, " +
      "no linked parent with one) — the one-time generated password, returned so an admin can hand " +
      "it over on paper. Absent whenever a notification was sent instead.",
  }),
}).openapi("StudentWithOptionalTemporaryPassword");

/// GET /api/students/search's minimal projection — deliberately NOT
/// StudentSchema: no dateOfBirth, no gender, no userId, and className
/// (resolved via the student's current-session Enrollment, null if they
/// have none) replaces the fields this picker doesn't need. See
/// students.service.ts's searchStudents for the query contract.
export const StudentSearchResultSchema = z
  .object({
    id: id(),
    admissionNumber: z.string(),
    firstName: z.string(),
    lastName: z.string(),
    otherNames: z.string().nullable(),
    status: StudentStatusSchema,
    className: z.string().nullable().openapi({
      description: "The student's class for the current academic session, or null if not enrolled this session.",
    }),
  })
  .openapi("StudentSearchResult");

export const StudentParentSchema = z
  .object({
    id: id(),
    studentId: id(),
    parentId: id(),
    relationship: FamilyRelationshipSchema,
    isPrimaryContact: z.boolean(),
    createdAt: isoDateTime(),
  })
  .openapi("StudentParent");

export const StudentParentWithStudentSchema = StudentParentSchema.extend({
  student: StudentSchema,
}).openapi("StudentParentWithStudent");

/// GET /api/students/:id/parents — the mirror of GET /api/parents/:id/children
/// (StudentParentWithStudentSchema above), nesting the parent side instead
/// of the student side.
export const StudentParentWithParentSchema = StudentParentSchema.extend({
  parent: ParentSchema,
}).openapi("StudentParentWithParent");

// ---------------------------------------------------------------------------
// Academic structure
// ---------------------------------------------------------------------------

export const AcademicSessionSchema = z
  .object({
    id: id(),
    name: z.string(),
    startDate: isoDateTime(),
    endDate: isoDateTime(),
    isCurrent: z.boolean(),
    createdAt: isoDateTime(),
    updatedAt: isoDateTime(),
  })
  .openapi("AcademicSession");

export const TermSchema = z
  .object({
    id: id(),
    academicSessionId: id(),
    name: z.string(),
    order: z.number().int(),
    startDate: isoDateTime(),
    endDate: isoDateTime(),
    isCurrent: z.boolean(),
    createdAt: isoDateTime(),
  })
  .openapi("Term");

export const ClassSchema = z
  .object({
    id: id(),
    gradeName: z.string(),
    arm: z.string().nullable(),
    order: z.number().int(),
    programme: ProgrammeSchema,
    category: z.enum(["EARLY_YEARS", "BASIC", "SECONDARY"]).nullable().openapi("ClassCategory", {
      description:
        "Early Years, Basic 1-5 or Secondary; null on a Weekday Islamiyyah group. EARLY_YEARS classes are " +
        "reported on the star checklist, not CA/exam scores.",
    }),
    isActive: z.boolean().openapi({
      description:
        "false = disabled: keeps its students, scores and fees but takes no new enrollments, transfers or " +
        "subject assignments.",
    }),
    createdAt: isoDateTime(),
  })
  .openapi("Class");

export const SubjectSchema = z
  .object({
    id: id(),
    name: z.string(),
    code: z.string(),
    type: SubjectTypeSchema,
    isActive: z.boolean().openapi({
      description: "false = disabled: keeps its scores and results but can't be assigned to a class again.",
    }),
    arabicName: z.string().nullable().openapi({
      description: "Printed on the Islamiyyah report sheet in place of name; null prints name.",
    }),
    reportOrder: z.number().int().nullable().openapi({
      description: "Print position on the Islamiyyah report sheet, lowest first; null prints after, by name.",
    }),
    createdAt: isoDateTime(),
  })
  .openapi("Subject");

export const SubjectTemplateSubjectSchema = z
  .object({
    subjectId: id(),
    optional: z.boolean(),
    subject: SubjectSchema,
  })
  .openapi("SubjectTemplateSubject");

export const SubjectTemplateSchema = z
  .object({
    id: id(),
    name: z.string(),
    description: z.string().nullable(),
    category: z
      .enum(["EARLY_YEARS", "BASIC", "SECONDARY"])
      .nullable()
      .openapi({ description: "Which classes the template is for; null for a Weekday Islamiyyah template." }),
    subjects: z.array(SubjectTemplateSubjectSchema).openapi({ description: "Sorted by template order" }),
    createdAt: isoDateTime(),
    updatedAt: isoDateTime(),
  })
  .openapi("SubjectTemplate");

export const ClassSubjectAssignmentSchema = z
  .object({
    id: id(),
    classId: id(),
    subjectId: id(),
    teacherId: id(),
    academicSessionId: id(),
    optional: z.boolean().openapi({
      description: "Taken only by the scholars listed for it, not the whole class.",
    }),
    createdAt: isoDateTime(),
  })
  .openapi("ClassSubjectAssignment");

export const ClassSubjectAssignmentWithRelationsSchema = ClassSubjectAssignmentSchema.extend({
  class: ClassSchema,
  subject: SubjectSchema,
  teacher: StaffSchema,
  academicSession: AcademicSessionSchema,
  studentIds: z.array(id()).openapi({ description: "Who takes an optional subject; empty when it isn't optional." }),
}).openapi("ClassSubjectAssignmentWithRelations");

export const ClassSubjectScholarsSchema = z
  .object({ optional: z.boolean(), studentIds: z.array(id()) })
  .openapi("ClassSubjectScholars");

export const ClassFormTeacherSchema = z
  .object({
    id: id(),
    classId: id(),
    teacherId: id(),
    academicSessionId: id(),
    createdAt: isoDateTime(),
  })
  .openapi("ClassFormTeacher");

export const ClassFormTeacherWithRelationsSchema = ClassFormTeacherSchema.extend({
  class: ClassSchema,
  teacher: StaffSchema,
  academicSession: AcademicSessionSchema,
}).openapi("ClassFormTeacherWithRelations");

export const EnrollmentSchema = z
  .object({
    id: id(),
    studentId: id(),
    classId: id(),
    academicSessionId: id(),
    status: EnrollmentStatusSchema,
    programme: ProgrammeSchema,
    enrolledAt: isoDateTime(),
    closedAt: isoDateTime().nullable().openapi({
      description: "Set together with closedByUserId when status moves off ACTIVE",
    }),
    closedByUserId: id().nullable(),
    createdAt: isoDateTime(),
  })
  .openapi("Enrollment");

export const EnrollmentWithRelationsSchema = EnrollmentSchema.extend({
  class: ClassSchema,
  academicSession: AcademicSessionSchema,
}).openapi("EnrollmentWithRelations");

export const EnrollmentWithStudentSchema = z
  .object({
    student: StudentSchema,
    enrollment: EnrollmentSchema,
  })
  .openapi("EnrollmentWithStudent");

export const BulkStudentStatusResultSchema = z
  .object({
    updated: z.array(id()),
    failed: z.array(z.object({ id: id(), message: z.string() })),
  })
  .openapi("BulkStudentStatusResult");

// ---------------------------------------------------------------------------
// Grading configuration, scores, results
// ---------------------------------------------------------------------------

export const AssessmentComponentSchema = z
  .object({
    id: id(),
    academicSessionId: id(),
    code: z.string(),
    name: z.string(),
    type: AssessmentTypeSchema,
    maxScore: decimalString(),
    order: z.number().int(),
    createdAt: isoDateTime(),
    // Present only on PATCH /api/assessment-components/:id, and only when
    // the edit leaves the session's components no longer summing to 100 —
    // see that route's own summary.
    warning: z.string().optional(),
  })
  .openapi("AssessmentComponent");

export const ScoreSchema = z
  .object({
    id: id(),
    studentId: id(),
    classSubjectAssignmentId: id(),
    termId: id(),
    assessmentComponentId: id(),
    rawScore: decimalString(),
    status: ScoreStatusSchema,
    enteredByUserId: id(),
    enteredAt: isoDateTime(),
    updatedByUserId: id().nullable(),
    updatedAt: isoDateTime(),
  })
  .openapi("Score");

/// GET /api/class-subject-assignments/:id/scores's per-student, per-
/// component shape — rawScore is null wherever nothing's been entered yet,
/// which is the whole point of this endpoint (it's how the entry sheet UI
/// knows which cells are still blank).
export const ScoreSheetEntrySchema = z
  .object({
    assessmentComponentId: id(),
    code: z.string(),
    maxScore: decimalString(),
    rawScore: decimalString().nullable(),
  })
  .openapi("ScoreSheetEntry");

export const ScoreSheetStudentSchema = z
  .object({
    studentId: id(),
    firstName: z.string(),
    lastName: z.string(),
    admissionNumber: z.string(),
    scores: z.array(ScoreSheetEntrySchema),
  })
  .openapi("ScoreSheetStudent");

export const ScoreSheetSchema = z
  .object({
    status: ScoreStatusSchema.openapi({
      description: "SUBMITTED once any score in this sheet has been submitted — submission is all-or-nothing",
    }),
    students: z.array(ScoreSheetStudentSchema),
  })
  .openapi("ScoreSheet");

/// GET /api/classes/:id/score-sheets/:termId — one row per subject sheet
/// feeding the class's report card: the form teacher's checklist of what
/// subject teachers have submitted to them.
export const ClassScoreSheetSchema = z
  .object({
    classSubjectAssignmentId: id(),
    subject: z.object({ id: id(), name: z.string(), code: z.string(), type: SubjectTypeSchema }),
    programme: ProgrammeSchema.openapi({ description: "The report card this subject's marks count towards" }),
    teacher: z.object({ id: id(), firstName: z.string(), lastName: z.string() }),
    status: z.enum(["NOT_STARTED", "DRAFT", "SUBMITTED"]).openapi({
      description:
        "NOT_STARTED: no marks entered. DRAFT: the subject teacher is still working on it. SUBMITTED: " +
        "handed to the form teacher for review.",
    }),
    enteredCount: z.number().int(),
    expectedCount: z.number().int().openapi({ description: "Enrolled students × assessment components" }),
    submittedAt: isoDateTime().nullable(),
  })
  .openapi("ClassScoreSheet");

export const PrincipalCommentTemplateSchema = z
  .object({
    id: id(),
    minAverage: decimalString(),
    maxAverage: decimalString(),
    comment: z.string(),
    order: z.number().int(),
    createdAt: isoDateTime(),
    updatedAt: isoDateTime(),
  })
  .openapi("PrincipalCommentTemplate");

export const GradeBandSchema = z
  .object({
    id: id(),
    gradingScaleId: id(),
    grade: z.string(),
    minScore: decimalString(),
    maxScore: decimalString(),
    remark: z.string().nullable(),
    gradePoint: decimalString().nullable(),
    // Present only on POST .../bands and PATCH /api/grade-bands/:id, and
    // only when the scale's bands (after this write) leave a gap in 0-100 —
    // see those routes' own summaries.
    warning: z.string().optional(),
  })
  .openapi("GradeBand");

export const GradingScaleSchema = z
  .object({
    id: id(),
    academicSessionId: id(),
    sessionAverageMethod: SessionAverageMethodSchema,
    createdAt: isoDateTime(),
  })
  .openapi("GradingScale");

export const GradingScaleWithBandsSchema = GradingScaleSchema.extend({
  bands: z.array(GradeBandSchema),
}).openapi("GradingScaleWithBands");

export const GradingScaleWithBandsAndWarningSchema = GradingScaleWithBandsSchema.extend({
  // Present only when the saved bands leave part of 0-100 uncovered — see
  // PUT /api/grading-scales/:id/bands.
  warning: z.string().optional(),
}).openapi("GradingScaleWithBandsAndWarning");

export const SubjectResultSchema = z
  .object({
    id: id(),
    studentId: id(),
    classSubjectAssignmentId: id(),
    termId: id(),
    totalScore: decimalString(),
    maxScore: decimalString().nullable().openapi({
      description:
        "Snapshotted at compute time from the sum of that session's assessment components — never " +
        "recomputed on read, so a later component edit doesn't change an already-computed result. Null " +
        "only for a pre-existing row backfilled from a session that had zero components configured.",
    }),
    grade: z.string().nullable(),
    gradePoint: decimalString().nullable(),
    remark: z.string().nullable(),
    status: ScoreStatusSchema,
    submittedByUserId: id().nullable(),
    submittedAt: isoDateTime().nullable(),
    computedAt: isoDateTime(),
  })
  .openapi("SubjectResult");

/// One assessment component's mark behind a SubjectResult — every
/// component configured for the session, rawScore null where none was
/// recorded, so a report sheet's CA/Exam columns line up.
export const SubjectResultComponentSchema = z
  .object({
    assessmentComponentId: id(),
    code: z.string(),
    name: z.string(),
    type: AssessmentTypeSchema,
    maxScore: decimalString(),
    rawScore: decimalString().nullable(),
    order: z.number().int(),
  })
  .openapi("SubjectResultComponent");

export const SubjectResultWithRelationsSchema = SubjectResultSchema.extend({
  classSubjectAssignment: ClassSubjectAssignmentSchema.extend({ subject: SubjectSchema, class: ClassSchema }),
  term: TermSchema,
  components: z.array(SubjectResultComponentSchema).openapi({ description: "Sorted by order" }),
  classHighest: z.number().nullable().openapi({
    description: "Highest SUBMITTED total on this subject sheet (same assignment + term) across the class.",
  }),
  classAverage: z.number().nullable().openapi({ description: "Mean SUBMITTED total on this subject sheet, 2 dp." }),
  classLowest: z.number().nullable().openapi({ description: "Lowest SUBMITTED total on this subject sheet." }),
}).openapi("SubjectResultWithRelations");

export const ResultSchema = z
  .object({
    id: id(),
    studentId: id(),
    enrollmentId: id(),
    termId: id(),
    status: ResultStatusSchema,
    programme: ProgrammeSchema,
    totalScore: decimalString().nullable(),
    averageScore: decimalString().nullable(),
    position: z.number().int().nullable().openapi({
      description:
        "Class-relative rank, snapshotted once every actively-enrolled student in this class+term is " +
        "FINALIZED (ties share a position, the next position skips: 1, 2, 2, 4). Null until then — a " +
        "class that never reaches 100% finalized stays null for everyone in it unless an admin runs " +
        "POST /classes/:id/results/:termId/rank.",
    }),
    outOf: z.number().int().nullable(),
    daysPresent: z.number().int().nullable().openapi({
      description:
        "PRESENT+LATE days, CLOSED sessions only. FINALIZED: snapshotted at finalize time, never recomputed. " +
        "Any other status: the live count so far.",
    }),
    daysSchoolOpened: z.number().int().nullable().openapi({
      description:
        "Count of CLOSED AttendanceSessions. FINALIZED: snapshotted at finalize time, never recomputed. " +
        "Any other status: the live count so far.",
    }),
    daysAbsent: z.number().int().nullable().openapi({
      description: "daysSchoolOpened − daysPresent. Derived, never stored.",
    }),
    attendancePercentage: z.number().nullable().openapi({
      description:
        "daysPresent ÷ daysSchoolOpened × 100, one decimal place (e.g. 92.5). Null when no day has been " +
        "closed yet. Derived, never stored.",
    }),
    classTeacherComment: z.string().nullable(),
    principalComment: z.string().nullable(),
    weightKg: decimalString().nullable().openapi({ description: "Early Years report only" }),
    heightCm: decimalString().nullable().openapi({ description: "Early Years report only" }),
    areasOfReinforcement: z.string().nullable().openapi({ description: "Early Years report only" }),
    submittedByUserId: id().nullable(),
    submittedAt: isoDateTime().nullable(),
    finalizedByUserId: id().nullable(),
    finalizedAt: isoDateTime().nullable(),
    feeWithholdingReleased: z.boolean().openapi({
      description: "Set by POST /results/:id/release-withholding — an ADMIN override, per term.",
    }),
    createdAt: isoDateTime(),
    updatedAt: isoDateTime(),
  })
  .openapi("Result");

const ResultStatusCountsSchema = z.object({
  draft: z.number().int(),
  submitted: z.number().int().openapi({ description: "Awaiting release — what finalize-all would publish" }),
  finalized: z.number().int(),
});

export const TermResultsSummarySchema = z
  .object({
    termId: id(),
    classes: z
      .array(
        ResultStatusCountsSchema.extend({
          classId: id(),
          gradeName: z.string(),
          arm: z.string().nullable(),
          programme: ProgrammeSchema,
        }),
      )
      .openapi({ description: "Only classes with results this term, in class order" }),
    totals: ResultStatusCountsSchema,
  })
  .openapi("TermResultsSummary");

export const FinalizeAllResultSchema = z
  .object({
    finalized: z.number().int(),
    skippedDraft: z.number().int().openapi({ description: "DRAFT results left alone — not yet submitted" }),
    failed: z.array(z.object({ resultId: id(), studentName: z.string(), message: z.string() })),
    classes: z.array(z.object({ classId: id(), finalized: z.number().int() })),
  })
  .openapi("FinalizeAllResult");

export const ResultWithStudentSchema = ResultSchema.extend({
  student: StudentSchema,
}).openapi("ResultWithStudent");

export const TraitSchema = z
  .object({
    id: id(),
    academicSessionId: id(),
    category: TraitCategorySchema,
    name: z.string(),
    section: z.string().nullable().openapi({
      description: "The heading an EARLY_YEARS item prints under (e.g. \"Literacy\"); null otherwise.",
    }),
    order: z.number().int(),
    isActive: z.boolean().openapi({
      description: "False once deactivated (POST .../traits/:id/deactivate) — can no longer be rated " +
        "against, but ratings already recorded against it are untouched.",
    }),
    createdAt: isoDateTime(),
  })
  .openapi("Trait");

export const RatingScaleLevelSchema = z
  .object({ value: z.number().int(), label: z.string() })
  .openapi("RatingScaleLevel");

export const EarlyYearsGradeSchema = z
  .object({
    value: z.number().int().openapi({ description: "What a rating stores for this grade (A = 4 … D = 1)." }),
    letter: z.string().openapi({ example: "A" }),
    label: z.string().openapi({ example: "Always meets or exceeds target" }),
  })
  .openapi("EarlyYearsGrade");

export const RatingSchema = z
  .object({
    id: id(),
    studentId: id(),
    termId: id(),
    traitId: id(),
    programme: ProgrammeSchema,
    value: z.number().int(),
    note: z.string().nullable().openapi({
      description: "An EARLY_YEARS item's fill-in blanks, \"|\"-separated when there are several.",
    }),
    enteredByUserId: id(),
    enteredAt: isoDateTime(),
    updatedByUserId: id().nullable(),
    updatedAt: isoDateTime(),
  })
  .openapi("Rating");

export const RatingWithTraitSchema = RatingSchema.omit({ traitId: true })
  .extend({
    trait: z.object({
      id: id(),
      category: TraitCategorySchema,
      name: z.string(),
      section: z.string().nullable(),
      order: z.number().int(),
    }),
  })
  .openapi("RatingWithTrait");

/// GET /api/results/:studentId/:termId's actual shape — a plain Result plus
/// this term's affective/psychomotor ratings, ordered category then order
/// (so a client can render the two blocks directly without re-sorting).
export const ResultWithRatingsSchema = ResultSchema.extend({
  nextTermFeesKobo: kobo().nullable().openapi({
    description:
      "The report sheet's \"Fees for next term\": still owed on the student's fees for the term after this " +
      "one (plus the next session's session-wide fees when that term opens a new session), this card's " +
      "programme only. Null when there's no next term or nothing has been billed for it yet.",
  }),
  subjectNames: z.array(z.string()).openapi({
    description:
      "The subjects this card covers in the student's class this session. The Early Years sheet prints a " +
      "checklist section for each, graded or not.",
  }),
  ratings: z.array(RatingWithTraitSchema),
}).openapi("ResultWithRatings");

/// GET /api/students/:id/results — a cross-term list, so each entry needs
/// enough of its term/session to be identified without a second round-trip
/// (bare termId alone isn't enough once results span multiple terms). Kept
/// deliberately minimal rather than nesting the full Term/AcademicSession
/// resources: {id, name} for the session, plus {id, name, order} for the
/// term (order is what the list is actually sorted by, alongside the
/// session's startDate — neither startDate nor endDate is exposed here,
/// since nothing in this list view needs them).
export const ResultWithTermSchema = ResultSchema.extend({
  term: z.object({ id: id(), name: z.string(), order: z.number().int() }),
  session: z.object({ id: id(), name: z.string() }),
}).openapi("ResultWithTerm");

/// The withheld-marker shape a PARENT/STUDENT caller sees in place of a
/// normal ResultWithTerm row in the cross-term list, for a FINALIZED term
/// they'd otherwise see but whose fee balance is outstanding — see
/// PaymentRequiredError for the single-result-read equivalent (a 402
/// instead, since there's only one row to withhold there). Distinguishable
/// from a normal row by `status: "WITHHELD"`, a value ResultStatusSchema
/// never produces.
export const WithheldResultListItemSchema = z
  .object({
    termId: id(),
    programme: ProgrammeSchema,
    term: z.object({ id: id(), name: z.string(), order: z.number().int() }),
    session: z.object({ id: id(), name: z.string() }),
    status: z.literal("WITHHELD"),
    outstandingKobo: z.number().int(),
    feeObligationIds: z.array(id()),
  })
  .openapi("WithheldResultListItem");

export const ResultListItemSchema = z
  .union([ResultWithTermSchema, WithheldResultListItemSchema])
  .openapi("ResultListItem");

/// GET /api/results/me — one entry per student the caller may see results
/// for (themselves, and/or each linked child).
export const MyStudentResultsSchema = z
  .object({
    student: z.object({
      id: id(),
      admissionNumber: z.string(),
      firstName: z.string(),
      lastName: z.string(),
      otherNames: z.string().nullable(),
    }),
    results: z.array(ResultListItemSchema),
  })
  .openapi("MyStudentResults");

export const SessionSubjectAverageSchema = z
  .object({
    id: id(),
    sessionResultId: id(),
    subjectId: id(),
    averageScore: decimalString(),
    termsCounted: z.number().int().openapi({
      description:
        "How many of the session's terms actually fed this subject's average (display-only — under " +
        "FINAL_TERM_CARRIES this is always 1, the carried-forward term).",
    }),
  })
  .openapi("SessionSubjectAverage");

export const SessionSubjectAverageWithSubjectSchema = SessionSubjectAverageSchema.extend({
  subject: SubjectSchema,
}).openapi("SessionSubjectAverageWithSubject");

export const SessionResultSchema = z
  .object({
    id: id(),
    studentId: id(),
    enrollmentId: id(),
    academicSessionId: id(),
    status: ResultStatusSchema,
    programme: ProgrammeSchema,
    averageScore: decimalString().nullable().openapi({
      description: "Mean of subjectAverages' per-subject averages — never computed independently of them.",
    }),
    position: z.number().int().nullable(),
    outOf: z.number().int().nullable(),
    finalizedByUserId: id().nullable(),
    finalizedAt: isoDateTime().nullable(),
    createdAt: isoDateTime(),
  })
  .openapi("SessionResult");

export const SessionResultWithSubjectAveragesSchema = SessionResultSchema.extend({
  subjectAverages: z.array(SessionSubjectAverageWithSubjectSchema),
}).openapi("SessionResultWithSubjectAverages");

// ---------------------------------------------------------------------------
// Madrassah / Qur'an progress
// ---------------------------------------------------------------------------

export const SurahSchema = z
  .object({
    id: id(),
    number: z.number().int(),
    name: z.string(),
    englishName: z.string().nullable(),
    totalAyahs: z.number().int(),
  })
  .openapi("Surah");

export const MadrassahProgressSchema = z
  .object({
    id: id(),
    studentId: id(),
    staffId: id(),
    academicSessionId: id(),
    termId: id(),
    surahId: id().nullable(),
    ayahFrom: z.number().int().nullable(),
    ayahTo: z.number().int().nullable(),
    juzNumber: z.number().int().nullable(),
    progressType: MadrassahProgressTypeSchema,
    status: MadrassahProgressStatusSchema,
    tajweedNotes: z.string().nullable(),
    generalNotes: z.string().nullable(),
    recordedAt: isoDateTime(),
  })
  .openapi("MadrassahProgress");

export const MadrassahProgressWithRelationsSchema = MadrassahProgressSchema.extend({
  surah: SurahSchema.nullable(),
  // Deliberately NOT the full Staff shape — listProgressForStudent() selects
  // only these two fields.
  staff: z.object({ firstName: z.string(), lastName: z.string() }),
  term: TermSchema,
}).openapi("MadrassahProgressWithRelations");

// ---------------------------------------------------------------------------
// Timetable
// ---------------------------------------------------------------------------

export const TimeSlotSchema = z
  .object({
    id: id(),
    name: z.string(),
    startTime: z.string().openapi({ description: "HH:mm, no calendar date attached" }),
    endTime: z.string().openapi({ description: "HH:mm" }),
    order: z.number().int(),
  })
  .openapi("TimeSlot");

export const TimetableEntrySchema = z
  .object({
    id: id(),
    classSubjectAssignmentId: id(),
    classId: id(),
    teacherId: id(),
    academicSessionId: id(),
    timeSlotId: id(),
    dayOfWeek: DayOfWeekSchema,
    createdAt: isoDateTime(),
  })
  .openapi("TimetableEntry");

/// GET /api/classes/:id/timetable's shape — includes `teacher` since the
/// class is already known from the URL and the caller needs to know who
/// teaches each slot.
export const TimetableEntryForClassViewSchema = TimetableEntrySchema.extend({
  classSubjectAssignment: ClassSubjectAssignmentSchema.extend({ subject: SubjectSchema }),
  timeSlot: TimeSlotSchema,
  teacher: StaffSchema,
}).openapi("TimetableEntryForClassView");

/// GET /api/staff/:id/timetable's shape — no `teacher` field (the teacher
/// is already known from the URL), but does include `class` since that's
/// what varies entry to entry from this angle.
export const TimetableEntryForStaffViewSchema = TimetableEntrySchema.extend({
  classSubjectAssignment: ClassSubjectAssignmentSchema.extend({ subject: SubjectSchema, class: ClassSchema }),
  timeSlot: TimeSlotSchema,
}).openapi("TimetableEntryForStaffView");

// ---------------------------------------------------------------------------
// Fees & payments (money fields are Int kobo, never Decimal)
// ---------------------------------------------------------------------------

export const FeeStructureSchema = z
  .object({
    id: id(),
    name: z.string(),
    category: FeeCategorySchema,
    classId: id().nullable().openapi({ description: "Targets one class. Mutually exclusive with gradeName." }),
    gradeName: z.string().nullable().openapi({
      description:
        "Targets every class at this grade level, resolved fresh each time obligations are generated " +
        "(so a class added later is still covered). Mutually exclusive with classId.",
    }),
    academicSessionId: id(),
    termId: id().nullable().openapi({ description: "null = session-wide, not tied to one term" }),
    amountKobo: kobo(),
    programme: ProgrammeSchema.openapi({
      description: "Only enrollments in this programme are billed (a Madrasa-only student never gets an ACADEMIC fee).",
    }),
    audience: FeeAudienceSchema,
    gender: GenderSchema.nullable().openapi({
      description: "null = everyone. A gendered fee skips students whose gender isn't recorded.",
    }),
    isActive: z.boolean(),
    createdAt: isoDateTime(),
  })
  .openapi("FeeStructure");

export const PaymentSchema = z
  .object({
    id: id(),
    feeObligationId: id(),
    amountKobo: kobo(),
    method: PaymentMethodSchema,
    bankReference: z.string().nullable(),
    paymentDate: isoDateTime(),
    status: PaymentStatusSchema,
    recordedByUserId: id(),
    confirmedByUserId: id().nullable(),
    confirmedAt: isoDateTime().nullable(),
    notes: z.string().nullable(),
    createdAt: isoDateTime(),
    updatedAt: isoDateTime(),
  })
  .openapi("Payment");

export const ReceiptSchema = z
  .object({
    id: id(),
    paymentId: id(),
    receiptNumber: z.string(),
    issuedByUserId: id(),
    issuedAt: isoDateTime(),
  })
  .openapi("Receipt");

export const PaymentWithRelationsSchema = PaymentSchema.extend({
  feeObligation: z.object({
    id: id(),
    studentId: id(),
    feeStructureId: id(),
    academicSessionId: id(),
    termId: id().nullable(),
    amountDueKobo: kobo(),
    dueDate: isoDateTime().nullable(),
    status: FeeObligationStatusSchema,
    createdByUserId: id(),
    createdAt: isoDateTime(),
    updatedAt: isoDateTime(),
    feeStructure: FeeStructureSchema,
  }),
  receipt: ReceiptSchema.nullable(),
}).openapi("PaymentWithRelations");

export const FeeObligationSchema = z
  .object({
    id: id(),
    studentId: id(),
    feeStructureId: id(),
    academicSessionId: id(),
    termId: id().nullable(),
    amountDueKobo: kobo(),
    dueDate: isoDateTime().nullable(),
    status: FeeObligationStatusSchema,
    createdByUserId: id(),
    createdAt: isoDateTime(),
    updatedAt: isoDateTime(),
  })
  .openapi("FeeObligation");

/// GET /api/students/:id/fee-obligations's shape — withBalance() in
/// fees.service.ts adds the two computed totals and the CONFIRMED-only
/// payments list; PATCH /fee-obligations/:id returns plain FeeObligationSchema.
export const FeeObligationWithBalanceSchema = FeeObligationSchema.extend({
  feeStructure: FeeStructureSchema,
  payments: z.array(PaymentSchema).openapi({ description: "Only CONFIRMED payments" }),
  totalPaidKobo: kobo(),
  outstandingKobo: kobo(),
  term: z
    .object({ id: id(), name: z.string(), order: z.number().int(), startDate: isoDateTime() })
    .nullable()
    .openapi({ description: "The term billed for; null for a session-wide fee." }),
  isDue: z.boolean().openapi({
    description:
      "True once the bill's term has begun (its start date has passed, or it's the current term); for a " +
      "session-wide fee, once its session has. Only due bills count towards the outstanding balance, " +
      "withhold results or are reminded about; a bill that isn't due yet is upcoming (still payable ahead).",
  }),
}).openapi("FeeObligationWithBalance");

/// GET /api/payments's per-row shape — enough to triage a claim without a
/// second request. recordedByName is resolved server-side (Payment has no
/// Prisma relation to User — see fees.service.ts's resolveUserNames).
export const PaymentQueueItemSchema = z
  .object({
    id: id(),
    amountKobo: kobo(),
    bankReference: z.string().nullable(),
    paymentDate: isoDateTime(),
    status: PaymentStatusSchema,
    recordedByUserId: id(),
    recordedByName: z.string(),
    createdAt: isoDateTime(),
    student: z.object({ id: id(), name: z.string(), admissionNumber: z.string() }),
    class: z.object({ id: id(), name: z.string() }).nullable(),
    feeObligationId: id(),
    obligationOutstandingKobo: kobo().openapi({
      description: "The obligation's current balance, independent of whether this specific claim is confirmed",
    }),
  })
  .openapi("PaymentQueueItem");

export const PaymentQueueResponseSchema = z
  .object({
    data: z.array(PaymentQueueItemSchema),
    total: z.number().int(),
    page: z.number().int(),
    pageSize: z.number().int(),
  })
  .openapi("PaymentQueueResponse");

/// Field names deliberately avoid "pending"/"unpaid" colliding across the
/// two different PENDING meanings in this domain: FeeObligation.status's
/// PENDING ("nothing confirmed yet", counted in unpaidCount) and
/// Payment.status's PENDING ("awaiting confirmation", summed in
/// pendingKobo) are different concepts on different rows.
export const FeesSummaryBucketsSchema = z
  .object({
    expectedKobo: kobo().openapi({ description: "Sum of amountDueKobo across non-WAIVED obligations in scope" }),
    collectedKobo: kobo().openapi({ description: "Sum of CONFIRMED payments only" }),
    pendingKobo: kobo().openapi({ description: "Sum of PENDING (awaiting confirmation) payments — claimed, not yet confirmed" }),
    outstandingKobo: kobo().openapi({
      description: "Owed now: expectedKobo minus collectedKobo minus upcomingKobo. NOT minus pendingKobo.",
    }),
    upcomingKobo: kobo().openapi({
      description: "Left to pay on bills for a term (or session) that hasn't begun yet: billed, but not owed",
    }),
    waivedKobo: kobo().openapi({ description: "Sum of amountDueKobo across WAIVED obligations, reported separately" }),
    fullyPaidCount: z.number().int().openapi({ description: "Obligations at FeeObligation.status = PAID" }),
    partiallyPaidCount: z.number().int().openapi({ description: "Obligations at FeeObligation.status = PARTIALLY_PAID" }),
    unpaidCount: z.number().int().openapi({ description: "Obligations with no CONFIRMED payment at all (FeeObligation.status = PENDING)" }),
  })
  .openapi("FeesSummaryBuckets");

export const FeesSummaryResponseSchema = z
  .object({
    total: FeesSummaryBucketsSchema,
    byClass: z
      .array(FeesSummaryBucketsSchema.extend({ classId: id(), className: z.string() }))
      .optional()
      .openapi({ description: "Present only when classId was not given in the request" }),
  })
  .openapi("FeesSummaryResponse");

const StatementPaymentSchema = z.object({
  id: id(),
  amountKobo: kobo(),
  status: PaymentStatusSchema,
  bankReference: z.string().nullable(),
  paymentDate: isoDateTime(),
});

export const StudentStatementResponseSchema = z
  .object({
    school: z.object({ name: z.string(), address: z.string().nullable() }),
    student: z.object({ id: id(), name: z.string(), admissionNumber: z.string() }),
    obligations: z.array(
      z.object({
        id: id(),
        feeStructureName: z.string(),
        category: FeeCategorySchema,
        amountDueKobo: kobo(),
        status: FeeObligationStatusSchema,
        dueDate: isoDateTime().nullable(),
        payments: z.array(StatementPaymentSchema).openapi({
          description: "Every payment against this obligation, at every status — not CONFIRMED-only",
        }),
        totalConfirmedPaidKobo: kobo(),
        balanceKobo: kobo(),
      }),
    ),
  })
  .openapi("StudentStatementResponse");

export const PaymentDetailResponseSchema = z
  .object({
    id: id(),
    amountKobo: kobo(),
    method: PaymentMethodSchema,
    bankReference: z.string().nullable(),
    paymentDate: isoDateTime(),
    status: PaymentStatusSchema,
    notes: z.string().nullable(),
    recordedByUserId: id(),
    recordedByName: z.string(),
    createdAt: isoDateTime(),
    confirmedByUserId: id().nullable(),
    confirmedByName: z.string().nullable(),
    confirmedAt: isoDateTime().nullable(),
    student: z.object({ id: id(), name: z.string(), admissionNumber: z.string() }),
    class: z.object({ id: id(), name: z.string() }).nullable(),
    feeObligation: z.object({
      id: id(),
      feeStructureName: z.string(),
      amountDueKobo: kobo(),
      status: FeeObligationStatusSchema,
    }),
    balanceBeforeKobo: kobo().openapi({
      description: "The obligation's balance from every OTHER confirmed payment, this one excluded regardless of its own status",
    }),
    balanceAfterKobo: kobo().openapi({
      description: "balanceBeforeKobo minus this payment's own amount — what confirming it would leave (or already left/would have left, for a CONFIRMED/REJECTED payment)",
    }),
  })
  .openapi("PaymentDetailResponse");

// ---------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------

export const DefaulterRowSchema = z
  .object({
    studentId: id(),
    studentName: z.string(),
    admissionNumber: z.string(),
    class: z.object({ id: id(), name: z.string() }),
    outstandingKobo: kobo(),
    primaryContact: z
      .object({ name: z.string(), phone: z.string().nullable() })
      .nullable()
      .openapi({ description: "null only if the student has no linked parent at all" }),
  })
  .openapi("DefaulterRow");

export const CollectionsRowSchema = z
  .object({
    classId: id(),
    className: z.string(),
    expectedKobo: kobo(),
    collectedKobo: kobo(),
    outstandingKobo: kobo().openapi({ description: "Owed now — excludes upcomingKobo" }),
    upcomingKobo: kobo().openapi({ description: "Left to pay on bills for a term that hasn't begun yet" }),
  })
  .openapi("CollectionsRow");

export const TermSummaryResponseSchema = FeesSummaryBucketsSchema.extend({
  paymentCounts: z.object({
    pendingCount: z.number().int(),
    confirmedCount: z.number().int(),
    rejectedCount: z.number().int(),
  }),
}).openapi("TermSummaryResponse");

/// JSON shape only — ?format=csv returns text/csv instead, same rows, not
/// representable as a second schema on the one response entry below. A
/// standalone shape, not PaymentWithRelationsSchema extended: that one
/// requires a receipt, which this endpoint's own query never fetches
/// (reconciling against a bank statement has no use for it).
export const PaymentHistoryRowSchema = PaymentSchema.extend({
  feeObligation: z.object({
    id: id(),
    student: z.object({ firstName: z.string(), lastName: z.string(), admissionNumber: z.string() }),
  }),
}).openapi("PaymentHistoryRow");

// ---------------------------------------------------------------------------
// Attendance (QR-based)
// ---------------------------------------------------------------------------

export const AttendanceRecordSchema = z
  .object({
    id: id(),
    attendanceSessionId: id(),
    studentId: id(),
    status: AttendanceStatusSchema,
    method: AttendanceMethodSchema,
    scannedAt: isoDateTime().nullable(),
    qrCodeVersionUsed: z.number().int().nullable(),
    recordedByUserId: id(),
    correctedByUserId: id().nullable(),
    correctedAt: isoDateTime().nullable(),
    correctionReason: z.string().nullable(),
    createdAt: isoDateTime(),
  })
  .openapi("AttendanceRecord");

export const AttendanceRecordWithStudentSchema = AttendanceRecordSchema.extend({
  student: StudentSchema,
}).openapi("AttendanceRecordWithStudent");

export const AttendanceSessionSchema = z
  .object({
    id: id(),
    classId: id(),
    academicSessionId: id(),
    termId: id(),
    date: isoDate(),
    status: AttendanceSessionStatusSchema,
    openedByUserId: id(),
    openedAt: isoDateTime(),
    closedAt: isoDateTime().nullable(),
  })
  .openapi("AttendanceSession");

export const AttendanceRecordWithSessionClassSchema = AttendanceRecordSchema.extend({
  attendanceSession: AttendanceSessionSchema.extend({ class: ClassSchema }),
}).openapi("AttendanceRecordWithSessionClass");

/// POST /api/attendance-sessions/:id/close's shape.
export const AttendanceSessionWithRecordsSchema = AttendanceSessionSchema.extend({
  records: z.array(AttendanceRecordSchema),
}).openapi("AttendanceSessionWithRecords");

/// GET /api/classes/:id/attendance's shape — each record additionally
/// carries its student, unlike the close() response above.
export const AttendanceSessionWithRecordsAndStudentSchema = AttendanceSessionSchema.extend({
  records: z.array(AttendanceRecordWithStudentSchema),
}).openapi("AttendanceSessionWithRecordsAndStudent");

export const StudentQrCodeSchema = z
  .object({
    id: id(),
    studentId: id(),
    code: z.string(),
    version: z.number().int(),
    isActive: z.boolean(),
    issuedAt: isoDateTime(),
    revokedAt: isoDateTime().nullable(),
  })
  .openapi("StudentQrCode");

/// POST /api/attendance-sessions/:id/scan's shape. successStatus is 200
/// when the scan hit an already-marked student (no-op re-scan) and 201 on a
/// genuine new record — same body shape either way, so both status codes
/// are registered against this one schema (see routeSpecs.ts).
export const ScanResultSchema = z
  .object({
    record: AttendanceRecordSchema,
    alreadyMarked: z.boolean(),
  })
  .openapi("ScanResult");

export const ClassSubjectStatSchema = z
  .object({
    subjectId: id(),
    subjectName: z.string(),
    classSubjectAssignmentId: id(),
    count: z.number().int().openapi({ description: "Students with a computed result for this subject this term." }),
    highest: z.number().nullable().openapi({ description: "Highest total score; null when count is 0." }),
    average: z.number().nullable().openapi({ description: "Mean total score (2 dp); null when count is 0." }),
    lowest: z.number().nullable().openapi({ description: "Lowest total score; null when count is 0." }),
  })
  .openapi("ClassSubjectStat");

// ---------------------------------------------------------------------------
// Admissions / enquiries
// ---------------------------------------------------------------------------

export const AdmissionEnquirySchema = z
  .object({
    id: id(),
    prospectiveFirstName: z.string(),
    prospectiveLastName: z.string(),
    dateOfBirth: isoDateTime().nullable(),
    desiredClassId: id().nullable(),
    parentFullName: z.string(),
    parentPhone: z.string(),
    parentEmail: z.string().nullable(),
    message: z.string().nullable(),
    status: EnquiryStatusSchema,
    enquiryDate: isoDateTime(),
    source: z.string().nullable(),
    handledByUserId: id().nullable(),
    convertedStudentId: id().nullable(),
    notes: z.string().nullable(),
    createdAt: isoDateTime(),
    updatedAt: isoDateTime(),
  })
  .openapi("AdmissionEnquiry");

/// POST /api/admission-enquiries/:id/convert's shape.
export const ConvertEnquiryResultSchema = z
  .object({
    student: StudentSchema,
    enquiry: AdmissionEnquirySchema,
  })
  .openapi("ConvertEnquiryResult");

// ---------------------------------------------------------------------------
// Notifications
// ---------------------------------------------------------------------------

export const NotificationEventSchema = z
  .object({
    id: id(),
    type: NotificationTypeSchema,
    recipientUserId: id(),
    subject: z.string(),
    body: z.string().openapi({
      description:
        "For a sensitive event (CREDENTIALS_ISSUED, PASSWORD_RESET) this is always a fixed " +
        "placeholder, never the real message — see the `sensitive` field.",
    }),
    sensitive: z.boolean().openapi({
      description: "True for CREDENTIALS_ISSUED and PASSWORD_RESET — see `body`'s own description.",
    }),
    relatedEntityType: z.string().nullable(),
    relatedEntityId: z.string().nullable(),
    createdAt: isoDateTime(),
    readAt: isoDateTime().nullable().openapi({ description: "null = unread" }),
  })
  .openapi("NotificationEvent");

export const NotificationDeliverySchema = z
  .object({
    id: id(),
    notificationEventId: id(),
    channel: NotificationChannelSchema,
    status: NotificationDeliveryStatusSchema,
    providerName: z.string().nullable(),
    providerMessageId: z.string().nullable(),
    error: z.string().nullable(),
    attemptedAt: isoDateTime().nullable(),
    deliveredAt: isoDateTime().nullable(),
    createdAt: isoDateTime(),
  })
  .openapi("NotificationDelivery");

export const NotificationEventWithDeliveriesSchema = NotificationEventSchema.extend({
  deliveries: z.array(NotificationDeliverySchema),
}).openapi("NotificationEventWithDeliveries");

export const MarkAllNotificationsReadResultSchema = z
  .object({ markedCount: z.number().int().nonnegative() })
  .openapi("MarkAllNotificationsReadResult");

/// GET /api/notifications/deliveries's row shape — the admin-facing,
/// cross-user counterpart to NotificationEventWithDeliveries above.
/// Deliberately never includes a body field, sensitive or not — see
/// listDeliveries's own comment (notifications.service.ts).
export const NotificationDeliveryListRowSchema = z
  .object({
    id: id(),
    notificationType: NotificationTypeSchema,
    channel: NotificationChannelSchema,
    recipientAddress: z.string().nullable().openapi({
      description: "The recipient's CURRENT email/phone on file, not a snapshot of where the send went.",
    }),
    recipientUserId: id(),
    recipientName: z.string(),
    status: NotificationDeliveryStatusSchema,
    error: z.string().nullable().openapi({
      description:
        "The vendor's own message, truncated to ~200 characters — null if this delivery never " +
        "failed, or if the message didn't look safe to persist verbatim (see categorizeProviderError, " +
        "notifications.service.ts), in which case errorCategory alone is still populated.",
    }),
    errorCategory: NotificationErrorCategorySchema.nullable(),
    attemptedAt: isoDateTime().nullable(),
    deliveredAt: isoDateTime().nullable(),
    createdAt: isoDateTime(),
  })
  .openapi("NotificationDeliveryListRow");

export const NotificationDeliveryListResponseSchema = z
  .object({
    deliveries: z.array(NotificationDeliveryListRowSchema),
    total: z.number().int().nonnegative(),
    page: z.number().int().positive(),
    pageSize: z.number().int().positive(),
    summary: z.object({ PENDING: z.number().int(), SENT: z.number().int(), FAILED: z.number().int(), DELIVERED: z.number().int() })
      .openapi({ description: "Counts by status within the type/channel/from/to window — ignores the status filter itself." }),
  })
  .openapi("NotificationDeliveryListResponse");

// ---------------------------------------------------------------------------
// Audit log
// ---------------------------------------------------------------------------

export const AuditLogSchema = z
  .object({
    id: id(),
    actorUserId: id().nullable(),
    actorRoles: z.array(RoleSchema),
    action: z.string(),
    entityType: z.string(),
    entityId: z.string(),
    beforeData: z.unknown().nullable(),
    afterData: z.unknown().nullable(),
    ipAddress: z.string().nullable(),
    userAgent: z.string().nullable(),
    createdAt: isoDateTime(),
  })
  .openapi("AuditLog");

// ---------------------------------------------------------------------------
// Auth — hand-shaped, not a Prisma model
// ---------------------------------------------------------------------------

export const AuthTokensSchema = z
  .object({
    accessToken: z.string(),
    refreshToken: z.string(),
  })
  .openapi("AuthTokens");

/// GET /api/auth/me's shape.
export const PrincipalSchema = z
  .object({
    userId: id(),
    roles: z.array(RoleSchema),
    staffId: id().nullable(),
    parentId: id().nullable(),
    studentId: id().nullable(),
  })
  .openapi("Principal");

export const MeResponseSchema = z.object({ principal: PrincipalSchema }).openapi("MeResponse");

// ---------------------------------------------------------------------------
// Go-live readiness
// ---------------------------------------------------------------------------

export const SetupCheckStatusSchema = z.enum(["PASS", "FAIL", "WARN"]).openapi("SetupCheckStatus");

/// One row of GET /api/admin/setup-status (and npm run preflight's table).
/// See admin.service.ts's getSetupStatus for the full list of checks and
/// what each FAIL/WARN actually means for the running system.
export const SetupCheckSchema = z
  .object({
    key: z.string(),
    label: z.string(),
    status: SetupCheckStatusSchema,
    message: z.string().openapi({ description: "Plain words: what breaks (or doesn't) given this status." }),
    fixHint: z.string().openapi({ description: "The concrete route/command to run to fix a FAIL or WARN; empty for PASS." }),
  })
  .openapi("SetupCheck");

export const SetupStatusSchema = z
  .object({
    ready: z.boolean().openapi({ description: "True only when no check below is FAIL — WARN never blocks." }),
    checks: z.array(SetupCheckSchema),
  })
  .openapi("SetupStatus");

// Registering every schema with the shared registry happens implicitly via
// `.openapi("Name")` above (that's what names+registers a schema in this
// library — see zod-to-openapi's README, "Defining schemas"). This
// re-export exists only so route registration files can trigger this
// module's evaluation (and therefore every registration) via a single
// import, without needing to import each schema individually just for the
// side effect.
export const _resourceSchemasRegistered = registry;
