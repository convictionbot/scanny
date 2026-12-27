/** Only exact server-issued group-profile IDs may target the team detail route. */
export function validProfileId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}
export function callerProfileHref(value: unknown): string | null {
  return validProfileId(value) ? `/dashboard#caller-${value}` : null;
}
export function profileIdFromHash(hash: string, isTeam: boolean): number | null {
  const match = /^#caller-([1-9]\d*)$/.exec(hash);
  if (!isTeam || !match) return null;
  const id = Number(match[1]);
  return validProfileId(id) ? id : null;
}
export function groupProfileIds(
  profiles: { id: number; callerId?: number }[], callerId: number,
): number[] {
  return [...new Set(profiles.filter(profile => profile.callerId === callerId)
    .map(profile => profile.id).filter(validProfileId))];
}

/** A group profile is not a global caller ID. The API returns both in caller details. */
export function manualActionScope(details: {
  caller: { id: number; callerId?: number; guildId: string };
  calls: { id: number; callerId: number; guildId: string }[];
} | undefined, activeProfileId: number) {
  if (!details || details.caller.id !== activeProfileId || !validProfileId(details.caller.callerId)) return null;
  const callerId = details.caller.callerId;
  const callIds = new Set(details.calls.filter(call => call.callerId === callerId &&
    call.guildId === details.caller.guildId).map(call => call.id));
  return { callerId, callIds };
}
export function scopedManualActions<T extends { callerId: number; callId: number }>(
  entries: T[], scope: ReturnType<typeof manualActionScope>,
): T[] {
  if (!scope) return [];
  return entries.filter(entry => entry.callerId === scope.callerId && scope.callIds.has(entry.callId));
}
