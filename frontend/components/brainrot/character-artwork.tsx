import Image from "next/image";
import type { BrainrotCharacter } from "../../lib/characters";

type CharacterArtworkProps = {
  character: BrainrotCharacter;
  width: number;
  height: number;
  sizes?: string;
  alt?: string;
  className?: string;
  unoptimized?: boolean;
};

export function CharacterArtwork({
  character,
  width,
  height,
  sizes,
  alt,
  className,
  unoptimized,
}: CharacterArtworkProps) {
  return (
    <Image
      src={character.image}
      alt={alt ?? character.name}
      width={width}
      height={height}
      sizes={sizes}
      className={className}
      unoptimized={unoptimized}
    />
  );
}
