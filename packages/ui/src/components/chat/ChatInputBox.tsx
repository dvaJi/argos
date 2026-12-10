import { useEffect, useRef, useState, useImperativeHandle, forwardRef } from "react";
import type { ReactNode, KeyboardEvent, ClipboardEvent, DragEvent } from "react";
import { useEditor, EditorContent } from "@tiptap/react";
import type { Editor } from "@tiptap/core";
import Mention from "@tiptap/extension-mention";
import Document from "@tiptap/extension-document";
import Paragraph from "@tiptap/extension-paragraph";
import Text from "@tiptap/extension-text";
import Placeholder from "@tiptap/extension-placeholder";
import HardBreak from "@tiptap/extension-hard-break";
import History from "@tiptap/extension-history";
import { TextSelection } from "@tiptap/pm/state";
import { Icon } from "@iconify/react";
import type { MessageFile } from "@argos/shared/types/agent-interface";
import {
  buildChatInputWorkspaceReferenceText,
  getChatInputWorkspaceItemDragData,
} from "#/lib/chatInputWorkspaceReference";
import { extractPlainUrlFromClipboard } from "#/lib/clipboardUrlPaste";
import { useChatInputMentions } from "./composables/useChatInputMentions";
import { useChatInputFiles } from "./composables/useChatInputFiles";
import { useSkillsData } from "#/components/chat-input/composables/useSkillsData";
import CommandInputDialog from "./mentions/CommandInputDialog";
import ChatAttachmentItem from "./ChatAttachmentItem";
const SlashMention = Mention.extend({
  name: "slashMention",
});
const HardBreakWithShiftEnter = HardBreak.extend({
  addKeyboardShortcuts() {
    return {
      "Shift-Enter": () => this.editor.chain().setHardBreak().scrollIntoView().run(),
    };
  },
});
const toEditorDoc = (text: string) => {
  const lines = text.replaceAll("\r", "").split("\n");
  return {
    type: "doc" as const,
    content: lines.map((line) => ({
      type: "paragraph" as const,
      content: line
        ? [
            {
              type: "text" as const,
              text: line,
            },
          ]
        : [],
    })),
  };
};
const getEditorText = (ed: Editor): string => {
  return ed.getText({
    blockSeparator: "\n",
  });
};
const setCaretToEnd = (ed: Editor) => {
  const end = TextSelection.atEnd(ed.state.doc);
  ed.view.dispatch(ed.state.tr.setSelection(end));
};
const sameFiles = (a: Array<MessageFile>, b: Array<MessageFile>) => {
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i += 1) {
    if (a[i].name !== b[i].name) {
      return false;
    }
    if ((a[i].path || "") !== (b[i].path || "")) {
      return false;
    }
    if ((a[i].mimeType || "") !== (b[i].mimeType || "")) {
      return false;
    }
  }
  return true;
};
const insertWorkspaceReferenceText = (ed: Editor, targetPath: string, workspacePath: string | null): boolean => {
  const referenceText = buildChatInputWorkspaceReferenceText(
    targetPath,
    workspacePath,
    targetPath.split(/[/\\]/).pop(),
  );
  if (!referenceText) {
    return false;
  }
  const { from, to } = ed.state.selection;
  const docSize = ed.state.doc.content.size;
  const before = from > 0 ? ed.state.doc.textBetween(Math.max(0, from - 1), from, "\n", "\n") : "";
  const after = to < docSize ? ed.state.doc.textBetween(to, Math.min(docSize, to + 1), "\n", "\n") : "";
  const prefix = before && !/\s/.test(before) ? " " : "";
  const suffix = after && /\s/.test(after) ? "" : " ";
  ed.chain().focus().insertContent(`${prefix}${referenceText}${suffix}`).run();
  return true;
};
interface ChatInputBoxProps {
  modelValue?: string;
  placeholder?: string;
  sessionId?: string | null;
  workspacePath?: string | null;
  isAcpSession?: boolean;
  isGenerating?: boolean;
  submitDisabled?: boolean;
  queueSubmitEnabled?: boolean;
  queueSubmitDisabled?: boolean;
  maxWidthClass?: string;
  files?: Array<MessageFile>;
  onUpdateModelValue?: (value: string) => void;
  onSubmit?: () => void;
  onQueueSubmit?: () => void;
  onUpdateFiles?: (files: Array<MessageFile>) => void;
  onCommandSubmit?: (command: string) => void;
  onPendingSkillsChange?: (skills: Array<string>) => void;
  toolbar?: ReactNode;
  footerLeft?: ReactNode;
}
const ChatInputBox = forwardRef<
  {
    triggerAttach: () => void;
    insertWorkspaceReference: (targetPath: string) => boolean;
    getPendingSkillsSnapshot: () => Array<string>;
    focusInput: () => void;
    clearInput: () => void;
  },
  ChatInputBoxProps
