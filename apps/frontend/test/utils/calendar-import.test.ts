import { deflateRawSync } from "node:zlib";
import { DecompressionStream as NodeDecompressionStream, ReadableStream as NodeReadableStream } from "node:stream/web";
import { Blob as NodeBlob } from "node:buffer";
import { TextDecoder as NodeTextDecoder } from "node:util";
import type { DecryptedBackendInterface } from "@/utils/api/decrypted-backend-interface";
import { parseIcs } from "@/utils/calendar/ics-parser";
import { planImport, runImport, startRecord, undoImport, type ImportRecord } from "@/utils/import/calendar-import";
import { readImportFile } from "@/utils/import/import-files";

// Browsers have these; jsdom does not.
Object.assign(globalThis, {
  DecompressionStream: NodeDecompressionStream, ReadableStream: NodeReadableStream, Blob: NodeBlob, TextDecoder: NodeTextDecoder,
});

const ics = (...lines: string[]) => ["BEGIN:VCALENDAR", ...lines, "END:VCALENDAR"].join("\r\n");
const vevent = (uid: string) => ["BEGIN:VEVENT", `UID:${uid}`, `SUMMARY:${uid}`, "DTSTART:20260710T100000Z", "END:VEVENT"];

/** The parts of the backend an import uses, in memory. */
function fakeBackend() {
  let next = 0;
  let failAfter = Infinity;
  const table = () => {
    const rows = new Map<string, any>();
    return {
      rows,
      getAll: async () => ({ data: [...rows.values()], error: null }),
      create: async (request: object) => {
        if (next >= failAfter) {
          throw new Error("offline.");
        }
        const row = { id: `id-${(next += 1)}`, ...request };
        rows.set(row.id, row);
        return { data: row, error: null };
      },
      delete: async (id: string) => ({ error: rows.delete(id) ? null : "Not found" }),
    };
  };
  const tables = { calendars: table(), calendarEvents: table(), projects: table(), canDoList: table() };
  return { ...tables, backend: tables as unknown as DecryptedBackendInterface, failAfter: (n: number) => { failAfter = next + n; } };
}

const file = [{
  name: "Work",
  ...parseIcs(ics("X-WR-CALNAME:Work", ...vevent("a"), ...vevent("b"),
    "BEGIN:VTODO", "UID:child", "RELATED-TO:parent", "SUMMARY:Child", "END:VTODO",
    "BEGIN:VTODO", "UID:parent", "SUMMARY:Parent", "END:VTODO",
    "BEGIN:VTODO", "UID:old", "SUMMARY:Old", "STATUS:COMPLETED", "END:VTODO")) as Omit<ReturnType<typeof parseIcs>, "name">,
}];

async function importAll(fake: ReturnType<typeof fakeBackend>, last: ImportRecord | null = null) {
  const plan = await planImport(file, fake.backend);
  const record = startRecord(last);
  const choices = plan.sources.map((planned) => ({ planned, calendarId: planned.knownCalendarId, projectId: planned.knownProjectId }));
  const error = await runImport(plan, choices, fake.backend, record, { untitled: "Untitled", includeCompleted: false }).then(() => null, (e) => e);
  record.incomplete = !!error;
  return { plan, record, error };
}

describe("calendar import", () => {
  it("adds events and open to-dos, with sub-tasks below their parents", async () => {
    const fake = fakeBackend();
    await importAll(fake);
    const [calendar] = fake.calendars.rows.values();
    expect(calendar).toMatchObject({ name: "Work", type: "regular" });
    expect([...fake.calendarEvents.rows.values()].map(({ title, calendar_id }) => [title, calendar_id])).toEqual([["a", calendar.id], ["b", calendar.id]]);
    const tasks = [...fake.canDoList.rows.values()];
    const parent = tasks.find(({ content }) => content === "Parent");
    expect(tasks).toHaveLength(2);
    expect(tasks.find(({ content }) => content === "Child").parent_task_id).toBe(parent.id);
  });

  it("adds nothing twice", async () => {
    const fake = fakeBackend();
    await importAll(fake);
    const { plan, record } = await importAll(fake);
    expect(plan.sources[0]).toMatchObject({ events: [], openTodos: [], known: 4 });
    expect(record).toMatchObject({ calendars: [], projects: [], events: [], tasks: [] });
    expect(fake.calendarEvents.rows.size).toBe(2);
  });

  it("goes on after a failure, and undoes both parts together", async () => {
    const fake = fakeBackend();
    fake.failAfter(2);
    const first = await importAll(fake);
    expect(first.error).toEqual(new Error("offline."));
    expect(first.record.events).toHaveLength(1);

    fake.failAfter(Infinity);
    const second = await importAll(fake, first.record);
    expect(second.error).toBeNull();
    expect(fake.calendars.rows.size).toBe(1);
    expect(fake.calendarEvents.rows.size).toBe(2);

    expect(await undoImport(second.record, fake.backend)).toBe(0);
    for (const table of [fake.calendars, fake.calendarEvents, fake.projects, fake.canDoList]) {
      expect(table.rows.size).toBe(0);
    }
  });

  it("keeps a new calendar that got other events since", async () => {
    const fake = fakeBackend();
    const { record } = await importAll(fake);
    await fake.calendarEvents.create({ title: "mine", calendar_id: record.calendars[0] });
    await undoImport(record, fake.backend);
    expect([...fake.calendarEvents.rows.values()].map(({ title }) => title)).toEqual(["mine"]);
    expect(fake.calendars.rows.size).toBe(1);
  });
});

