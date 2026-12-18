use sea_orm_migration::prelude::*;

/// One-time codes that move a signed-in session from one Plandera site to the
/// other (the app at app.plandera.com and the account pages at plandera.com).
/// Only a hash of the code is stored. `encrypted_payload` is the sender's
/// crypt key, encrypted in the browser with a key that never reaches the
/// server (it travels in the URL fragment), so the server cannot read it.
#[derive(DeriveMigrationName)]
pub struct Migration;

#[derive(DeriveIden)]
enum SessionHandovers {
    Table,
    Id,
    CodeHash,
    UserId,
    EncryptedPayload,
    CreatedAt,
    ExpiresAt,
    ConsumedAt,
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
                    .table(SessionHandovers::Table)
                    .if_not_exists()
                    .col(
                        ColumnDef::new(SessionHandovers::Id)
                            .uuid()
                            .not_null()
                            .primary_key(),
                    )
                    .col(
                        ColumnDef::new(SessionHandovers::CodeHash)
                            .string()
                            .not_null()
                            .unique_key(),
                    )
                    .col(ColumnDef::new(SessionHandovers::UserId).uuid().not_null())
                    .col(ColumnDef::new(SessionHandovers::EncryptedPayload).text())
                    .col(
                        ColumnDef::new(SessionHandovers::CreatedAt)
                            .timestamp_with_time_zone()
                            .not_null()
                            .extra("DEFAULT NOW()".to_string()),
                    )
                    .col(
                        ColumnDef::new(SessionHandovers::ExpiresAt)
                            .timestamp_with_time_zone()
                            .not_null(),
                    )
                    .col(ColumnDef::new(SessionHandovers::ConsumedAt).timestamp_with_time_zone())
                    .foreign_key(
                        ForeignKey::create()
                            .name("fk-session_handovers-user_id")
                            .from(SessionHandovers::Table, SessionHandovers::UserId)
                            .to((Alias::new("auth"), Users::Table), Users::Id)
                            .on_delete(ForeignKeyAction::Cascade)
                            .on_update(ForeignKeyAction::Cascade),
                    )
                    .to_owned(),
            )
            .await?;

        manager
            .create_index(
                Index::create()
                    .name("idx-session_handovers-expires_at")
                    .table(SessionHandovers::Table)
                    .col(SessionHandovers::ExpiresAt)
                    .to_owned(),
            )
            .await
    }

    async fn down(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .drop_table(
                Table::drop()
                    .table(SessionHandovers::Table)
                    .if_exists()
                    .to_owned(),
            )
            .await
    }
}
