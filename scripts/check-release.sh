#!/usr/bin/env bash
# Checks that a release tag fits the repository: check-release.sh vX.Y.Z
set -euo pipefail

tag="$1"
version="$(node -p "require('./package.json').version")"

fail() {
  echo "::error title=Release::$1"
  exit 1
}

[ "$tag" = "v$version" ] || fail "The tag is $tag, but package.json has version $version."
grep -qF "## [$version]" CHANGELOG.md || fail "CHANGELOG.md has no section for version $version."
git merge-base --is-ancestor HEAD origin/main || fail "The tagged commit is not on main."

echo "$tag is ready to be published."
