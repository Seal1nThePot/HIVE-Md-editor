import { localDocumentError } from './writeDocument';

export type PlainTextEncoding = 'utf-8' | 'gb18030';
export type PlainTextReadMode = 'auto' | PlainTextEncoding;
export type LocalPlainText = {
  name: string;
  text: string;
  encoding: PlainTextEncoding | 'utf-16le' | 'utf-16be';
  baseline: string;
};
export type LocalPlainTextWrite = Pick<LocalPlainText, 'text' | 'encoding' | 'baseline'>;

const logicalText = (text: string) => text.replace(/\r\n?/g, '\n');
const breaksIn = (text: string) => text.match(/\r\n|[\r\n]/g) ?? [];

// The textarea normalizes line endings. Keep a disk-text buffer alongside it,
// preserving untouched separators and assigning the document's style to new ones.
export function updatePlainText(previous: string, raw: string, next: string, preferred: string) {
  if (previous === next) return raw;
  const breaks = breaksIn(raw);
  if (breaks.every(ending => ending === preferred)) return next.replace(/\n/g, preferred);

  let start = 0;
  while (start < previous.length && start < next.length && previous[start] === next[start]) start++;
  let oldEnd = previous.length;
  let newEnd = next.length;
  while (oldEnd > start && newEnd > start && previous[oldEnd - 1] === next[newEnd - 1]) {
    oldEnd--;
    newEnd--;
  }
  const leading = breaksIn(previous.slice(0, start)).length;
  const replaced = breaksIn(previous.slice(start, oldEnd)).length;
  const inserted = breaksIn(next.slice(start, newEnd)).length;
  const newBreaks = breaks.slice(leading, leading + Math.min(replaced, inserted));
  while (newBreaks.length < inserted) newBreaks.push(preferred);
  const updated = [...breaks.slice(0, leading), ...newBreaks, ...breaks.slice(leading + replaced)];
  let index = 0;
  let previousOffset = -2;
  let previousEnding = '';
  return next.replace(/\n/g, (_match, offset: number) => {
    let ending = updated[index++];
    // Adjacent standalone CR and LF would otherwise become a single CRLF.
    if (offset === previousOffset + 1 && previousEnding === '\r' && ending === '\n') ending = '\r\n';
    previousOffset = offset;
    previousEnding = ending;
    return ending;
  });
}

export class PlainTextDocument {
  repositoryPath?: string;
  content?: LocalPlainText;
  request: PlainTextReadMode = 'auto';
  draft = '';
  error = '';
  notice = '';
  revision = 0;
  busy: 'read' | 'save' | 'copy' | null = null;
  private diskDraft = '';
  private rawDraft = '';
  private preferredEnding = '\n';
  private saving?: Promise<boolean>;

  constructor(readonly path: string, private readonly notify: () => void) {}

  get dirty() { return !!this.content && this.draft !== this.diskDraft; }

  async read(request: PlainTextReadMode, refresh = false) {
    if (this.busy) return;
    this.request = request;
    this.busy = 'read';
    this.error = this.notice = '';
    this.notify();
    try {
      const desktop = window.hiveDesktop;
      if (!desktop?.readLocalText) throw new Error('当前桌面版本无法读取 TXT。');
      const content = await desktop.readLocalText(this.path, request === 'auto' ? undefined : request, refresh);
      this.content = content;
      this.rawDraft = content.text;
      this.draft = this.diskDraft = logicalText(content.text);
      this.preferredEnding = /\r\n|[\r\n]/.exec(content.text)?.[0] ?? '\n';
      this.revision++;
    } catch (error) { this.error = localDocumentError(error); }
    finally {
      this.busy = null;
      this.notify();
    }
  }

  edit(text: string) {
    if (!this.content || this.busy === 'read') return;
    this.rawDraft = text === this.diskDraft ? this.content.text : updatePlainText(this.draft, this.rawDraft, text, this.preferredEnding);
    this.draft = text;
    this.notice = '';
    this.notify();
  }

  async save(copy = false): Promise<boolean> {
    if (!copy && this.saving) return this.saving;
    if (!this.content || this.busy) return false;
    if (!copy && !this.dirty) return true;
    const { encoding, baseline } = this.content;
    const update = { encoding, baseline, text: this.rawDraft };
    const draft = this.draft;
    this.busy = copy ? 'copy' : 'save';
    this.error = this.notice = '';
    this.notify();
    const operation = Promise.resolve().then(() => this.write(update, draft, copy));
    if (!copy) this.saving = operation;
    return operation;
  }

  private async write(update: LocalPlainTextWrite, draft: string, copy: boolean) {
    try {
      const desktop = window.hiveDesktop;
      if (copy) {
        if (!desktop?.saveLocalTextCopy) throw new Error('当前桌面版本无法另存 TXT。');
        const result = await desktop.saveLocalTextCopy(this.path, update);
        if (!result) return false;
        this.notice = `已另存为 ${result.name}`;
      } else {
        if (!desktop?.saveLocalText) throw new Error('当前桌面版本无法保存 TXT。');
        const result = await desktop.saveLocalText(this.path, update);
        this.content = { ...this.content!, text: update.text, baseline: result.baseline };
        this.diskDraft = draft;
        if (!this.dirty) this.rawDraft = update.text;
        this.notice = '已保存';
      }
      return true;
    } catch (error) {
      this.error = localDocumentError(error);
      return false;
    } finally {
      this.busy = null;
      this.saving = undefined;
      this.notify();
    }
  }
}
