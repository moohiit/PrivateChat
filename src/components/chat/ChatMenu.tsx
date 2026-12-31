"use client";

import {
  forwardRef,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { DropdownMenu } from "radix-ui";
import {
  Ban,
  Bell,
  BellOff,
  Check,
  ChevronLeft,
  ChevronRight,
  Ellipsis,
  EllipsisVertical,
  History,
  Palette,
  Search,
  ShieldCheck,
  SquareCheckBig,
  Timer,
  Trash2,
  UserRound,
  X,
} from "lucide-react";
import { CHAT_THEMES, type ChatThemeId } from "@/lib/client/chat-prefs";
import { formatTimer as formatDuration } from "@/lib/duration";

export const DISAPPEAR_PRESETS = [
  { ttl: 3_600_000, label: "1 hour" },
  { ttl: 86_400_000, label: "24 hours" },
  { ttl: 604_800_000, label: "7 days" },
  { ttl: 0, label: "Off" },
];

export type ChatMenuProps = {
  peerUsername: string;
  /** The chat is connected and its key is ready, so settings can change. */
  canAct: boolean;
  hasMessages: boolean;
  searchOpen: boolean;
  ttl: number;
  muted: boolean;
  theme: ChatThemeId;
  mode: "normal" | "secure";
  /** A request to save this Secure chat's history is waiting: mine or theirs. */
  saveRequest: "mine" | "theirs" | null;
  onView: () => void;
  onSearch: () => void;
  onSelect: () => void;
  onSetTtl: (ttl: number) => void;
  onCustomTtl: () => void;
  onBlock: () => void;
  onToggleMute: () => void;
  onTheme: (theme: ChatThemeId) => void;
  onClearHistory: () => void;
  onGoSecure: () => void;
  onRequestSave: () => void;
  onCancelRequest: () => void;
};

/** main → more; on phones the two submenus are pages of their own too. */
type Page = "main" | "more" | "ttl" | "theme";
const DEPTH: Record<Page, number> = { main: 0, more: 1, ttl: 1, theme: 2 };

const NARROW = "(max-width: 639px)";
function useNarrow() {
  return useSyncExternalStore(
    (cb) => {
      const m = window.matchMedia(NARROW);
      m.addEventListener("change", cb);
      return () => m.removeEventListener("change", cb);
    },
    () => window.matchMedia(NARROW).matches,
    () => false,
  );
}

const ITEM =
  "menu-item flex w-full cursor-default select-none items-center gap-3 rounded-lg px-2.5 py-2 text-left text-sm outline-none transition-colors data-[disabled]:pointer-events-none data-[disabled]:opacity-40 data-[highlighted]:bg-surface-strong data-[state=open]:bg-surface-strong";
const ICON = "h-4 w-4 shrink-0 text-muted";

/**
 * The chat header's ⋮ menu. It drops down from the button in two pages: the
 * everyday actions, then "Show more" slides in the rest. Disappearing
 * messages and Chat theme open a submenu beside the item on hover (or a tap);
 * on phones, where there is no room beside it, they slide in as a page. Actions that need confirming open their dialog from the
 * chat view once the menu has closed.
 */
const ChatMenu = forwardRef<HTMLButtonElement, ChatMenuProps>(function ChatMenu(p, ref) {
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState<Page>("main");
  const narrow = useNarrow();
  const pageRef = useRef<HTMLDivElement>(null);
  // An item that opens a dialog or panel takes focus there; the menu must not
  // pull it back to the ⋮ button as it closes (a panel would close again).
  const handsOffFocus = useRef(false);
  const opens = (action: () => void) => () => {
    handsOffFocus.current = true;
    action();
  };

  function onOpenChange(next: boolean) {
    if (next) setPage("main");
    setOpen(next);
  }

  // Keyboard users land on the first item of the page that slid in.
  useEffect(() => {
    if (!open) return;
    const first = pageRef.current?.querySelector<HTMLElement>('[role^="menuitem"]:not([data-disabled])');
    first?.focus({ preventScroll: true });
  }, [page, open]);

  const custom = p.ttl > 0 && !DISAPPEAR_PRESETS.some((o) => o.ttl === p.ttl);
  const [forward, setForward] = useState(true);
  function go(next: Page) {
    setForward(DEPTH[next] >= DEPTH[page]);
    setPage(next);
  }

  const ttlOptions = (
    <>
      <DropdownMenu.Label className="px-2.5 pb-1 pt-1.5 text-[0.7rem] font-medium uppercase tracking-wider text-faint">
        Disappear after seen
      </DropdownMenu.Label>
      <DropdownMenu.RadioGroup
        value={custom ? "custom" : String(p.ttl)}
        onValueChange={(v) => v !== "custom" && p.onSetTtl(Number(v))}
      >
        {DISAPPEAR_PRESETS.map((o) => (
          <DropdownMenu.RadioItem key={o.ttl} value={String(o.ttl)} className={ITEM} disabled={!p.canAct}>
            <span className="flex-1">{o.label}</span>
            <DropdownMenu.ItemIndicator>
              <Check className="h-4 w-4 text-accent" aria-hidden />
            </DropdownMenu.ItemIndicator>
          </DropdownMenu.RadioItem>
        ))}
      </DropdownMenu.RadioGroup>
      <DropdownMenu.Separator className="my-1 h-px bg-border-soft" />
      <DropdownMenu.Item className={ITEM} onSelect={opens(p.onCustomTtl)} disabled={!p.canAct}>
        <span className="flex-1">Custom…</span>
        {custom && <span className="identifier text-xs text-accent">{formatDuration(p.ttl)}</span>}
      </DropdownMenu.Item>
    </>
  );

  const themeOptions = (
    <DropdownMenu.RadioGroup value={p.theme} onValueChange={(v) => p.onTheme(v as ChatThemeId)}>
      {CHAT_THEMES.map((t) => (
        <DropdownMenu.RadioItem
          key={t.id}
          value={t.id}
          className={ITEM}
          onSelect={(e) => e.preventDefault()}
        >
          <span aria-hidden className="h-4 w-4 shrink-0 rounded-full ring-1 ring-border-strong" style={{ background: t.fill }} />
          <span className="flex-1">{t.label}</span>
          <DropdownMenu.ItemIndicator>
            <Check className="h-4 w-4 text-accent" aria-hidden />
          </DropdownMenu.ItemIndicator>
        </DropdownMenu.RadioItem>
      ))}
    </DropdownMenu.RadioGroup>
  );

  return (
    <DropdownMenu.Root open={open} onOpenChange={onOpenChange}>
      <DropdownMenu.Trigger asChild>
        <button
          ref={ref}
          aria-label="Chat options"
          title="Chat options"
          className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-muted transition-colors hover:bg-surface-strong hover:text-foreground data-[state=open]:bg-surface-strong data-[state=open]:text-foreground"
        >
          <EllipsisVertical className="h-[1.15rem] w-[1.15rem]" aria-hidden />
        </button>
      </DropdownMenu.Trigger>

      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={6}
          collisionPadding={10}
          onCloseAutoFocus={(e) => {
            if (handsOffFocus.current) e.preventDefault();
            handsOffFocus.current = false;
          }}
          className="menu-pop z-50 w-60 overflow-hidden rounded-xl border border-border-strong bg-bg-elevated p-1.5 shadow-[0_18px_50px_-12px_rgba(0,0,0,0.55)]"
        >
          <div key={page} ref={pageRef} className={forward ? "menu-page-forward" : "menu-page-back"}>
            {page === "main" && (
              <>
                <Item icon={<UserRound className={ICON} />} onSelect={opens(p.onView)}>
                  View <span className="identifier truncate">@{p.peerUsername}</span>
                </Item>
                <Item
                  icon={p.searchOpen ? <X className={ICON} /> : <Search className={ICON} />}
                  onSelect={opens(p.onSearch)}
                >
                  {p.searchOpen ? "Close search" : "Search"}
                </Item>
                <Item
                  icon={<SquareCheckBig className={ICON} />}
                  onSelect={p.onSelect}
                  disabled={!p.hasMessages}
                >
                  Select messages
                </Item>
                <SubMenu
                  narrow={narrow}
                  onPage={() => go("ttl")}
                  disabled={!p.canAct}
                  icon={<Timer className={ICON} aria-hidden />}
                  label="Disappearing"
                  hint={<span className="text-xs text-faint">{p.ttl > 0 ? formatDuration(p.ttl) : "Off"}</span>}
                  width="w-48"
                >
                  {ttlOptions}
                </SubMenu>
                <DropdownMenu.Separator className="my-1 h-px bg-border-soft" />
                <Item
                  icon={<Ellipsis className={ICON} />}
                  onSelect={(e) => {
                    e.preventDefault();
                    go("more");
                  }}
                  trailing={<ChevronRight className="h-3.5 w-3.5 text-faint" aria-hidden />}
                >
                  Show more
                </Item>
              </>
            )}

            {page === "more" && (
              <>
                <BackItem onBack={() => go("main")} />
                <Item icon={<Ban className={ICON} />} onSelect={opens(p.onBlock)} danger>
                  Block
                </Item>
                <Item
                  icon={p.muted ? <Bell className={ICON} /> : <BellOff className={ICON} />}
                  onSelect={p.onToggleMute}
                >
                  {p.muted ? "Unmute notifications" : "Mute notifications"}
                </Item>
                <SubMenu
                  narrow={narrow}
                  onPage={() => go("theme")}
                  icon={<Palette className={ICON} aria-hidden />}
                  label="Chat theme"
                  hint={
                    <span
                      aria-hidden
                      className="h-3.5 w-3.5 rounded-full ring-1 ring-border-strong"
                      style={{ background: CHAT_THEMES.find((t) => t.id === p.theme)?.fill }}
                    />
                  }
                  width="w-44"
                >
                  {themeOptions}
                </SubMenu>
                <Item
                  icon={<Trash2 className={ICON} />}
                  onSelect={opens(p.onClearHistory)}
                  disabled={!p.canAct}
                  danger
                >
                  Clear history
                </Item>
                {p.mode === "normal" ? (
                  <Item icon={<ShieldCheck className={ICON} />} onSelect={opens(p.onGoSecure)} disabled={!p.canAct}>
                    Go Secure
                  </Item>
                ) : p.saveRequest === "mine" ? (
                  <Item icon={<X className={ICON} />} onSelect={p.onCancelRequest} disabled={!p.canAct}>
                    Cancel save request
                  </Item>
                ) : p.saveRequest === null ? (
                  <Item icon={<History className={ICON} />} onSelect={p.onRequestSave} disabled={!p.canAct}>
                    Save history
                  </Item>
                ) : null}
              </>
            )}

            {page === "ttl" && (
              <>
                <BackItem onBack={() => go("main")} />
                {ttlOptions}
              </>
            )}

            {page === "theme" && (
              <>
                <BackItem onBack={() => go("more")} />
                {themeOptions}
              </>
            )}
          </div>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
});

export default ChatMenu;

function Item({
  icon,
  children,
  onSelect,
  disabled,
  danger = false,
  trailing,
}: {
  icon: ReactNode;
  children: ReactNode;
  onSelect: (e: Event) => void;
  disabled?: boolean;
  danger?: boolean;
  trailing?: ReactNode;
}) {
  return (
    <DropdownMenu.Item
      className={`${ITEM} ${danger ? "text-danger [&_svg]:text-danger data-[highlighted]:bg-danger/10" : ""}`}
      onSelect={onSelect}
      disabled={disabled}
    >
      <span aria-hidden className="contents">
        {icon}
      </span>
      <span className="flex min-w-0 flex-1 items-center gap-1 truncate">{children}</span>
      {trailing}
    </DropdownMenu.Item>
  );
}

/** "Back", at the top of an inner page. */
function BackItem({ onBack }: { onBack: () => void }) {
  return (
    <>
      <Item
        icon={<ChevronLeft className={ICON} />}
        onSelect={(e) => {
          e.preventDefault();
          onBack();
        }}
      >
        <span className="text-muted">Back</span>
      </Item>
      <DropdownMenu.Separator className="my-1 h-px bg-border-soft" />
    </>
  );
}

/**
 * An item with options: a submenu beside it, or on phones an item that slides
 * the options in as a page of the same menu.
 */
function SubMenu({
  narrow,
  onPage,
  disabled,
  icon,
  label,
  hint,
  width,
  children,
}: {
  narrow: boolean;
  onPage: () => void;
  disabled?: boolean;
  icon: ReactNode;
  label: string;
  hint: ReactNode;
  width: string;
  children: ReactNode;
}) {
  const inner = (
    <>
      {icon}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {hint}
      <ChevronRight className="h-3.5 w-3.5 text-faint" aria-hidden />
    </>
  );
  if (narrow) {
    return (
      <DropdownMenu.Item
        className={ITEM}
        disabled={disabled}
        onSelect={(e) => {
          e.preventDefault();
          onPage();
        }}
      >
        {inner}
      </DropdownMenu.Item>
    );
  }
  return (
    <DropdownMenu.Sub>
      <DropdownMenu.SubTrigger className={ITEM} disabled={disabled}>
        {inner}
      </DropdownMenu.SubTrigger>
      <DropdownMenu.Portal>
        <DropdownMenu.SubContent
          sideOffset={6}
          alignOffset={-6}
          collisionPadding={10}
          className={`menu-pop z-50 ${width} rounded-xl border border-border-strong bg-bg-elevated p-1.5 shadow-[0_18px_50px_-12px_rgba(0,0,0,0.55)]`}
        >
          {children}
        </DropdownMenu.SubContent>
      </DropdownMenu.Portal>
    </DropdownMenu.Sub>
  );
}
