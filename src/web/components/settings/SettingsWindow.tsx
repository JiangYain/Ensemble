import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { closeSettings, setSettingsSection, store } from "../../lib/app";
import { bindT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { useT } from "../../lib/useT";
import { Icon } from "../Icons";
import { Modal } from "../Modal";
import { IconButton } from "../ui";
import { moveFocus } from "./keys";
import { SECTION_LIST, type RegisteredSection } from "./sections";

interface Ids {
  tab: (id: string) => string;
  panel: string;
}

/**
 * 导航放不下所有分区时（窗口 ≤ 600 横排、或窗口矮时竖排）它自己滚动：选中、聚焦的分区标签要滚进导航的可见区，末项才点得到、Tab 得到。
 * 只在导航真的有溢出时才动——scrollIntoView 会顺着祖先一路滚，没有溢出就不碰（面板自己是 overflow: hidden，不该被滚动）。
 * 两个方向都取 nearest：已经完整可见的标签不动。
 */
function revealTab(list: HTMLElement | null, tab: Element | null | undefined): void {
  if (!list || !(tab instanceof HTMLElement) || !list.contains(tab)) return;
  if (list.scrollWidth <= list.clientWidth + 1 && list.scrollHeight <= list.clientHeight + 1) return;
  tab.scrollIntoView?.({ block: "nearest", inline: "nearest" });
}

function NavItem({ section, selected, ids }: { section: RegisteredSection; selected: boolean; ids: Ids }): ReactNode {
  const t = useT();
  // 选择器返回字符串：别的状态（会话事件几乎一直在来）变了，只要这一行小字没变就不重渲染。
  // useStore 按“状态对象”缓存选择器的结果，所以结果只能由状态本身决定：翻译函数取自 state.lang，不能用外面渲染时捕获的 t——
  // 换语言那一次，订阅拿到的还是上一次渲染的选择器，用旧 t 算出旧语言的字并缓存住，新选择器再也没机会重算。
  const summary = useStore(store, (state) => section.summary?.(state, bindT(state.lang)));
  return (
    <button
      type="button"
      role="tab"
      id={ids.tab(section.id)}
      className="settings-tab"
      aria-selected={selected}
      aria-controls={ids.panel}
      tabIndex={selected ? 0 : -1}
      data-active={selected ? "" : undefined}
      onClick={() => setSettingsSection(section.id)}
    >
      <Icon name={section.icon} size={20} strokeWidth={1.5} />
      <span className="settings-tab-text">
        <span className="settings-tab-label">{t(section.labelKey)}</span>
        {summary ? <span className="settings-tab-sub">{summary}</span> : null}
      </span>
    </button>
  );
}

/**
 * 导航里那一块灰底：只有一块，选中哪一项就滑到哪一项下面（位置与大小取自选中项本身），切换分区时它平移过去，不是两处各自明灭。
 * 第一次量到位置之前不带过渡（data-ready 之后才有），打开窗口时它不会从左上角飞进来。
 * 选中项的大小会变（换语言、导航小字出现或消失、窗口窄到导航横排），所以用 ResizeObserver 跟着量；没有 ResizeObserver 的环境（测试）只量一次。
 */
function NavMark({ active }: { active: string }): ReactNode {
  const mark = useRef<HTMLSpanElement>(null);
  const [ready, setReady] = useState(false);
  useLayoutEffect(() => {
    // 导航取自块自己的父元素，不用导航的 ref：挂载那一次，子组件的 layout effect 先于父元素的 ref 赋值执行，那时 ref 还是 null。
    const block = mark.current;
    const list = block?.parentElement;
    if (!block || !list) return;
    const place = (): void => {
      const tab = list.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
      if (!tab) return;
      block.style.transform = `translate(${tab.offsetLeft}px, ${tab.offsetTop}px)`;
      block.style.width = `${tab.offsetWidth}px`;
      block.style.height = `${tab.offsetHeight}px`;
    };
    place();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(place);
    observer.observe(list);
    for (const tab of list.querySelectorAll('[role="tab"]')) observer.observe(tab);
    return () => observer.disconnect();
  }, [active]);
  useLayoutEffect(() => {
    // 等第一次的位置画上去之后再打开过渡。
    const frame = requestAnimationFrame(() => setReady(true));
    return () => cancelAnimationFrame(frame);
  }, []);
  return <span ref={mark} className="settings-nav-mark" data-ready={ready ? "" : undefined} aria-hidden="true" />;
}

/**
 * 设置窗口：左边是窗口标题与分区导航，右边是当前分区的标题行（分区名、该分区自己的操作、关闭）和可滚动的内容。
 * 窗口外壳（遮罩、焦点圈定与归还、Esc、点击遮罩关闭、进出场）全部是 Modal 的；分区从登记表（sections.ts）来，这里不认识任何具体分区。
 * 窗口宽度不够时（宿主的窄侧栏），导航在样式里收成顶部一条，仍是同一份 DOM、同一套键盘行为。
 * 导航是 tablist：只有选中项在 Tab 顺序里，方向键移动并切换（窄屏横排时左右键同样有效）。
 */
export function SettingsWindow(): ReactNode {
  const t = useT();
  const { open, section } = useStore(store, (s) => s.settings);
  const base = useId();
  const nav = useRef<HTMLDivElement>(null);
  // 正文滚过标题行时，标题行下沿才出现一条线：平时两块之间只有留白，内容真的从下面经过时才需要分界。
  const [scrolled, setScrolled] = useState(false);
  const ids: Ids = { tab: (id) => `${base}-tab-${id}`, panel: `${base}-panel` };
  const active = SECTION_LIST.find((candidate) => candidate.id === section) ?? SECTION_LIST[0];
  // 换分区（正文整块重建）或重新打开窗口时，正文回到顶上，线也跟着收起。
  useLayoutEffect(() => setScrolled(false), [active?.id, open]);
  // 打开窗口或换分区（含方向键切换）之后，选中的标签滚进导航的可见区；窄屏横排时 320 宽也够得到最后一个分区。
  useLayoutEffect(() => {
    const list = nav.current;
    revealTab(list, list?.querySelector('[role="tab"][aria-selected="true"]'));
  }, [active?.id, open]);
  if (!active) return null;
  const { Component, actions: Actions } = active;

  return (
    <Modal open={open} onClose={closeSettings} label={t("settings.title")} width={920} initialFocus='[role="tab"][aria-selected="true"]'>
      <div className="settings" data-section={active.id}>
        <div className="settings-frame">
          <aside className="settings-side">
            <h2 className="settings-title">{t("settings.title")}</h2>
            <div
              ref={nav}
              className="settings-nav"
              role="tablist"
              aria-label={t("settings.sections")}
              /* 聚焦会冒泡到这里（React 的 onFocus 是 focusin）：Tab 进来、方向键移动、点击都让那个标签进入可见区。 */
              onFocus={(event) => revealTab(nav.current, event.target as Element)}
              onKeyDown={(event) => {
                const next = moveFocus(event, [...(nav.current?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [])], { axis: "both", wrap: true });
                next?.click();
              }}
            >
              <NavMark active={active.id} />
              {SECTION_LIST.map((candidate) => (
                <NavItem key={candidate.id} section={candidate} selected={candidate === active} ids={ids} />
              ))}
            </div>
          </aside>
          <section className="settings-main" data-scrolled={scrolled ? "" : undefined}>
            <header className="settings-head">
              <h3 key={active.id} className="settings-head-title">{t(active.labelKey)}</h3>
              <span className="spacer" />
              {Actions ? <Actions /> : null}
              <IconButton icon="close" label={t("common.close")} onClick={closeSettings} />
            </header>
            {/* 换分区整块重建：滚动位置与分区自己的视图状态不带到另一个分区；重建时的淡入就是切换的过场（样式见 overlays.css）。 */}
            <div
              key={active.id}
              className="settings-body"
              id={ids.panel}
              role="tabpanel"
              aria-labelledby={ids.tab(active.id)}
              data-scroll
              onScroll={(event) => setScrolled(event.currentTarget.scrollTop > 0)}
            >
              <Component />
            </div>
          </section>
        </div>
      </div>
    </Modal>
  );
}
