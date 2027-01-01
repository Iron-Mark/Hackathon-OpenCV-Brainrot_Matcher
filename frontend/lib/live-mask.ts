import { FaceLandmarker, FilesetResolver } from "@mediapipe/tasks-vision";
import { BRAINROT_CHARACTERS } from "./characters";

const WASM_PATH = "/mediapipe/wasm";
const LANDMARKER_PATH = "/models/face_landmarker.task";
const FACE_CONTOUR = [
  10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377,
  152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109,
];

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
  const artCanvas = document.createElement("canvas");
  const artContext = artCanvas.getContext("2d");
  if (!context || !artContext) {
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
        artCanvas.width = width;
        artCanvas.height = height;
      }
      context.clearRect(0, 0, width, height);
      artContext.clearRect(0, 0, width, height);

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
      if (!left || !right || !forehead || !chin || !leftEye || !rightEye || !landmarks) {
        return false;
      }

      const angle = Math.atan2(
        (rightEye.y - leftEye.y) * height,
        (rightEye.x - leftEye.x) * width,
      );
      const centerX = ((left.x + right.x) / 2) * width;
      const centerY = ((forehead.y + chin.y) / 2) * height;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      const contour = FACE_CONTOUR.map((index) => {
        const point = landmarks[index];
        if (!point) {
          return null;
        }
        const dx = point.x * width - centerX;
        const dy = point.y * height - centerY;
        return { x: dx * cos + dy * sin, y: -dx * sin + dy * cos };
      });
      if (contour.some((point) => point === null)) {
        return false;
      }

      const points = contour.filter((point) => point !== null);
      const minX = Math.min(...points.map((point) => point.x));
      const maxX = Math.max(...points.map((point) => point.x));
      const minY = Math.min(...points.map((point) => point.y));
      const maxY = Math.max(...points.map((point) => point.y));
      const faceWidth = maxX - minX;
      const faceHeight = maxY - minY;
      if (faceWidth < 12 || faceHeight < 12) {
        return false;
      }

      const drawFaceContour = (target: CanvasRenderingContext2D) => {
        target.beginPath();
        const first = points[0];
        const last = points[points.length - 1];
        target.moveTo((first.x + last.x) / 2, (first.y + last.y) / 2);
        for (let index = 0; index < points.length; index += 1) {
          const current = points[index];
          const next = points[(index + 1) % points.length];
          target.quadraticCurveTo(
            current.x,
            current.y,
            (current.x + next.x) / 2,
            (current.y + next.y) / 2,
          );
        }
        target.closePath();
      };

      artContext.save();
      artContext.translate(centerX, centerY);
      artContext.rotate(angle);
      drawFaceContour(artContext);
      artContext.clip();
      artContext.drawImage(characterImage, minX, minY, faceWidth, faceHeight);
      artContext.restore();

      context.filter = `blur(${Math.max(1, faceWidth * 0.012)}px)`;
      context.drawImage(artCanvas, 0, 0);
      context.filter = "none";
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
