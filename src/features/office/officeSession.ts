export type OfficeSession = {
  sessionId: string;
  name: string;
  kind: 'word' | 'cell';
  format: 'docx' | 'xlsx';
  preview?: true;
  editable?: boolean;
  revision: number;
  dirty: boolean;
};

export function officePreviewPath(session: OfficeSession) {
  return '/api/office-preview/' + encodeURIComponent(session.sessionId);
}

export async function requireOfficeResponse(response: Response) {
  if (response.ok) return response;
  const failure = await response.json().catch(() => null);
  throw new Error(failure?.error || `Office 请求失败（${response.status}）。`);
}
