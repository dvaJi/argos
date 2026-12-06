import { describe, expect, it, vi } from "vitest";

// ModelClient keeps each provider's catalog for 200 ms so the several reads in
// one model-store refresh share a single daemon round trip. That cache must
// not outlive a refresh: a settings component that just rendered can warm it
// right before the user refreshes models, and the reload would then reuse the
// list from before the refresh.
//
// The cache is per client instance, so the test has to warm the very client
// the model store owns: `createModelClient` is wrapped to hand out (and keep)
// one shared instance.

const shared = vi.hoisted(() => ({
  catalog: {
    providerModels: [] as Array<unknown>,
    customModels: [] as Array<unknown>,
    dbProviderModels: [] as Array<unknown>,
    modelStatusMap: {} as Record<string, boolean>,
  },
  storeClient: null as null | { getDbProviderModels: (providerId: string) => Promise<Array<unknown>> },
}));

vi.mock("../../api/core", () => ({
  getArgosBridge: () => ({
    // A snapshot, like a real daemon response: later changes to `shared.catalog`
    // must not be visible through a catalog the client already cached.
    invoke: async (route: string) =>
      route === "models.getProviderCatalog" ? { catalog: structuredClone(shared.catalog) } : {},
    on: () => () => undefined,
  }),
}));

vi.mock("../../api/ModelClient", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/ModelClient")>();
  return {
    ...actual,
    createModelClient: () => {
      shared.storeClient ??= actual.createModelClient();
      return shared.storeClient;
    },
  };
});

const model = (id: string) => ({ id, name: id, group: "default" });

describe("refreshProviderModels", () => {
  it("reads the daemon's current catalog even when the store's client just cached one", async () => {
    // Deliberate fresh-module import: the test asserts store state under
    // this module's own client wiring, not the file-level shared stub.
    // oxlint-disable-next-line landmines/no-cold-import-in-test -- module-state reset pattern
    const { modelStore, refreshProviderModels } = await import("#/stores/modelStore");
    const storeClient = shared.storeClient!;

    shared.catalog.dbProviderModels = [model("old-model")];
    // A settings component reading the catalog right before the refresh.
    await storeClient.getDbProviderModels("openai");

    // The daemon finishes its model refresh.
    shared.catalog.dbProviderModels = [model("new-model")];

    await refreshProviderModels("openai");

    const group = modelStore.state.allProviderModels.find((entry) => entry.providerId === "openai");
    expect(group?.models.map((entry) => entry.id)).toEqual(["new-model"]);
  });
});
