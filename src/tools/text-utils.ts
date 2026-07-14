import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ToolOperationError } from './_utils.js';

export interface TextFile {
  readonly text: string;
  readonly hadBom: boolean;
  readonly eol: '\r\n' | '\n';
  readonly raw: Buffer;
}

/** Reads a strict UTF-8 text file while recording BOM and line-ending style. */
export async function readTextFile(filePath: string): Promise<TextFile> {
  const raw = await readFile(filePath);
  if (raw.includes(0)) throw new ToolOperationError('Binary files are not supported', false);
  const hadBom = raw.length >= 3 && raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf;
  let decoded: string;
  try {
    decoded = new TextDecoder('utf-8', { fatal: true }).decode(raw);
  } catch {
    throw new ToolOperationError('File is not valid UTF-8 text', false);
  }
  const text = decoded.startsWith('\uFEFF') ? decoded.slice(1) : decoded;
  return { text, hadBom, eol: text.includes('\r\n') ? '\r\n' : '\n', raw: Buffer.from(raw) };
}

/** Encodes text using the original BOM policy. */
export function encodeText(text: string, includeBom: boolean): Buffer {
  return Buffer.from(`${includeBom ? '\uFEFF' : ''}${text}`, 'utf8');
}

/** Writes through a sibling temporary file and renames only after the write succeeds. */
export async function atomicWrite(filePath: string, data: string | Buffer): Promise<void> {
  const parent = path.dirname(filePath);
  await mkdir(parent, { recursive: true });
  const temporary = path.join(
    parent,
    `.${path.basename(filePath)}.${process.pid}.${randomUUID()}.tmp`,
  );
  try {
    await writeFile(temporary, data);
    await rename(temporary, filePath);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}
