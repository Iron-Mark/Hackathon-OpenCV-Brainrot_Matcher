import { BRAINROT_CHARACTERS, type BrainrotCharacter } from "../../lib/characters";
import { CharacterArtwork } from "./character-artwork";

type LiveFilterPickerProps = {
  selectedCharacter: BrainrotCharacter;
  loadingCharacterId: string;
  onSelect: (characterId: string) => void;
};

export function LiveFilterPicker({
  selectedCharacter,
  loadingCharacterId,
  onSelect,
}: LiveFilterPickerProps) {
  return (
    <fieldset className="live-filter-picker">
      <legend>Choose a brainrot filter</legend>
      <div className="live-filter-list" role="group" aria-label="Brainrot character filters">
        {BRAINROT_CHARACTERS.map((character) => (
          <button
            className="live-filter-option"
            key={character.id}
            type="button"
            aria-label={`Use ${character.name} filter`}
            aria-pressed={selectedCharacter.id === character.id}
            aria-busy={loadingCharacterId === character.id}
            onClick={() => onSelect(character.id)}
          >
            <CharacterArtwork
              character={character}
              className="live-filter-image"
              alt=""
              width={52}
              height={52}
              unoptimized
            />
            <span>{character.name}</span>
          </button>
        ))}
      </div>
      <p className="hint" id="live-filter-description">
        Selected: {selectedCharacter.name}. Its art blends into your tracked face.
      </p>
    </fieldset>
  );
}
