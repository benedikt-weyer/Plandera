//! The to-do lists: order, sub-tasks, recommendations, the project tree and quick entry.

use std::collections::{HashMap, HashSet};

use chrono::{Datelike, Local, NaiveDate, NaiveDateTime, Timelike};

use crate::{
    model::{Project, Task},
    recurrence::{Time, day_of, shift_days, start_of_day, to_local},
};

/// Which to-dos are shown.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub enum List {
    #[default]
    MyDay,
    Recommended,
    All,
    Inbox,
    Project(String),
}

impl List {
    /// Lists that go across projects say which one a to-do is in.
    pub fn shows_projects(&self) -> bool {
        matches!(self, Self::MyDay | Self::Recommended | Self::All)
    }

    fn holds(&self, task: &Task) -> bool {
        match self {
            Self::MyDay => task.my_day,
            Self::Recommended | Self::All => true,
            Self::Inbox => task.project_id.is_none(),
            Self::Project(id) => task.project_id.as_ref() == Some(id),
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct TaskRow<'a> {
    pub task: &'a Task,
    pub depth: usize,
}

/// The open to-dos of a list with their sub-tasks below them, and the completed ones, newest first.
pub fn rows<'a>(
    tasks: &'a [Task],
    list: &List,
    now: NaiveDateTime,
) -> (Vec<TaskRow<'a>>, Vec<&'a Task>) {
    if *list == List::Recommended {
        return (
            recommended(tasks, now)
                .into_iter()
                .map(|task| TaskRow { task, depth: 0 })
                .collect(),
            Vec::new(),
        );
    }
    let open: Vec<&Task> = tasks
        .iter()
        .filter(|task| !task.completed && list.holds(task))
        .collect();
    let ids: HashSet<&str> = open.iter().map(|task| task.id.as_str()).collect();
    let mut children: HashMap<Option<&str>, Vec<&Task>> = HashMap::new();
    for task in &open {
        let parent = task
            .parent_id
            .as_deref()
            .filter(|parent| ids.contains(parent) && *parent != task.id);
        children.entry(parent).or_default().push(task);
    }
    let mut rows = Vec::with_capacity(open.len());
    let mut seen = HashSet::new();
    let mut waiting: Vec<(&Task, usize)> = children
        .get(&None)
        .into_iter()
        .flatten()
        .rev()
        .map(|task| (*task, 0))
        .collect();
    // To-dos in a circle of parents have no top; each starts one, so that none is lost
    let mut rest = open.iter();
    loop {
        while let Some((task, depth)) = waiting.pop() {
            if seen.insert(task.id.as_str()) {
                rows.push(TaskRow { task, depth });
                waiting.extend(
                    children
                        .get(&Some(task.id.as_str()))
                        .into_iter()
                        .flatten()
                        .rev()
                        .map(|child| (*child, depth + 1)),
                );
            }
        }
        match rest.find(|task| !seen.contains(task.id.as_str())) {
            Some(task) => waiting.push((task, 0)),
            None => break,
        }
    }
    let mut completed: Vec<&Task> = tasks
        .iter()
        .filter(|task| task.completed && list.holds(task))
        .collect();
    completed.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    (rows, completed)
}

/// A to-do with everything below it.
pub fn with_subtasks(tasks: &[Task], id: &str) -> Vec<String> {
    let mut found = vec![id.to_owned()];
    let mut next = 0;
    while next < found.len() {
        let below: Vec<String> = tasks
            .iter()
            .filter(|task| {
                task.parent_id.as_ref() == Some(&found[next]) && !found.contains(&task.id)
            })
            .map(|task| task.id.clone())
            .collect();
        found.extend(below);
        next += 1;
    }
    found
}

/// One number from impact and urgency, 1 to 10.
pub fn priority(task: &Task) -> Option<i64> {
    match (task.impact.max(0), task.urgency.max(0)) {
        (0, 0) => None,
        (0, one) | (one, 0) => Some(one),
        (impact, urgency) => Some((impact + urgency + 1) / 2),
    }
}

fn due_bonus(task: &Task, today: NaiveDate) -> i64 {
    match task.due.map(|due| (day_of(due) - today).num_days()) {
        None => 0,
        Some(..0) => 15,
        Some(0) => 12,
        Some(1) => 8,
        Some(..=3) => 5,
        Some(..=7) => 2,
        Some(_) => 0,
    }
}

fn score(task: &Task, tasks: &[Task], today: NaiveDate) -> i64 {
    let own = |task: &Task| task.impact + task.urgency + due_bonus(task, today);
    // What blocks others comes before them
    let blocked = tasks
        .iter()
        .filter(|other| other.blocked_by.as_ref() == Some(&task.id) && !other.completed)
        .map(own)
        .max();
    own(task) + blocked.map_or(0, |score| score + 5)
}

fn doable_today(task: &Task, now: NaiveDateTime) -> bool {
    let started = task
        .allowed_from
        .as_ref()
        .is_none_or(|from| now.date().to_string() >= *from);
    let weekday = task.allowed_weekdays.is_empty()
        || task
            .allowed_weekdays
            .contains(&now.weekday().num_days_from_sunday());
    let in_time = task
        .allowed_time
        .is_none_or(|(_, end)| now.hour() * 60 + now.minute() < end);
    started && weekday && in_time
}

fn recommended(tasks: &[Task], now: NaiveDateTime) -> Vec<&Task> {
    let mut scored: Vec<(i64, &Task)> = tasks
        .iter()
        .filter(|task| !task.completed && doable_today(task, now))
        .map(|task| (score(task, tasks, now.date()), task))
        .collect();
    scored.sort_by(|(a, first), (b, second)| {
        b.cmp(a)
            .then_with(|| second.created_at.cmp(&first.created_at))
    });
    scored.into_iter().take(20).map(|(_, task)| task).collect()
}

/// Due dates without a time are stored as midnight, by older versions as midnight in UTC.
pub fn is_whole_day(due: Time) -> bool {
    to_local(due).num_seconds_from_midnight() == 0 || due.timestamp().rem_euclid(24 * 60 * 60) == 0
}

#[derive(Debug, Clone, PartialEq)]
pub struct ProjectRow {
    pub project: Project,
    pub depth: usize,
    pub has_children: bool,
    /// The projects above it, outermost first: id and name.
    pub above: Vec<(String, String)>,
}

/// Every project, parents before their children. One whose parent is missing
/// counts as top level, and so does one in a circle of parents.
pub fn project_tree(projects: &[Project]) -> Vec<ProjectRow> {
    fn add(
        project: &Project,
        above: &[(String, String)],
        projects: &[Project],
        seen: &mut HashSet<String>,
        rows: &mut Vec<ProjectRow>,
    ) {
        if !seen.insert(project.id.clone()) {
            return;
        }
        let below: Vec<&Project> = projects
            .iter()
            .filter(|other| other.parent_id.as_ref() == Some(&project.id) && other.id != project.id)
            .collect();
        rows.push(ProjectRow {
            project: project.clone(),
            depth: above.len(),
            has_children: !below.is_empty(),
            above: above.to_vec(),
        });
        let above: Vec<_> = above
            .iter()
            .cloned()
            .chain([(project.id.clone(), project.name.clone())])
            .collect();
        for child in below {
            add(child, &above, projects, seen, rows);
        }
    }
    let mut projects = projects.to_vec();
    projects.sort_by_key(|project| project.order);
    let ids: HashSet<&str> = projects.iter().map(|project| project.id.as_str()).collect();
    let (mut rows, mut seen) = (Vec::new(), HashSet::new());
    for project in projects.iter().filter(|project| {
        project
            .parent_id
            .as_deref()
            .is_none_or(|parent| !ids.contains(parent))
    }) {
        add(project, &[], &projects, &mut seen, &mut rows);
    }
    for project in &projects {
        add(project, &[], &projects, &mut seen, &mut rows);
    }
    rows
}

/// Open to-dos per project, with those of its sub-projects, so nothing hides in a closed project.
pub fn count_open(tasks: &[Task], tree: &[ProjectRow]) -> HashMap<String, usize> {
    let above: HashMap<&str, &ProjectRow> = tree
        .iter()
        .map(|row| (row.project.id.as_str(), row))
        .collect();
    let mut counts = HashMap::new();
    for project in tasks
        .iter()
        .filter(|task| !task.completed)
        .filter_map(|task| task.project_id.as_deref())
    {
        *counts.entry(project.to_owned()).or_insert(0) += 1;
        for (id, _) in above
            .get(project)
            .map(|row| row.above.as_slice())
            .unwrap_or_default()
        {
            *counts.entry(id.clone()).or_insert(0) += 1;
        }
    }
    counts
}

/// What was typed into the quick entry, with its tags read as in the web app:
/// `#p5`, `#i7u3`, `#d1h30m`, `#duetomorrow`, `#due4d`, `#duefriday`, `#due2026-12-31`, `#day`.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct QuickEntry {
    pub content: String,
    pub impact: Option<i64>,
    pub urgency: Option<i64>,
    pub duration_minutes: Option<i64>,
    pub due: Option<NaiveDate>,
    pub my_day: bool,
}

