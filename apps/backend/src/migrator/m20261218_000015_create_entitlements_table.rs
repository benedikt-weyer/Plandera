use sea_orm_migration::prelude::*;

/// The paid plan of each user, as reported by the webpage (which runs Stripe)
/// through the internal entitlements endpoint. No row means the free plan.
#[derive(DeriveMigrationName)]
pub struct Migration;

#[derive(DeriveIden)]
enum Entitlements {
    Table,
    UserId,
    Plan,
    Status,
    CurrentPeriodEnd,
    CancelAtPeriodEnd,
    UpdatedAt,
}

#[derive(DeriveIden)]
enum Users {
    Table,
    Id,
}

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .create_table(
                Table::create()
                    .table(Entitlements::Table)
                    .if_not_exists()
                    .col(
                        ColumnDef::new(Entitlements::UserId)
                            .uuid()
                            .not_null()
                            .primary_key(),
                    )
                    .col(ColumnDef::new(Entitlements::Plan).string().not_null())
                    .col(ColumnDef::new(Entitlements::Status).string().not_null())
                    .col(ColumnDef::new(Entitlements::CurrentPeriodEnd).timestamp_with_time_zone())
                    .col(
                        ColumnDef::new(Entitlements::CancelAtPeriodEnd)
                            .boolean()
                            .not_null()
                            .default(false),
                    )
                    .col(
                        ColumnDef::new(Entitlements::UpdatedAt)
                            .timestamp_with_time_zone()
                            .not_null()
                            .extra("DEFAULT NOW()".to_string()),
                    )
                    .foreign_key(
                        ForeignKey::create()
                            .name("fk-entitlements-user_id")
                            .from(Entitlements::Table, Entitlements::UserId)
                            .to((Alias::new("auth"), Users::Table), Users::Id)
                            .on_delete(ForeignKeyAction::Cascade)
                            .on_update(ForeignKeyAction::Cascade),
                    )
                    .to_owned(),
            )
            .await
    }

    async fn down(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .drop_table(
                Table::drop()
                    .table(Entitlements::Table)
                    .if_exists()
                    .to_owned(),
            )
            .await
    }
}
