import type { Employee } from '@prisma/client';
import ExcelJS from 'exceljs';
import { ValidationError } from '../../utils/errors.js';

/** Column headings used in the exported sheet. Import also accepts the aliases below. */
export const SHEET_COLUMNS = [
  { key: 'empId', header: 'Employee ID', width: 14 },
  { key: 'salutation', header: 'Title', width: 8 },
  { key: 'name', header: 'Name', width: 28 },
  { key: 'email', header: 'Email', width: 32 },
  { key: 'phone', header: 'Mobile', width: 14 },
  { key: 'department', header: 'Department', width: 22 },
  { key: 'designation', header: 'Designation', width: 24 },
  { key: 'role', header: 'Role', width: 11 },
  { key: 'active', header: 'Active', width: 8 },
  { key: 'telegram', header: 'Telegram (read-only)', width: 18 },
] as const;

type SheetKey = (typeof SHEET_COLUMNS)[number]['key'];

const ALIASES: Record<string, SheetKey> = {
  'employee id': 'empId',
  'emp id': 'empId',
  empid: 'empId',
  emp_id: 'empId',
  id: 'empId',
  title: 'salutation',
  salutation: 'salutation',
  name: 'name',
  'full name': 'name',
  email: 'email',
  'email id': 'email',
  'college email': 'email',
  mobile: 'phone',
  phone: 'phone',
  'mobile number': 'phone',
  'phone number': 'phone',
  department: 'department',
  dept: 'department',
  designation: 'designation',
  role: 'role',
  access: 'role',
  active: 'active',
  status: 'active',
};

export interface SheetRow {
  rowNumber: number;
  empId: string;
  salutation: string | null;
  name: string | null;
  email: string | null;
  phone: string | null;
  department: string | null;
  designation: string | null;
  role: 'employee' | 'pa' | 'principal' | null;
  active: boolean | null;
  /** Columns present in the sheet; absent columns leave existing values untouched. */
  present: Set<SheetKey>;
}

export const ROLE_TO_SHEET = { employee: 'Staff', pa: 'PA', principal: 'Principal' } as const;

function cellText(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number') return Number.isInteger(value) ? String(value) : String(value);
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object') {
    if ('text' in value && typeof value.text === 'string') return value.text.trim();
    if ('richText' in value) return value.richText.map((r) => r.text).join('').trim();
    if ('result' in value && value.result !== undefined) return cellText(value.result as ExcelJS.CellValue);
    if ('hyperlink' in value && typeof value.hyperlink === 'string') return value.hyperlink.replace(/^mailto:/i, '').trim();
  }
  return String(value).trim();
}

function parseRole(raw: string, row: number): SheetRow['role'] {
  const t = raw.toLowerCase().replace(/[^a-z]/g, '');
  if (!t) return null;
  if (['staff', 'employee', 'faculty', 'teacher', 'user'].includes(t)) return 'employee';
  if (['pa', 'personalassistant', 'assistant'].includes(t)) return 'pa';
  if (t === 'principal') return 'principal';
  throw new ValidationError('bad role', `Row ${row}: role “${raw}” should be Staff, PA or Principal.`);
}

function parseActive(raw: string, row: number): boolean | null {
  const t = raw.toLowerCase().trim();
  if (!t) return null;
  if (['yes', 'y', 'true', '1', 'active'].includes(t)) return true;
  if (['no', 'n', 'false', '0', 'inactive', 'deactivated', 'removed'].includes(t)) return false;
  throw new ValidationError('bad active', `Row ${row}: Active should be Yes or No (found “${raw}”).`);
}

