/**
 * Fired on `window` when the user picks a model from the composer's picker.
 *
 * The guided onboarding's "Switch Model" step listens for it to advance, which
 * is why it is a signal rather than something inferred from `draftStore`: the
 * draft's model also changes on its own (agent presets, project defaults),
 * and none of those count as the user's choice.
 */
export const COMPOSER_MODEL_SELECTED_EVENT = "argos:composer-model-selected";

export type ComposerModelSelectedDetail = {
  providerId: string;
  modelId: string;
};

export function announceComposerModelSelected(detail: ComposerModelSelectedDetail): void {
  if (typeof window === "undefined") {
    return;
  }
  window.dispatchEvent(new CustomEvent<ComposerModelSelectedDetail>(COMPOSER_MODEL_SELECTED_EVENT, { detail }));
}
