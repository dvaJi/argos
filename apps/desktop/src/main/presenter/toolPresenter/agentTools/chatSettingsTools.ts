import { toJSONSchema, z } from "zod";
import type {
  ApplyChatSettingResult,
  ChatSettingValue,
  ChatLanguage,
  OpenChatSettingsResult,
  OpenChatSettingsSection,
  MCPToolDefinition,
  IConfigPresenter,
  ISkillPresenter,
} from "@argos/shared/presenter";
import { SETTINGS_EVENTS } from "#/events";
import type { AgentToolRuntimePort } from "../runtimePorts";

export const CHAT_SETTINGS_SKILL_NAME = "argos-settings";
export const CHAT_SETTINGS_TOOL_NAMES = {
  toggle: "argos_settings_toggle",
  setLanguage: "argos_settings_set_language",
  setTheme: "argos_settings_set_theme",
  setFontSize: "argos_settings_set_font_size",
  open: "argos_settings_open",
} as const;

const SUPPORTED_LANGUAGES = [
  "system",
  "zh-CN",
  "en-US",
  "zh-TW",
  "zh-HK",
  "ko-KR",
  "ru-RU",
  "ja-JP",
  "fr-FR",
  "fa-IR",
  "pt-BR",
  "da-DK",
  "he-IL",
  "es-ES",
  "de-DE",
  "tr-TR",
  "id-ID",
  "ms-MY",
  "it-IT",
  "pl-PL",
  "vi-VN",
] as const satisfies ReadonlyArray<ChatLanguage>;

const SUPPORTED_THEMES = ["dark", "light", "system"] as const;

const FONT_SIZE_LEVELS = [0, 1, 2, 3, 4] as const;

const toggleSchema = z.strictObject({
  setting: z.enum(["copyWithCotEnabled"]).describe("Toggle setting id."),
  enabled: z.boolean().describe("Enable or disable the setting."),
});

const languageSchema = z.strictObject({
  language: z.enum(SUPPORTED_LANGUAGES).describe("Argos language/locale."),
});

const themeSchema = z.strictObject({
  theme: z.enum(SUPPORTED_THEMES).describe("Theme mode for Argos."),
});

const fontSizeSchema = z.strictObject({
  level: z
    .union(
      FONT_SIZE_LEVELS.map((v) => z.literal(v)) as [
        z.ZodLiteral<0>,
        z.ZodLiteral<1>,
        z.ZodLiteral<2>,
        z.ZodLiteral<3>,
        z.ZodLiteral<4>,
      ],
    )
    .describe("Font size level (0-4)."),
});

const SECTION_ALIASES: Record<string, OpenChatSettingsSection> = {
  appearance: "display",
  theme: "display",
  language: "display",
  font: "display",
  "font-size": "display",
  sound: "common",
  copy: "common",
  "copy-cot": "common",
  proxy: "common",
  prompts: "prompt",
  providers: "provider",
};

const OPEN_SECTIONS = [
  "common",
  "display",
  "provider",
  "mcp",
  "prompt",
  "acp",
  "skills",
  "knowledge-base",
  "database",
  "shortcut",
  "about",
] as const satisfies ReadonlyArray<OpenChatSettingsSection>;

const OPEN_SECTION_ALIASES = [
  "appearance",
  "theme",
  "language",
  "font",
  "font-size",
  "sound",
  "copy",
  "copy-cot",
  "proxy",
  "prompts",
  "providers",
] as const;

const OPEN_SECTION_VALUES = [...OPEN_SECTIONS, ...OPEN_SECTION_ALIASES] as const;

const openSchema = z.strictObject({
  section: z.enum([...OPEN_SECTION_VALUES] as [string, ...Array<string>]).optional(),
});

const SETTINGS_ROUTE_NAMES: Record<OpenChatSettingsSection, string> = {
  common: "settings-common",
  display: "settings-display",
  provider: "settings-provider",
  mcp: "settings-mcp",
  prompt: "settings-prompt",
  acp: "settings-acp",
  skills: "settings-skills",
  "knowledge-base": "settings-knowledge-base",
  database: "settings-database",
  shortcut: "settings-shortcut",
  about: "settings-about",
};

const normalizeSection = (section?: string): OpenChatSettingsSection | undefined => {
  if (!section) {
    return undefined;
  }
  const normalized = section.trim().toLowerCase();
  if (!normalized) {
    return undefined;
  }
  if (OPEN_SECTIONS.includes(normalized as OpenChatSettingsSection)) {
    return normalized as OpenChatSettingsSection;
  }
  return SECTION_ALIASES[normalized];
};

type ApplyError = Extract<ApplyChatSettingResult, { ok: false }>;

const buildError = (errorCode: ApplyError["errorCode"], message: string, details?: unknown): ApplyError => ({
  ok: false,
  errorCode,
  message,
  ...(details !== undefined && details !== null && { details }),
});