export async function buildStaffWorkbook(people: Employee[]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Campus Assistant';
  const ws = wb.addWorksheet('Staff access', { views: [{ state: 'frozen', ySplit: 1 }] });
  ws.columns = SHEET_COLUMNS.map((c) => ({ header: c.header, key: c.key, width: c.width }));
  ws.getRow(1).font = { bold: true };
  for (const e of people) {
    ws.addRow({
      empId: e.empId,
      salutation: e.salutation ?? '',
      name: e.name,
      email: e.email ?? '',
      phone: e.phone,
      department: e.department ?? '',
      designation: e.designation ?? '',
      role: ROLE_TO_SHEET[e.role],
      active: e.active ? 'Yes' : 'No',
      telegram: e.telegramChatId !== null ? 'Linked' : 'Not linked',
    });
  }
  for (let r = 2; r <= people.length + 1; r++) {
    ws.getCell(`H${r}`).dataValidation = { type: 'list', allowBlank: false, formulae: ['"Staff,PA,Principal"'] };
    ws.getCell(`I${r}`).dataValidation = { type: 'list', allowBlank: false, formulae: ['"Yes,No"'] };
    ws.getCell(`B${r}`).dataValidation = { type: 'list', allowBlank: true, formulae: ['"Dr.,Prof.,Mr.,Ms.,Mrs."'] };
    ws.getCell(`E${r}`).numFmt = '@';
  }
  const help = wb.addWorksheet('How to use');
  help.getColumn(1).width = 110;
  [
    'Edit the “Staff access” sheet and upload it in Staff directory → Upload Excel.',
    'Rows are matched by Employee ID. A new ID adds a person; an existing ID updates them.',
    'Role: Staff, PA or Principal. Only the Principal can give or remove PA access.',
    'Active: No removes someone’s access (their history is kept). People missing from the sheet are NOT removed.',
    'Email must be an @klh.edu.in or @kluniversity.in address. It is used for Google sign-in and the Telegram linking code.',
    'Blank cells keep the current value. The Telegram column is ignored on upload.',
  ].forEach((line) => help.addRow([line]));
  return Buffer.from(await wb.xlsx.writeBuffer());
}

export async function parseStaffWorkbook(data: Buffer): Promise<SheetRow[]> {
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(data as unknown as ArrayBuffer);
  } catch {
    throw new ValidationError('bad xlsx', 'That file could not be read. Upload an Excel .xlsx file.');
  }
  const ws = wb.worksheets.find((w) => w.name === 'Staff access') ?? wb.worksheets[0];
  if (!ws) throw new ValidationError('empty xlsx', 'The workbook has no sheets.');

  const header = ws.getRow(1);
  const columns = new Map<number, SheetKey>();
  header.eachCell((cell, col) => {
    const key = ALIASES[cellText(cell.value).toLowerCase().replace(/\s*\(.*\)\s*$/, '').trim()];
    if (key) columns.set(col, key);
  });
  const present = new Set(columns.values());
  if (!present.has('empId')) {
    throw new ValidationError('no id column', 'The first row must have column headings, including “Employee ID”.');
  }

  const rows: SheetRow[] = [];
  const seen = new Set<string>();
  ws.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return;
    const values = new Map<SheetKey, string>();
    for (const [col, key] of columns) values.set(key, cellText(row.getCell(col).value));
    const empId = values.get('empId') ?? '';
    if (!empId && [...values.values()].every((v) => !v)) return;
    if (!empId) throw new ValidationError('missing id', `Row ${rowNumber}: Employee ID is empty.`);
    if (seen.has(empId)) throw new ValidationError('duplicate id', `Row ${rowNumber}: Employee ID ${empId} appears twice.`);
    seen.add(empId);
    const text = (k: SheetKey) => (values.get(k) ?? '') || null;
    rows.push({
      rowNumber,
      empId,
      salutation: text('salutation'),
      name: text('name'),
      email: text('email'),
      phone: text('phone'),
      department: text('department'),
      designation: text('designation'),
      role: present.has('role') ? parseRole(values.get('role') ?? '', rowNumber) : null,
      active: present.has('active') ? parseActive(values.get('active') ?? '', rowNumber) : null,
      present,
    });
  });
  if (rows.length === 0) throw new ValidationError('no rows', 'The sheet has no staff rows.');
  if (rows.length > 3000) throw new ValidationError('too many rows', 'Upload at most 3,000 people at a time.');
  return rows;
}
