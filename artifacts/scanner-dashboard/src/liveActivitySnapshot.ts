export function snapshotAge(updatedAt: number | null, now: number): number | null {
  return updatedAt === null ? null : Math.max(0, Math.floor((now - updatedAt) / 1000));
}
export function activityIsStale(age: number | null, error: boolean): boolean {
  return error || (age !== null && age > 75);
}

