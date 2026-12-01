import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtemp, open, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { MAX_LOCAL_TEXT_BYTES } from './localText.mjs';
import { officeDialogs } from './officeDialog.mjs';

let directory;

beforeAll(async () => {
  directory = await mkdtemp(path.join(process.env.HIVE_TXT_IO_TEST_DIR || tmpdir(), 'hive-text-'));
});
afterAll(() => directory && rm(directory, { recursive: true, force: true }));

async function fixture(name, bytes) {
  const target = path.join(directory, name);
  await writeFile(target, bytes);
  return target;
}

function setup() {
  const event = { trusted: true, senderFrame: {} };
  const owner = { isDestroyed: () => false };
  const dialog = { showOpenDialog: vi.fn() };
  const request = vi.fn();
  const handlers = officeDialogs({ dialog, allowed: event => event.trusted, parent: () => owner, service: () => ({ request }) });
  const choose = target => {
    dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [target] });
    return handlers.pick(event);
  };
  return { event, owner, dialog, request, handlers, choose };
}

describe('local TXT preview', () => {
  it('includes TXT in the main picker and returns a basename with exact whitespace', async () => {
    const text = '  字😀\t\r\n\r末尾\n\n';
    const target = await fixture('合成.TXT', Buffer.from('\uFEFF' + text));
    const { event, owner, dialog, handlers, choose } = setup();

    await expect(choose(target)).resolves.toBe(target);
    expect(dialog.showOpenDialog).toHaveBeenCalledWith(owner, expect.objectContaining({
      properties: ['openFile'],
      filters: expect.arrayContaining([
        { name: '本地文档', extensions: ['md', 'txt', 'docx', 'xlsx'] },
        { name: '纯文本', extensions: ['txt'] },
      ]),
    }));
    await expect(handlers.readText(event, target)).resolves.toEqual({ name: '合成.TXT', text, encoding: 'utf-8' });
  });

  it.each(['utf-16le', 'utf-16be'])('detects %s from its BOM and strips only that BOM', async encoding => {
    const text = '\uFEFF案例😀\r\n';
    const bytes = Buffer.from('\uFEFF' + text, 'utf16le');
    const name = `${encoding}.txt`;
    const target = await fixture(name, encoding === 'utf-16le' ? bytes : bytes.swap16());
    const { event, handlers, choose } = setup();

    await choose(target);
    await expect(handlers.readText(event, target, 'auto')).resolves.toEqual({ name, text, encoding });
  });

  it('keeps a rejected automatic read retryable by strict GB18030 after another pick', async () => {
    const legacy = await fixture('legacy.txt', Buffer.from([0x84, 0x31, 0x95, 0x33, 0xd6, 0xd0, 0x94, 0x39, 0xfc, 0x36]));
    const empty = await fixture('empty.txt', Buffer.alloc(0));
    const { event, handlers, choose } = setup();

    await choose(legacy);
    await expect(handlers.readText(event, legacy)).rejects.toThrow('无法按 UTF-8 解码');
    await choose(empty);
    await expect(handlers.readText(event, empty, 'utf-8')).resolves.toEqual({ name: 'empty.txt', text: '', encoding: 'utf-8' });
    await expect(handlers.readText(event, legacy, 'gb18030')).resolves.toEqual({ name: 'legacy.txt', text: '\uFEFF中😀', encoding: 'gb18030' });
  });

  it.each([
    ['invalid-gb.txt', [0x81], 'gb18030', 'GB18030'],
    ['invalid-le.txt', [0xff, 0xfe, 0x00, 0xd8], 'auto', 'UTF-16LE'],
    ['invalid-be.txt', [0xfe, 0xff, 0x41], 'auto', 'UTF-16BE'],
  ])('reports malformed bytes in %s', async (name, bytes, encoding, label) => {
    const target = await fixture(name, Buffer.from(bytes));
    const { event, handlers, choose } = setup();

    await choose(target);
    await expect(handlers.readText(event, target, encoding)).rejects.toThrow(`无法按 ${label} 解码`);
    await expect(handlers.readText(event, target, 'latin1')).rejects.toThrow('编码不可用');
  });

  it('only reads the exact paths selected by the owning trusted frame and revokes a release', async () => {
    const target = await fixture('selected.txt', 'selected');
    const other = await fixture('other.txt', 'other');
    const { event, handlers, choose } = setup();
    const denied = '请通过「打开本地文件」选择';

    await expect(handlers.readText(event, target)).rejects.toThrow(denied);
    await choose(target);
    await expect(handlers.readText(event, other)).rejects.toThrow(denied);
    await expect(handlers.readText(event, path.join(directory, 'SELECTED.TXT'))).rejects.toThrow(denied);
    await expect(handlers.readText({ ...event, senderFrame: {} }, target)).rejects.toThrow(denied);
    await expect(handlers.readText({ ...event, trusted: false }, target)).rejects.toThrow(denied);
    expect(() => handlers.releaseText({ ...event, trusted: false }, target)).toThrow(denied);

    await choose(other);
    await expect(handlers.readText(event, target)).resolves.toMatchObject({ text: 'selected' });
    const releasedRead = handlers.readText(event, target);
    handlers.releaseText(event, target);
    await expect(releasedRead).rejects.toThrow(denied);
    await expect(handlers.readText(event, target)).rejects.toThrow(denied);
    await expect(handlers.readText(event, other)).resolves.toMatchObject({ text: 'other' });
  });

  it('denies a replacement at the same path until the user chooses it again', async () => {
    const target = await fixture('replace-at-path.txt', 'old');
    const replacement = await fixture('replacement.txt', 'new');
    const { event, handlers, choose } = setup();

    await choose(target);
    await rm(target);
    await rename(replacement, target);
    await expect(handlers.readText(event, target)).rejects.toThrow('TXT 文件已变化');
    await choose(target);
    await expect(handlers.readText(event, target)).resolves.toMatchObject({ text: 'new' });
  });

  it('applies the byte limit before decoding and accepts a file at the limit', async () => {
    const target = await fixture('at-limit.txt', '');
    const file = await open(target, 'r+');
    const { event, handlers, choose } = setup();

    try {
      await choose(target);
      await file.truncate(MAX_LOCAL_TEXT_BYTES + 1);
      await expect(handlers.readText(event, target)).rejects.toThrow('5 MiB（5,242,880 字节）');
      await file.truncate(MAX_LOCAL_TEXT_BYTES);
      const result = await handlers.readText(event, target);
      expect(result.text.length).toBe(MAX_LOCAL_TEXT_BYTES);
    } finally {
      await file.close();
    }
  });

  it('returns no grant after picker cancellation and keeps file errors free of paths', async () => {
    const target = await fixture('unavailable.txt', 'unavailable');
    const { event, dialog, handlers, choose } = setup();
    dialog.showOpenDialog.mockResolvedValueOnce({ canceled: true, filePaths: [target] });

    await expect(handlers.pick(event)).resolves.toBeNull();
    await expect(handlers.readText(event, target)).rejects.toThrow('请通过「打开本地文件」选择');
    await choose(target);
    await rm(target);
    await expect(handlers.readText(event, target)).rejects.toThrow(/^找不到 TXT 文件，请确认文件位置后重试。$/);
  });

  it('keeps Markdown selection, Office grants, and repository Office requests distinct', async () => {
    const { event, handlers, request, choose } = setup();
    const markdown = path.join(directory, 'test.md');
    const workbook = path.join(directory, 'test.xlsx');

    await expect(choose(markdown)).resolves.toBe(markdown);
    await expect(handlers.readText(event, markdown)).rejects.toThrow('请通过「打开本地文件」选择');
    await expect(choose(workbook)).resolves.toBe(workbook);
    await expect(handlers.readText(event, workbook)).rejects.toThrow('请通过「打开本地文件」选择');
    await handlers.open(event, workbook);
    expect(request).toHaveBeenCalledWith('office.open', { path: workbook });
    await expect(handlers.open(event, workbook)).rejects.toThrow('选择这个 Office 文档');
    await handlers.open(event, 'repo.xlsx', 'workspace');
    expect(request).toHaveBeenCalledWith('office.open-repository', { workspaceId: 'workspace', path: 'repo.xlsx' });
  });
});
