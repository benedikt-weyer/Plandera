use sea_orm_migration::prelude::*;

/// Service-wide plan settings that the webpage's admin can change through the
/// internal API. One row (id 1); a NULL column falls back to the environment.
#[derive(DeriveMigrationName)]
pub struct Migration;

#[derive(DeriveIden)]
enum PlanSettings {
    Table,
    Id,
    TrialDays,
    UpdatedAt,
}

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .create_table(
                Table::create()
                    .table(PlanSettings::Table)
                    .if_not_exists()
                    .col(
                        ColumnDef::new(PlanSettings::Id)
                            .small_integer()
                            .not_null()
                            .primary_key(),
                    )
                    .col(ColumnDef::new(PlanSettings::TrialDays).integer())
                    .col(
                        ColumnDef::new(PlanSettings::UpdatedAt)
                            .timestamp_with_time_zone()
                            .not_null()
                            .extra("DEFAULT NOW()".to_string()),
                    )
                    .to_owned(),
            )
            .await
    }

    async fn down(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .drop_table(
                Table::drop()
                    .table(PlanSettings::Table)
                    .if_exists()
                    .to_owned(),
            )
            .await
    }
}
