import { Image, View } from "nitro-ui-renderer";
import mark from "../assets/mark.png";
import azure from "../assets/providers/azure.png";
import bedrock from "../assets/providers/bedrock.png";
import claude from "../assets/providers/claude.png";
import copilot from "../assets/providers/copilot.png";
import deepseek from "../assets/providers/deepseek.png";
import doubao from "../assets/providers/doubao.png";
import fireworks from "../assets/providers/fireworks.png";
import gemini from "../assets/providers/gemini.png";
import github from "../assets/providers/github.png";
import grok from "../assets/providers/grok.png";
import groq from "../assets/providers/groq.png";
import huggingface from "../assets/providers/huggingface.png";
import lmstudio from "../assets/providers/lmstudio.png";
import minimax from "../assets/providers/minimax.png";
import mistral from "../assets/providers/mistral.png";
import modelscope from "../assets/providers/modelscope.png";
import moonshot from "../assets/providers/moonshot.png";
import novita from "../assets/providers/novita.png";
import nvidia from "../assets/providers/nvidia.png";
import ollama from "../assets/providers/ollama.png";
import openai from "../assets/providers/openai.png";
import opencode from "../assets/providers/opencode.png";
import openrouter from "../assets/providers/openrouter.png";
import poe from "../assets/providers/poe.png";
import qwen from "../assets/providers/qwen.png";
import silicon from "../assets/providers/silicon.png";
import stepfun from "../assets/providers/stepfun.png";
import upstage from "../assets/providers/upstage.png";
import vercel from "../assets/providers/vercel.png";
import vertex from "../assets/providers/vertex.png";
import xiaomi from "../assets/providers/xiaomi.png";
import zhipu from "../assets/providers/zhipu.png";
import { RowTile } from "./ListParts";
import { colors, radius, size } from "./theme";

/** Logos by provider id, and by the agent ids of the usage numbers. From packages/ui/src/assets/llm-icons. */
const LOGOS: Record<string, typeof openai> = {
  anthropic: claude,
  "claude-code": claude,
  openai,
  "openai-responses": openai,
  codex: openai,
  argos: mark,
  pi: mark,
  gemini,
  vertex,
  deepseek,
  openrouter,
  groq,
  grok,
  mistral,
  ollama,
  lmstudio,
  moonshot,
  "moonshot-ai": moonshot,
  "kimi-for-coding": moonshot,
  zhipu,
  minimax,
  "minimax-global": minimax,
  fireworks,
  doubao,
  dashscope: qwen,
  "alibaba-token-plan": qwen,
  "alibaba-token-plan-cn": qwen,
  silicon,
  huggingface,
  nvidia,
  github,
  "github-copilot": copilot,
  "azure-openai": azure,
  "aws-bedrock": bedrock,
  "vercel-ai-gateway": vercel,
  modelscope,
  poe,
  xiaomi,
  "xiaomi-token-plan-cn": xiaomi,
  "xiaomi-token-plan-sgp": xiaomi,
  "xiaomi-token-plan-ams": xiaomi,
  stepfun,
  "stepfun-step-plan": stepfun,
  upstage,
  novita,
  opencode,
  "opencode-go": opencode,
};

/** Too dark for this background, so they take the text color here. */
const MONO = new Set([openai, qwen, openrouter, grok, ollama, lmstudio, moonshot, github, copilot, vercel, opencode]);

/** A provider's logo on a tile, or its initial when there is no logo for it. */
export function ProviderTile({ id, name }: { id: string; name: string }) {
  const logo = LOGOS[id];
  if (!logo) {
    return <RowTile icon="box" project={name} />;
  }
  return (
    <View
      layout={{ width: size.tile, height: size.tile, flexShrink: 0, alignItems: "center", justifyContent: "center" }}
      style={{ cornerRadius: radius.md, background: colors.surfaceRaised }}
    >
      <Image
        image={logo}
        resizeMode="contain"
        style={MONO.has(logo) ? { tintColor: colors.text } : undefined}
        layout={{ width: size.icon.lg, height: size.icon.lg }}
      />
    </View>
  );
}
