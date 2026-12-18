#!/usr/bin/env bash
# Deploys the backend and frontend images to the k3s cluster on the VPS.
#
# The VPS cannot reach the Nexus registry, so the images are pulled from Nexus
# here, streamed to the VPS over SSH and imported into k3s's containerd; the
# pods run them with imagePullPolicy: Never. kubectl runs on the VPS (k3s
# kubectl) over the same SSH connection, so no kubeconfig is needed.
#
# Usage: scripts/ci/deploy.sh staging|production
#
# Needs: BACKEND_IMAGE_REF, FRONTEND_IMAGE_REF, NEXUS_REGISTRY, NEXUS_USERNAME,
#        NEXUS_PASSWORD, VPS_HOST, VPS_USER (default root), VPS_PORT (default 22),
#        VPS_SSH_PRIVATE_KEY and VPS_SSH_KNOWN_HOSTS (file variables or contents),
#        VPS_PASSWORD (sudo password of VPS_USER, unless it is root or has NOPASSWD),
#        APP_DOMAIN, API_DOMAIN and ACCOUNT_URL (scoped to the environment),
#        INTERNAL_API_TOKEN (shared with plandera-webpage, scoped to the environment).
set -euo pipefail

env_name="${1:?usage: deploy.sh staging|production}"
case "$env_name" in
  staging|production) ;;
  *) echo "Unknown environment: $env_name" >&2; exit 1 ;;
esac

namespace="plandera-${env_name}"
manifests="k8s/${env_name}"

: "${BACKEND_IMAGE_REF:?BACKEND_IMAGE_REF is not set}"
: "${FRONTEND_IMAGE_REF:?FRONTEND_IMAGE_REF is not set}"
: "${VPS_HOST:?Set the VPS_HOST CI variable}"
: "${VPS_SSH_PRIVATE_KEY:?Set the VPS_SSH_PRIVATE_KEY CI variable}"
: "${VPS_SSH_KNOWN_HOSTS:?Set the VPS_SSH_KNOWN_HOSTS CI variable (ssh-keyscan output of the VPS)}"
: "${APP_DOMAIN:?Set the APP_DOMAIN CI variable for the ${env_name} environment}"
: "${API_DOMAIN:?Set the API_DOMAIN CI variable for the ${env_name} environment}"
: "${ACCOUNT_URL:?Set the ACCOUNT_URL CI variable for the ${env_name} environment}"
VPS_USER="${VPS_USER:-root}"
VPS_PORT="${VPS_PORT:-22}"

# --- SSH --------------------------------------------------------------------
ssh_dir="$(mktemp -d)"
trap 'rm -rf "$ssh_dir" "${work_dir:-}"' EXIT

# Accept a GitLab "File" variable (a path) or the contents themselves. The
# final newline is added if missing (GitLab can strip it), since OpenSSH
# rejects a key file without it as "invalid format".
materialize() {
  if [ -f "$1" ]; then sed -e '$a\' "$1"; else printf '%s\n' "$1"; fi
}
materialize "$VPS_SSH_PRIVATE_KEY" | tr -d '\r' > "$ssh_dir/id"
materialize "$VPS_SSH_KNOWN_HOSTS" > "$ssh_dir/known_hosts"
chmod 600 "$ssh_dir/id"

ssh_opts=(
  -i "$ssh_dir/id"
  -p "$VPS_PORT"
  -o IdentitiesOnly=yes
  -o BatchMode=yes
  -o StrictHostKeyChecking=yes
  -o UserKnownHostsFile="$ssh_dir/known_hosts"
  -o ServerAliveInterval=30
  # Post-quantum key exchange only: refuse to connect without it.
  -o KexAlgorithms=mlkem768x25519-sha256,sntrup761x25519-sha512
  # Fedora's crypto policy leaves the hybrid ML-DSA key type out by default.
  -o PubkeyAcceptedAlgorithms=+ssh-mldsa44-ed25519
)

# Runs a command as root on the VPS; stdin is passed through to it.
# With a sudo password, it goes in as the first line of stdin (sudo -S reads
# exactly one line), so it never appears on a command line or in the log.
vps_root() {
  local cmd="$*"
  if [ "$VPS_USER" = "root" ]; then
    ssh "${ssh_opts[@]}" "${VPS_USER}@${VPS_HOST}" "$cmd"
  elif [ -n "${VPS_PASSWORD:-}" ]; then
    { printf '%s\n' "$VPS_PASSWORD"; cat; } \
      | ssh "${ssh_opts[@]}" "${VPS_USER}@${VPS_HOST}" "sudo -S -p '' $cmd"
  else
    ssh "${ssh_opts[@]}" "${VPS_USER}@${VPS_HOST}" "sudo -n $cmd"
  fi
}
# kubectl with a manifest on stdin, and without any input.
kc_in() {
  vps_root "k3s kubectl $(printf '%q ' "$@")"
}
kc() {
  kc_in "$@" < /dev/null
}

