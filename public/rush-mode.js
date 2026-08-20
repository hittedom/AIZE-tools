export function rushRoundChanged(previousSnapshot, snapshot) {
  return Boolean(previousSnapshot && snapshot.endlessRound !== previousSnapshot.endlessRound);
}

export function shouldResetPlanOnRushSync(previousSnapshot, snapshot, enabled) {
  return enabled === true && rushRoundChanged(previousSnapshot, snapshot);
}
