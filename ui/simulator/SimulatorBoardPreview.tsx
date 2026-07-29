import type { DeckManifest, PlaybackFrame } from "@dln/notation";
import { DuelBoard } from "../DuelBoard";
import { useCardScans } from "../card-service";
import "./SimulatorBoardPreview.css";

const OCGCORE_MITSURUGI_MANIFEST: DeckManifest = {
  schemaVersion: 1,
  slug: "ocgcore-mitsurugi-simulator",
  name: "ocgcore Mitsurugi simulator",
  cards: {
    ARAMASA: { name: "Mitsurugi no Mikoto, Aramasa", kind: "monster", level: 4 },
    SAJI: { name: "Mitsurugi no Mikoto, Saji", kind: "monster", level: 4 },
    PRAYERS: { name: "Mitsurugi Prayers", kind: "spell" },
  },
};

export function SimulatorBoardPreview({ frame }: { frame: PlaybackFrame | null }) {
  const { scans, loading } = useCardScans(OCGCORE_MITSURUGI_MANIFEST);

  return (
    <section className="simulator-board-preview" aria-labelledby="simulator-board-title">
      <header>
        <div>
          <p className="eyebrow">Mitsurugi vertical slice · queried core state</p>
          <h2 id="simulator-board-title">Decoded engine board</h2>
        </div>
        <p>
          Every visible card and movement on this board now comes from ocgcore card queries and processed engine responses,
          translated into the shared immutable PlaybackFrame model.
        </p>
      </header>
      {frame ? (
        <>
          <div className="duel-visualizer simulator-board-surface">
            <DuelBoard frame={frame} scans={scans} ariaLabel="Decoded ocgcore duel board" />
          </div>
          <p className={`scan-credit ${loading ? "loading" : ""}`}>
            <i /> {loading ? "Resolving card scans…" : `${Object.keys(scans).length} real card scan${Object.keys(scans).length === 1 ? "" : "s"} loaded`} · Data and
            images via <a href="https://ygoprodeck.com/api-guide/" target="_blank" rel="noreferrer">YGOPRODeck</a>
          </p>
        </>
      ) : (
        <div className="simulator-note">
          Loading the real Mitsurugi duel, drawing both opening hands, and querying the first engine-owned frame.
        </div>
      )}
    </section>
  );
}
