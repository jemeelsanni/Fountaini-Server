import { Prisma } from "../../../generated/prisma/index.js";

// When a bill becomes due.
//
// A term's fees count towards what's owed only once that term has begun:
// on its start date, or earlier if an admin makes it the current term. A
// session-wide fee (no term) the same way, by its session. Until then a bill
// is "upcoming" — billed, payable ahead, but not owed: it isn't in the
// outstanding balance, doesn't withhold a result and isn't reminded about.
// Once due it stays due, so unpaid fees from earlier terms carry forward.

type Period = { startDate: Date; isCurrent: boolean };

function hasBegun(period: Period, now: Date) {
  return period.isCurrent || period.startDate <= now;
}

export function isObligationDue(
  obligation: { term: Period | null; academicSession: Period },
  now = new Date(),
) {
  return obligation.term ? hasBegun(obligation.term, now) : hasBegun(obligation.academicSession, now);
}

/// The same rule as isObligationDue, as a query filter.
export function dueObligationWhere(now = new Date()): Prisma.FeeObligationWhereInput {
  const begun = { OR: [{ isCurrent: true }, { startDate: { lte: now } }] };
  return {
    OR: [
      { termId: { not: null }, term: begun },
      { termId: null, academicSession: begun },
    ],
  };
}

/// The same rule again, as a raw-SQL boolean over a FeeObligation aliased
/// `fo` — for the reports and dashboards aggregated in SQL.
export function dueObligationSql(now = new Date()): Prisma.Sql {
  return Prisma.sql`(CASE WHEN fo."termId" IS NOT NULL
    THEN EXISTS (SELECT 1 FROM "Term" t WHERE t.id = fo."termId" AND (t."isCurrent" OR t."startDate" <= ${now}))
    ELSE EXISTS (SELECT 1 FROM "AcademicSession" s WHERE s.id = fo."academicSessionId" AND (s."isCurrent" OR s."startDate" <= ${now}))
  END)`;
}
