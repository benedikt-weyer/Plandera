use sea_orm_migration::prelude::*;

/// `auth.recovery_keys`: an account's recovery phrase, at most one each (see
/// `auth::recovery`). The server keeps only what it cannot open: a hash of
/// the auth key derived from the phrase, the crypt key sealed with a key
/// derived from the phrase, and the phrase's key sealed with the crypt key.
#[derive(DeriveMigrationName)]
pub struct Migration;

#[derive(DeriveIden)]
enum RecoveryKeys {
    Table,
    UserId,
    AuthKeyHash,
    SealedCryptKey,
    SealedRecoveryKey,
    CreatedAt,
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
        let timestamp = |column| {
            ColumnDef::new(column)
                .timestamp_with_time_zone()
                .not_null()
                .extra("DEFAULT NOW()".to_string())
                .to_owned()
        };
        manager
            .create_table(
                Table::create()
                    .table((Alias::new("auth"), RecoveryKeys::Table))
                    .if_not_exists()
                    .col(
                        ColumnDef::new(RecoveryKeys::UserId)
                            .uuid()
                            .not_null()
                            .primary_key(),
                    )
                    .col(
                        ColumnDef::new(RecoveryKeys::AuthKeyHash)
                            .string()
                            .not_null(),
                    )
                    .col(
                        ColumnDef::new(RecoveryKeys::SealedCryptKey)
                            .text()
                            .not_null(),
                    )
                    .col(
                        ColumnDef::new(RecoveryKeys::SealedRecoveryKey)
                            .text()
                            .not_null(),
                    )
                    .col(timestamp(RecoveryKeys::CreatedAt))
                    .col(timestamp(RecoveryKeys::UpdatedAt))
                    .foreign_key(
                        ForeignKey::create()
                            .name("fk-recovery_keys-user_id")
                            .from(
                                (Alias::new("auth"), RecoveryKeys::Table),
                                RecoveryKeys::UserId,
                            )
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
                    .table((Alias::new("auth"), RecoveryKeys::Table))
                    .if_exists()
                    .to_owned(),
            )
            .await
    }
}
