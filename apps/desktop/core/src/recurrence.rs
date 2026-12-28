//! When a repeating event happens: `utils/calendar/recurrence.ts` and `rrule.ts` in Rust.
//!
//! The meaning follows RFC 5545: the start is always the first occurrence, and
//! a month without the wanted day (the 31st, 29 February) is skipped.
//! Occurrences keep the time of day of the start in local time.

use std::collections::VecDeque;

use chrono::{
    DateTime, Datelike, Days, Local, Months, NaiveDate, NaiveDateTime, NaiveTime, SecondsFormat,
    TimeDelta, TimeZone, Utc,
};
use serde::{Deserialize, Serialize};

pub type Time = DateTime<Utc>;

/// A rule that never matches again (30 February) stops here instead of looping forever.
const MAX_EMPTY_PERIODS: u32 = 1000;
const MAX_COUNT: usize = 20_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Frequency {
    Daily,
    Weekly,
    BiWeekly,
    Monthly,
    Yearly,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Pattern {
    pub frequency: Frequency,
    #[serde(default = "one")]
    pub interval: u32,
    #[serde(
        rename = "end_date",
        default,
        skip_serializing_if = "Option::is_none",
        serialize_with = "write_time"
    )]
    pub end: Option<Time>,
    /// 0 is Sunday.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub days_of_week: Option<Vec<u32>>,
    /// Which of the matching days of a month; negative counts from its end.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub positions: Option<Vec<i32>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub month_days: Option<Vec<i32>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub week_start: Option<u32>,
}

fn one() -> u32 {
    1
}

#[allow(clippy::ref_option, reason = "serde asks for this shape")]
fn write_time<S: serde::Serializer>(time: &Option<Time>, serializer: S) -> Result<S::Ok, S::Error> {
    match time {
        Some(time) => serializer.serialize_str(&iso(*time)),
        None => serializer.serialize_none(),
    }
}

/// As JavaScript writes times, which is how they are stored everywhere.
pub fn iso(time: Time) -> String {
    time.to_rfc3339_opts(SecondsFormat::Millis, true)
}

pub fn parse_time(text: &str) -> Option<Time> {
    if let Ok(time) = DateTime::parse_from_rfc3339(text) {
        return Some(time.to_utc());
    }
    // As JavaScript reads them: a bare date is midnight in UTC, a time without a zone is local
    if let Ok(date) = text.parse::<NaiveDate>() {
        return Some(date.and_time(NaiveTime::MIN).and_utc());
    }
    let local = text
        .parse::<NaiveDateTime>()
        .or_else(|_| NaiveDateTime::parse_from_str(text, "%Y-%m-%dT%H:%M"));
    local.ok().map(from_local)
}

pub fn to_local(time: Time) -> NaiveDateTime {
    time.with_timezone(&Local).naive_local()
}

/// Wall time to an instant. A time that the clock change skips moves an hour on; of a doubled one the first counts.
pub fn from_local(local: NaiveDateTime) -> Time {
    Local
        .from_local_datetime(&local)
        .earliest()
        .or_else(|| {
            Local
                .from_local_datetime(&(local + TimeDelta::hours(1)))
                .earliest()
        })
        .map_or_else(|| local.and_utc(), |time| time.to_utc())
}

pub fn day_of(time: Time) -> NaiveDate {
    to_local(time).date()
}

pub fn start_of_day(day: NaiveDate) -> Time {
    from_local(day.and_time(NaiveTime::MIN))
}

/// The last millisecond of the day.
pub fn end_of_day(day: NaiveDate) -> Time {
    from_local(
        day.and_hms_milli_opt(23, 59, 59, 999)
            .expect("a valid time"),
    )
}

pub fn shift_days(day: NaiveDate, days: i64) -> NaiveDate {
    day.checked_add_signed(TimeDelta::days(days)).unwrap_or(day)
}

/// The same time of day, some days on.
pub fn shift_time(time: Time, days: i64) -> Time {
    let local = to_local(time);
    from_local(shift_days(local.date(), days).and_time(local.time()))
}

pub fn start_of_week(day: NaiveDate, week_starts_on: u32) -> NaiveDate {
    day - Days::new(u64::from(
        (day.weekday().num_days_from_sunday() + 7 - week_starts_on % 7) % 7,
    ))
}

pub fn days_in_month(day: NaiveDate) -> u32 {
    let first = day.with_day(1).expect("every month has a first");
    (first + Months::new(1))
        .signed_duration_since(first)
        .num_days() as u32
}

