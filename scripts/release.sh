#!/usr/bin/env bash
# Release flow. Forgejo is the source of truth; GitHub is a public mirror.
#
#   scripts/release.sh                 release the version in package.json
#   scripts/release.sh --mirror vX.Y.Z put an existing GitHub release's asset on Forgejo
#
# Steps (normal release):
#   1. Checks: clean tree on main, HEAD pushed to Forgejo, tag not used yet, notes file
#      release-notes/vX.Y.Z.md exists, and GitHub main has no changes Forgejo lacks.
#   2. Builds (typecheck, tests, zip) with `npm run release`.
#   3. Creates the Forgejo release on HEAD and uploads the zip; verifies the download.
#   4. Publishes the same tree to GitHub (one squashed commit), creates the GitHub
#      release with the same notes and zip; verifies the public download.
#
# Settings: ~/.config/scoped-mail-mcp/release.env (never in the repo), e.g.
#   FORGEJO_URL=https://git.example.com
#   FORGEJO_REPO=owner/scoped-mail-mcp
#   FORGEJO_TOKEN=...            (scope: write:repository)
#   GITHUB_REPO=owner/scoped-mail-mcp
#   FORGEJO_REMOTE=origin  GITHUB_REMOTE=github  PRERELEASE=true   (defaults)
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

ENV_FILE=${RELEASE_ENV:-$HOME/.config/scoped-mail-mcp/release.env}
[ -f "$ENV_FILE" ] || { echo "Missing $ENV_FILE (see header of $0)" >&2; exit 1; }
# shellcheck disable=SC1090
. "$ENV_FILE"
: "${FORGEJO_URL:?}" "${FORGEJO_REPO:?}" "${FORGEJO_TOKEN:?}" "${GITHUB_REPO:?}"
FORGEJO_REMOTE=${FORGEJO_REMOTE:-origin}
GITHUB_REMOTE=${GITHUB_REMOTE:-github}
PRERELEASE=${PRERELEASE:-true}
API="$FORGEJO_URL/api/v1/repos/$FORGEJO_REPO"

die() { echo "release: $*" >&2; exit 1; }
auth() { printf 'header = "Authorization: token %s"\n' "$FORGEJO_TOKEN"; }
fj() { # fj METHOD PATH [curl args...]  (token via a config fd, not argv; stdin stays free for bodies)
  local m=$1 p=$2; shift 2
  curl -sS --fail-with-body -K <(auth) -X "$m" "$API$p" "$@"
}
sha() { sha256sum "$1" | cut -c1-64; }
json() { python3 -c 'import json,sys; d=json.load(sys.stdin); print(eval(sys.argv[1]))' "$1"; }

forgejo_release_id() { # tag -> id or empty
  fj GET "/releases/tags/$1" 2>/dev/null | json 'd["id"]' 2>/dev/null || true
}

forgejo_upload_and_verify() { # id zip
  local id=$1 zip=$2 name; name=$(basename "$zip")
  if fj GET "/releases/$id/assets" | json '"\n".join(a["name"] for a in d)' | grep -x "$name" >/dev/null; then
    echo "Forgejo: $name already attached"
  else
    fj POST "/releases/$id/assets?name=$name" -F "attachment=@$zip;type=application/zip" >/dev/null
    echo "Forgejo: uploaded $name"
  fi
  local url tmp; tmp=$(mktemp -d)
  url=$(fj GET "/releases/$id/assets" | json "[a['browser_download_url'] for a in d if a['name']=='$name'][0]")
  curl -sSfL -K <(auth) -o "$tmp/z" "$url"
  [ "$(sha "$tmp/z")" = "$(sha "$zip")" ] || die "Forgejo download hash mismatch for $name"
  rm -rf "$tmp"; echo "Forgejo: download verified"
}

