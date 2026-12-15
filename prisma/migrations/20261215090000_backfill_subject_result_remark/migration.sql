-- submitScores() snapshotted a grade band's grade and gradePoint onto each
-- SubjectResult but never its remark, so every report card's Remark column
-- came out blank. Fill the remark in from the band that gave the row its
-- grade: same session's grading scale, same grade letter. Rows whose grade
-- matches no band (or has none) stay null.
UPDATE "SubjectResult" sr
SET "remark" = gb."remark"
FROM "ClassSubjectAssignment" csa
JOIN "GradingScale" gs ON gs."academicSessionId" = csa."academicSessionId"
JOIN "GradeBand" gb ON gb."gradingScaleId" = gs."id"
WHERE sr."classSubjectAssignmentId" = csa."id"
  AND gb."grade" = sr."grade"
  AND sr."remark" IS NULL
  AND gb."remark" IS NOT NULL;