impl Pattern {
    pub fn every(frequency: Frequency, interval: u32) -> Self {
        Self {
            frequency,
            interval,
            end: None,
            days_of_week: None,
            positions: None,
            month_days: None,
            week_start: None,
        }
    }

    /// Reads the stored rule: JSON, or a calendar file's own `FREQ=…` in events copied from one.
    pub fn parse(rule: &str, start: Time) -> Option<Self> {
        if rule.starts_with("FREQ=") {
            return parse_rrule(rule, start);
        }
        #[derive(Deserialize)]
        struct Kind {
            frequency: String,
        }
        if serde_json::from_str::<Kind>(rule).ok()?.frequency == "none" {
            return None;
        }
        serde_json::from_str(rule)
            .inspect_err(|error| tracing::warn!(%error, "unreadable repeat rule"))
            .ok()
    }

    pub fn to_rule(&self) -> String {
        serde_json::to_string(self).expect("a pattern is plain data")
    }

    /// The pattern moved by whole days, for a series that was moved to another day.
    #[must_use]
    pub fn shifted(&self, days: i64) -> Self {
        let mut pattern = self.clone();
        pattern.end = pattern.end.map(|end| shift_time(end, days));
        if let Some(weekdays) = &mut pattern.days_of_week {
            for weekday in weekdays {
                *weekday = (i64::from(*weekday) + days).rem_euclid(7) as u32;
            }
        }
        pattern
    }

    /// The occurrences, oldest first and endless without an end date. With
    /// `from`, periods that lie completely before it may be left out.
    pub fn occurrences(&self, start: Time, from: Option<Time>) -> Occurrences<'_> {
        let local = to_local(start);
        let interval = i64::from(self.interval.max(1));
        let elapsed_to =
            |first: NaiveDate| from.map_or(0, |from| (day_of(from) - first).num_days());
        // One period early, so that none is missed
        let first_period = |elapsed: i64, length: i64| (elapsed.div_euclid(length) - 1).max(0);
        let (step, origin, index) = match self.frequency {
            Frequency::Daily => (
                interval,
                local.date(),
                first_period(elapsed_to(local.date()), interval),
            ),
            Frequency::Weekly | Frequency::BiWeekly => {
                let days = interval
                    * if self.frequency == Frequency::BiWeekly {
                        14
                    } else {
                        7
                    };
                let week = start_of_week(local.date(), self.week_start.unwrap_or(1));
                (days, week, first_period(elapsed_to(week), days))
            }
            Frequency::Monthly | Frequency::Yearly => {
                let months = interval
                    * if self.frequency == Frequency::Yearly {
                        12
                    } else {
                        1
                    };
                let first = local.date().with_day(1).expect("every month has a first");
                let elapsed = from.map_or(0, |from| {
                    let day = day_of(from);
                    i64::from(day.year() - first.year()) * 12 + i64::from(day.month())
                        - i64::from(first.month())
                });
                (months, first, first_period(elapsed, months))
            }
        };
        let mut ready = VecDeque::new();
        if index == 0 {
            ready.push_back(start);
        }
        Occurrences {
            pattern: self,
            start,
            time: local.time(),
            origin,
            step,
            index,
            ready,
            empty: 0,
        }
    }

    /// The first occurrence on a later day than `day`.
    pub fn next_after(&self, start: Time, day: NaiveDate, exceptions: &[Time]) -> Option<Time> {
        let after = end_of_day(day);
        self.occurrences(start, Some(after))
            .find(|time| *time > after && !is_exception(*time, exceptions))
    }

    fn days_matching(&self, month: NaiveDate, start_day: u32) -> Vec<u32> {
        let length = days_in_month(month);
        let mut days: Vec<u32> =
            if let Some(weekdays) = self.days_of_week.as_ref().filter(|days| !days.is_empty()) {
                let matching: Vec<u32> = (1..=length)
                    .filter(|day| {
                        let date = month.with_day(*day).expect("within the month");
                        weekdays.contains(&date.weekday().num_days_from_sunday())
                    })
                    .collect();
                match self
                    .positions
                    .as_ref()
                    .filter(|positions| !positions.is_empty())
                {
                    None => matching,
                    Some(positions) => positions
                        .iter()
                        .filter_map(|position| {
                            let index = if *position > 0 {
                                position - 1
                            } else {
                                matching.len() as i32 + position
                            };
                            matching.get(usize::try_from(index).ok()?).copied()
                        })
                        .collect(),
                }
            } else {
                let wanted = self
                    .month_days
                    .clone()
                    .filter(|days| !days.is_empty())
                    .unwrap_or(vec![start_day as i32]);
                wanted
                    .into_iter()
                    .map(|day| {
                        if day > 0 {
                            day
                        } else {
                            length as i32 + day + 1
                        }
                    })
                    .filter_map(|day| {
                        u32::try_from(day)
                            .ok()
                            .filter(|day| (1..=length).contains(day))
                    })
                    .collect()
            };
        days.sort_unstable();
        days.dedup();
        days
    }
}

