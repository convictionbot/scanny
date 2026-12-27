export type ScannyAccessState = { banned: boolean; updatedAt: string | null; reason: string | null };
export type ScannyAccessAction = "ban" | "unban";
export function validAccessState(value: unknown): value is ScannyAccessState {
  if (!value || typeof value !== "object") return false;
  const result = value as Partial<ScannyAccessState>;
  return typeof result.banned === "boolean" &&
    (result.updatedAt === null || (typeof result.updatedAt === "string" && Number.isFinite(Date.parse(result.updatedAt)))) &&
    (result.reason === null || typeof result.reason === "string");
}
export function validModerationReason(reason: string): boolean {
  const size = reason.trim().length;
  return size >= 3 && size <= 500;
}
export function scannyAccessUrl(id: number): string | null {
  return Number.isSafeInteger(id) && id > 0 && id <= 2147483647 ? `/api/admin/callers/${id}/access` : null;
}
export function moderationRequest(state: ScannyAccessState, reason: string): { action: ScannyAccessAction; reason: string } | null {
  return validModerationReason(reason) ? { action: state.banned ? "unban" : "ban", reason: reason.trim() } : null;
}
export function accessErrorMessage(status: number): string {
  if (status === 400) return "The request was rejected. Check the reason (3–500 characters) and refresh the current status.";
  if (status === 401) return "Your team session expired. Sign in again.";
  if (status === 403) return "This action requires a current Scanny team session and the same site origin.";
  if (status === 404) return "No supported platform account was found for this profile.";
  return "Scanny access could not be checked. Refresh its status before making changes.";
}
export async function readScannyAccess(url: string, signal: AbortSignal, change?: { action: ScannyAccessAction; reason: string }): Promise<ScannyAccessState> {
  const response = await fetch(url, {
    credentials: "same-origin", cache: "no-store", signal,
    ...(change ? { method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(change) } : {}),
  });
  if (!response.ok) throw new Error(accessErrorMessage(response.status));
  const body: unknown = await response.json();
  if (!validAccessState(body)) throw new Error("The access response was incomplete. Refresh to confirm the current status.");
  return body;
}
