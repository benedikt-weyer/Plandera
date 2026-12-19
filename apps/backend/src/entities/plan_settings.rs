use sea_orm::entity::prelude::*;

/// Service-wide plan settings, set by the webpage's admin. A single row with
/// id `ROW_ID`; no row or a NULL column means the environment's value.
#[derive(Clone, Debug, PartialEq, DeriveEntityModel, Eq)]
#[sea_orm(table_name = "plan_settings")]
pub struct Model {
    #[sea_orm(primary_key, auto_increment = false)]
    pub id: i16,
    /// Length of the trial in days; overrides `PLAN_TRIAL_DAYS`.
    pub trial_days: Option<i32>,
    pub updated_at: DateTimeWithTimeZone,
}

pub const ROW_ID: i16 = 1;

#[derive(Copy, Clone, Debug, EnumIter, DeriveRelation)]
pub enum Relation {}

impl ActiveModelBehavior for ActiveModel {}
