import { BRAINROT_CHARACTERS, type BrainrotCharacter } from "../../lib/characters";
import { CharacterArtwork } from "./character-artwork";
import { SectionHeading } from "../ui/section-heading";

type CharacterRosterProps = {
  soundOn: boolean;
  onPlay: (character: BrainrotCharacter) => void;
};

export function CharacterRoster({ soundOn, onPlay }: CharacterRosterProps) {
  return (
    <section className="roster" aria-labelledby="roster-title">
      <SectionHeading id="roster-title" title="Character roster">
        <p className="lede">Open character pages or linked tracks; generated audio stays as fallback.</p>
      </SectionHeading>
      <ul className="roster-grid">
        {BRAINROT_CHARACTERS.map((character) => (
          <li key={character.id}>
            <button
              type="button"
              className="roster-play"
              disabled={!soundOn}
              onClick={() => onPlay(character)}
            >
              <CharacterArtwork
                character={character}
                alt=""
                width={240}
                height={240}
                sizes="(max-width: 640px) 28vw, 120px"
              />
              <span>{character.name}</span>
              <span className="roster-play-label">Play generated audio</span>
            </button>
            {character.sourcePage ? (
              <a
                className="roster-source"
                href={character.sourcePage}
                target="_blank"
                rel="noreferrer"
                aria-label={`${character.name} source page (opens in a new tab)`}
              >
                Character source page
              </a>
            ) : null}
            {character.audioSource ? (
              <a
                className="roster-source"
                href={character.audioSource.url}
                target="_blank"
                rel="noreferrer"
                aria-label={`${character.name}: ${character.audioSource.label} (opens in a new tab)`}
              >
                {character.audioSource.label}
              </a>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
