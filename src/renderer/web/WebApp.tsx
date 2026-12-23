import { useEffect, useMemo, useRef, useState, type SetStateAction } from "react";
import type { PendingPermission, PermissionDecisionPayload } from "../../shared/types.js";
import { NO_MODEL, type Chat, type Model, type PageEvent, type WebState } from "../../shared/web.js";
import { Composer } from "../src/components/Composer.js";
import { Transcript } from "../src/components/Transcript.js";
import { PermissionDialog } from "../src/components/PermissionDialog.js";
import { NewSessionIcon, SessionRow } from "../src/components/Sidebar.js";
import { SidebarReveal, SidebarToggleIcon } from "../src/components/SidebarToggle.js";
import { MarketIcon } from "../src/components/market/MarketIcon.js";
import { HeaderIcon } from "../src/components/HeaderIcons.js";
import { EmptyState } from "../src/components/Onboarding.js";
import { applyTheme, loadSettings, saveSettings } from "../src/settings.js";
import { allowsSomething, answersThisAsk } from "../src/nextAsk.js";
import { materializeTranscript } from "../src/sessionProjection.js";
import { bridge, setTimeline } from "./bridge.js";
import { Appearance, Market, Picker } from "./views.js";
import { emptyChat, project } from "./chat.js";

type View = "chat" | "market" | "appearance";
const narrow = matchMedia("(max-width: 800px)");
const lookKey = "agenc-web:timeline";
const files = (query: string) => bridge.files({ query }).catch(() => []);