describe("to-do lists with folders and sections", () => {
  const todo = (uid: string, section?: string) => ({ uid, title: uid, section, completed: false });
  const lists = [
    { name: "Home", folder: "Private", events: [], issues: [], todos: [todo("1"), todo("2", "Garden"), todo("3", "Garden")] },
    { name: "Sport", folder: "Private", events: [], issues: [], todos: [todo("4")] },
  ];
  const run = async (fake: ReturnType<typeof fakeBackend>, sources: typeof lists) => {
    const plan = await planImport(sources, fake.backend);
    const record = startRecord(null);
    await runImport(plan, plan.sources.map((planned) => ({ planned, projectId: planned.knownProjectId })), fake.backend, record, { untitled: "", includeCompleted: false });
    return record;
  };
  const tree = (fake: ReturnType<typeof fakeBackend>) =>
    [...fake.projects.rows.values()].map(({ name, parent_id }) => `${fake.projects.rows.get(parent_id)?.name ?? ""}/${name}`);
  const expected = ["/Private", "Private/Home", "Home/Garden", "Private/Sport"];

  it("become nested projects, which are used again and undone from the inside", async () => {
    const fake = fakeBackend();
    const record = await run(fake, lists);
    expect(tree(fake)).toEqual(expected);
    const inProject = Object.fromEntries([...fake.canDoList.rows.values()].map(({ content, project_id }) => [content, fake.projects.rows.get(project_id).name]));
    expect(inProject).toEqual({ 1: "Home", 2: "Garden", 3: "Garden", 4: "Sport" });

    const later = [{ ...lists[0], todos: [...lists[0].todos, todo("5", "Garden")] }, { ...lists[1], name: "Music", todos: [todo("6")] }];
    const second = await run(fake, later);
    expect(second.tasks).toHaveLength(2);
    expect(tree(fake)).toEqual([...expected, "Private/Music"]);
    await undoImport(second, fake.backend);
    expect(tree(fake)).toEqual(expected);

    await undoImport(record, fake.backend);
    expect(fake.projects.rows.size).toBe(0);
    expect(fake.canDoList.rows.size).toBe(0);
  });
});

/** A small ZIP; checksums are left at 0, nobody reads them. */
function zip(entries: Record<string, string>): Buffer {
  const locals: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(entries)) {
    const packed = deflateRawSync(content);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt32LE(packed.length, 20);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42);
    locals.push(local, Buffer.from(name), packed);
    directory.push(entry, Buffer.from(name));
    offset += 30 + name.length + packed.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...directory, end]);
}
const asFile = (name: string, data: Buffer | string) => {
  const bytes = new Uint8Array(Buffer.from(data as string));
  return { name, arrayBuffer: async () => bytes.buffer } as unknown as File;
};

describe("readImportFile", () => {
  it("opens the ZIP file Google exports", async () => {
    const { sources: files } = await readImportFile(asFile("me.ical.zip", zip({ "me@example.com.ics": ics(...vevent("a")), "Family.ics": ics(...vevent("b")), "notes.txt": "x" })));
    expect(files.map(({ name, events }) => [name, events.length])).toEqual([["me@example.com", 1], ["Family", 1]]);
  });

  it("opens a Todoist backup, also with two projects of one name", async () => {
    const csv = "TYPE,CONTENT,INDENT\ntask,Call,1";
    const { sources: files } = await readImportFile(asFile("backup.zip", zip({ "Home [1].csv": csv, "Home [2].csv": csv, "Work [3].csv": csv })));
    expect(files.map(({ name }) => name)).toEqual(["Home", "Home", "Work"]);
    expect(new Set(files.map(({ todos }) => todos[0].uid)).size).toBe(3);
  });

  it("opens Google Takeout and hands over tables of unknown apps", async () => {
    const tasks = JSON.stringify({ kind: "tasks#taskLists", items: [{ title: "My tasks", items: [{ id: "1", title: "Call" }] }] });
    const { sources, tables } = await readImportFile(
      asFile("takeout.zip", zip({ "Takeout/Tasks/Tasks.json": tasks, "Takeout/Other/data.json": "{}", "Takeout/list.csv": "Name;Date\nMilk;1.1.2027" })),
    );
    expect(sources.map(({ name, todos }) => [name, todos.length])).toEqual([["My tasks", 1]]);
    expect(tables).toEqual([{ name: "list", columns: ["Name", "Date"], rows: [["Milk", "1.1.2027"]] }]);
  });

  it("reads the encoding of old Windows programs", async () => {
    const { sources: [{ events }] } = await readImportFile(asFile("a.ics", Buffer.from(ics("BEGIN:VEVENT", "UID:u", "SUMMARY:Müll", "DTSTART:20260710", "END:VEVENT"), "latin1")));
    expect(events[0].title).toBe("Müll");
  });

  it("finds nothing in other files", async () => {
    expect(await readImportFile(asFile("a.txt", "hello"))).toEqual({ sources: [], tables: [] });
    await expect(readImportFile(asFile("a.zip", "PK nonsense"))).rejects.toThrow("ZIP");
  });
});
