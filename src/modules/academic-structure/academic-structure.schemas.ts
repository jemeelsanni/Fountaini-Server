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
});
export type CreateSubjectBody = z.infer<typeof createSubjectSchema>;

export const updateSubjectSchema = z
  .object({ name: createSubjectSchema.shape.name })
  .strict();
export type UpdateSubjectBody = z.infer<typeof updateSubjectSchema>;

export const createClassSubjectAssignmentSchema = z.object({
  classId: z.string().min(1),
  subjectId: z.string().min(1),
  teacherId: z.string().min(1),
  academicSessionId: z.string().min(1),
});
export type CreateClassSubjectAssignmentBody = z.infer<typeof createClassSubjectAssignmentSchema>;

export const createClassFormTeacherSchema = z.object({
  classId: z.string().min(1),
  teacherId: z.string().min(1),
  academicSessionId: z.string().min(1),
});
export type CreateClassFormTeacherBody = z.infer<typeof createClassFormTeacherSchema>;
