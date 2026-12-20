use sea_orm_migration::prelude::*;

/// `auth.users.kdf_version`: which password hashing settings (Argon2id
/// passes and memory) the browser uses to derive this account's keys from
/// its password. 1 is libsodium's INTERACTIVE preset, which every account
/// made before this used; newer versions are stronger (see
/// `auth::service::LATEST_KDF_VERSION` and the frontend's
/// utils/cryptography/kdf.ts). The browser moves an account to the latest
/// version at sign-in, through the password change.
#[derive(DeriveMigrationName)]
pub struct Migration;

#[derive(DeriveIden)]
enum Users {
    Table,
    KdfVersion,
}

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .alter_table(
                Table::alter()
                    .table((Alias::new("auth"), Users::Table))
                    .add_column_if_not_exists(
                        ColumnDef::new(Users::KdfVersion)
                            .integer()
                            .not_null()
                            .default(1),
                    )
                    .to_owned(),
            )
            .await
    }

    async fn down(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .alter_table(
                Table::alter()
                    .table((Alias::new("auth"), Users::Table))
                    .drop_column(Users::KdfVersion)
                    .to_owned(),
            )
            .await
    }
}
