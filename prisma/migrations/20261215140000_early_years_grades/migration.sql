-- The Early Years A–D scale, served by GET /api/early-years-grades.
CREATE TABLE "EarlyYearsGrade" (
    "value" INTEGER NOT NULL,
    "letter" TEXT NOT NULL,
    "label" TEXT NOT NULL,

    CONSTRAINT "EarlyYearsGrade_pkey" PRIMARY KEY ("value")
);

CREATE UNIQUE INDEX "EarlyYearsGrade_letter_key" ON "EarlyYearsGrade"("letter");

INSERT INTO "EarlyYearsGrade" ("value", "letter", "label") VALUES
    (4, 'A', 'Always meets or exceeds target'),
    (3, 'B', 'Satisfactory'),
    (2, 'C', 'Working towards target'),
    (1, 'D', 'Needs improvement');
