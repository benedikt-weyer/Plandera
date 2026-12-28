use sea_orm_migration::prelude::*;

pub mod m20240101_000001_create_auth_schema;
pub mod m20240101_000002_create_users_table;
pub mod m20240101_000003_create_projects_table;
pub mod m20240101_000004_create_can_do_list_table;
pub mod m20240101_000005_create_calendars_table;
pub mod m20240101_000006_create_calendar_events_table;
pub mod m20240101_000007_create_user_settings_table;
pub mod m20240101_000008_create_countdowns_table;
pub mod m20260101_000009_alter_users_table_for_e2ee;
pub mod m20260101_000010_create_kek_metadata_table;
pub mod m20260101_000011_create_api_users_table;
pub mod m20260101_000012_create_deks_table;
pub mod m20260101_000013_migrate_resource_tables_to_dek_model;
pub mod m20261218_000014_create_session_handovers_table;
pub mod m20261218_000015_create_entitlements_table;
pub mod m20261219_000016_create_plan_settings_table;
pub mod m20261220_000017_add_session_version_and_api_user_pins;
pub mod m20261221_000018_add_users_kdf_version;
pub mod m20261228_000019_create_recovery_keys_table;

pub struct Migrator;

#[async_trait::async_trait]
impl MigratorTrait for Migrator {
    fn migrations() -> Vec<Box<dyn MigrationTrait>> {
        vec![
            Box::new(m20240101_000001_create_auth_schema::Migration),
            Box::new(m20240101_000002_create_users_table::Migration),
            Box::new(m20240101_000003_create_projects_table::Migration),
            Box::new(m20240101_000004_create_can_do_list_table::Migration),
            Box::new(m20240101_000005_create_calendars_table::Migration),
            Box::new(m20240101_000006_create_calendar_events_table::Migration),
            Box::new(m20240101_000007_create_user_settings_table::Migration),
            Box::new(m20240101_000008_create_countdowns_table::Migration),
            Box::new(m20260101_000009_alter_users_table_for_e2ee::Migration),
            Box::new(m20260101_000010_create_kek_metadata_table::Migration),
            Box::new(m20260101_000011_create_api_users_table::Migration),
            Box::new(m20260101_000012_create_deks_table::Migration),
            Box::new(m20260101_000013_migrate_resource_tables_to_dek_model::Migration),
            Box::new(m20261218_000014_create_session_handovers_table::Migration),
            Box::new(m20261218_000015_create_entitlements_table::Migration),
            Box::new(m20261219_000016_create_plan_settings_table::Migration),
            Box::new(m20261220_000017_add_session_version_and_api_user_pins::Migration),
            Box::new(m20261221_000018_add_users_kdf_version::Migration),
            Box::new(m20261228_000019_create_recovery_keys_table::Migration),
        ]
    }
}
