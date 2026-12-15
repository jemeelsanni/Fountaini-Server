-- A staff member's own signature, printed on report cards they sign.
CREATE TABLE "StaffSignature" (
    "staffId" TEXT NOT NULL,
    "dataUrl" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StaffSignature_pkey" PRIMARY KEY ("staffId")
);

ALTER TABLE "StaffSignature" ADD CONSTRAINT "StaffSignature_staffId_fkey" FOREIGN KEY ("staffId") REFERENCES "Staff"("id") ON DELETE CASCADE ON UPDATE CASCADE;