>(
  (
    {
      modelValue = "",
      placeholder = "",
      sessionId = null,
      workspacePath = null,
      isAcpSession = false,
      isGenerating = false,
      submitDisabled = false,
      queueSubmitEnabled = false,
      queueSubmitDisabled = false,
      maxWidthClass = "max-w-2xl",
      files: externalFiles = [],
      onUpdateModelValue,
      onSubmit,
      onQueueSubmit,
      onUpdateFiles,
      onCommandSubmit,
      onPendingSkillsChange,
      toolbar,
      footerLeft,
    },
    ref,
  ) => {
    const [isComposing, setIsComposing] = useState(false);
    const fileInputRef = useRef<HTMLInputElement>(null);
    const resolvedPlaceholder = placeholder?.trim() || "Type a message...";
    const conversationId = sessionId;
    const skillsData = useSkillsData(conversationId);
    const { pendingSkills, applyPendingSkillsToConversation } = skillsData;
    const activeSkillNames = skillsData.activeSkills;
    const editorRef = useRef<Editor | null>(null);
    const onPendingSkillsChangeRef = useRef(onPendingSkillsChange);
    useEffect(() => {
      onPendingSkillsChangeRef.current = onPendingSkillsChange;
    }, [onPendingSkillsChange]);
    const mentions = useChatInputMentions({
      getEditor: () => editorRef.current,
      workspacePath,
      sessionId,
      isAcpSession,
      isGenerating,
      compactCommandDescription: "Compact conversation",
      onCommandSubmit: (command: string) => onCommandSubmit?.(command),
      onActivateSkill: async (skillName: string) => {
        await skillsData.activateSkill(skillName);
      },
    });
    const dialogState = mentions.dialogState;
    const fileInputProxy = useRef<HTMLInputElement | null>(null);
    useEffect(() => {
      fileInputProxy.current = fileInputRef.current;
    });
    const filesHelper = useChatInputFiles(fileInputProxy as any, (_event: any, nextFiles: Array<MessageFile>) => {
      onUpdateFiles?.([...nextFiles]);
    });
    const filesHelperRef = useRef(filesHelper);
    useEffect(() => {
      filesHelperRef.current = filesHelper;
    }, [filesHelper]);
    const editor = useEditor({
      extensions: [
        Document,
        Paragraph,
        Text,
        History,
        Mention.configure({
          suggestion: mentions.atSuggestion as any,
          deleteTriggerWithBackspace: true,
        }),
        SlashMention.configure({
          suggestion: mentions.slashSuggestion as any,
          deleteTriggerWithBackspace: true,
        }),
        Placeholder.configure({
          placeholder: () => resolvedPlaceholder,
        }),
        HardBreakWithShiftEnter,
      ],
      content: toEditorDoc(modelValue || ""),
      onUpdate: ({ editor: ed }) => {
        const text = getEditorText(ed);
        if (text !== (modelValue || "")) {
          onUpdateModelValue?.(text);
        }
      },
    });
    useEffect(() => {
      if (editor) {
        editorRef.current = editor;
      }
    }, [editor]);
    useEffect(() => {
      if (!editor) {
        return;
      }
      const next = modelValue || "";
      const current = getEditorText(editor);
      if (next === current) {
        return;
      }
      editor.commands.setContent(toEditorDoc(next), {
        emitUpdate: false,
      });
      setCaretToEnd(editor);
    }, [modelValue, editor]);
    useEffect(() => {
      if (!editor) {
        return;
      }
      // Re-apply the editor state so the placeholder extension picks up the new text.
      if (resolvedPlaceholder) {
        editor.view.updateState(editor.state);
      }
    }, [resolvedPlaceholder, editor]);
    useEffect(() => {
      const helper = filesHelperRef.current;
      if (sameFiles(externalFiles, helper.selectedFiles)) {
        return;
      }
      helper.syncExternalFiles(externalFiles);
    }, [externalFiles]);
    useEffect(() => {
      if (!sessionId) {
        onPendingSkillsChangeRef.current?.([...pendingSkills]);
      }
    }, [pendingSkills, sessionId]);
    useEffect(() => {
      if (sessionId) {
        if (pendingSkills.length > 0) {
          void applyPendingSkillsToConversation(sessionId);
        }
        onPendingSkillsChangeRef.current?.([]);
        return;
      }
      onPendingSkillsChangeRef.current?.([...pendingSkills]);
    }, [sessionId, pendingSkills, applyPendingSkillsToConversation]);
    function removeSkill(skillName: string) {
      void skillsData.deactivateSkill(skillName);
    }
    function handleKeydown(e: KeyboardEvent) {
      const isPlainTab = e.key === "Tab" && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey;
      if (isPlainTab && queueSubmitEnabled && !queueSubmitDisabled) {
        if (mentions.isSuggestionMenuOpen || mentions.shouldSuppressSubmit()) {
          return;
        }
        e.preventDefault();
        onQueueSubmit?.();
        return;
      }
      if (e.key !== "Enter" || e.shiftKey) {
        return;
      }
      if (mentions.isSuggestionMenuOpen || mentions.shouldSuppressSubmit()) {
        return;
      }
      if (submitDisabled) {
        e.preventDefault();
        return;
      }
      const isImeComposing = isComposing || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229;
      if (isImeComposing) {
        return;
      }
      e.preventDefault();
      onSubmit?.();
    }
    function onDialogOpenChange(open: boolean) {
      if (!open) {
        mentions.closeDialog();
      }
    }
    function onPaste(event: ClipboardEvent) {
      void filesHelper.handlePaste(event.nativeEvent as any, true);
      const clipboardData = event.nativeEvent.clipboardData;
      if (clipboardData?.files && clipboardData.files.length > 0) {
        return;
      }
      const pastedUrl = extractPlainUrlFromClipboard(clipboardData);
      if (!pastedUrl) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      editor?.chain().focus().insertContent(pastedUrl).run();
    }
    function onDragOver(event: DragEvent) {
      event.preventDefault();
      if (event.dataTransfer) {
        event.dataTransfer.dropEffect = "copy";
      }
    }
    function insertWorkspaceReference(targetPath: string): boolean {
      if (!editor) {
        return false;
      }
      return insertWorkspaceReferenceText(editor, targetPath, workspacePath);
    }
    function onDrop(event: DragEvent) {
      event.preventDefault();
      const workspaceItem = getChatInputWorkspaceItemDragData(event.dataTransfer);
      if (workspaceItem && insertWorkspaceReference(workspaceItem.path)) {
        return;
      }
      if (!event.dataTransfer?.files || event.dataTransfer.files.length === 0) {
        return;
      }
      void filesHelper.handleDrop(event.dataTransfer.files);
    }
    function triggerAttach() {
      filesHelper.openFilePicker();
    }
    function getPendingSkillsSnapshot(): Array<string> {
      return Array.from(new Set(skillsData.pendingSkills));
    }
    function focusInput() {
      editor?.chain().focus().scrollIntoView().run();
      if (editor) {
        setCaretToEnd(editor);
      }
    }
    function clearInput() {
      const ed = editorRef.current;
      if (!ed) {
        return;
      }
      ed.commands.setContent(toEditorDoc(""), {
        emitUpdate: false,
      });
    }
    useImperativeHandle(
      ref,
      () => ({
        triggerAttach,
        insertWorkspaceReference,
        getPendingSkillsSnapshot,
        focusInput,
        clearInput,
      }),
      [editor],
    );
    return (
      <div
        data-testid="chat-input-box"
        className={`chat-input-box w-full overflow-hidden rounded-2xl border bg-card/30 shadow-sm backdrop-blur-lg ${maxWidthClass}`}
        onDragOver={onDragOver}
        onDrop={onDrop}
      >
        <input
          ref={fileInputRef}
          type="file"
          className="hidden"
          multiple
          onChange={(e) => filesHelper.handleFileSelect(e as any)}
        />

        {activeSkillNames.length > 0 && <ActiveSkillChips skills={activeSkillNames} onRemove={removeSkill} />}

        {filesHelper.selectedFiles.length > 0 && (
          <PendingFileList
            files={filesHelper.selectedFiles}
            paddingClass={activeSkillNames.length > 0 ? "pt-2" : "pt-3.5"}
            onRemove={(index) => filesHelper.deleteFile(index)}
          />
        )}

        <div
          data-testid="chat-input-editor"
          className="chat-input-editor cursor-text px-4 pt-3.5 pb-1 text-base sm:text-sm"
          onKeyDown={handleKeydown}
          onPasteCapture={onPaste}
          onMouseDown={(event) => {
            // Clicks on the padding around the editor focus it too.
            if (event.target === event.currentTarget) {
              event.preventDefault();
              focusInput();
            }
          }}
        >
          {editor && (
            <EditorContent
              editor={editor}
              onCompositionStart={() => setIsComposing(true)}
              onCompositionEnd={() => setIsComposing(false)}
            />
          )}
        </div>

        {footerLeft || toolbar ? (
          <div className="flex items-center justify-between gap-2 px-2.5 pt-1 pb-2.5">
            <div className="flex min-w-0 items-center gap-1">{footerLeft}</div>
            <div className="flex shrink-0 items-center gap-1">{toolbar}</div>
          </div>
        ) : null}

        {dialogState && (
          <CommandInputDialog
            open={Boolean(dialogState)}
            title={dialogState?.title || ""}
            description={dialogState?.description}
            confirmText={dialogState?.confirmText}
            fields={dialogState?.fields || []}
            onUpdateOpen={onDialogOpenChange}
            onSubmit={mentions.submitDialog}
          />
        )}
      </div>
    );
  },
);
ChatInputBox.displayName = "ChatInputBox";
export default ChatInputBox;
interface ActiveSkillChipsProps {
  skills: Array<string>;
  onRemove: (skillName: string) => void;
}

