import { useEffect, useRef, useState } from "react";
import { Box, Input, Text } from "@zenbu-labs/pixel";
import type { NodeHandle } from "@zenbu-labs/pixel";
import { Icon } from "../icons";
import { withAlpha } from "../theme";
import type { Theme } from "../theme";
import type { SettingsActions, SettingsView, ShortcutRow } from "../types";
import { copy } from "./copy";
import { ScrollPane } from "./scroll-pane";
import { IconButton } from "./controls";
import { PANE_PADDING_REMS } from "./index";

export function ShortcutsPane({
  view,
  actions,
  rem,
  theme,
}: {
  view: SettingsView;
  actions: SettingsActions;
  rem: number;
  theme: Theme;
}) {
  const input = useRef<NodeHandle | null>(null);
  // Recording needs every key to reach the session, so the search box lets go of focus.
  useEffect(() => {
    if (view.recording) input.current?.blur();
    else input.current?.focus();
  }, [view.recording]);
  return (
    <>
      <Box
        style={{
          height: rem * 2.6,
          flexShrink: 0,
          alignItems: "center",
          gap: rem * 0.5,
          padding: { left: rem * PANE_PADDING_REMS, right: rem * PANE_PADDING_REMS },
          border: { bottom: [1, theme.hairline] },
        }}
      >
        <Icon icon="search" size={rem * 1} color={theme.muted} />
        <Input
          ref={input}
          autoFocus
          style={{ flexGrow: 1, flexBasis: 0, wrap: false, fontSize: rem * 0.95 }}
          caretColor={theme.accent}
          selectionColor={theme.selection}
          onChange={(text) => actions.query(text)}
        />
      </Box>
      <ScrollPane
        rem={rem}
        resetKey={view.shortcuts.length}
        style={{
          flexGrow: 1,
          flexBasis: 0,
          flexDirection: "column",
          padding: { top: rem * 0.4, bottom: rem * 0.4 },
        }}
      >
        {view.shortcuts.length === 0 && (
          <Text
            style={{
              padding: { left: rem * PANE_PADDING_REMS, top: rem * 0.4 },
              fontSize: rem * 0.9,
              color: theme.muted,
              selectable: false,
            }}
          >
            {copy.noMatches}
          </Text>
        )}
        {view.shortcuts.map((row) => (
          <ShortcutLine
            key={row.id}
            row={row}
            recording={view.recording?.id === row.id}
            actions={actions}
            rem={rem}
            theme={theme}
          />
        ))}
      </ScrollPane>
    </>
  );
}

function ShortcutLine({
  row,
  recording,
  actions,
  rem,
  theme,
}: {
  row: ShortcutRow;
  recording: boolean;
  actions: SettingsActions;
  rem: number;
  theme: Theme;
}) {
  const [hover, setHover] = useState(false);
  const editKey = (index?: number) =>
    recording ? actions.cancelRecording() : actions.recordShortcut(row.id, index);
  const addKey = () =>
    recording ? actions.cancelRecording() : actions.addShortcut(row.id);
  return (
    <Box
      style={{
        height: rem * 2.15,
        flexShrink: 0,
        alignItems: "center",
        gap: rem * 0.4,
        padding: { left: rem * PANE_PADDING_REMS, right: rem * PANE_PADDING_REMS },
        hoverBackground: theme.hover,
      }}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
    >
      <Text
        style={{
          flexGrow: 1,
          flexBasis: 0,
          minWidth: 0,
          fontSize: rem * 0.92,
          wrap: false,
          ellipsis: true,
          selectable: false,
        }}
      >
        {row.label}
      </Text>
      {row.conflicts.length > 0 && !recording && (
        <Text
          style={{ fontSize: rem * 0.75, color: theme.yellow, wrap: false, selectable: false }}
        >
          {copy.conflict(row.conflicts)}
        </Text>
      )}
      {row.keys.length === 0 ? (
        <Chip text={copy.unbound} tone="muted" rem={rem} theme={theme} onClick={() => editKey()} />
      ) : (
        row.keys.map((key, index) => (
          <Chip
            key={key}
            text={key}
            tone={row.modified ? "modified" : "default"}
            rem={rem}
            theme={theme}
            onClick={() => editKey(index)}
            onRemove={
              row.keys.length > 1 ? () => actions.removeShortcut(row.id, index) : undefined
            }
          />
        ))
      )}
      <Box
        style={{
          width: rem * 5.1,
          flexShrink: 0,
          justifyContent: "end",
          alignItems: "center",
          gap: rem * 0.15,
        }}
      >
        {hover && !recording && (
          <IconButton icon="plus" rem={rem} theme={theme} onClick={addKey} />
        )}
        {hover && !recording && row.keys.length > 0 && (
          <IconButton
            icon="close"
            rem={rem}
            theme={theme}
            onClick={() => actions.unbindShortcut(row.id)}
          />
        )}
        {row.modified && (
          <IconButton
            icon="reload"
            rem={rem}
            theme={theme}
            onClick={() => actions.resetShortcut(row.id)}
          />
        )}
      </Box>
    </Box>
  );
}

function Chip({
  text,
  tone,
  rem,
  theme,
  onClick,
  onRemove,
}: {
  text: string;
  tone: "default" | "modified" | "muted";
  rem: number;
  theme: Theme;
  onClick(): void;
  onRemove?(): void;
}) {
  const modified = tone === "modified";
  const color = modified ? theme.yellow : tone === "muted" ? theme.disabled : theme.fg;
  return (
    <Box
      style={{
        height: rem * 1.35,
        flexShrink: 0,
        alignItems: "center",
        gap: onRemove ? rem * 0.25 : 0,
        padding: { left: rem * 0.45, right: onRemove ? rem * 0.25 : rem * 0.45 },
        background: modified ? withAlpha(theme.yellow, 30) : theme.field,
        hoverBackground: modified ? withAlpha(theme.yellow, 60) : theme.hoverStrong,
        border: { width: 1, color: theme.fieldBorder },
      }}
      onClick={onClick}
    >
      <Text style={{ fontSize: rem * 0.78, color, wrap: false, selectable: false }}>{text}</Text>
      {onRemove && (
        <Box
          style={{
            width: rem * 0.95,
            height: rem * 0.95,
            flexShrink: 0,
            alignItems: "center",
            justifyContent: "center",
            hoverBackground: theme.hoverStrong,
          }}
          onClick={(event) => {
            event.stopPropagation();
            onRemove();
          }}
        >
          <Icon icon="close" size={rem * 0.65} color={theme.muted} />
        </Box>
      )}
    </Box>
  );
}
