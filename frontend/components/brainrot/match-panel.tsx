import type { BrainrotCharacter } from "../../lib/characters";
import type { MatchRow } from "../../lib/match-brainrot";
import { CharacterArtwork } from "./character-artwork";
import { ErrorMessage } from "../ui/error-message";
import { SectionHeading } from "../ui/section-heading";

type MatchSummary = {
  top: MatchRow;
  runners: MatchRow[];
  weak: boolean;
  scanNote: string;
};

type HybridResult = {
  busy: boolean;
  kind: "sticker" | "ai" | "";
  error: string;
  url: string;
  name: string;
};

type MatchPanelActions = {
  onReplayTop: (character: BrainrotCharacter) => void;
  onReplayRunner: (character: BrainrotCharacter) => void;
  onMakeSticker: (characterId: string) => void;
  onBrewPaid: (characterId: string) => void;
};

type MatchPanelProps = {
  match: MatchSummary;
  soundOn: boolean;
  hasFrame: boolean;
  hybrid: HybridResult;
  actions: MatchPanelActions;
};

export function MatchPanel({ match, soundOn, hasFrame, hybrid, actions }: MatchPanelProps) {
  const { top, runners, weak, scanNote } = match;
  const { busy: hybridBusy, kind: hybridKind, error: hybridError, url: hybridUrl, name: hybridName } = hybrid;
  const { onReplayTop, onReplayRunner, onMakeSticker, onBrewPaid } = actions;

  return (
    <section
      className="match-panel"
      aria-labelledby="match-title"
      data-sound={soundOn ? "on" : "off"}
      data-weak={weak ? "yes" : "no"}
    >
      <SectionHeading id="match-title" title="Closest match" className="match-heading">
        {weak ? <span className="match-caveat">Low confidence</span> : null}
      </SectionHeading>
      <div className="match-hero">
        <CharacterArtwork
          character={top.character}
          width={360}
          height={360}
          sizes="(max-width: 640px) 42vw, 220px"
        />
        <div>
          <p className="kicker">{top.character.origin}</p>
          <h3>{top.character.name}</h3>
          <p className="percent">{top.percent}%</p>
          <p className="lede">{top.character.blurb}</p>
          <p className="meta why">
            {top.reasons.map((reason) => (
              <span key={reason}>{reason}</span>
            ))}
          </p>
          {scanNote ? <p className="meta">{scanNote}</p> : null}
          <div className="match-actions">
            <button
              className="replay"
              type="button"
              data-chant={top.character.id}
              disabled={!soundOn}
              onClick={() => onReplayTop(top.character)}
            >
              Replay {top.character.name}
            </button>
            <button
              className="replay"
              type="button"
              disabled={hybridBusy || !hasFrame}
              onClick={() => onMakeSticker(top.character.id)}
            >
              {hybridBusy && hybridKind !== "ai" ? "Making sticker…" : `Free sticker · ${top.character.name}`}
            </button>
            <button
              className="replay secondary"
              type="button"
              disabled={hybridBusy || !hasFrame}
              onClick={() => onBrewPaid(top.character.id)}
            >
              {hybridBusy && hybridKind === "ai" ? "Brewing…" : "Brew AI hybrid (credits)"}
            </button>
          </div>
        </div>
      </div>
      {runners.length > 0 ? (
        <ol className="runners">
          {runners.map((row) => (
            <li key={row.character.id}>
              <button
                type="button"
                className="runner-play"
                disabled={!soundOn}
                onClick={() => onReplayRunner(row.character)}
              >
                <CharacterArtwork
                  character={row.character}
                  alt=""
                  width={64}
                  height={64}
                  sizes="48px"
                />
                <span>
                  {row.character.name}
                  <small>{row.percent}%</small>
                </span>
              </button>
            </li>
          ))}
        </ol>
      ) : null}
      {hybridError ? <ErrorMessage message={hybridError} /> : null}
      {hybridUrl ? (
        <div className="hybrid">
          <p className="kicker">
            {hybridKind === "ai" ? "AI brew" : "Free sticker"} · you as {hybridName}
          </p>
          {/* eslint-disable-next-line @next/next/no-img-element -- Generated blob/data URLs have runtime dimensions. */}
          <img src={hybridUrl} alt={`${hybridName} mashup`} />
          <a className="download" href={hybridUrl} download={`${hybridName || "brainrot"}-mashup.png`}>
            Download mashup
          </a>
        </div>
      ) : null}
    </section>
  );
}
