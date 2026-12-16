import { z } from "zod";

export const idParamsSchema = z.object({ id: z.string().min(1) });
export type IdParams = z.infer<typeof idParamsSchema>;

export const createAcademicSessionSchema = z
  .object({
    name: z.string().min(1),
    startDate: z.coerce.date(),
    endDate: z.coerce.date(),
  })
  .refine((data) => data.endDate > data.startDate, {
    message: "endDate must be after startDate",
    path: ["endDate"],
  });
export type CreateAcademicSessionBody = z.infer<typeof createAcademicSessionSchema>;

export const createTermSchema = z
  .object({
    name: z.string().min(1),
    order: z.coerce.number().int().positive(),
    startDate: z.coerce.date(),
    endDate: z.coerce.date(),
  })
  .refine((data) => data.endDate > data.startDate, {
    message: "endDate must be after startDate",
    path: ["endDate"],
  });
export type CreateTermBody = z.infer<typeof createTermSchema>;

export const CLASS_CATEGORIES = ["EARLY_YEARS", "BASIC", "SECONDARY"] as const;

export const createClassSchema = z
  .object({
    gradeName: z.string().min(1),
    arm: z.string().min(1).optional(),
    order: z.coerce.number().int().nonnegative(),
    /// MADRASSAH for a Weekday Madrasa group — its students get a separate
    /// Islamiyyah result alongside their academic class's. Fixed at creation:
    /// there's no route that edits it, since enrollments copy it.
    programme: z.enum(["ACADEMIC", "MADRASSAH"]).default("ACADEMIC"),
    /// Required for an academic class, not allowed on a Weekday Islamiyyah
    /// group. EARLY_YEARS classes are reported on the star checklist rather
    /// than CA/exam scores. Fixed at creation, like programme.
    category: z.enum(CLASS_CATEGORIES).optional(),
  })
  .superRefine((data, ctx) => {
    if (data.programme === "ACADEMIC" && !data.category) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["category"],
        message: "Choose the class's category: EARLY_YEARS, BASIC or SECONDARY",
      });
    }
    if (data.programme === "MADRASSAH" && data.category) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["category"],
        message: "A Weekday Islamiyyah group has no category",
      });
    }
  });
export type CreateClassBody = z.infer<typeof createClassSchema>;

/// programme and category stay fixed (enrollments and report templates
/// follow them); a class in the wrong one is deleted or disabled and made
/// again.
export const updateClassSchema = z
  .object({
    gradeName: z.string().trim().min(1).optional(),
    /// null removes the arm.
    arm: z.string().trim().min(1).nullable().optional(),
    order: z.coerce.number().int().nonnegative().optional(),
    /// false disables the class (see Class.isActive); true re-enables it.
    isActive: z.boolean().optional(),
  })
  .strict()
  .refine((data) => Object.values(data).some((v) => v !== undefined), { message: "Nothing to update" });
export type UpdateClassBody = z.infer<typeof updateClassSchema>;

export const listClassStudentsQuerySchema = z.object({
  academicSessionId: z.string().min(1).optional(),
});
export type ListClassStudentsQuery = z.infer<typeof listClassStudentsQuerySchema>;

export const createSubjectSchema = z.object({
  // Trimmed, with runs of whitespace collapsed, so "Social  Studies " is
  // stored (and duplicate-checked) as "Social Studies".
  name: z
    .string()
    .trim()
    .min(1)
    .transform((name) => name.replace(/\s+/g, " ")),
  code: z.string().trim().min(1),
  type: z.enum(["ACADEMIC", "MADRASSAH"]).default("ACADEMIC"),
  /// Printed on the Islamiyyah report sheet; blank clears it.
  arabicName: z
    .string()
    .trim()
    .max(100)
    .transform((v) => (v === "" ? null : v))
    .nullable()
    .optional(),
  /// Print position on the Islamiyyah report sheet; null clears it.
  reportOrder: z.number().int().min(1).max(999).nullable().optional(),
});
export type CreateSubjectBody = z.infer<typeof createSubjectSchema>;

export const updateSubjectSchema = z
  .object({
    name: createSubjectSchema.shape.name.optional(),
    /// false disables the subject (see Subject.isActive); true re-enables it.
    isActive: z.boolean().optional(),
    arabicName: createSubjectSchema.shape.arabicName,
    reportOrder: createSubjectSchema.shape.reportOrder,
  })
  .strict()
  .refine((data) => Object.values(data).some((v) => v !== undefined), {
    message: "Nothing to update",
  });
export type UpdateSubjectBody = z.infer<typeof updateSubjectSchema>;

export const createClassSubjectAssignmentSchema = z.object({
  classId: z.string().min(1),
  subjectId: z.string().min(1),
  teacherId: z.string().min(1),
  academicSessionId: z.string().min(1),
  /// Taken only by the scholars chosen afterwards (PUT .../scholars), not
  /// the whole class.
  optional: z.boolean().optional(),
});
export type CreateClassSubjectAssignmentBody = z.infer<typeof createClassSubjectAssignmentSchema>;

/// optional false: the whole class takes the subject (studentIds is
/// ignored). optional true: only studentIds do.
export const setClassSubjectScholarsSchema = z
  .object({
    optional: z.boolean(),
    studentIds: z.array(z.string().min(1)).max(500),
  })
  .strict();
export type SetClassSubjectScholarsBody = z.infer<typeof setClassSubjectScholarsSchema>;

export const createClassFormTeacherSchema = z.object({
  classId: z.string().min(1),
  teacherId: z.string().min(1),
  academicSessionId: z.string().min(1),
});
export type CreateClassFormTeacherBody = z.infer<typeof createClassFormTeacherSchema>;
