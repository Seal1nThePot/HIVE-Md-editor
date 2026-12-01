import { useEffect, useState } from 'react';
import { localDocumentError } from './writeDocument';
import './plain-text-view.css';

export type PlainTextEncoding = 'utf-8' | 'gb18030';
export type LocalPlainText = {
  name: string;
  text: string;
  encoding: PlainTextEncoding | 'utf-16le' | 'utf-16be';
};

const encodingNames: Record<LocalPlainText['encoding'], string> = {
  'utf-8': 'UTF-8',
  'utf-16le': 'UTF-16 LE',
  'utf-16be': 'UTF-16 BE',
  gb18030: 'GB18030',
};

type ReadRequest = { encoding: 'auto' | PlainTextEncoding };
type ReadResult = { path: string; request: ReadRequest } & (
  { content: LocalPlainText; error?: never } | { error: string; content?: never }
);

export default function PlainTextView({ path }: { path: string }) {
  const [request, setRequest] = useState<ReadRequest>({ encoding: 'auto' });
  const [result, setResult] = useState<ReadResult>();
  const current = result?.path === path && result.request === request ? result : undefined;

  useEffect(() => {
    let active = true;
    async function read() {
      try {
        const desktop = window.hiveDesktop;
        if (!desktop?.readLocalText) throw new Error('当前桌面版本无法读取 TXT。');
        const content = await desktop.readLocalText(path, request.encoding === 'auto' ? undefined : request.encoding);
        if (active) setResult({ path, request, content });
      } catch (error) {
        if (active) setResult({ path, request, error: localDocumentError(error) || '无法读取 TXT 文件。' });
      }
    }
    void read();
    return () => { active = false; };
  }, [path, request]);

  return <section className="plain-text-view" aria-label="TXT 只读预览">
    <div className="plain-text-heading">
      <strong title={path}>{current?.content?.name || path.split(/[\\/]/).at(-1)}</strong>
      <span>只读</span>
      <label>
        编码
        <select value={request.encoding} onChange={event => setRequest({ encoding: event.target.value as ReadRequest['encoding'] })}>
          <option value="auto">自动检测</option>
          <option value="utf-8">UTF-8</option>
          <option value="gb18030">GB18030</option>
        </select>
      </label>
      {current?.content && <output aria-label="当前编码">{encodingNames[current.content.encoding]}</output>}
    </div>
    {current?.content ? <textarea className="plain-text-content" aria-label="TXT 正文" value={current.content.text}
      readOnly wrap="off" spellCheck={false} /> : current?.error ? <div className="plain-text-state">
      <p role="alert">{current.error}</p>
      <button type="button" onClick={() => setRequest({ encoding: request.encoding })}>重试</button>
    </div> : <p className="plain-text-state" role="status">正在读取 TXT…</p>}
  </section>;
}
