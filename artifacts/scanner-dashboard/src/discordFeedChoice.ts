export type Choice = { sharePublicCalls: boolean; receiveChannelId: string | null };
export type ChoiceField = keyof Choice;

// The two opt-ins are independent. An unavailable stale destination does not
// accompany a sharing update, and a concurrent slash update stays untouched.
export function feedChoicePatch(field: ChoiceField, choice: Choice): Partial<Choice> {
  return field === "sharePublicCalls" ? { sharePublicCalls: choice.sharePublicCalls } : { receiveChannelId: choice.receiveChannelId };
}

// Keep an unsaved edit to the other consent, but use authoritative values for
// saved/untouched fields, including changes made concurrently through Discord.
export function mergeFeedChoice(field: ChoiceField | undefined, previous: Choice | null, draft: Choice, saved: Choice): Choice {
  return {
    sharePublicCalls: field === "receiveChannelId" && previous && draft.sharePublicCalls !== previous.sharePublicCalls
      ? draft.sharePublicCalls : saved.sharePublicCalls,
    receiveChannelId: field === "sharePublicCalls" && previous && draft.receiveChannelId !== previous.receiveChannelId
      ? draft.receiveChannelId : saved.receiveChannelId,
  };
}
