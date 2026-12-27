import { parseCsv } from "@/utils/import/csv";
import { isRepeatingText, parseDateText } from "@/utils/import/date-text";
import { readTickTick } from "@/utils/import/ticktick";
import { readTodoist, todoistProjectName } from "@/utils/import/todoist";

const today = new Date(2026, 11, 27, 12);
const cell = (value: string) => `"${value.replace(/"/g, '""')}"`;

describe("parseCsv", () => {
  it("reads quotes, separators and line breaks inside cells", () => {
    expect(parseCsv('﻿a,"b, ""c""\nd",\r\n\r\ne,f,g')).toEqual([["a", 'b, "c"\nd', ""], ["e", "f", "g"]]);
  });
});

describe("parseDateText", () => {
  const read = (text: string, language = "en") => {
    const date = parseDateText(text, language, today);
    return date && new Date(date.wallTime).toISOString().slice(0, date.hasTime ? 16 : 10);
  };

  it("reads the usual ways to write a date", () => {
    expect(read("2026-12-31")).toBe("2026-12-31");
    expect(read("2026-12-31T09:30:00")).toBe("2026-12-31T09:30");
    expect(read("31 Dec 2026")).toBe("2026-12-31");
    expect(read("Dec 31, 2026 at 5pm")).toBe("2026-12-31T17:00");
    expect(read("Fri 1st January 12:15 am")).toBe("2027-01-01T00:15");
    expect(read("31. Dezember 2026 um 14:00", "de")).toBe("2026-12-31T14:00");
    expect(read("3. März", "de")).toBe("2027-03-03");
    expect(read("31.12.2026", "de")).toBe("2026-12-31");
    expect(read("5 de enero de 2027", "es")).toBe("2027-01-05");
  });

  it("takes the closest year when there is none", () => {
    expect(read("20 Dec")).toBe("2026-12-20");
    expect(read("5 Jan")).toBe("2027-01-05");
  });

  it("does not guess", () => {
    for (const text of ["tomorrow", "31 Feb 2026", "12/11/2026", "every 5 Jan", "Monday", "5 Jan starting 7 Feb", "25:00 5 Jan"]) {
      expect(read(text)).toBeNull();
    }
    expect(["every day", "every! 3 days", "ev monday", "jeden Montag", "cada lunes", "daily"].every(isRepeatingText)).toBe(true);
    expect(["evening", "5 Jan", "cadaver"].some(isRepeatingText)).toBe(false);
  });
});

describe("readTodoist", () => {
  const header = "TYPE,CONTENT,DESCRIPTION,PRIORITY,INDENT,AUTHOR,RESPONSIBLE,DATE,DATE_LANG,TIMEZONE,DURATION,DURATION_UNIT,DEADLINE,DEADLINE_LANG";
  const task = (content: string, { description = "", priority = "4", indent = "1", date = "", zone = "Europe/Berlin", duration = "", deadline = "" } = {}) =>
    ["task", content, description, priority, indent, "Me (1)", "", date, "en", zone, duration, duration ? "minute" : "None", deadline, "en"].map(cell).join(",");
  const other = (type: string, content: string) => [type, content, ...Array(12).fill("")].map(cell).join(",");
  const read = (...rows: string[]) => readTodoist([`﻿${header}`, "meta,view_style=board,,,,,,,,,,,,", ...rows].join("\r\n"), "Home", "Home", today)!;

  it("reads sub-tasks, sections, labels, priorities and comments", () => {
    const { todos, description, issues } = read(
      other("note", "About this project"),
      task("Paint the wall @house @weekend", { priority: "1", description: "white" }),
      task("Buy paint", { indent: "2" }),
      other("note", 'See [[file {"file_name":"list.pdf","file_url":"https://example.com/list.pdf"}]]'),
      task("Ask for a price", { indent: "3", priority: "2" }),
      task("Buy brush", { indent: "2" }),
      ",,,,,,,,,,,,,",
      other("section", "Garden"),
      task("* Mail bob@example.com"),
    );
    const [paint, buy, ask, brush, mail] = todos;
    expect(issues).toEqual([]);
    expect(description).toBe("About this project");
    expect(paint).toMatchObject({ title: "Paint the wall", tags: ["house", "weekend"], impact: 9, description: "white", section: undefined });
    expect(buy).toMatchObject({ parentUid: paint.uid, description: "See list.pdf https://example.com/list.pdf", impact: undefined });
    expect(ask).toMatchObject({ parentUid: buy.uid, impact: 6 });
    expect(brush.parentUid).toBe(paint.uid);
    expect(mail).toMatchObject({ title: "Mail bob@example.com", tags: undefined, section: "Garden", parentUid: undefined });
  });

  it("reads dates in the account's time zone, durations and deadlines", () => {
    const { todos } = read(
      task("timed", { date: "2026-12-31 09:00", zone: "America/New_York", duration: "45" }),
      task("day", { date: "31 Dec 2026", zone: "America/New_York" }),
      task("both", { date: "28 Dec 2026", deadline: "2026-12-31" }),
    );
    expect(todos[0]).toMatchObject({ due: new Date("2026-12-31T14:00:00Z"), durationMinutes: 45 });
    expect(todos[1].due).toEqual(new Date(2026, 11, 31));
    expect(todos[2]).toMatchObject({ due: new Date(2026, 11, 31), notBefore: "2026-12-28" });
  });

  it("keeps what it cannot place in the description, and says so", () => {
    const { todos, issues } = read(task("Bins", { date: "every monday at 7", description: "blue" }), task("Soon", { date: "tomorrow" }));
    expect(todos[0]).toMatchObject({ due: undefined, description: "blue\n\n↻ every monday at 7" });
    expect(todos[1].description).toBe("tomorrow");
    expect(issues).toEqual([{ kind: "todoRepeat", title: "Bins" }, { kind: "dateUnreadable", title: "Soon" }]);
  });

  it("tells equal to-dos apart, the same way each time", () => {
    const uids = () => read(task("Call"), task("Call"), other("section", "S"), task("Call")).todos.map(({ uid }) => uid);
    expect(new Set(uids()).size).toBe(3);
    expect(uids()).toEqual(uids());
  });

  it("takes the project name from the file name", () => {
    expect(todoistProjectName("Home [2203306141]")).toBe("Home");
    expect(todoistProjectName("Home [6Xx7abc]")).toBe("Home");
    expect(todoistProjectName("Home")).toBe("Home");
  });

  it("refuses other files", () => {
    expect(readTodoist("a,b\n1,2", "x", "x")).toBeNull();
    expect(readTickTick("a,b\n1,2")).toBeNull();
  });
});