# --- Image transfer -----------------------------------------------------------
work_dir="$(mktemp -d)"
printf '%s' "$NEXUS_PASSWORD" | buildah login --username "$NEXUS_USERNAME" --password-stdin "$NEXUS_REGISTRY"
for image_ref in "$BACKEND_IMAGE_REF" "$FRONTEND_IMAGE_REF"; do
  echo "Pulling ${image_ref} from Nexus..."
  buildah pull --quiet "$image_ref" >/dev/null
  buildah push --quiet "$image_ref" "docker-archive:${work_dir}/image.tar:${image_ref}"
  ls -lh "${work_dir}/image.tar"
  echo "Importing ${image_ref} into k3s on the VPS..."
  vps_root "k3s ctr -n k8s.io images import -" < "${work_dir}/image.tar"
  rm -f "${work_dir}/image.tar"
done

# --- Kubernetes ---------------------------------------------------------------
kc_in apply -f - < "${manifests}/namespace.yaml"

if [ -n "${INTERNAL_API_TOKEN:-}" ]; then
  # Sent on stdin, so the token never appears on a command line.
  kc_in apply -f - <<EOF
apiVersion: v1
kind: Secret
metadata:
  name: plandera-internal-api
  namespace: ${namespace}
type: Opaque
data:
  INTERNAL_API_TOKEN: $(printf '%s' "$INTERNAL_API_TOKEN" | base64 | tr -d '\n')
EOF
else
  echo "INTERNAL_API_TOKEN is not set: the webpage cannot report plans to this backend."
fi

echo "Backend image:  ${BACKEND_IMAGE_REF}"
echo "Frontend image: ${FRONTEND_IMAGE_REF}"
echo "App domain:     ${APP_DOMAIN}"
echo "API domain:     ${API_DOMAIN}"

sed -e "s|__BACKEND_IMAGE__|${BACKEND_IMAGE_REF}|g" \
  "${manifests}/backend.yaml" > "${work_dir}/backend.yaml"
sed -e "s|__FRONTEND_IMAGE__|${FRONTEND_IMAGE_REF}|g" -e "s|__API_DOMAIN__|${API_DOMAIN}|g" \
  -e "s|__ACCOUNT_URL__|${ACCOUNT_URL}|g" \
  "${manifests}/frontend.yaml" > "${work_dir}/frontend.yaml"
sed -e "s|__APP_DOMAIN__|${APP_DOMAIN}|g" -e "s|__API_DOMAIN__|${API_DOMAIN}|g" \
  "${manifests}/ingress.yaml" > "${work_dir}/ingress.yaml"

if grep -n '__[A-Z_]*__' "${work_dir}/backend.yaml" "${work_dir}/frontend.yaml" "${work_dir}/ingress.yaml"; then
  echo "Unreplaced placeholders left in the manifests" >&2
  exit 1
fi

echo "=== backend.yaml ==="
cat "${work_dir}/backend.yaml"
echo "=== frontend.yaml ==="
cat "${work_dir}/frontend.yaml"
echo "=== end ==="

echo "Validating manifests..."
kc_in apply --dry-run=client -f - < "${work_dir}/backend.yaml"
kc_in apply --dry-run=client -f - < "${work_dir}/frontend.yaml"

kc_in apply -f - < "${manifests}/postgres.yaml"
kc_in apply -f - < "${work_dir}/backend.yaml"
kc_in apply -f - < "${work_dir}/frontend.yaml"
kc_in apply -f - < "${work_dir}/ingress.yaml"

kc rollout status deployment/backend -n "$namespace" --timeout=5m
kc rollout status deployment/frontend -n "$namespace" --timeout=5m

kc get pods -n "$namespace"
kc get services -n "$namespace"
kc get ingress -n "$namespace"

if [ "$env_name" = "production" ]; then
  echo "Waiting 30 seconds for the services to settle..."
  sleep 30
  echo "Smoke test: backend health endpoint..."
  kc run curl-test --image=curlimages/curl:latest --rm -i --restart=Never -n "$namespace" -- \
    curl -fsS "http://backend.${namespace}.svc.cluster.local:8080/health"
  echo "Smoke test passed."
fi