/** Chips for the skills attached to the pending message. */
function ActiveSkillChips({ skills, onRemove }: ActiveSkillChipsProps) {
  return (
    <div className="flex flex-wrap gap-2 px-4 pt-3">
      {skills.map((skillName) => (
        <div
          key={skillName}
          className="inline-flex items-center gap-1.5 rounded-md border border-primary/30 bg-primary/10 px-2 py-1 text-xs text-primary"
        >
          <Icon icon="lucide:sparkles" className="h-3 w-3 shrink-0" />
          <span className="truncate max-w-[160px]">{skillName}</span>
          <button
            type="button"
            className="inline-flex h-4 w-4 items-center justify-center rounded-sm hover:bg-primary/20"
            aria-label={`Remove skill ${skillName}`}
            onClick={() => onRemove(skillName)}
          >
            <Icon icon="lucide:x" className="h-3 w-3" />
          </button>
        </div>
      ))}
    </div>
  );
}
interface PendingFileListProps {
  files: Array<MessageFile>;
  paddingClass: string;
  onRemove: (index: number) => void;
}

/** Attachment previews for the files selected in the composer. */
function PendingFileList({ files, paddingClass, onRemove }: PendingFileListProps) {
  return (
    <div className={`flex flex-wrap gap-2 px-4 ${paddingClass}`}>
      {files.map((file: MessageFile, index: number) => (
        <ChatAttachmentItem key={file.path || file.name} file={file} removable onRemove={() => onRemove(index)} />
      ))}
    </div>
  );
}
