/** "Copy details": what a person can paste to support. No secrets: only the step, the kind, the plain environment and the raw message. */
export interface ReportInput { step: string; kind: string; detail: string | null | undefined; platform?: string | undefined; userAgent?: string | undefined }

export function detailsReport(i: ReportInput): string {
  const detail = (i.detail ?? '').trim();
  const lines = detail.split(/\r?\n/).slice(-20).join('\n');
  return [
    'JARVIS first-run details',
    `Step: ${i.step}`,
    `Problem: ${i.kind}`,
    ...(i.platform ? [`Platform: ${i.platform}`] : []),
    ...(i.userAgent ? [`App: ${i.userAgent}`] : []),
    ...(lines ? ['', lines] : []),
  ].join('\n');
}
