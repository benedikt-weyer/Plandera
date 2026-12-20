//! Shared helpers every resource handler uses to attach/replace the wrapped
//! DEKs that live in the generic `deks` table alongside a resource's own
//! ciphertext columns.

use chrono::{DateTime, FixedOffset};
use sea_orm::{ColumnTrait, ConnectionTrait, EntityTrait, PaginatorTrait, QueryFilter};
use std::collections::{HashMap, HashSet};
use uuid::Uuid;

use crate::{
    auth::{AuthenticatedUser, PrincipalKind, repository},
    deks,
    entities::{deks as deks_entity, projects},
    errors::{AppError, Result},
    models::{
        EncryptedPayload, WrappedDekPayload, map_wrapped_dek, map_wrapped_deks,
        validate_encrypted_payload,
    },
};

pub fn to_wrapped_dek_payload(model: deks_entity::Model) -> WrappedDekPayload {
    WrappedDekPayload {
        user_id: model.user_id,
        kek_public_key: model.kek_public_key,
        algorithm: model.algorithm,
        kem_ciphertext_hex: model.kem_ciphertext_hex,
        wrapped_dek_hex: model.wrapped_dek_hex,
        nonce_hex: model.nonce_hex,
        version: model.version,
    }
}

pub async fn attach_current_wrap<C>(
    db: &C,
    resource_id: Uuid,
    principal_id: Uuid,
) -> Result<Option<WrappedDekPayload>>
where
    C: ConnectionTrait,
{
    Ok(deks::find_wrapped_dek(db, resource_id, principal_id)
        .await?
        .map(to_wrapped_dek_payload))
}

/// Inserts the wraps for a brand new resource (create).
pub async fn insert_wraps<C>(
    db: &C,
    resource_id: Uuid,
    payloads: &[WrappedDekPayload],
    now: DateTime<FixedOffset>,
) -> Result<()>
where
    C: ConnectionTrait,
{
    let wraps = map_wrapped_deks(payloads)?
        .into_iter()
        .map(|wrapped_dek| deks::ResourceWrappedDek {
            resource_id,
            wrapped_dek,
        })
        .collect();

    deks::upsert_wrapped_deks(db, wraps, now).await
}

/// Upserts wraps for a resource on update — including when the DEK was
/// just regenerated (a content-changing edit re-encrypts under a fresh DEK
/// and must resend every recipient's wrap of it, which this then merges
/// in). Deliberately *not* delete-then-insert: a caller rewrapping for just
/// one principal (e.g. migrating the owner's own wrap after a password
/// change) must not destroy any other principal's still-valid wrap for the
/// same resource.
pub async fn replace_wraps<C>(
    db: &C,
    resource_id: Uuid,
    payloads: &[WrappedDekPayload],
    now: DateTime<FixedOffset>,
) -> Result<()>
where
    C: ConnectionTrait,
{
    insert_wraps(db, resource_id, payloads, now).await
}

pub fn validate_payload(
    algorithm: &str,
    ciphertext_hex: &str,
    nonce_hex: &str,
    version: i32,
    field_name: &str,
) -> Result<()> {
    validate_encrypted_payload(
        &EncryptedPayload {
            algorithm: algorithm.to_owned(),
            ciphertext_hex: ciphertext_hex.to_owned(),
            nonce_hex: nonce_hex.to_owned(),
            version,
        },
        field_name,
    )
}

/// Checks the wraps a client sends with a write and returns the ones to store.
///
/// - A wrap for a principal outside this account (or one that no longer
///   exists, e.g. a deleted api user in a replayed offline change) is dropped.
/// - A wrap must target its principal's latest KEK: a wrap for an older KEK
///   (written by a device that missed a password change) could never be
///   opened again, so the write is refused.
/// - When the content changes (`content_changed`: a create, or an update
///   with new ciphertext under a fresh DEK), the wraps must include the
///   owner's and the writing principal's, so the owner never loses access to
///   a record an api user wrote.
pub async fn check_wraps<C>(
    db: &C,
    user: &AuthenticatedUser,
    payloads: &[WrappedDekPayload],
    content_changed: bool,
) -> Result<Vec<WrappedDekPayload>>
where
    C: ConnectionTrait,
{
    let latest_keks: HashMap<Uuid, String> =
        repository::list_linked_principals_for_owner(db, user.owner_user_id)
            .await?
            .into_iter()
            .map(|linked| {
                (
                    linked.principal.principal_id,
                    linked.latest_kek.kek_public_key,
                )
            })
            .collect();

    let mut seen = HashSet::new();
    let mut output = Vec::with_capacity(payloads.len());
    for payload in payloads {
        let wrapped_dek = map_wrapped_dek(payload)?;
        let Some(latest_kek) = latest_keks.get(&wrapped_dek.user_id) else {
            tracing::warn!(
                "Dropping a wrapped DEK for principal {}, which is not part of account {}",
                wrapped_dek.user_id,
                user.owner_user_id
            );
            continue;
        };
        if *latest_kek != wrapped_dek.kek_public_key {
            return Err(AppError::Validation(
                "wrappedDeks must target each recipient's latest KEK (the password changed; sign in again)"
                    .to_string(),
            ));
        }
        if !seen.insert(wrapped_dek.user_id) {
            return Err(AppError::Validation(
                "wrappedDeks contains two wraps for one principal".to_string(),
            ));
        }
        output.push(payload.clone());
    }

    if content_changed && !(seen.contains(&user.owner_user_id) && seen.contains(&user.principal_id))
    {
        return Err(AppError::Validation(
            "wrappedDeks must contain the owner's wrap and the writer's own wrap".to_string(),
        ));
    }

    Ok(output)
}