/// Whether this occurrence was taken out of its series.
pub fn is_exception(time: Time, exceptions: &[Time]) -> bool {
    !exceptions.is_empty() && {
        let day = day_of(time);
        exceptions.iter().any(|exception| day_of(*exception) == day)
    }
}

pub struct Occurrences<'a> {
    pattern: &'a Pattern,
    start: Time,
    time: NaiveTime,
    origin: NaiveDate,
    step: i64,
    index: i64,
    ready: VecDeque<Time>,
    empty: u32,
}

impl Occurrences<'_> {
    fn period(&self, index: i64) -> Option<Vec<NaiveDate>> {
        let distance = index.checked_mul(self.step)?;
        Some(match self.pattern.frequency {
            Frequency::Daily => vec![
                self.origin
                    .checked_add_signed(TimeDelta::try_days(distance)?)?,
            ],
            Frequency::Weekly | Frequency::BiWeekly => {
                let week = self
                    .origin
                    .checked_add_signed(TimeDelta::try_days(distance)?)?;
                let starts_on = self.pattern.week_start.unwrap_or(1);
                let own = [day_of(self.start).weekday().num_days_from_sunday()];
                let weekdays = self
                    .pattern
                    .days_of_week
                    .as_deref()
                    .filter(|days| !days.is_empty())
                    .unwrap_or(&own);
                let mut offsets: Vec<u32> = weekdays
                    .iter()
                    .map(|day| (day + 7 - starts_on % 7) % 7)
                    .collect();
                offsets.sort_unstable();
                offsets
                    .into_iter()
                    .filter_map(|offset| week.checked_add_days(Days::new(offset.into())))
                    .collect()
            }
            Frequency::Monthly | Frequency::Yearly => {
                let month = self
                    .origin
                    .checked_add_months(Months::new(u32::try_from(distance).ok()?))?;
                self.pattern
                    .days_matching(month, day_of(self.start).day())
                    .into_iter()
                    .filter_map(|day| month.with_day(day))
                    .collect()
            }
        })
    }
}

impl Iterator for Occurrences<'_> {
    type Item = Time;

    fn next(&mut self) -> Option<Time> {
        loop {
            if let Some(time) = self.ready.pop_front() {
                if time != self.start && self.pattern.end.is_some_and(|end| time > end) {
                    self.empty = MAX_EMPTY_PERIODS;
                    self.ready.clear();
                    return None;
                }
                self.empty = 0;
                return Some(time);
            }
            if self.empty >= MAX_EMPTY_PERIODS {
                return None;
            }
            self.empty += 1;
            let days = self.period(self.index)?;
            self.index += 1;
            let times = days
                .into_iter()
                .map(|day| from_local(day.and_time(self.time)));
            self.ready.extend(times.filter(|time| *time > self.start));
        }
    }
}

