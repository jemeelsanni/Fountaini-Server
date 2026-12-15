import type { ClassCategory, Prisma, Programme } from "../../../generated/prisma/index.js";
import { prisma } from "../../db/client.js";
import { AppError } from "../../errors/AppError.js";
import { isEarlyYearsClass } from "../ratings/earlyYearsSections.js";
import type {
  CreatePrincipalCommentTemplateBody,
  UpdatePrincipalCommentTemplateBody,
} from "./results.schemas.js";

/// The head of school's predefined comments. The admin sees every template
/// whose range holds a card's average as a suggestion, and can still write
/// their own. Publishing a card with no principal comment fills it from the
/// first matching template (pickPrincipalComment) — so a whole-school
/// "Publish all" on the last day doesn't need a comment typed per student.

const ORDER_BY = [{ order: "asc" }, { minAverage: "desc" }] satisfies Prisma.PrincipalCommentTemplateOrderByWithRelationInput[];

export function listPrincipalCommentTemplates() {
  return prisma.principalCommentTemplate.findMany({ orderBy: ORDER_BY });
}

export function createPrincipalCommentTemplate(input: CreatePrincipalCommentTemplateBody) {
  return prisma.principalCommentTemplate.create({
    data: {
      minAverage: input.minAverage,
      maxAverage: input.maxAverage,
      comment: input.comment,
      order: input.order ?? 0,
    },
  });
}

export async function updatePrincipalCommentTemplate(id: string, input: UpdatePrincipalCommentTemplateBody) {
  const existing = await prisma.principalCommentTemplate.findUnique({ where: { id } });
  if (!existing) {
    throw AppError.notFound("Comment template not found");
  }
  const min = input.minAverage ?? existing.minAverage.toNumber();
  const max = input.maxAverage ?? existing.maxAverage.toNumber();
  if (max < min) {
    throw AppError.badRequest("maxAverage must be at least minAverage");
  }
  return prisma.principalCommentTemplate.update({ where: { id }, data: input });
}

export async function deletePrincipalCommentTemplate(id: string) {
  const { count } = await prisma.principalCommentTemplate.deleteMany({ where: { id } });
  if (count === 0) {
    throw AppError.notFound("Comment template not found");
  }
}

/// The "average" the comment bank matches a card on. A scored card uses its
/// averageScore. An Early Years card (an Early Years class's Western card)
/// has no scores, so it uses the child's average checklist rating as a
/// percentage of the full four stars: ★★★★ 100%, ★★★ 75%, ★★ 50%, ★ 25%.
/// Null when there's neither. Mirrored on the frontend
/// (starRatingPercent, packages/api/results.ts) — keep them in step.
export async function commentBankAverage(
  db: Prisma.TransactionClient,
  card: {
    studentId: string;
    termId: string;
    programme: Programme;
    averageScore: Prisma.Decimal | null;
    klass: { programme: Programme; category: ClassCategory | null };
  },
): Promise<number | null> {
  if (card.averageScore !== null) {
    return card.averageScore.toNumber();
  }
  if (card.programme !== "ACADEMIC" || !isEarlyYearsClass(card.klass)) {
    return null;
  }
  const { _avg } = await db.rating.aggregate({
    where: {
      studentId: card.studentId,
      termId: card.termId,
      programme: "ACADEMIC",
      trait: { category: "EARLY_YEARS" },
    },
    _avg: { value: true },
  });
  if (_avg.value === null) return null;
  // As a % of the top Early Years grade (all A = 100%).
  const { _max } = await db.earlyYearsGrade.aggregate({ _max: { value: true } });
  return _max.value ? Math.round((_avg.value / _max.value) * 10000) / 100 : null;
}

/// The comment a card with this average gets when it's published without
/// one: the first matching template by `order`. Null when there's no
/// average (no subjects submitted) or nothing in the bank covers it.
export async function pickPrincipalComment(
  db: Prisma.TransactionClient,
  averageScore: Prisma.Decimal | number | null,
): Promise<string | null> {
  if (averageScore === null) {
    return null;
  }
  const average = typeof averageScore === "number" ? averageScore : averageScore.toNumber();
  const template = await db.principalCommentTemplate.findFirst({
    where: { minAverage: { lte: average }, maxAverage: { gte: average } },
    orderBy: ORDER_BY,
    select: { comment: true },
  });
  return template?.comment ?? null;
}
