import { useEffect, useState } from "react";
import { Box, Text, useInput } from "ink";
import { Spinner } from "@inkjs/ui";
import { formatCost, type FleetSnapshot } from "@convoy/core";
import { CLI } from "../install";

export interface SnapshotListProps {
  /** null while loading. */
  snapshots: FleetSnapshot[] | null;
  providerLabels: Record<string, string>;
  /** Snapshot ids being deleted. */
  deleting: Set<string>;
  onLaunch: (snapshot: FleetSnapshot) => void;
  onDelete: (snapshot: FleetSnapshot) => void;
  /** Tells the app which snapshot is selected, for the key bar. */
  onCursor: (snapshot: FleetSnapshot | undefined) => void;
  /** Off while another panel (help) has the keys. */
  active: boolean;
  /** True while a delete is being confirmed, so app-wide keys stay off. */
  onConfirming: (confirming: boolean) => void;
}

function age(iso: string): string {
  const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 60_000));
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 48 * 60) return `${Math.floor(minutes / 60)}h`;
  return `${Math.floor(minutes / 1440)}d`;
}

const COLUMNS = { name: 32, from: 17, project: 15, data: 8, regions: 10, cost: 9 };

/** Saved snapshots: launch a copy, or delete. */
export function SnapshotList({ snapshots, providerLabels, deleting, onLaunch, onDelete, onCursor, active, onConfirming }: SnapshotListProps) {
  const [cursor, setCursor] = useState(0);
  const [confirmDelete, setConfirmDeleteState] = useState<FleetSnapshot | null>(null);
  const setConfirmDelete = (snapshot: FleetSnapshot | null) => {
    setConfirmDeleteState(snapshot);
    onConfirming(snapshot !== null);
  };
  useEffect(() => () => onConfirming(false), []);
  const list = snapshots ?? [];
  const current = Math.min(cursor, list.length - 1);
  const selected = list[current];
  useEffect(() => onCursor(selected), [selected?.id]);

  useInput((input, key) => {
    if (confirmDelete) {
      if (input.toLowerCase() === "y") onDelete(confirmDelete);
      return setConfirmDelete(null);
    }
    if (key.upArrow || input === "k") return setCursor(Math.max(0, current - 1));
    if (key.downArrow || input === "j") return setCursor(Math.min(list.length - 1, current + 1));
    const snapshot = list[current];
    if (!snapshot || deleting.has(snapshot.id)) return;
    // An untagged snapshot doesn't record its size, so launching needs the CLI's --size.
    if (key.return && !snapshot.untagged) return onLaunch(snapshot);
    if (input === "d") return setConfirmDelete(snapshot);
  }, { isActive: active });


  return (
    <Box flexDirection="column">
      <Box flexDirection="column">
        {snapshots === null ? (
          <Spinner label="Loading snapshots…" />
        ) : list.length === 0 ? (
          <Text>
            No snapshots yet. Select a running VM and press <Text bold color="cyan">b</Text> to save one, then launch copies of it
            from here.
          </Text>
        ) : (
          <>
            <Text dimColor>
              {"  "}
              {"NAME".padEnd(COLUMNS.name)}
              {"FROM".padEnd(COLUMNS.from)}
              {"PROJECT".padEnd(COLUMNS.project)}
              {"DATA".padEnd(COLUMNS.data)}
              {"REGION".padEnd(COLUMNS.regions)}
              {"$/MO".padEnd(COLUMNS.cost)}
              AGE
            </Text>
            {list.map((s, index) => {
              const isCursor = index === current;
              return (
                <Box key={s.id}>
                  <Text color="cyan">{isCursor ? "❯ " : "  "}</Text>
                  <Box width={COLUMNS.name} paddingRight={1}>
                    <Text bold={isCursor} wrap="truncate-end">
                      {s.name}
                    </Text>
                  </Box>
                  <Box width={COLUMNS.from} paddingRight={1}>
                    {s.untagged ? (
                      <Text color="yellow" wrap="truncate-end">
                        untagged
                      </Text>
                    ) : (
                      <Text wrap="truncate-end">{s.sourceVm ?? "—"}</Text>
                    )}
                  </Box>
                  <Box width={COLUMNS.project} paddingRight={1}>
                    <Text wrap="truncate-end" dimColor={!s.project}>
                      {s.project ?? "—"}
                    </Text>
                  </Box>
                  <Box width={COLUMNS.data}>
                    <Text>{`${s.sizeGb} GB`}</Text>
                  </Box>
                  <Box width={COLUMNS.regions} paddingRight={1}>
                    <Text wrap="truncate-end">{s.regions.join(" ")}</Text>
                  </Box>
                  <Box width={COLUMNS.cost}>
                    <Text>{s.monthly === null ? "—" : formatCost(s.monthly)}</Text>
                  </Box>
                  {deleting.has(s.id) ? <Spinner label="deleting" /> : <Text dimColor>{age(s.createdAt)}</Text>}
                </Box>
              );
            })}
          </>
        )}
      </Box>

      <Box marginTop={1}>
        {confirmDelete ? (
          <Text color="yellow">
            Delete snapshot {confirmDelete.name}? VMs launched from it are unaffected. <Text bold>y/N</Text>
          </Text>
        ) : list[current]?.untagged ? (
          <Text dimColor>
            Not tagged by Convoy (an older or half-finished snapshot), so its VM, size and project are unknown. Still billed:{" "}
            <Text bold color="cyan">d</Text> deletes it. To launch a copy, use{" "}
            <Text bold>{CLI} create --snapshot {list[current]!.name} --size &lt;size&gt;</Text>.
          </Text>
        ) : list[current] ? (
          <Text dimColor>
            Enter launches a copy ({list[current]!.size ?? "same size"} in {list[current]!.regions[0]},{" "}
            {providerLabels[list[current]!.provider]}) with its tools, files and sign-ins.
          </Text>
        ) : (
          <Text> </Text>
        )}
      </Box>

    </Box>
  );
}