export function WebApp({ subscribe }: { subscribe: (callback: (event: PageEvent) => void) => void }) {
  const [settings, change] = useState(loadSettings);
  const [timeline, updateLook] = useState(false);
  const [state, setState] = useState<WebState>();
  const [view, setView] = useState<View>("chat");
  const [closed, hide] = useState(narrow.matches);
  const [chat, setChat] = useState<Chat>();
  const [drafts, setDrafts] = useState(() => new Map<string, string>());
  const [choice, choose] = useState<Model>();
  const [content, setContent] = useState(() => emptyChat());
  const [pending, setPending] = useState<PendingPermission[]>([]);
  const [warning, warn] = useState("");
  const [running, run] = useState(false);
  const [loading, load] = useState(false);
  const [deciding, decide] = useState(false);
  const sending = useRef<{ id?: string; cancelled?: boolean } | null>(null);
  const loaded = useRef(false);
  const revision = useRef(0);

  function look(enabled: boolean) {
    setTimeline(enabled);
    updateLook(enabled);
    try { localStorage.setItem(lookKey, String(enabled)); } catch { /* tab only */ }
  }

  function refresh() {
    const request = ++revision.current;
    void bridge.state({}).then(next => {
      if (request !== revision.current) return;
      if (!loaded.current) {
        loaded.current = true;
        let value = next.timeline;
        try {
          const saved = localStorage.getItem(lookKey);
          if (saved !== null) value = saved === "true";
        } catch { /* use host default */ }
        setTimeline(value);
        updateLook(value);
      }
      setState(next);
    }).catch(() => warn("Could not load chats. Reload this page."));
  }

  function navigate(target: View) {
    setView(target);
    if (narrow.matches) hide(true);
  }

  useEffect(() => {
    applyTheme(settings);
    const media = matchMedia("(prefers-color-scheme: dark)");
    const apply = () => applyTheme(settings);
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [settings]);

  useEffect(() => {
    const responsive = () => hide(narrow.matches);
    narrow.addEventListener("change", responsive);
    subscribe(message => {
      switch (message.kind) {
        case "core":
          setState(previous => previous && { ...previous, core: message.status });
          if (message.status === "stopped") {
            setContent(previous => project(previous, message));
            sending.current = null;
            run(false);
            setPending([]);
          }
          refresh();
          break;
        case "permission":
          navigate("chat");
          setPending(list => [...list, message.permission]);
          break;
        case "resolved":
          setPending(list => list.filter(entry => entry.pendingId !== message.pendingId));
          break;
        case "submitted":
        case "event":
        case "finished":
          setContent(previous => project(previous, message));
          if (message.kind === "submitted") refresh();
          if (message.kind === "finished") {
            setPending([]);
            sending.current = null;
            run(false);
            if (message.reason) warn(message.reason);
            else if (message.code && message.code !== 130) warn("The reply failed. Check your provider and connection.");
          }
      }
    });
    refresh();
    return () => {
      narrow.removeEventListener("change", responsive);
      sending.current = null;
    };
  }, [subscribe]);

  const chatContent = useMemo(() => {
    const items = materializeTranscript(content.projection);
    return items.length ? <Transcript items={items} streaming={running} timeline={timeline}
      {...(content.extras[content.id] && { timelineExtras: content.extras[content.id] })}
      sessionKey={content.id} textOnly linkPreviews={false} /> :
      <EmptyState tagline={<h1 className="welcome-title">{loading ? "Opening chat…" : "New chat"}</h1>} />;
  }, [content, loading, running, timeline]);

  if (!state) return <div className="app web-status"><p role="status">{warning || "Loading chats…"}</p></div>;
  const { models, chats, core, folder } = state;
  const current = choice ?? models[0];
  const blocked = running || loading || core !== "ready";
  const permission = pending[0];
  const alert = warning && <p className="web-notice" role="alert">{warning}</p>;
  // A new chat has no ID yet. Keep its draft in the current workspace.
  const draftKey = chat ? "chat:" + chat.id : "new:" + folder;

  function updateDraft(update: SetStateAction<string>) {
    setDrafts(previous => {
      const previousText = previous.get(draftKey) ?? "";
      const text = typeof update === "function" ? update(previousText) : update;
      if (text === previousText) return previous;
      const next = new Map(previous);
      if (text === "") next.delete(draftKey);
      else next.set(draftKey, text);
      return next;
    });
  }

  async function open(next?: Chat) {
    if (blocked) return;
    navigate("chat");
    warn("");
    load(true);
    try {
      const snapshot = next && await bridge.open({ id: next.id });
      setChat(next);
      setContent(emptyChat(snapshot));
      if (next) choose({ provider: next.provider, model: next.model });
    } catch { warn("Could not open this chat. Check that its model is available or start a new chat."); }
    finally { load(false); }
  }

  async function pick(model: Model) {
    if (blocked) return;
    if (!chat) return choose(model);
    load(true);
    warn("");
    try {
      setChat(await bridge.model({ id: chat.id, ...model }));
      choose(model);
      refresh();
    } catch { warn("Could not switch models. Try a new chat."); }
    finally { load(false); }
  }

  function send(text: string) {
    if (!current || sending.current || blocked || !text.trim() || text.length > 65_536) return false;
    const turn: { id?: string; cancelled?: boolean } = {};
    sending.current = turn;
    run(true);
    warn("");
    void (async () => {
      const target = chat ?? await bridge.create(current);
      if (turn !== sending.current) return;
      setChat(target);
      if (turn.cancelled) {
        sending.current = null;
        run(false);
        refresh();
        return;
      }
      await bridge.send({ id: target.id, text });
      if (turn !== sending.current) return;
      turn.id = target.id;
      if (turn.cancelled) stop();
    })().catch(() => {
      if (turn !== sending.current) return;
      sending.current = null;
      run(false);
      warn("Could not confirm delivery. Check the chat before sending again.");
    });
    return true;
  }

  function stop() {
    const turn = sending.current;
    if (!turn) return;
    if (!turn.id) { turn.cancelled = true; return; }
    void bridge.stop({ id: turn.id }).catch(() => {
      if (turn === sending.current) warn("Could not stop the reply. Reload the page and reopen this chat.");
    });
  }

  function respond(pendingId: string, decision: PermissionDecisionPayload) {
    if (deciding || !answersThisAsk(pendingId, allowsSomething(decision))) return;
    decide(true);
    const allow = decision.behavior === "allow";
    const question = (allow ? decision.askUserQuestionInput : undefined) as { answers?: Record<string, string> } | undefined;
    void bridge.decide({ pendingId, allow, ...(question?.answers && { answers: question.answers }) })
      .catch(() => warn("Could not confirm your answer. If the reply is stuck, press Stop."))
      .finally(() => decide(false));
  }

  const folderName = folder.split("/").pop() || folder;
  return <div className={"web-app app" + (closed ? " sidebar-hidden" : "")}
    onKeyDown={event => { if (event.key === "Escape" && narrow.matches) hide(true); }}>
    {!closed && <button className="web-shade" aria-label="Close navigation" onClick={() => hide(true)} />}
    <aside className="sidebar app-sidebar" aria-label="AgenC navigation" data-chat-sidebar={timeline || undefined} inert={closed}>
      <div className="side-window-chrome">
        <button className="side-icon-button sidebar-toggle-button" aria-label="Hide the sidebar" onClick={() => hide(true)}>
          <SidebarToggleIcon action="collapse" />
        </button>
      </div>
      <nav className="side-primary" aria-label="Main">
        <button className="side-primary-item side-primary-new-session" disabled={blocked} onClick={() => void open()}>
          <NewSessionIcon /><span>New chat</span>
        </button>
        <button className={"side-primary-item" + (view === "market" ? " active" : "")} onClick={() => navigate("market")}>
          <MarketIcon /><span>Market</span>
        </button>
      </nav>
      <nav className="side-scroll" aria-label="Chats">
        <h2 className="sidebar-section-label">Chats</h2>
        <div className="sidebar-session-list">{chats.map(row =>
          <SessionRow key={row.id} session={{ sessionId: row.id, title: row.title }} meta={{ title: row.title }}
            active={row.id === chat?.id && view === "chat"} running={row.id === chat?.id && running}
            menuOpen={false} onSelect={() => row.id === chat?.id && blocked ? navigate("chat") : void open(row)} />)}
        </div>
      </nav>
      <footer className="side-bottom"><button className="side-utility-item" onClick={() => navigate("appearance")}>
        <span>Appearance</span></button></footer>
    </aside>
    <main className="main"><div className="main-column">
      <header className="topbar">
        {closed && <SidebarReveal onClick={() => hide(false)} />}
        {view !== "chat" && <button className="icon-btn" aria-label="Back to chat" onClick={() => navigate("chat")}>
          <HeaderIcon name="back" /></button>}
        <span className="web-folder" title={folder}><HeaderIcon name="folder" /><bdi>{folderName}</bdi></span>
      </header>
      <div className="work-row"><section className="panel">
        {core !== "ready" && <div className="web-notice" role="status">{core === "starting" ? "Starting Core…" :
          core === "finishing" ? "Waiting for the previous page’s request to finish…" :
          <>Core stopped. <button className="btn-secondary" onClick={() => {
            warn("");
            void bridge.restart({}).catch(() => warn("Could not start Core. Close AgenC and run agenc-desktop --no-window --check."));
          }}>Start Core again</button></>}</div>}
        {core === "stopped" && alert}
        {view === "market" ? <Market /> : view === "appearance" ?
          <Appearance settings={settings} change={next => { saveSettings(next); change(next); }} timeline={timeline} look={look} /> :
          <>
            {chatContent}
            {core !== "stopped" && alert}
            {state.folderProblem ? <p className="web-notice" role="alert">{state.folderProblem}</p> :
              !models.length && <p className="web-notice" role="status">{NO_MODEL}</p>}
            {!state.folderProblem && state.commandNotice && <p className="web-notice" role="status">{state.commandNotice}</p>}
            {permission && <div className="tl-ask-panel-slot"><section className="tl-ask tl-ask-panel" aria-label="Approval request">
              <PermissionDialog key={permission.pendingId} permission={permission} onceOnly inline cwd={folder}
                disabled={deciding} onRespond={respond} />
            </section></div>}
            <Composer running={running} disabled={!!state.folderProblem || loading || !current || core !== "ready"}
              disabledMessage="Chat is unavailable." messageHint="Message AgenC" projectCwd={folder}
              textDraft={{ key: draftKey, value: drafts.get(draftKey) ?? "", setValue: updateDraft }} onSend={send} onStop={stop}
              projectOnly={{ files, model: current && <Picker current={current} models={models} disabled={blocked} pick={pick} /> }} />
          </>}
      </section></div>
    </div></main>
  </div>;
}
