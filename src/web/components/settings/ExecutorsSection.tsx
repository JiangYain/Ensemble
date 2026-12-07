import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import type { HarnessId } from "@shared/types";
import { api } from "../../lib/api";
import { perform, store, toast, type AppState } from "../../lib/app";
import { orderedHarnesses, readHarnessOrder, saveHarnessOrder } from "../../lib/harness-order";
import type { TFunction } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { useNow } from "../../lib/text";
import { useT } from "../../lib/useT";
import { harnessName } from "../../lib/view";
import { IconButton } from "../ui";
import { HarnessCard } from "./HarnessCard";
import { HarnessGrip } from "./HarnessGrip";
import { moveFocus } from "./keys";
import { useHarnessDrag } from "./useHarnessDrag";

/** 导航项下面的小字：有几个执行端此刻可用。没有执行端信息时不写。 */
export function executorsSummary(state: AppState, t: TFunction): string | undefined {
  const total = state.harnesses.length;
  if (total === 0) return undefined;
  return t("settings.executors.summary", { ready: state.harnesses.filter((harness) => harness.status === "ready").length, total });
}

/** 分区标题行的操作槽：重新探测各执行端。探测期间按钮禁用并转圈。 */
export function ExecutorsActions(): ReactNode {
  const t = useT();
  const [refreshing, setRefreshing] = useState(false);

  const refresh = async (): Promise<void> => {
    setRefreshing(true);
    const response = await perform(() => api.harnesses(true), t("harness.refreshFailed"));
    setRefreshing(false);
    if (response) {
      store.set({ harnesses: response.harnesses });
      toast("success", t("harness.refreshed"), 1600);
    }
  };

  return <IconButton icon="refresh" label={t("harness.refresh")} onClick={() => void refresh()} disabled={refreshing} className={refreshing ? "is-spinning" : undefined} />;
}

/**
 * “执行端”分区：每个执行端一张可折叠的卡片，列表直接取 store 里的 `harnesses`，新增执行端不需要改这里。
 * 默认只展开第一个；用户开合过之后以用户的为准（执行端列表刷新时保持）。
 */
export function ExecutorsSection(): ReactNode {
  const t = useT();
  const harnesses = useStore(store, (s) => s.harnesses);
  const now = useNow();
  const list = useRef<HTMLDivElement>(null);
  const movingId = useRef<HarnessId | null>(null);
  const [preferred, setPreferred] = useState(readHarnessOrder);
  const cards = useMemo(() => orderedHarnesses(harnesses, preferred), [harnesses, preferred]);
  const ids = useMemo(() => cards.map((info) => info.id), [cards]);
  const [announcement, setAnnouncement] = useState("");
  const [chosen, setChosen] = useState<ReadonlySet<string> | undefined>(undefined);
  const opened = chosen ?? new Set(ids.slice(0, 1));

  const commit = useCallback((next: string[]) => {
    if (ids.length === next.length && ids.every((id, index) => id === next[index])) return;
    setChosen((current) => current ?? new Set(ids.slice(0, 1)));
    setPreferred(saveHarnessOrder(next, preferred));
    const id = movingId.current;
    if (id && next.includes(id)) {
      setAnnouncement(t("settings.executors.moved", { name: harnessName(id, t), position: next.indexOf(id) + 1, total: next.length }));
    }
  }, [ids, preferred, t]);
  const pointerDown = useHarnessDrag(list, ids, commit);

  const moveBy = (id: HarnessId, direction: -1 | 1): void => {
    const from = ids.indexOf(id);
    const to = from + direction;
    if (!list.current || list.current.hasAttribute("data-sorting") || from < 0 || to < 0 || to >= ids.length) return;
    const next = [...ids];
    next.splice(from, 1);
    next.splice(to, 0, id);
    const rows = [...list.current.querySelectorAll<HTMLElement>(".hcard")];
    const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
    const before = reduceMotion ? [] : rows.map((row) => row.getBoundingClientRect().top);
    movingId.current = id;
    flushSync(() => commit(next));
    rows.forEach((row, index) => {
      row.getAnimations?.().filter((animation) => animation.id === "hcard-key-move").forEach((animation) => animation.cancel());
      if (reduceMotion || !row.animate) return;
      const distance = before[index]! - row.getBoundingClientRect().top;
      if (distance) row.animate([{ translate: `0 ${distance}px` }, { translate: "0 0" }], {
        duration: 160, easing: "cubic-bezier(.22, 1, .36, 1)", id: "hcard-key-move",
      });
    });
    const handle = rows[from]?.querySelector<HTMLButtonElement>(".hcard-grip");
    handle?.focus({ preventScroll: true });
    handle?.scrollIntoView?.({ block: "nearest" });
  };

  if (harnesses.length === 0) return <p className="muted">{t("harness.none")}</p>;

  const toggle = (id: string): void => {
    const next = new Set(opened);
    if (!next.delete(id)) next.add(id);
    setChosen(next);
  };

  return (
    <div
      className="hlist"
      ref={list}
      onKeyDown={(event) => {
        // 卡片头之间用上下键移动，卡片里的模型行自行处理按键。
        if (!(event.target as HTMLElement).classList.contains("hcard-toggle")) return;
        moveFocus(event, [...event.currentTarget.querySelectorAll<HTMLElement>("button.hcard-toggle")], { axis: "vertical" });
      }}
    >
      {cards.map((info, index) => (
        <HarnessCard
          key={info.id}
          info={info}
          now={now}
          open={opened.has(info.id)}
          onToggle={() => toggle(info.id)}
          grip={cards.length > 1 && (
            <HarnessGrip
              name={harnessName(info.id, t)}
              first={index === 0}
              last={index === cards.length - 1}
              onPointerDown={(event) => {
                movingId.current = info.id;
                pointerDown(event, info.id);
              }}
              onMove={(direction) => moveBy(info.id, direction)}
            />
          )}
        />
      ))}
      <span className="sr-only" aria-live="polite" aria-atomic="true">{announcement}</span>
    </div>
  );
}