export class ChatSettingsToolHandler {
  constructor(
    private readonly options: {
      configPresenter: IConfigPresenter;
      skillPresenter: ISkillPresenter;
      windowRuntime: Pick<AgentToolRuntimePort, "createSettingsWindow" | "sendToWindow">;
    },
  ) {}

  private async ensureSkillActive(conversationId?: string): Promise<ApplyChatSettingResult | null> {
    if (!conversationId) {
      return buildError("skill_inactive", "No conversation context to apply settings.");
    }
    if (!this.options.configPresenter.getSkillsEnabled()) {
      return buildError("skill_inactive", "Skills are disabled.");
    }
    const activeSkills = await this.options.skillPresenter.getActiveSkills(conversationId);
    if (!activeSkills.includes(CHAT_SETTINGS_SKILL_NAME)) {
      return buildError("skill_inactive", "argos-settings skill is not active.");
    }
    return null;
  }

  private getCurrentValue(key: string): ChatSettingValue | undefined {
    const configPresenter = this.options.configPresenter;
    switch (key) {
      case "copyWithCotEnabled":
        return configPresenter.getCopyWithCotEnabled();
      case "language":
        return configPresenter.getSetting("language");
      case "theme":
        return configPresenter.getSetting("appTheme");
      case "fontSizeLevel":
        return configPresenter.getSetting("fontSizeLevel");
      default:
        return undefined;
    }
  }

  async toggle(raw: unknown, conversationId?: string): Promise<ApplyChatSettingResult> {
    const guard = await this.ensureSkillActive(conversationId);
    if (guard) {
      return guard;
    }

    const parsed = toggleSchema.safeParse(raw);
    if (!parsed.success) {
      return buildError("invalid_request", "Invalid toggle request.", parsed.error.issues);
    }

    const { setting, enabled } = parsed.data;
    const previousValue = this.getCurrentValue(setting);
    const configPresenter = this.options.configPresenter;

    try {
      switch (setting) {
        case "copyWithCotEnabled":
          configPresenter.setCopyWithCotEnabled(enabled);
          break;
        default:
          return buildError("unknown_setting", `Unsupported toggle: ${setting}`);
      }
    } catch (error) {
      return buildError(
        "apply_failed",
        "Failed to apply Argos toggle.",
        error instanceof Error ? error.message : String(error),
      );
    }

    return {
      ok: true,
      id: setting,
      value: enabled,
      previousValue,
      appliedAt: Date.now(),
    };
  }

  async setLanguage(raw: unknown, conversationId?: string): Promise<ApplyChatSettingResult> {
    const guard = await this.ensureSkillActive(conversationId);
    if (guard) {
      return guard;
    }

    const parsed = languageSchema.safeParse(raw);
    if (!parsed.success) {
      return buildError("invalid_request", "Invalid language request.", parsed.error.issues);
    }

    const { language } = parsed.data;
    const previousValue = this.getCurrentValue("language");
    try {
      this.options.configPresenter.setLanguage(language);
    } catch (error) {
      return buildError(
        "apply_failed",
        "Failed to apply Argos language.",
        error instanceof Error ? error.message : String(error),
      );
    }

    return {
      ok: true,
      id: "language",
      value: language,
      previousValue,
      appliedAt: Date.now(),
    };
  }

  async setTheme(raw: unknown, conversationId?: string): Promise<ApplyChatSettingResult> {
    const guard = await this.ensureSkillActive(conversationId);
    if (guard) {
      return guard;
    }

    const parsed = themeSchema.safeParse(raw);
    if (!parsed.success) {
      return buildError("invalid_request", "Invalid theme request.", parsed.error.issues);
    }

    const { theme } = parsed.data;
    const previousValue = this.getCurrentValue("theme");
    try {
      await this.options.configPresenter.setTheme(theme);
    } catch (error) {
      return buildError(
        "apply_failed",
        "Failed to apply Argos theme.",
        error instanceof Error ? error.message : String(error),
      );
    }

    return {
      ok: true,
      id: "theme",
      value: theme,
      previousValue,
      appliedAt: Date.now(),
    };
  }

  async setFontSize(raw: unknown, conversationId?: string): Promise<ApplyChatSettingResult> {
    const guard = await this.ensureSkillActive(conversationId);
    if (guard) {
      return guard;
    }

    const parsed = fontSizeSchema.safeParse(raw);
    if (!parsed.success) {
      return buildError("invalid_request", "Invalid font size request.", parsed.error.issues);
    }

    const { level } = parsed.data;
    const previousValue = this.getCurrentValue("fontSizeLevel");
    try {
      this.options.configPresenter.setSetting("fontSizeLevel", level);
    } catch (error) {
      return buildError(
        "apply_failed",
        "Failed to apply Argos font size.",
        error instanceof Error ? error.message : String(error),
      );
    }

    return {
      ok: true,
      id: "fontSizeLevel",
      value: level,
      previousValue,
      appliedAt: Date.now(),
    };
  }

