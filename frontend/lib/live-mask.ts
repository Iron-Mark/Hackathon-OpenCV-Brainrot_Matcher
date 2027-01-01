import { FaceLandmarker, FilesetResolver } from "@mediapipe/tasks-vision";
import { BRAINROT_CHARACTERS } from "./characters";

const WASM_PATH = "/mediapipe/wasm";
const LANDMARKER_PATH = "/models/face_landmarker.task";

export type LiveMaskController = {
  canvas: HTMLCanvasElement;
  render: (
    video: HTMLVideoElement,
    timestamp: number,
    width: number,
    height: number,
  ) => boolean;
  setCharacter: (characterId: string) => Promise<void>;
  dispose: () => void;
};

function loadCharacterArt(characterId: string): Promise<HTMLImageElement> {
  const character = BRAINROT_CHARACTERS.find((item) => item.id === characterId);
  if (!character) {
    return Promise.reject(new Error("Choose a character from the roster."));
  }

  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(`Could not load ${character.name}'s character art.`));
    image.src = character.image;
  });
}

export async function createLiveMaskController(
  characterId: string,
): Promise<LiveMaskController> {
  const fileset = await FilesetResolver.forVisionTasks(WASM_PATH);
  const landmarker = await FaceLandmarker.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: LANDMARKER_PATH, delegate: "CPU" },
    runningMode: "VIDEO",
    numFaces: 1,
    minFaceDetectionConfidence: 0.55,
    minFacePresenceConfidence: 0.55,
    minTrackingConfidence: 0.55,
  });

  let characterImage: HTMLImageElement;
  try {
    characterImage = await loadCharacterArt(characterId);
  } catch (error) {
    landmarker.close();
    throw error;
  }

  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  if (!context) {
    landmarker.close();
    throw new Error("Canvas is unavailable, so the live filter cannot start.");
  }

  let imageRequest = 0;
  let lastTimestamp = 0;
  let disposed = false;

  return {
    canvas,
    render(video, timestamp, width, height) {
      if (disposed) {
        return false;
      }

      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      context.clearRect(0, 0, width, height);

      const frameTimestamp = Math.max(timestamp, lastTimestamp + 1);
      const result = landmarker.detectForVideo(video, frameTimestamp);
      lastTimestamp = frameTimestamp;
      const landmarks = result.faceLandmarks[0];
      const left = landmarks?.[234];
      const right = landmarks?.[454];
      const forehead = landmarks?.[10];
      const chin = landmarks?.[152];
      const leftEye = landmarks?.[33];
      const rightEye = landmarks?.[263];
      if (!left || !right || !forehead || !chin || !leftEye || !rightEye) {
        return false;
      }

      const faceWidth = Math.hypot(
        (right.x - left.x) * width,
        (right.y - left.y) * height,
      );
      const faceHeight = Math.hypot(
        (chin.x - forehead.x) * width,
        (chin.y - forehead.y) * height,
      );
      if (faceWidth < 12 || faceHeight < 12) {
        return false;
      }

      const centerX = ((left.x + right.x) / 2) * width;
      const centerY = ((forehead.y + chin.y) / 2) * height;
      const angle = Math.atan2(
        (rightEye.y - leftEye.y) * height,
        (rightEye.x - leftEye.x) * width,
      );
      const stickerSize = Math.max(faceWidth * 1.28, faceHeight * 0.92);
      const radius = stickerSize * 0.035;

      context.save();
      context.translate(centerX, centerY);
      context.rotate(angle);
      context.beginPath();
      context.roundRect(-stickerSize / 2, -stickerSize / 2, stickerSize, stickerSize, radius);
      context.clip();
      context.drawImage(
        characterImage,
        -stickerSize / 2,
        -stickerSize / 2,
        stickerSize,
        stickerSize,
      );
      context.restore();

      context.save();
      context.translate(centerX, centerY);
      context.rotate(angle);
      context.beginPath();
      context.roundRect(-stickerSize / 2, -stickerSize / 2, stickerSize, stickerSize, radius);
      context.lineWidth = Math.max(2, width * 0.006);
      context.strokeStyle = "#fff";
      context.stroke();
      context.restore();
      return true;
    },
    async setCharacter(nextCharacterId) {
      if (disposed) {
        return;
      }

      const request = ++imageRequest;
      const nextImage = await loadCharacterArt(nextCharacterId);
      if (!disposed && request === imageRequest) {
        characterImage = nextImage;
      }
    },
    dispose() {
      if (disposed) {
        return;
      }
      disposed = true;
      imageRequest += 1;
      landmarker.close();
    },
  };
}
