#!/bin/bash
# 把 ~/Downloads/FastTranslate-backup 链接到 iCloud Drive，扩展写入的备份会自动同步到 iCloud。
set -euo pipefail
ICLOUD="$HOME/Library/Mobile Documents/com~apple~CloudDocs/Backups/FastTranslate"
LINK="$HOME/Downloads/FastTranslate-backup"
mkdir -p "$ICLOUD"
if [ -d "$LINK" ] && [ ! -L "$LINK" ]; then mv "$LINK"/* "$ICLOUD"/ 2>/dev/null || true; rmdir "$LINK"; fi
ln -sfn "$ICLOUD" "$LINK"
echo "OK: $LINK -> $ICLOUD"