  async open(raw: unknown, conversationId?: string): Promise<OpenChatSettingsResult> {
    const guard = await this.ensureSkillActive(conversationId);
    if (guard && !guard.ok) {
      return {
        ok: false,
        errorCode: "skill_inactive",
        message: guard.message,
        details: guard.details,
      };
    }

    const parsed = openSchema.safeParse(raw);
    if (!parsed.success) {
      return {
        ok: false,
        errorCode: "invalid_request",
        message: "Invalid settings navigation request.",
        details: parsed.error.issues,
      };
    }

    const { section } = parsed.data;
    const normalizedSection = normalizeSection(section);
    const routeName = normalizedSection ? SETTINGS_ROUTE_NAMES[normalizedSection] : undefined;

    const windowId = await this.options.windowRuntime.createSettingsWindow();
    if (!windowId) {
      return {
        ok: false,
        errorCode: "open_failed",
        message: "Failed to open settings window.",
      };
    }

    if (routeName) {
      this.options.windowRuntime.sendToWindow(windowId, SETTINGS_EVENTS.NAVIGATE, {
        routeName,
        section: normalizedSection,
      });
    }

    return {
      ok: true,
      section: normalizedSection,
      routeName,
      appliedAt: Date.now(),
    };
  }
}

export const buildChatSettingsToolDefinitions = (allowedTools: Array<string>): Array<MCPToolDefinition> => {
  const definitions: Array<MCPToolDefinition> = [];
  const allowToggle = allowedTools.includes(CHAT_SETTINGS_TOOL_NAMES.toggle);
  const allowLanguage = allowedTools.includes(CHAT_SETTINGS_TOOL_NAMES.setLanguage);
  const allowTheme = allowedTools.includes(CHAT_SETTINGS_TOOL_NAMES.setTheme);
  const allowFontSize = allowedTools.includes(CHAT_SETTINGS_TOOL_NAMES.setFontSize);
  const allowOpen = allowedTools.includes(CHAT_SETTINGS_TOOL_NAMES.open);

  if (allowToggle) {
    definitions.push({
      type: "function",
      function: {
        name: CHAT_SETTINGS_TOOL_NAMES.toggle,
        description: "Toggle a Argos setting.",
        parameters: toJSONSchema(toggleSchema, { unrepresentable: "any" }) as {
          type: string;
          properties: Record<string, unknown>;
          required?: Array<string>;
        },
      },
      server: {
        name: "argos-settings",
        icons: "settings",
        description: "Argos settings control",
      },
    });
  }

  if (allowLanguage) {
    definitions.push({
      type: "function",
      function: {
        name: CHAT_SETTINGS_TOOL_NAMES.setLanguage,
        description: "Set Argos language/locale.",
        parameters: toJSONSchema(languageSchema, { unrepresentable: "any" }) as {
          type: string;
          properties: Record<string, unknown>;
          required?: Array<string>;
        },
      },
      server: {
        name: "argos-settings",
        icons: "settings",
        description: "Argos settings control",
      },
    });
  }

  if (allowTheme) {
    definitions.push({
      type: "function",
      function: {
        name: CHAT_SETTINGS_TOOL_NAMES.setTheme,
        description: "Set Argos theme mode.",
        parameters: toJSONSchema(themeSchema, { unrepresentable: "any" }) as {
          type: string;
          properties: Record<string, unknown>;
          required?: Array<string>;
        },
      },
      server: {
        name: "argos-settings",
        icons: "settings",
        description: "Argos settings control",
      },
    });
  }

  if (allowFontSize) {
    definitions.push({
      type: "function",
      function: {
        name: CHAT_SETTINGS_TOOL_NAMES.setFontSize,
        description: "Set Argos font size level.",
        parameters: toJSONSchema(fontSizeSchema, { unrepresentable: "any" }) as {
          type: string;
          properties: Record<string, unknown>;
          required?: Array<string>;
        },
      },
      server: {
        name: "argos-settings",
        icons: "settings",
        description: "Argos settings control",
      },
    });
  }

  if (allowOpen) {
    definitions.push({
      type: "function",
      function: {
        name: CHAT_SETTINGS_TOOL_NAMES.open,
        description:
          "Open Argos settings only when the request cannot be fulfilled via other settings tools; do not call after the change is already applied.",
        parameters: toJSONSchema(openSchema, { unrepresentable: "any" }) as {
          type: string;
          properties: Record<string, unknown>;
          required?: Array<string>;
        },
      },
      server: {
        name: "argos-settings",
        icons: "settings",
        description: "Argos settings control",
      },
    });
  }

  return definitions;
};
