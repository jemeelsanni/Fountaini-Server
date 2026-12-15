import type { Request, Response } from "express";
import { AppError } from "../../errors/AppError.js";
import * as principalComments from "./principalComments.js";
import * as service from "./results.service.js";
import type {
  CreatePrincipalCommentTemplateBody,
  UpdatePrincipalCommentTemplateBody,
  ClassResultsQuery,
  ClassTermParams,
  ComputeResultsBody,
  ComputeSessionResultsBody,
  IdParams,
  ListResultsForStudentQuery,
  OverrideResultBody,
  FinalizeAllBody,
  ProgrammeQuery,
  TermSummaryQuery,
  ReleaseWithholdingBody,
  StudentSessionParams,
  WriteEarlyYearsBody,
  StudentTermParams,
  WriteCommentBody,
} from "./results.schemas.js";

export async function computeResults(req: Request, res: Response): Promise<void> {
  const results = await service.computeResultsForClass(req.body as ComputeResultsBody);
  res.status(200).json(await service.withAttendance(results));
}

export async function getResultForStudentTerm(req: Request, res: Response): Promise<void> {
  if (!req.principal) {
    throw AppError.unauthorized();
  }
  const { studentId, termId } = req.params as unknown as StudentTermParams;
  const { programme } = req.validatedQuery as ProgrammeQuery;
  res.status(200).json(await service.getResultForStudentTerm(studentId, termId, programme, req.principal));
}

export async function getClassTeacherSignature(req: Request, res: Response): Promise<void> {
  if (!req.principal) {
    throw AppError.unauthorized();
  }
  const { studentId, termId } = req.params as unknown as StudentTermParams;
  const { programme } = req.validatedQuery as ProgrammeQuery;
  res.status(200).json(await service.getClassTeacherSignature(studentId, termId, programme, req.principal));
}

export async function listResultsForStudent(req: Request, res: Response): Promise<void> {
  if (!req.principal) {
    throw AppError.unauthorized();
  }
  const { id } = req.params as unknown as IdParams;
  const { academicSessionId } = req.validatedQuery as ListResultsForStudentQuery;
  res.status(200).json(await service.listResultsForStudent(id, academicSessionId, req.principal));
}

export async function listMyResults(req: Request, res: Response): Promise<void> {
  if (!req.principal) {
    throw AppError.unauthorized();
  }
  const { academicSessionId } = req.validatedQuery as ListResultsForStudentQuery;
  res.status(200).json(await service.listMyResults(req.principal, academicSessionId));
}

export async function listResultsForClass(req: Request, res: Response): Promise<void> {
  const { id, termId } = req.params as unknown as ClassTermParams;
  const { programme } = req.validatedQuery as ClassResultsQuery;
  res.status(200).json(await service.listResultsForClass(id, termId, programme));
}

export async function getClassSubjectStats(req: Request, res: Response): Promise<void> {
  const { id, termId } = req.params as unknown as ClassTermParams;
  const { programme } = req.validatedQuery as ClassResultsQuery;
  res.status(200).json(await service.classSubjectStats(id, termId, programme));
}

export async function finalizeResult(req: Request, res: Response): Promise<void> {
  if (!req.principal) {
    throw AppError.unauthorized();
  }
  const { id } = req.params as unknown as IdParams;
  res.status(200).json(await service.withAttendanceOne(await service.finalizeResult(id, req.principal.userId)));
}

export async function rankClassResults(req: Request, res: Response): Promise<void> {
  if (!req.principal) {
    throw AppError.unauthorized();
  }
  const { id, termId } = req.params as unknown as ClassTermParams;
  res.status(200).json(await service.withAttendance(await service.rankClassResults(id, termId, req.principal)));
}

export async function releaseWithholding(req: Request, res: Response): Promise<void> {
  if (!req.principal) {
    throw AppError.unauthorized();
  }
  const { id } = req.params as unknown as IdParams;
  const { reason } = req.body as ReleaseWithholdingBody;
  res.status(200).json(await service.withAttendanceOne(await service.releaseWithholding(id, req.principal.userId, reason)));
}