# ---------- --mirror: backfill Forgejo from an existing GitHub release ----------
if [ "${1:-}" = "--mirror" ]; then
  tag=${2:?tag}; ver=${tag#v}; zip="release/scoped-mail-mcp-$ver.zip"
  [ -f "$zip" ] || die "$zip not found locally"
  gh_digest=$(gh release view "$tag" --repo "$GITHUB_REPO" --json assets --jq ".assets[]|select(.name==\"$(basename "$zip")\")|.digest")
  [ "$gh_digest" = "sha256:$(sha "$zip")" ] || die "local $zip differs from the GitHub asset ($gh_digest)"
  id=$(forgejo_release_id "$tag")
  if [ -z "$id" ]; then
    target=${3:?"Forgejo release $tag missing; give the Forgejo commit: --mirror $tag <sha>"}
    target=$(git rev-parse --verify "$target^{commit}")
    body=$(gh release view "$tag" --repo "$GITHUB_REPO" --json body --jq .body)
    id=$(python3 -c 'import json,sys; print(json.dumps({"tag_name":sys.argv[1],"target_commitish":sys.argv[2],"name":sys.argv[1],"body":sys.argv[3],"prerelease":True}))' "$tag" "$target" "$body" |
      fj POST /releases -H 'Content-Type: application/json' --data-binary @- | json 'd["id"]')
    echo "Forgejo: created release $tag"
  fi
  forgejo_upload_and_verify "$id" "$zip"
  exit 0
fi

# ---------- 1. checks ----------
ver=$(node -p 'require("./package.json").version'); tag="v$ver"
notes_src="release-notes/$tag.md"
[ -z "$(git status --porcelain)" ] || die "working tree not clean"
[ "$(git rev-parse --abbrev-ref HEAD)" = main ] || die "not on main"
git fetch -q "$FORGEJO_REMOTE"
[ "$(git rev-parse HEAD)" = "$(git rev-parse "$FORGEJO_REMOTE/main")" ] || die "HEAD is not $FORGEJO_REMOTE/main; push to Forgejo first"
[ -f "$notes_src" ] || die "write $notes_src first ({{ZIP_SHA256}}, {{SUMS_SHA256}}, {{VERSION}} are filled in)"
[ -z "$(forgejo_release_id "$tag")" ] || die "Forgejo already has release $tag; bump the version"
git fetch -q "$GITHUB_REMOTE"
if gh_main=$(git rev-parse -q --verify "$GITHUB_REMOTE/main"); then
  gh_tree=$(git rev-parse "$gh_main^{tree}")
  git rev-list --format='%T' --no-commit-header "$FORGEJO_REMOTE/main" | grep -x "$gh_tree" >/dev/null ||
    die "GitHub main has changes that are not in Forgejo. Bring them into Forgejo first:
  git diff HEAD $GITHUB_REMOTE/main     # review, apply, commit, push to Forgejo"
fi

# ---------- 2. build ----------
out=$(npm run release 2>&1) || { echo "$out"; die "build failed"; }
zip="release/scoped-mail-mcp-$ver.zip"
zip_sha=$(sha "$zip")
sums_sha=$(sha "release/scoped-mail-mcp-$ver/SHA256SUMS")
notes=$(mktemp)
sed -e "s/{{VERSION}}/$ver/g" -e "s/{{ZIP_SHA256}}/$zip_sha/g" -e "s/{{SUMS_SHA256}}/$sums_sha/g" "$notes_src" > "$notes"
title="$tag$( [ "$PRERELEASE" = true ] && echo ' (pre-release)')"
echo "Built $zip  sha256=$zip_sha"

# ---------- 3. Forgejo ----------
id=$(python3 -c 'import json,sys; print(json.dumps({"tag_name":sys.argv[1],"target_commitish":sys.argv[2],"name":sys.argv[3],"body":open(sys.argv[4]).read(),"prerelease":sys.argv[5]=="true"}))' \
  "$tag" "$(git rev-parse HEAD)" "$title" "$notes" "$PRERELEASE" |
  fj POST /releases -H 'Content-Type: application/json' --data-binary @- | json 'd["id"]')
echo "Forgejo: created release $tag"
forgejo_upload_and_verify "$id" "$zip"

# ---------- 4. GitHub mirror ----------
scripts/publish-github.sh "$GITHUB_REMOTE" "$tag: $(git log -1 --format=%s)"
pre=(); [ "$PRERELEASE" = true ] && pre=(--prerelease)
gh release create "$tag" "$zip" --repo "$GITHUB_REPO" --target main --title "$title" --notes-file "$notes" "${pre[@]}" >/dev/null
tmp=$(mktemp -d)
curl -sSfL --max-time 120 -o "$tmp/z" "https://github.com/$GITHUB_REPO/releases/download/$tag/$(basename "$zip")"
[ "$(sha "$tmp/z")" = "$zip_sha" ] || die "GitHub download hash mismatch"
rm -rf "$tmp" "$notes"
echo "GitHub: release $tag published, public download verified"
echo
echo "Released $tag"
echo "  zip SHA-256:        $zip_sha"
echo "  SHA256SUMS SHA-256: $sums_sha"
echo "  RMM ZipUrl: https://github.com/$GITHUB_REPO/releases/download/$tag/$(basename "$zip")"
