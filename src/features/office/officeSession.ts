export type OfficeSession = {
  sessionId: string;
  name: string;
  kind: 'word' | 'cell';
  format: 'docx' | 'xlsx' | 'doc' | 'xls';
  preview?: true;
  editable?: boolean;
  revision: number;
  dirty: boolean;
};

export type OfficeSaveAs = Pick<OfficeSession, 'sessionId' | 'revision' | 'name' | 'kind'>;
export const officeOrigin = 'hive-office://engine';
export const officeChannel = 'hive-office';

export function officeSessionPath(session: OfficeSession) {
  return '/api/office/sessions/' + encodeURIComponent(session.sessionId);
}

export function officePreviewPath(session: OfficeSession) {
  return '/api/office-preview/' + encodeURIComponent(session.sessionId);
}

export async function requireOfficeResponse(response: Response) {
  if (response.ok) return response;
  const failure = await response.json().catch(() => null);
  throw new Error(failure?.error || `Office 请求失败（${response.status}）。`);
}

export function requiresModernFormat(session: OfficeSession) {
  return session.format === 'doc' || session.format === 'xls';
}
