-- An optional class subject is taken only by the scholars listed for it.
ALTER TABLE "ClassSubjectAssignment" ADD COLUMN "optional" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "ClassSubjectStudent" (
    "classSubjectAssignmentId" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClassSubjectStudent_pkey" PRIMARY KEY ("classSubjectAssignmentId","studentId")
);

CREATE INDEX "ClassSubjectStudent_studentId_idx" ON "ClassSubjectStudent"("studentId");

ALTER TABLE "ClassSubjectStudent" ADD CONSTRAINT "ClassSubjectStudent_classSubjectAssignmentId_fkey" FOREIGN KEY ("classSubjectAssignmentId") REFERENCES "ClassSubjectAssignment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ClassSubjectStudent" ADD CONSTRAINT "ClassSubjectStudent_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "Student"("id") ON DELETE CASCADE ON UPDATE CASCADE;