/// The repeat rule of a calendar file, or none if Plandera cannot repeat an
/// event that way (better no repetition than a wrong one).
pub fn parse_rrule(rule: &str, start: Time) -> Option<Pattern> {
    const KNOWN: [&str; 9] = [
        "FREQ",
        "INTERVAL",
        "UNTIL",
        "COUNT",
        "WKST",
        "BYDAY",
        "BYMONTHDAY",
        "BYMONTH",
        "BYSETPOS",
    ];
    const WEEKDAYS: [&str; 7] = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];

    let rule = rule.trim().to_uppercase();
    let parts: Vec<(&str, &str)> = rule
        .split(';')
        .filter_map(|part| part.split_once('='))
        .filter(|(_, value)| !value.is_empty())
        .collect();
    if parts.iter().any(|(key, _)| !KNOWN.contains(key)) {
        return None;
    }
    let get = |key: &str| {
        parts
            .iter()
            .rev()
            .find(|(name, _)| *name == key)
            .map(|(_, value)| *value)
    };
    // Outer none: not given. Inner none: not readable.
    let numbers = |key: &str| {
        get(key).map(|value| {
            value
                .split(',')
                .map(|n| n.trim_start_matches('+').parse::<i32>().ok())
                .collect::<Option<Vec<_>>>()
        })
    };

    let frequency = match get("FREQ")? {
        "DAILY" => Frequency::Daily,
        "WEEKLY" => Frequency::Weekly,
        "MONTHLY" => Frequency::Monthly,
        "YEARLY" => Frequency::Yearly,
        _ => return None,
    };
    let interval = get("INTERVAL").map_or(Some(1), |value| {
        value.parse::<u32>().ok().filter(|interval| *interval >= 1)
    })?;
    let mut pattern = Pattern::every(frequency, interval);
    let month_based = matches!(frequency, Frequency::Monthly | Frequency::Yearly);
    let yearly = frequency == Frequency::Yearly;

    if let Some(until) = get("UNTIL") {
        pattern.end = Some(parse_until(until)?);
    }
    let first = day_of(start);
    let months = numbers("BYMONTH");
    if let Some(months) = &months {
        // Yearly in the start's own month says nothing new; other months are not supported
        if !(yearly && months.as_deref() == Some(&[first.month() as i32])) {
            return None;
        }
    }
    if let Some(days) = numbers("BYMONTHDAY") {
        let days = days?;
        // Yearly without a month would mean that day of every month
        if !month_based
            || (yearly && months.is_none())
            || get("BYDAY").is_some()
            || get("BYSETPOS").is_some()
        {
            return None;
        }
        if days != [first.day() as i32] {
            pattern.month_days = Some(days);
        }
    }
    if let Some(by_day) = get("BYDAY") {
        let mut weekdays = Vec::new();
        let mut ordinals = Vec::new();
        let entries: Vec<&str> = by_day.split(',').collect();
        for entry in &entries {
            let (ordinal, name) = entry.split_at_checked(entry.len().checked_sub(2)?)?;
            weekdays.push(WEEKDAYS.iter().position(|weekday| *weekday == name)? as u32);
            if !ordinal.is_empty() {
                ordinals.push(ordinal.trim_start_matches('+').parse::<i32>().ok()?);
            }
        }
        let mut unique = Vec::new();
        for weekday in weekdays {
            if !unique.contains(&weekday) {
                unique.push(weekday);
            }
        }
        if month_based {
            let set_positions = numbers("BYSETPOS");
            // "First Monday and second Tuesday" has no single list of positions
            let mixed =
                !ordinals.is_empty() && (ordinals.len() != entries.len() || unique.len() > 1);
            // Yearly without a month counts weekdays through the whole year
            if mixed
                || (yearly && months.is_none())
                || (!ordinals.is_empty() && set_positions.is_some())
            {
                return None;
            }
            pattern.positions = match set_positions {
                Some(positions) => Some(positions?),
                None => Some(ordinals).filter(|ordinals| !ordinals.is_empty()),
            };
        } else {
            if !ordinals.is_empty() || get("BYSETPOS").is_some() {
                return None;
            }
            if frequency == Frequency::Daily {
                // "Every day, but only on weekdays" is a weekly rule
                if interval != 1 {
                    return None;
                }
                pattern.frequency = Frequency::Weekly;
            }
            unique.sort_unstable();
        }
        pattern.days_of_week = Some(unique);
    } else if get("BYSETPOS").is_some() {
        return None;
    }
    if get("WKST") == Some("SU") && interval > 1 && frequency == Frequency::Weekly {
        pattern.week_start = Some(0);
    }
    // "Ends after n times" becomes the date of the last one
    if let Some(count) = get("COUNT") {
        let count = count.parse::<usize>().ok().filter(|count| *count >= 1)?;
        if count <= MAX_COUNT {
            let last = pattern.occurrences(start, None).nth(count - 1);
            if last.is_some() {
                pattern.end = last;
            }
        }
    }
    Some(pattern)
}

/// `20250729`, `20250729T150000` (local) or `20250729T150000Z`. A bare date means its whole day.
fn parse_until(value: &str) -> Option<Time> {
    if let Ok(day) = NaiveDate::parse_from_str(value, "%Y%m%d") {
        return Some(end_of_day(day));
    }
    let (text, utc) = value
        .strip_suffix('Z')
        .map_or((value, false), |text| (text, true));
    let time = NaiveDateTime::parse_from_str(text, "%Y%m%dT%H%M%S").ok()?;
    Some(if utc {
        time.and_utc()
    } else {
        from_local(time)
    })
}
