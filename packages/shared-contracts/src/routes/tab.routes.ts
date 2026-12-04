import zod from "zod";
import { defineRouteContract } from "../common";
import { RectangleSchema } from "../domainSchemas";

export const tabNotifyRendererReadyRoute = defineRouteContract({
  name: "tab.notifyRendererReady",
  input: zod.object({}).default({}),
  output: zod.object({
    notified: zod.boolean(),
  }),
});

export const tabNotifyRendererActivatedRoute = defineRouteContract({
  name: "tab.notifyRendererActivated",
  input: zod.object({
    sessionId: zod.string().min(1),
  }),
  output: zod.object({
    notified: zod.boolean(),
  }),
});

export const tabCaptureCurrentAreaRoute = defineRouteContract({
  name: "tab.captureCurrentArea",
  input: zod.object({
    rect: RectangleSchema,
  }),
  output: zod.object({
    imageData: zod.string().nullable(),
  }),
});
