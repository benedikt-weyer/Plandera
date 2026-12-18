#!/usr/bin/env bash
# Computes the next release version from the Conventional Commits since the
# last v* tag and writes it as a GitLab dotenv report:
#   RELEASE_TAG=vX.Y.Z  RELEASE_VERSION=X.Y.Z  RELEASE_IS_NEW=true|false
# feat!: / <type>!: / BREAKING CHANGE bump major, feat: bumps minor, anything
# else bumps patch, one bump per commit (the rules of the old GitHub workflow).
set -euo pipefail

out="${1:-release.env}"

latest_tag="$(git describe --tags --abbrev=0 --match 'v[0-9]*' 2>/dev/null || true)"
echo "Latest tag: ${latest_tag:-<none>}"

version="${latest_tag#v}"
version="${version:-0.0.0}"
IFS='.' read -r major minor patch <<< "$version"

if [ -n "$latest_tag" ]; then
  commits="$(git log "${latest_tag}..HEAD" --pretty=format:'%s' --reverse)"
else
  commits="$(git log --pretty=format:'%s' --reverse)"
fi

is_new=false
while IFS= read -r commit; do
  [ -n "$commit" ] || continue
  is_new=true
  if [[ $commit =~ ^feat!:|^[^:]+\!: ]] || [[ $commit =~ BREAKING[[:space:]]CHANGE ]]; then
    major=$((major + 1)); minor=0; patch=0
    echo "Breaking change: $commit"
  elif [[ $commit =~ ^feat: ]]; then
    minor=$((minor + 1)); patch=0
    echo "Feature: $commit"
  else
    patch=$((patch + 1))
    echo "Patch: $commit"
  fi
done <<< "$commits"

new_version="${major}.${minor}.${patch}"
if [ "$is_new" = false ]; then
  echo "No commits since ${latest_tag}; keeping it."
fi
echo "Release version: v${new_version}"

{
  echo "RELEASE_TAG=v${new_version}"
  echo "RELEASE_VERSION=${new_version}"
  echo "RELEASE_IS_NEW=${is_new}"
} > "$out"
