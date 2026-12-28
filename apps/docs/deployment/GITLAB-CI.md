# Deployment with GitLab CI

The project lives at https://gitlab.benedikt-home.net/bweyer/plandera (mirrored read-only to GitHub) and deploys from `.gitlab-ci.yml`. GitHub Actions no longer deploys it.

## Pipeline

Every push to `main` runs:

1. **create_release_tag** computes the next version from the Conventional Commits since the last `v*` tag (`scripts/ci/next-version.sh`: `feat!:` or `BREAKING CHANGE` bumps major, `feat:` minor, anything else patch) and pushes the tag `vX.Y.Z`.
2. **publish_backend_image** and **publish_frontend_image** build the Dockerfiles with buildah and push `nexus.benedikt-home.net/docker-private/plandera-backend:X.Y.Z` and `plandera-frontend:X.Y.Z` (plus `:latest`).
3. **deploy_staging** deploys both images to the `plandera-staging` namespace.
4. **deploy_production** (manual: press play on the pipeline) deploys the same images to `plandera-production` and checks the backend's `/health`.

A push that changes `apps/mobile/app.json` also runs, independently of the deployment:

5. **android_release_build** checks, builds and signs the Android app (`apps/mobile/scripts/build-release-apk.sh`).
6. **publish_open_app_store** uploads the APK to the Open App Store (`apps/mobile/scripts/publish-release-apk.mjs`). The first upload creates the app as private.

To release a new version of the app, raise `expo.version` and `expo.android.versionCode` in `apps/mobile/app.json`. The store takes each version code only once.

The VPS cannot reach Nexus, so `scripts/ci/deploy.sh` pulls the images in the runner, streams them to the VPS over SSH and imports them with `k3s ctr images import`; the pods use `imagePullPolicy: Never`. `kubectl` runs on the VPS (`k3s kubectl`) through the same SSH connection, so no kubeconfig is stored in CI. SSH allows only post-quantum key exchange (`mlkem768x25519-sha256`, `sntrup761x25519-sha512`).

## CI/CD variables

Settings → CI/CD → Variables. Protect the VPS variables and mask the password.

| Variable | Scope | Notes |
| --- | --- | --- |
| `NEXUS_USERNAME`, `NEXUS_PASSWORD` | all | Push and pull of the Nexus registry (shared with the other projects). |
| `VPS_HOST` | all | Host name or IP of the VPS. |
| `VPS_PORT` | all | Optional, default `22`. |
| `VPS_USER` | all | Optional, default `root`; any other user needs `sudo` for `k3s`. |
| `VPS_PASSWORD` | all | `sudo` password of `VPS_USER`; leave unset for root or `NOPASSWD`. Sent to `sudo -S` on stdin. |
| `VPS_SSH_PRIVATE_KEY` | all | Type *File*: a private key whose public key is in the VPS user's `authorized_keys` (a hybrid `mldsa44-ed25519` key works with the buildah image's OpenSSH 10.6). |
| `VPS_SSH_KNOWN_HOSTS` | all | Type *File*: output of `ssh-keyscan -p <port> <host>`. |
| `APP_DOMAIN` | staging / production | `app.staging.plandera.com` / `app.plandera.com`. |
| `API_DOMAIN` | staging / production | `api.staging.plandera.com` / `api.plandera.com`. |
| `ACCOUNT_URL` | staging / production | Account and billing pages: `https://staging.plandera.com` / `https://plandera.com`. |
| `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD` | android-signing | Protected; masked except the alias. The Android release key, from `~/.local/share/plandera/`. Never replace it: phones refuse an update signed with another key. |
| `INTERNAL_API_TOKEN` | staging / production | Masked. Shared with plandera-webpage (same value per environment); lets it report plans to `/api/internal/entitlements`. |

`OPEN_APP_STORE_UPLOAD_TOKEN` comes from the GitLab runner, not from the project.

The app secrets (`plandera-secrets`) and config come from `k8s/<env>/postgres.yaml`, as before.
