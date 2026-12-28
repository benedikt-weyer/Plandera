/**
 * Writes `web-vectors.json` with the web app's own code, for `web_vectors.rs`.
 * Needed again only when the encryption or the repeat rules change. Copy it to
 * `apps/frontend/test/web-vectors.test.ts` and run there:
 *
 *   OUT=../desktop/core/tests/web-vectors.json TZ=Europe/Berlin npx jest web-vectors
 *
 * @jest-environment node
 */
const store = new Map<string, string>();
Object.assign(globalThis, { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, String(v)), removeItem: (k: string) => void store.delete(k) }, document: { cookie: '' } });
import fs from 'node:fs';
import { deriveAccountCredentials } from '@/utils/cryptography/kdf';
import { computeApiUserPin, cryptKeyToHex, deriveKekKeyPair, encryptRecordForRecipients, encryptJsonForRecipients } from '@/utils/cryptography/encryption';
import { occurrences, serializeRecurrencePattern } from '@/utils/calendar/recurrence';
import { parseRRule } from '@/utils/calendar/rrule';
jest.setTimeout(300000);
test('vectors', async () => {
  const saltHex = '000102030405060708090a0b0c0d0e0f', email = 'Test@Example.com ', password = 'pässwörd 123 ✓';
  const accounts = [];
  for (const kdfVersion of [1, 2]) {
    const c = await deriveAccountCredentials(email, password, saltHex, kdfVersion);
    accounts.push({ kdfVersion, saltHex, password, authKey: c.authKey, cryptKey: cryptKeyToHex(c.cryptKey), kekPublicKey: (await deriveKekKeyPair(c.cryptKey)).kekPublicKey });
  }
  const c = await deriveAccountCredentials(email, password, saltHex, 2);
  const me = '11111111-1111-4111-8111-111111111111', id = 'AAAAAAAA-2222-4222-8222-222222222222';
  const kek = (await deriveKekKeyPair(c.cryptKey)).kekPublicKey;
  const data = { content: 'Wand streichen – „ganz“ 🎨', completed: false, impact: 8, future_field: { kept: true } };
  const bound = await encryptRecordForRecipients(data, { [me]: kek }, { table: 'can_do_list', id });
  const legacy = await encryptJsonForRecipients(data, { [me]: kek });
  const pin = await computeApiUserPin(c.cryptKey, me, kek);
  const start = new Date(2026, 0, 31, 9, 30);
  const rules: [string, string][] = [
    ['monthly-31', 'FREQ=MONTHLY'], ['weekly-mo-we-fr', 'FREQ=WEEKLY;BYDAY=MO,WE,FR'], ['every-2-weeks-su-start', 'FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,SA;WKST=SU'],
    ['daily-3', 'FREQ=DAILY;INTERVAL=3'], ['last-friday', 'FREQ=MONTHLY;BYDAY=-1FR'], ['last-day', 'FREQ=MONTHLY;BYMONTHDAY=-1'], ['1-and-15', 'FREQ=MONTHLY;BYMONTHDAY=1,15'],
    ['yearly', 'FREQ=YEARLY'], ['count-5', 'FREQ=WEEKLY;COUNT=5'], ['until', 'FREQ=DAILY;UNTIL=20260205T235959Z'], ['workdays', 'FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR'], ['second-weekday', 'FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=2'], ['hourly', 'FREQ=HOURLY'],
  ];
  const two = (n: number) => String(n).padStart(2, '0');
  const local = (d: Date) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}`;
  const recurrence = rules.map(([name, rule]) => {
    const pattern = parseRRule(rule, start);
    const dates: string[] = [];
    if (pattern) for (const date of occurrences(start, pattern)) { if (dates.length === 12) break; dates.push(local(date)); }
    return { name, rule, stored: pattern && serializeRecurrencePattern(pattern), dates };
  });
  fs.writeFileSync(process.env.OUT!, JSON.stringify({ accounts, record: { me, id, data, bound, legacy, pin }, recurrence: { start: local(start), rules: recurrence } }, null, 1));
});
