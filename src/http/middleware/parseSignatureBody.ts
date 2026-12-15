import express, { type NextFunction, type Request, type Response } from "express";
import { AppError } from "../../errors/AppError.js";

/// Signature uploads (the head's and each staff member's) are the only
/// bodies allowed over the app-wide 100 KB JSON limit: a 2 MB image is
/// ~2.7 MB as base64. app.ts's global parser skips SIGNATURE_PATHS so this
/// one can read them. Parser errors are mapped to readable 400s here — left
/// alone they'd reach app.ts's generic 500.
export const SIGNATURE_PATHS: ReadonlySet<string> = new Set(["/api/school/signature", "/api/staff/me/signature"]);

const signatureJson = express.json({ limit: "3mb" });
export function parseSignatureBody(req: Request, res: Response, next: NextFunction): void {
  signatureJson(req, res, (err?: unknown) => {
    if (!err) {
      next();
      return;
    }
    const type = (err as { type?: string }).type;
    next(
      type === "entity.too.large"
        ? AppError.badRequest("Signature image is too large (max 2 MB)")
        : AppError.badRequest("Request body must be valid JSON: { \"dataUrl\": \"data:image/png;base64,…\" }"),
    );
  });
}
