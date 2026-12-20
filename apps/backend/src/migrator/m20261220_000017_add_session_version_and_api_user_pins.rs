use sea_orm_migration::prelude::*;

/// `auth.users.session_version`: every token carries the version it was
/// issued under; changing the password bumps it, which revokes all earlier
/// access and refresh tokens of the account.
///
/// `api_users.kek_pin_hex`: the owner's MAC over the api user's id and KEK
/// public key, made in the browser with a key derived from the owner's crypt
/// key. The server cannot forge it, so the owner's client only encrypts for
/// api-user keys it pinned itself.
#[derive(DeriveMigrationName)]
pub struct Migration;

#[derive(DeriveIden)]
enum Users {
    Table,
    SessionVersion,
}

#[derive(DeriveIden)]
enum ApiUsers {
    Table,
    KekPinHex,
}

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .alter_table(
                Table::alter()
                    .table((Alias::new("auth"), Users::Table))
                    .add_column_if_not_exists(
                        ColumnDef::new(Users::SessionVersion)
                            .integer()
                            .not_null()
                            .default(0),
                    )
                    .to_owned(),
            )
            .await?;

        manager
            .alter_table(
                Table::alter()
                    .table(ApiUsers::Table)
                    .add_column_if_not_exists(ColumnDef::new(ApiUsers::KekPinHex).string().null())
                    .to_owned(),
            )
            .await
    }

    async fn down(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .alter_table(
                Table::alter()
                    .table(ApiUsers::Table)
                    .drop_column(ApiUsers::KekPinHex)
                    .to_owned(),
            )
            .await?;

        manager
            .alter_table(
                Table::alter()
                    .table((Alias::new("auth"), Users::Table))
                    .drop_column(Users::SessionVersion)
                    .to_owned(),
            )
            .await
    }
}
