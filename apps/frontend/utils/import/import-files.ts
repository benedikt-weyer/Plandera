/** Opens the files other calendars export: `.ics`, or a ZIP of them (Google). */
import { isIcsText, parseIcs, type IcsCalendar } from '@/utils/calendar/ics-parser';

export interface CalendarFile {
  /** File name without its folder and ending. */
  name: string;
  calendar: IcsCalendar;
}

const LOCAL_HEADER = 0x04034b50;
const DIRECTORY_ENTRY = 0x02014b50;
const DIRECTORY_END = 0x06054b50;
const DIRECTORY_END_LENGTH = 22;
const ENCRYPTED_FLAG = 1;
/** Far above any real calendar; keeps a broken or hostile ZIP from filling the memory. */
const MAX_UNPACKED_BYTES = 200 * 1024 * 1024;

async function inflate(data: Uint8Array<ArrayBuffer>, budget: number): Promise<Uint8Array<ArrayBuffer>> {
  const reader = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  for (let next = await reader.read(); !next.done; next = await reader.read()) {
    size += next.value.length;
    if (size > budget) {
      await reader.cancel();
      throw new Error('ZIP file is too large');
    }
    chunks.push(new Uint8Array(next.value));
  }
  return new Uint8Array(await new Blob(chunks).arrayBuffer());
}

/** The `.ics` files in a ZIP. */
export async function unzipCalendars(zip: Uint8Array<ArrayBuffer>): Promise<{ name: string; data: Uint8Array<ArrayBuffer> }[]> {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  let end = zip.length - DIRECTORY_END_LENGTH;
  while (end >= 0 && view.getUint32(end, true) !== DIRECTORY_END) {
    end -= 1;
  }
  if (end < 0) {
    throw new Error('Not a readable ZIP file');
  }

  const files: { name: string; data: Uint8Array<ArrayBuffer> }[] = [];
  const count = view.getUint16(end + 10, true);
  let entry = view.getUint32(end + 16, true);
  let budget = MAX_UNPACKED_BYTES;
  for (let index = 0; index < count; index += 1) {
    if (view.getUint32(entry, true) !== DIRECTORY_ENTRY) {
      throw new Error('Not a readable ZIP file');
    }
    const flags = view.getUint16(entry + 8, true);
    const method = view.getUint16(entry + 10, true);
    const packedSize = view.getUint32(entry + 20, true);
    const nameLength = view.getUint16(entry + 28, true);
    const header = view.getUint32(entry + 42, true);
    const name = new TextDecoder().decode(zip.subarray(entry + 46, entry + 46 + nameLength));
    entry += 46 + nameLength + view.getUint16(entry + 30, true) + view.getUint16(entry + 32, true);

    if (!name.toLowerCase().endsWith('.ics') || name.startsWith('__MACOSX/')) {
      continue;
    }
    if (view.getUint32(header, true) !== LOCAL_HEADER || flags & ENCRYPTED_FLAG || (method !== 0 && method !== 8)) {
      throw new Error('Not a readable ZIP file');
    }
    const start = header + 30 + view.getUint16(header + 26, true) + view.getUint16(header + 28, true);
    const packed = zip.subarray(start, start + packedSize);
    const data = method === 8 ? await inflate(packed, budget) : packed;
    budget -= data.length;
    files.push({ name, data });
  }
  return files;
}

/** Calendar files are UTF-8; some old programs still write Windows' own encoding. */
function decodeText(data: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {
    return new TextDecoder('windows-1252').decode(data);
  }
}

const baseName = (path: string) => path.split('/').pop()!.replace(/\.(?:ics|ical|icalendar|zip)$/i, '');

/** The calendars in one chosen file; none if it holds no calendar or cannot be read. */
export async function readCalendarFile(file: File): Promise<CalendarFile[]> {
  const data = new Uint8Array(await file.arrayBuffer());
  const isZip = data[0] === 0x50 && data[1] === 0x4b;
  const entries = isZip ? await unzipCalendars(data) : [{ name: file.name, data }];
  return entries.flatMap(({ name, data: content }) => {
    const text = decodeText(content);
    return isIcsText(text) ? [{ name: baseName(name), calendar: parseIcs(text) }] : [];
  });
}
