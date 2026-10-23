#!/usr/bin/env bash
# 迁移文件检查：命名 NNNN_name.sql、编号连续无重复、已合并的迁移不得修改
set -euo pipefail
dir="${1:-supabase/migrations}"
fail=0
mapfile -t files < <(ls "$dir"/*.sql 2>/dev/null | xargs -n1 basename | sort)
[ ${#files[@]} -eq 0 ] && { echo "无迁移文件"; exit 0; }
expect=1
for f in "${files[@]}"; do
  if [[ ! "$f" =~ ^([0-9]{4})_[a-z0-9_]+\.sql$ ]]; then echo "命名不合规: $f"; fail=1; continue; fi
  n=$((10#${BASH_REMATCH[1]}))
  [ "$n" -ne "$expect" ] && { echo "编号不连续或重复: $f（期望 $(printf %04d $expect)）"; fail=1; }
  expect=$((n+1))
done
if git rev-parse --verify -q origin/main >/dev/null; then
  changed=$(git diff --name-only --diff-filter=MD origin/main...HEAD -- "$dir" || true)
  [ -n "$changed" ] && { echo "禁止修改或删除已合并迁移，请写新的前滚迁移:"; echo "$changed"; fail=1; }
fi
[ $fail -eq 0 ] && echo "迁移检查通过（${#files[@]} 个）"
exit $fail
