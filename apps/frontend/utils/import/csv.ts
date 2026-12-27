/** Rows of a CSV text (RFC 4180). Cells in quotes may hold separators and line breaks. */
export function parseCsv(text: string, separator = ','): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;

  const endRow = () => {
    row.push(cell);
    cell = '';
    if (row.some((value) => value !== '')) {
      rows.push(row);
    }
    row = [];
  };

  for (let index = text.charCodeAt(0) === 0xfeff ? 1 : 0; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char !== '"') {
        cell += char;
      } else if (text[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else {
        quoted = false;
      }
    } else if (char === '"' && cell === '') {
      quoted = true;
    } else if (char === separator) {
      row.push(cell);
      cell = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[index + 1] === '\n') {
        index += 1;
      }
      endRow();
    } else {
      cell += char;
    }
  }
  endRow();
  return rows;
}

/** A row by column name; columns it lacks are empty. */
export type CsvRecord = (column: string) => string;

/**
 * The rows below the header that has all `columns`, wherever it is in the file
 * (some exports begin with other lines); null if there is none.
 */
export function readCsvTable(text: string, columns: string[]): CsvRecord[] | null {
  // Spreadsheet programs save with semicolons in many countries.
  for (const separator of [',', ';']) {
    const rows = parseCsv(text, separator);
    const headerIndex = rows.findIndex((row) => columns.every((column) => row.some((cell) => cell.trim() === column)));
    if (headerIndex >= 0) {
      const positions = new Map(rows[headerIndex].map((cell, position) => [cell.trim(), position]));
      return rows.slice(headerIndex + 1).map((row) => (column) => row[positions.get(column) ?? -1]?.trim() ?? '');
    }
  }
  return null;
}
