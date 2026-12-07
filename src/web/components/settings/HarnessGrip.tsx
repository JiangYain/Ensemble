import { useCallback, useRef, useState, type PointerEventHandler, type ReactNode } from "react";
import { useT } from "../../lib/useT";
import { MenuPopup } from "../Menu";

interface GripProps {
  name: string;
  first: boolean;
  last: boolean;
  onPointerDown: PointerEventHandler<HTMLButtonElement>;
  onMove: (direction: -1 | 1) => void;
}

export function HarnessGrip({ name, first, last, onPointerDown, onMove }: GripProps): ReactNode {
  const t = useT();
  const button = useRef<HTMLButtonElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const close = useCallback((restoreFocus: boolean) => {
    setMenuOpen(false);
    if (restoreFocus) button.current?.focus({ preventScroll: true });
  }, []);
  const label = t("settings.executors.reorder", { name });

  return (
    <>
      <button
        type="button"
        className="hcard-grip"
        ref={button}
        aria-label={label}
        aria-keyshortcuts="ArrowUp ArrowDown"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        data-tip={menuOpen ? undefined : t("settings.executors.reorderHint")}
        onPointerDown={onPointerDown}
        onClick={() => setMenuOpen((open) => !open)}
        onKeyDown={(event) => {
          if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey || event.nativeEvent.isComposing) return;
          if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
          event.preventDefault();
          event.stopPropagation();
          onMove(event.key === "ArrowUp" ? -1 : 1);
        }}
      />
      {menuOpen && button.current && (
        <MenuPopup
          label={label}
          anchor={{ kind: "button", el: button.current }}
          onClose={close}
          entries={[
            { id: "up", label: t("settings.executors.moveUp"), icon: "arrowUp", disabled: first, onSelect: () => onMove(-1) },
            { id: "down", label: t("settings.executors.moveDown"), icon: "arrowDown", disabled: last, onSelect: () => onMove(1) },
          ]}
        />
      )}
    </>
  );
}