export async function computeSessionResults(req: Request, res: Response): Promise<void> {
  if (!req.principal) {
    throw AppError.unauthorized();
  }
  const results = await service.computeSessionResultsForClass(
    req.body as ComputeSessionResultsBody,
    req.principal.userId,
  );
  res.status(200).json(results);
}

export async function getSessionResultForStudent(req: Request, res: Response): Promise<void> {
  if (!req.principal) {
    throw AppError.unauthorized();
  }
  const { studentId, academicSessionId } = req.params as unknown as StudentSessionParams;
  const { programme } = req.validatedQuery as ProgrammeQuery;
  res.status(200).json(
    await service.getSessionResultForStudent(studentId, academicSessionId, programme, req.principal),
  );
}

export async function overrideResult(req: Request, res: Response): Promise<void> {
  if (!req.principal) {
    throw AppError.unauthorized();
  }
  const { id } = req.params as unknown as IdParams;
  const updated = await service.overrideResult(id, req.principal.userId, req.body as OverrideResultBody);
  res.status(200).json(await service.withAttendanceOne(updated));
}

export async function writeClassTeacherComment(req: Request, res: Response): Promise<void> {
  const { id } = req.params as unknown as IdParams;
  const { comment } = req.body as WriteCommentBody;
  res.status(200).json(await service.withAttendanceOne(await service.writeClassTeacherComment(id, comment)));
}

export async function writePrincipalComment(req: Request, res: Response): Promise<void> {
  const { id } = req.params as unknown as IdParams;
  const { comment } = req.body as WriteCommentBody;
  res.status(200).json(await service.withAttendanceOne(await service.writePrincipalComment(id, comment)));
}

export async function writeEarlyYearsDetails(req: Request, res: Response): Promise<void> {
  const { id } = req.params as unknown as IdParams;
  res.status(200).json(await service.withAttendanceOne(await service.writeEarlyYearsDetails(id, req.body as WriteEarlyYearsBody)));
}

export async function submitResultForReview(req: Request, res: Response): Promise<void> {
  if (!req.principal) {
    throw AppError.unauthorized();
  }
  const { id } = req.params as unknown as IdParams;
  res.status(200).json(await service.withAttendanceOne(await service.submitResultForReview(id, req.principal.userId)));
}

export async function returnResultToDraft(req: Request, res: Response): Promise<void> {
  const { id } = req.params as unknown as IdParams;
  res.status(200).json(await service.withAttendanceOne(await service.returnResultToDraft(id)));
}

export async function getTermResultsSummary(req: Request, res: Response): Promise<void> {
  res.status(200).json(await service.getTermResultsSummary(req.validatedQuery as TermSummaryQuery));
}

export async function finalizeAllForTerm(req: Request, res: Response): Promise<void> {
  if (!req.principal) {
    throw AppError.unauthorized();
  }
  res.status(200).json(await service.finalizeAllForTerm(req.body as FinalizeAllBody, req.principal));
}

export async function listPrincipalCommentTemplates(_req: Request, res: Response): Promise<void> {
  res.status(200).json(await principalComments.listPrincipalCommentTemplates());
}

export async function createPrincipalCommentTemplate(req: Request, res: Response): Promise<void> {
  res
    .status(201)
    .json(await principalComments.createPrincipalCommentTemplate(req.body as CreatePrincipalCommentTemplateBody));
}

export async function updatePrincipalCommentTemplate(req: Request, res: Response): Promise<void> {
  const { id } = req.params as unknown as IdParams;
  res
    .status(200)
    .json(await principalComments.updatePrincipalCommentTemplate(id, req.body as UpdatePrincipalCommentTemplateBody));
}

export async function deletePrincipalCommentTemplate(req: Request, res: Response): Promise<void> {
  const { id } = req.params as unknown as IdParams;
  await principalComments.deletePrincipalCommentTemplate(id);
  res.status(204).send();
}