/// The account owner may act on every record of the account; an api user
/// only on records it holds a wrap for, i.e. that were shared with it. A
/// record outside its reach is reported as not found.
pub async fn require_access<C>(
    db: &C,
    user: &AuthenticatedUser,
    resource_ids: &[Uuid],
) -> Result<()>
where
    C: ConnectionTrait,
{
    if user.principal_kind == PrincipalKind::User || resource_ids.is_empty() {
        return Ok(());
    }

    let unique: HashSet<Uuid> = resource_ids.iter().copied().collect();
    let granted = deks_entity::Entity::find()
        .filter(deks_entity::Column::ResourceId.is_in(unique.iter().copied()))
        .filter(deks_entity::Column::UserId.eq(user.principal_id))
        .count(db)
        .await
        .map_err(|e| AppError::Database(e.into()))?;

    if granted as usize != unique.len() {
        return Err(AppError::NotFound("Resource not found".to_string()));
    }
    Ok(())
}

/// Actions only the account owner may take (not an api user).
pub fn require_owner_principal(user: &AuthenticatedUser) -> Result<()> {
    if user.principal_kind != PrincipalKind::User {
        return Err(AppError::NotFound("Resource not found".to_string()));
    }
    Ok(())
}

/// A project another record points at (a task's project, a project's parent)
/// must belong to the account and be reachable for the writing principal.
pub async fn ensure_project_reference<C>(
    db: &C,
    user: &AuthenticatedUser,
    project_id: Uuid,
) -> Result<()>
where
    C: ConnectionTrait,
{
    let exists = projects::Entity::find_by_id(project_id)
        .filter(projects::Column::UserId.eq(user.owner_user_id))
        .count(db)
        .await
        .map_err(|e| AppError::Database(e.into()))?
        > 0;
    if !exists {
        return Err(AppError::Validation(
            "Referenced project was not found".to_string(),
        ));
    }
    require_access(db, user, &[project_id])
        .await
        .map_err(|_| AppError::Validation("Referenced project was not found".to_string()))
}

/// After a content change under a fresh DEK, a principal left out of the new
/// wraps holds a wrap of the old DEK, which no longer opens anything: drop it,
/// so access really ends where the writer chose to end it.
pub async fn drop_other_wraps<C>(
    db: &C,
    resource_id: Uuid,
    kept: &[WrappedDekPayload],
) -> Result<()>
where
    C: ConnectionTrait,
{
    let kept_principals: Vec<Uuid> = kept.iter().map(|wrap| wrap.user_id).collect();
    deks_entity::Entity::delete_many()
        .filter(deks_entity::Column::ResourceId.eq(resource_id))
        .filter(deks_entity::Column::UserId.is_not_in(kept_principals))
        .exec(db)
        .await
        .map_err(|e| AppError::Database(e.into()))?;
    Ok(())
}

/// Refuses a client-chosen id for a new resource when any resource already
/// uses it. Every resource has at least one wrap in the shared `deks` table,
/// so one look there covers every resource table and every owner.
pub async fn ensure_resource_id_unused<C>(db: &C, resource_id: Uuid) -> Result<()>
where
    C: ConnectionTrait,
{
    let used = deks_entity::Entity::find()
        .filter(deks_entity::Column::ResourceId.eq(resource_id))
        .count(db)
        .await
        .map_err(|e| AppError::Database(e.into()))?;

    if used > 0 {
        return Err(AppError::Conflict(format!(
            "The id {resource_id} is already in use"
        )));
    }
    Ok(())
}
