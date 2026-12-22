#!/usr/bin/env bash
# Daily retention purges (RFID reads, camera evidence, login tables), run by the
# Orca automation "LeszyRun: daily backup" after scripts/daily-backup.sh.
# Deletes nothing unless today's backup completed. A failure is e-mailed to
# PIPELINE_ALERT_EMAIL and the script exits 1.
set -euo pipefail

REPO="/Users/derberg/Documents/GitHub/BeepBeep"
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:$PATH"
DAY=$(date +%Y%m%d)
mkdir -p "$REPO/logs"

cd "$REPO/backend"
{
  echo "==== $(date '+%Y-%m-%d %H:%M:%S') daily purge starting ===="
  node --env-file=../.env scripts/run-daily-purge.js "$REPO/logs/daily-backup-$DAY.log"
  echo "==== $(date '+%Y-%m-%d %H:%M:%S') daily purge complete ===="
} 2>&1 | tee -a "$REPO/logs/daily-purge-$DAY.log"