describe("readTickTick", () => {
  const columns = ["Folder Name", "List Name", "Title", "Kind", "Tags", "Content", "Is Check list", "Start Date", "Due Date", "Reminder", "Repeat", "Priority", "Status", "Created Time", "Completed Time", "Order", "Timezone", "Is All Day", "Is Floating", "Column Name", "Column Order", "View Mode", "taskId", "parentId"];
  const row = (values: Record<string, string>) =>
    columns.map((column) => cell({ "List Name": "Home", Kind: "TEXT", "Is Check list": "N", Priority: "0", Status: "0", Timezone: "Europe/Berlin", "Is All Day": "false", "Is Floating": "false", "Column Name": "Not Sectioned", ...values }[column] ?? "")).join(",");
  const read = (...rows: string[]) =>
    readTickTick(['﻿"Date: 2026-12-27+0000"', '"Version: 7.1"', '"Status: ', "0 Normal", "1 Completed", '2 Archived"', columns.map(cell).join(","), ...rows].join("\n"))!;

  it("reads lists, folders, sub-tasks, tags, priorities and status", () => {
    const lists = read(
      row({ "Folder Name": "Private", Title: "Paint", taskId: "1", Tags: "house, weekend", Priority: "5", Content: "white\r\nmatt" }),
      row({ "Folder Name": "Private", Title: "Buy paint", taskId: "2", parentId: "1", Status: "1" }),
      row({ "List Name": "Work", Title: "Report", taskId: "3", Priority: "1", Status: "2" }),
    );
    expect(lists.map(({ folder, name, todos }) => [folder, name, todos.length])).toEqual([["Private", "Home", 2], [undefined, "Work", 1]]);
    expect(lists[0].todos[0]).toMatchObject({ uid: "ticktick:1", title: "Paint", tags: ["house", "weekend"], impact: 9, description: "white\nmatt", completed: false, section: undefined });
    expect(lists[0].todos[1]).toMatchObject({ parentUid: "ticktick:1", completed: true });
    expect(lists[1].todos[0]).toMatchObject({ impact: 3, completed: true });
  });

  it("takes whole days as the day they mean where the to-do was made", () => {
    const [{ todos }] = read(
      row({ Title: "day", taskId: "1", "Start Date": "2026-12-30T23:00:00+0000", "Due Date": "2026-12-30T23:00:00+0000", "Is All Day": "true" }),
      row({ Title: "timed", taskId: "2", "Start Date": "2026-12-31T08:00:00+0000", "Due Date": "2026-12-31T09:30:00+0000" }),
      row({ Title: "start only", taskId: "3", "Start Date": "2026-12-31T08:00:00+0000" }),
    );
    expect(todos[0].due).toEqual(new Date(2026, 11, 31));
    expect(todos[1]).toMatchObject({ due: new Date("2026-12-31T09:30:00Z"), durationMinutes: 90 });
    expect(todos[2]).toMatchObject({ due: new Date("2026-12-31T08:00:00Z"), durationMinutes: undefined });
  });

  it("turns checklist items into sub-tasks", () => {
    const [{ todos }] = read(row({ Title: "Trip", Kind: "CHECKLIST", "Is Check list": "Y", Content: "For May\n▫Book train\n▪Ask Kim", taskId: "1" }));
    expect(todos.map(({ title, completed, parentUid }) => [title, completed, parentUid])).toEqual([
      ["Trip", false, undefined], ["Book train", false, "ticktick:1"], ["Ask Kim", true, "ticktick:1"],
    ]);
    expect(todos[0].description).toBe("For May");
  });

  it("reports notes and repetitions, and keeps sections that mean something", () => {
    const [{ todos, issues }] = read(
      row({ Title: "Bins", taskId: "1", Repeat: "RRULE:FREQ=WEEKLY;BYDAY=MO", "Column Name": "Chores" }),
      row({ Title: "Idea", taskId: "2", Kind: "NOTE" }),
    );
    expect(issues).toEqual([{ kind: "todoRepeat", title: "Bins" }, { kind: "note", title: "Idea" }]);
    expect(todos.map(({ section, description }) => [section, description])).toEqual([["Chores", "↻ FREQ=WEEKLY;BYDAY=MO"], [undefined, undefined]]);
  });
});
