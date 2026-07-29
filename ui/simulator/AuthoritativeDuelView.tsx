import type {
  AuthoritativeCard,
  AuthoritativeDuelState,
  AuthoritativePlayerState,
} from "@dln/simulator";

interface AuthoritativeDuelViewProps {
  duel: AuthoritativeDuelState | null;
}

function visibleCardName(card: AuthoritativeCard, viewer: number): string {
  if (card.controller === viewer || card.isPublic || card.faceUp) return card.name;
  return "Hidden card";
}

function CardRow({
  cards,
  emptyLabel,
  viewer,
}: {
  cards: AuthoritativeCard[];
  emptyLabel: string;
  viewer: number;
}) {
  if (cards.length === 0) return <span className="duel-empty">{emptyLabel}</span>;
  return (
    <span className="duel-card-list">
      {cards.map((card) => (
        <span key={`${card.location}-${card.sequence}-${card.code}`}>
          {visibleCardName(card, viewer)}
        </span>
      ))}
    </span>
  );
}

function FixedZones({
  cards,
  prefix,
  viewer,
}: {
  cards: Array<AuthoritativeCard | null>;
  prefix: string;
  viewer: number;
}) {
  return (
    <div className="duel-fixed-zones">
      {cards.map((card, sequence) => (
        <div key={`${prefix}-${sequence}`} className={card ? "zone-occupied" : "zone-empty"}>
          <small>{prefix}{sequence + 1}</small>
          <strong>{card ? visibleCardName(card, viewer) : "Empty"}</strong>
          {card && <span>{card.faceUp ? "Face-up" : "Face-down"}</span>}
        </div>
      ))}
    </div>
  );
}

function PlayerState({
  controller,
  player,
  viewer,
}: {
  controller: number;
  player: AuthoritativePlayerState;
  viewer: number;
}) {
  return (
    <section className={`duel-player duel-player-${controller}`}>
      <header>
        <div>
          <p>Player {controller + 1}</p>
          <strong>{player.lifePoints.toLocaleString()} LP</strong>
        </div>
        <dl>
          <div><dt>Deck</dt><dd>{player.deckCount}</dd></div>
          <div><dt>Hand</dt><dd>{player.hand.length}</dd></div>
          <div><dt>Extra</dt><dd>{player.extraDeck.length}</dd></div>
        </dl>
      </header>

      <div className="duel-hand">
        <small>Hand</small>
        <CardRow cards={player.hand} emptyLabel="Empty hand" viewer={viewer} />
      </div>

      <div className="duel-zone-group">
        <p>Monster zones</p>
        <FixedZones cards={player.monsterZones} prefix="M" viewer={viewer} />
      </div>
      <div className="duel-zone-group">
        <p>Spell &amp; Trap zones</p>
        <FixedZones cards={player.spellTrapZones} prefix="S/T" viewer={viewer} />
      </div>

      <dl className="duel-piles">
        <div>
          <dt>Graveyard · {player.graveyard.length}</dt>
          <dd><CardRow cards={player.graveyard} emptyLabel="Empty" viewer={viewer} /></dd>
        </div>
        <div>
          <dt>Banished · {player.banished.length}</dt>
          <dd><CardRow cards={player.banished} emptyLabel="Empty" viewer={viewer} /></dd>
        </div>
        <div>
          <dt>Extra Deck · {player.extraDeck.length}</dt>
          <dd><CardRow cards={player.extraDeck} emptyLabel="Empty" viewer={viewer} /></dd>
        </div>
      </dl>
    </section>
  );
}

export function AuthoritativeDuelView({ duel }: AuthoritativeDuelViewProps) {
  return (
    <section className="authoritative-duel" aria-labelledby="authoritative-duel-title">
      <header className="authoritative-duel-heading">
        <div>
          <p className="eyebrow">Authoritative ocgcore snapshot</p>
          <h2 id="authoritative-duel-title">Full duel state</h2>
        </div>
        <span>
          {duel
            ? `Turn ${duel.turnCount} · Player ${duel.turnPlayer + 1} · ${duel.phaseName}`
            : "Waiting for field query"}
        </span>
      </header>

      {duel ? (
        <>
          {duel.chain.length > 0 && (
            <ol className="duel-chain">
              {duel.chain.map((link) => (
                <li key={`${link.index}-${link.cardCode}`}>
                  <span>CL{link.index}</span>
                  <strong>{link.cardName}</strong>
                  <p>{link.description}</p>
                </li>
              ))}
            </ol>
          )}
          <PlayerState controller={1} player={duel.players[1]} viewer={0} />
          <div className="duel-divider"><span>{duel.phaseName}</span></div>
          <PlayerState controller={0} player={duel.players[0]} viewer={0} />
        </>
      ) : (
        <p className="duel-waiting">
          Life points, hands, every field zone, piles, phase, turn, and active Chain Links will appear after the core starts.
        </p>
      )}
    </section>
  );
}
