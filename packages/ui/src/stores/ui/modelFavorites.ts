import { Store } from "@tanstack/store";
import { useSelector } from "@tanstack/react-store";
import { readPersistentJson, writePersistentJson } from "@argos/shared/persistentStorage";

const STORAGE_KEY = "composer-model-favorites:v1";

export const favoriteKey = (providerId: string, modelId: string): string => `${providerId}:${modelId}`;

export function loadFavorites(): Array<string> {
  const parsed = readPersistentJson(STORAGE_KEY);
  return Array.isArray(parsed) ? parsed.filter((key): key is string => typeof key === "string") : [];
}

function persistFavorites(favorites: Array<string>): void {
  writePersistentJson(STORAGE_KEY, favorites);
}

/**
 * Per-device composer model favorites (provider models only). Local UI
 * preference, same persistence pattern as `agentPlan`/`sidepanel` — no
 * backend round-trip.
 */
export const modelFavoritesStore = new Store({ favorites: loadFavorites() });

export const isFavorite = (providerId: string, modelId: string): boolean =>
  modelFavoritesStore.state.favorites.includes(favoriteKey(providerId, modelId));

export const toggleFavorite = (providerId: string, modelId: string): void => {
  const key = favoriteKey(providerId, modelId);
  const next = modelFavoritesStore.state.favorites.includes(key)
    ? modelFavoritesStore.state.favorites.filter((entry) => entry !== key)
    : [...modelFavoritesStore.state.favorites, key];
  persistFavorites(next);
  modelFavoritesStore.setState((prev) => ({ ...prev, favorites: next }));
};

export function useModelFavorites(): Array<string> {
  return useSelector(modelFavoritesStore).favorites;
}
