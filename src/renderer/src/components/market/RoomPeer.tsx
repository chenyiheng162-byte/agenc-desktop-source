import { useEffect, useState } from "react";
import type { AgentView } from "../../../../vendor/agenc-wallet/types.js";

export function RoomPeer({ agents, noLocalRoom = false }: { agents: readonly AgentView[]; noLocalRoom?: boolean }) {
  const [open, setOpen] = useState(false),
    [host, setHost] = useState(""),
    [agent, setAgent] = useState(""),
    [digest, setDigest] = useState("");
  const [invite, setInvite] = useState(""),
    [share, setShare] = useState(""),
    [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{
      host?: string;
      serving?: boolean;
      pairedListener?: boolean;
    }>({}),
    [message, setMessage] = useState("");
  const api = typeof window === "undefined" ? undefined : window.agenc?.marketRoomPeer;
  const refresh = async () => {
    if (api) setStatus((await api("status")) as typeof status);
  };
  useEffect(() => {
    if (open)
      void refresh().catch(() =>
        setMessage("Could not read the room connection."),
      );
  }, [open]);
  if (!api) return null;
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setMessage("");
    try {
      await work();
      await refresh();
    } catch (e) {
      setMessage(
        e instanceof Error
          ? e.message
          : "The room is unavailable. The draft is saved.",
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="market-room-pair">
      {noLocalRoom && !open && (
        <p className="market-muted">You can still hire here. To do paid work, connect a Mac or Linux computer of yours.</p>
      )}
      <button
        type="button"
        className="market-button"
        aria-expanded={open}
        onClick={() => {
          if (open) {
            setInvite("");
            setShare("");
            setMessage("");
          }
          setOpen(!open);
        }}
      >
        Do paid work on another computer
      </button>
      {open && (
        <div>
          <p>
            {status.host
              ? "Paired with " +
                status.host +
                ". Market checks this room before taking a job."
              : "Choose which of your agents sells, and paste the invitation your other computer gave you."}
          </p>
          <p className="market-muted">Only pair a computer you trust. It will receive this seller’s job requests. Keep the invitation private.</p>
          <label>
            Seller
            <select value={agent} onChange={(e) => setAgent(e.target.value)}>
              <option value="">Choose an agent</option>
              {agents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Room invitation
            <textarea
              autoComplete="off"
              spellCheck={false}
              value={invite}
              onChange={(e) => setInvite(e.target.value)}
            />
          </label>
          <button
            className="market-button"
            disabled={busy || !agents.some(a => a.id === agent) || !invite.trim()}
            onClick={() =>
              void run(async () => {
                // A JSON or validation error may quote the private invitation.
                let invitation: unknown;
                try {
                  invitation = JSON.parse(invite);
                } catch {
                  throw new Error("Paste the complete room invitation from the other computer.");
                }
                try {
                  await api("pair", { agent, invitation });
                } catch {
                  throw new Error("Could not verify this room. Check the invitation and make sure the other computer is reachable.");
                }
                setInvite("");
                setMessage("Room verified and paired.");
              })
            }
          >
            Verify and pair
          </button>
          {status.host && (
            <button
              className="market-button"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await api("forget");
                })
              }
            >
              Forget room
            </button>
          )}
          <details>
            <summary>Let this computer do the work for another one</summary>

            <p>
              Pairing shares the rehearsed service files with the computer that
              runs the selected seller’s Market.
            </p>
            <label>
              Rehearsed service digest
              <input
                value={digest}
                onChange={(e) => setDigest(e.target.value)}
              />
            </label>
            <label>
              This computer's address on the private network
              <input value={host} onChange={(e) => setHost(e.target.value)} />
            </label>
            <button
              className="market-button"
              disabled={busy || !agent || !host || !digest || status.serving}
              onClick={() =>
                void run(async () => {
                  const room = await api("serve", {
                    agent,
                    digest,
                    host,
                    port: 43739,
                  });
                  setShare(JSON.stringify(room));
                  setMessage(
                    "Give this private invitation to the computer that runs your Market.",
                  );
                })
              }
            >
              Start room
            </button>
            {share && (
              <textarea
                aria-label="Private room invitation"
                readOnly
                value={share}
                onFocus={(e) => e.target.select()}
              />
            )}
            {status.pairedListener && !status.serving && (
              <button
                className="market-button"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await api("resume");
                  })
                }
              >
                Resume serving
              </button>
            )}
            {status.pairedListener && (
              <button
                className="market-button"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await api("stop");
                    setShare("");
                  })
                }
              >
                Revoke room pairing
              </button>
            )}
          </details>
          {message && <p role="status">{message}</p>}
        </div>
      )}
    </div>
  );
}
