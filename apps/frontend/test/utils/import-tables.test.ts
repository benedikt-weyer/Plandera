import { readGoogleTasks } from "@/utils/import/google-tasks";
import { dateOrder, guessFields, readTable, readTableTodos } from "@/utils/import/table";

const today = new Date(2026, 11, 27, 12);

describe("readGoogleTasks", () => {
  const read = (...items: object[]) =>
    readGoogleTasks(JSON.stringify({ kind: "tasks#taskLists", items: [{ kind: "tasks#tasks", id: "l", title: "My tasks", items }] }))!;

  it("reads lists, sub-tasks, notes, links and status", () => {
    const [{ name, todos }] = read(
      { id: "1", title: "Paint", notes: "white", status: "needsAction", links: [{ description: "Mail", link: "https://example.com" }] },
      { id: "2", title: "Buy paint", parent: "1", status: "completed" },
      { id: "3", title: "", notes: "only notes\nmore" },
      { id: "4", title: "" },
      { id: "5", title: "Gone", deleted: true },
    );
    expect(name).toBe("My tasks");
    expect(todos.map(({ title }) => title)).toEqual(["Paint", "Buy paint", "only notes"]);
    expect(todos[0]).toMatchObject({ description: "white\n\nMail https://example.com", completed: false, parentUid: undefined });
    expect(todos[1]).toMatchObject({ parentUid: todos[0].uid, completed: true });
  });

  it("takes midnight in UTC as the day, and other times as they are", () => {
    const [{ todos }] = read(
      { id: "1", title: "a", due: "2026-12-31T00:00:00.000Z" },
      { id: "2", title: "b", due: "2026-12-30T23:00:00Z" },
      { id: "3", title: "c" },
    );
    expect(todos.map(({ due }) => due)).toEqual([new Date(2026, 11, 31), new Date("2026-12-30T23:00:00Z"), undefined]);
  });

  it("refuses other files", () => {
    expect(readGoogleTasks("{}")).toBeNull();
    expect(readGoogleTasks("null")).toBeNull();
    expect(readGoogleTasks("a,b")).toBeNull();
  });
});

describe("tables of any app", () => {
  const load = (csv: string, monthFirst = false) => {
    const table = readTable(csv, "List")!;
    return readTableTodos(table, { fields: guessFields(table.columns), monthFirst }, "en", today);
  };

  it("finds the columns by their names, in three languages", () => {
    expect(guessFields(["Task ID", "Task Name", "Notes", "Due Date", "Projects", "Tags", "Priority", "Completed At"]))
      .toEqual({ title: 1, notes: 2, due: 3, list: 4, tags: 5, priority: 6, completed: 7 });
    expect(guessFields(["Aufgabe", "Notizen", "Fällig am", "Liste", "Status"])).toEqual({ title: 0, notes: 1, due: 2, list: 3, completed: 4 });
    expect(guessFields(["Tarea", "Fecha límite", "Prioridad"])).toEqual({ title: 0, due: 1, priority: 2 });
    expect(guessFields(["x", "y"])).toEqual({});
  });

  it("reads to-dos into a project for each list", () => {
    const lists = load(
      "Name;Notes;Due;List;Tags;Priority;Status\nMilk;fresh;31.12.2026;Shop;#food, home;High;open\nMilk;;;Shop;;4;Done\nCall;;;;;none;in progress\n;x;;;;;",
    );
    expect(lists.map(({ name, todos }) => [name, todos.length])).toEqual([["Shop", 2], ["List", 1]]);
    const [first, second] = lists[0].todos;
    expect(first).toMatchObject({ title: "Milk", description: "fresh", due: new Date(2026, 11, 31), tags: ["food", "home"], impact: 9, completed: false });
    expect(second).toMatchObject({ completed: true, impact: undefined, description: "Priority: 4" });
    expect(second.uid).not.toBe(first.uid);
    expect(lists[1].todos[0]).toMatchObject({ completed: false, description: undefined });
  });

  it("takes a completion date as done", () => {
    const [{ todos }] = load("Name,Completed At\na,2026-12-01\nb,");
    expect(todos.map(({ completed }) => completed)).toEqual([true, false]);
  });

  it("finds out the order of day and month where the dates show it", () => {
    const due = (dates: string[], monthFirst?: boolean) =>
      load(["Name,Due", ...dates.map((date) => `x,"${date}"`)].join("\n"), monthFirst)[0].todos.map((todo) => todo.due);
    expect(due(["03/04/2026", "31/12/2026"])).toEqual([new Date(2026, 3, 3), new Date(2026, 11, 31)]);
    expect(due(["03/04/2026", "12/31/2026"])).toEqual([new Date(2026, 2, 4), new Date(2026, 11, 31)]);
    expect(due(["03/04/26"], false)).toEqual([new Date(2026, 3, 3)]);
    expect(due(["03/04/26"], true)).toEqual([new Date(2026, 2, 4)]);
    expect(due(["03.04.2026"], true)).toEqual([new Date(2026, 3, 3)]);
    expect(due(["3/4/2026, 5:30 PM"], true)).toEqual([new Date(2026, 2, 4, 17, 30)]);
    expect(due(["2026-12-31T09:00:00.000Z", "2026-12-31 09:15"])).toEqual([new Date("2026-12-31T09:00:00Z"), new Date(2026, 11, 31, 9, 15)]);

    const order = (date: string) => dateOrder(readTable(`Due\n${date}`, "")!, 0);
    expect([order("03/04/2026"), order("03.04.2026"), order("1 Jan"), order("13/4/2026"), order("4/13/2026")]).toEqual([null, "any", "any", "dayFirst", "monthFirst"]);
  });

  it("keeps dates it cannot read, and says so", () => {
    const [{ todos, issues }] = load("Name,Due\na,every week\nb,soon");
    expect(todos.map(({ description }) => description)).toEqual(["↻ every week", "soon"]);
    expect(issues.map(({ kind }) => kind)).toEqual(["todoRepeat", "dateUnreadable"]);
  });

  it("needs a title column and at least one row", () => {
    expect(readTable("Name,Due\n", "x")).toBeNull();
    expect(readTableTodos(readTable("x,y\n1,2", "x")!, { fields: {}, monthFirst: false }, "en", today)).toEqual([]);
  });
});