impl QuickEntry {
    pub fn read(text: &str) -> Self {
        Self::read_on(text, Local::now().date_naive())
    }

    pub fn read_on(text: &str, today: NaiveDate) -> Self {
        let mut entry = Self::default();
        let words: Vec<&str> = text
            .split_whitespace()
            .filter(|word| !entry.take_tag(&word.to_lowercase(), today))
            .collect();
        entry.content = words.join(" ");
        entry
    }

    /// Whether the word was a tag.
    fn take_tag(&mut self, word: &str, today: NaiveDate) -> bool {
        let Some(tag) = word.strip_prefix('#') else {
            return false;
        };
        let digit = |text: &str| {
            text.parse::<i64>()
                .ok()
                .filter(|value| text.len() == 1 && *value >= 1)
        };
        if tag == "day" {
            self.my_day = true;
        } else if let Some(due) = tag.strip_prefix("due").and_then(|day| read_day(day, today)) {
            self.due = Some(due);
        } else if let Some(value) = tag.strip_prefix('p').and_then(digit) {
            (self.impact, self.urgency) = (Some(value), Some(value));
        } else if let Some((impact, urgency)) = tag
            .strip_prefix('i')
            .and_then(|rest| rest.split_once('u'))
            .and_then(|(i, u)| digit(i).zip(digit(u)))
        {
            (self.impact, self.urgency) = (Some(impact), Some(urgency));
        } else if let Some(value) = tag.strip_prefix('i').and_then(digit) {
            self.impact = Some(value);
        } else if let Some(value) = tag.strip_prefix('u').and_then(digit) {
            self.urgency = Some(value);
        } else if let Some(minutes) = tag.strip_prefix('d').and_then(read_duration) {
            self.duration_minutes = Some(minutes);
        } else {
            return false;
        }
        true
    }
}

