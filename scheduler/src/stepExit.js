// Whether a step's non-zero exit is a warning (mail it, carry on) rather than
// a failure (mail it, stop the run).
//   warnOnly: every non-zero exit is a warning (a reporting step).
//   warnExitCodes: only these codes are warnings. The enricher exits 3 when the
//   run finished but some events failed; those keep enriched_at NULL and are
//   retried next run, so the later steps should still run. Exit 1 (the run
//   stopped part-way) still stops the pipeline.
export function isWarnExit(step, exitCode) {
  if (exitCode === 0) return false
  if (step.warnOnly) return true
  return Array.isArray(step.warnExitCodes) && step.warnExitCodes.includes(exitCode)
}
