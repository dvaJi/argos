import { useCallback, useState } from "react";
import { useNavigation, useRoute } from "nitro-ui-navigation";
import { useServer } from "../../lib/server";
import { installSkill, listSkills, readSkill, removeSkill, skillBody } from "../../lib/settings/skills";
import { useSettings } from "../../lib/settings/useSettings";
import { ActionSheet } from "../../ui/ActionSheet";
import { Field } from "../../ui/Field";
import { Markdown } from "../../ui/Markdown";
import { HeaderActions, IconButton } from "../../ui/ScreenHeader";
import { SettingsNote, SettingsPage, SettingsRow, SettingsSection, SettingsStatus } from "../../ui/SettingsPage";
import type { Routes, ScreenNavigation } from "../routes";

export function SkillsScreen() {
  const navigation = useNavigation<ScreenNavigation<"Skills">>();
  const { client } = useServer();
  const { data, failure, busy, notice, act } = useSettings(useCallback(() => listSkills(client), [client]));
  const [query, setQuery] = useState("");
  const [url, setUrl] = useState("");
  const [sheet, setSheet] = useState<"add" | "replace" | null>(null);

  const install = (overwrite: boolean) => {
    setSheet(null);
    void act(
      "install",
      async () => {
        const result = await installSkill(client, url, overwrite);
        if (result.kind === "conflict") {
          setSheet("replace");
          return undefined;
        }
        return { tone: "ok", text: `${result.name} is installed.` };
      },
      "Installing…",
    );
  };

  const needle = query.trim().toLowerCase();
  const found = (data ?? []).filter(
    (skill) => skill.name.toLowerCase().includes(needle) || skill.description.toLowerCase().includes(needle),
  );

  return (
    <SettingsPage
      title="Skills"
      onBack={() => navigation.goBack()}
      notice={notice}
      trailing={
        <HeaderActions>
          <IconButton
            icon="plus"
            onPress={() => {
              setUrl("");
              setSheet("add");
            }}
          />
        </HeaderActions>
      }
      sheet={
        sheet === "add" ? (
          <ActionSheet
            title="Install a skill"
            message="Agents follow a skill's instructions and can run its scripts. Only install ones you trust."
            actions={[
              {
                label: "Install",
                disabled: !/^https?:\/\/\S+$/i.test(url.trim()) || busy !== null,
                onPress: () => install(false),
              },
            ]}
            onClose={() => setSheet(null)}
          >
            <Field label="Address of the skill's .zip file" placeholder="https://" onChange={setUrl} />
          </ActionSheet>
        ) : sheet === "replace" ? (
          <ActionSheet
            title="Replace the skill?"
            message="A skill with that name is already installed. The server keeps the old one as a backup."
            actions={[{ label: "Replace", destructive: true, onPress: () => install(true) }]}
            onClose={() => setSheet(null)}
          />
        ) : null
      }
    >
      {data ? (
        <>
          <Field label="Search" placeholder="Name or description" onChange={setQuery} />
          {found.length > 0 ? (
            <SettingsSection>
              {found.map((skill) => (
                <SettingsRow
                  key={skill.name}
                  title={skill.name}
                  detail={[skill.origin, skill.description].filter(Boolean).join(" · ")}
                  onPress={() => navigation.push("Skill", { skill })}
                />
              ))}
            </SettingsSection>
          ) : (
            <SettingsNote text={data.length > 0 ? "No skills match." : "No skills yet. Install one with +."} />
          )}
        </>
      ) : (
        <SettingsStatus failure={failure} />
      )}
    </SettingsPage>
  );
}

export function SkillScreen() {
  const navigation = useNavigation<ScreenNavigation<"Skill">>();
  const { skill } = useRoute<{ key: string; name: "Skill"; params: Routes["Skill"] }>().params;
  const { client } = useServer();
  const { data, failure, notice, act } = useSettings(
    useCallback(() => readSkill(client, skill.name), [client, skill.name]),
  );
  const [removing, setRemoving] = useState(false);

  return (
    <SettingsPage
      title={skill.name}
      subtitle={skill.origin}
      onBack={() => navigation.goBack()}
      notice={notice}
      sheet={
        removing ? (
          <ActionSheet
            title={`Remove ${skill.name}?`}
            message="Its files are deleted from the server."
            actions={[
              {
                label: "Remove skill",
                destructive: true,
                onPress: () => {
                  setRemoving(false);
                  void act("remove", () => removeSkill(client, skill.name)).then((worked) => {
                    if (worked) {
                      navigation.goBack();
                    }
                  });
                },
              },
            ]}
            onClose={() => setRemoving(false)}
          />
        ) : null
      }
    >
      {skill.removable ? (
        <SettingsSection>
          <SettingsRow title="Remove this skill" tone="danger" onPress={() => setRemoving(true)} />
        </SettingsSection>
      ) : null}
      {data === null ? <SettingsStatus failure={failure} /> : <Markdown text={skillBody(data)} />}
    </SettingsPage>
  );
}