fn read_day(text: &str, today: NaiveDate) -> Option<NaiveDate> {
    const WEEKDAYS: [&str; 7] = [
        "sunday",
        "monday",
        "tuesday",
        "wednesday",
        "thursday",
        "friday",
        "saturday",
    ];
    if let Ok(day) = text.parse::<NaiveDate>() {
        return Some(day);
    }
    let days = match text {
        "today" => 0,
        "tomorrow" => 1,
        "week" => 7,
        _ => match text
            .strip_suffix('d')
            .and_then(|days| days.parse::<i64>().ok())
        {
            Some(days) => days,
            None => {
                let name = text.strip_prefix("next").unwrap_or(text);
                let wanted = WEEKDAYS.iter().position(|weekday| *weekday == name)? as i64;
                let until =
                    (wanted - i64::from(today.weekday().num_days_from_sunday())).rem_euclid(7);
                if until == 0 { 7 } else { until }
            }
        },
    };
    Some(shift_days(today, days))
}

/// `90`, `40m`, `2h`, `2h40` or `2h40m` in minutes.
pub fn read_duration(text: &str) -> Option<i64> {
    let text = text.trim().to_lowercase();
    let number = |text: &str| text.parse::<u16>().ok().map(i64::from);
    match text.split_once('h') {
        Some((hours, "")) => Some(number(hours)? * 60),
        Some((hours, minutes)) => {
            Some(number(hours)? * 60 + number(minutes.strip_suffix('m').unwrap_or(minutes))?)
        }
        None => number(text.strip_suffix('m').unwrap_or(&text)),
    }
}

/// How a due day is stored.
pub fn due_time(day: NaiveDate) -> Time {
    start_of_day(day)
}
