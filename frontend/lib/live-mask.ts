import { FaceLandmarker, FilesetResolver } from "@mediapipe/tasks-vision";
import {
  AmbientLight,
  DirectionalLight,
  Group,
  Matrix4,
  Mesh,
  OrthographicCamera,
  Scene,
  WebGLRenderer,
} from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

const MASK_MODEL_WIDTH = 16.47;
const WASM_PATH = "/mediapipe/wasm";
const LANDMARKER_PATH = "/models/face_landmarker.task";
const MASK_PATH = "/models/original-brainrot-mask-v4.glb";

export type LiveMaskController = {
  canvas: HTMLCanvasElement;
  render: (
    video: HTMLVideoElement,
    timestamp: number,
    width: number,
    height: number,
  ) => boolean;
  dispose: () => void;
};

export async function createLiveMaskController(): Promise<LiveMaskController> {
  const [fileset, gltf] = await Promise.all([
    FilesetResolver.forVisionTasks(WASM_PATH),
    new GLTFLoader().loadAsync(MASK_PATH),
  ]);
  const landmarker = await FaceLandmarker.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: LANDMARKER_PATH, delegate: "CPU" },
    runningMode: "VIDEO",
    numFaces: 1,
    minFaceDetectionConfidence: 0.55,
    minFacePresenceConfidence: 0.55,
    minTrackingConfidence: 0.55,
    outputFacialTransformationMatrixes: true,
  });

  const canvas = document.createElement("canvas");
  let renderer: WebGLRenderer;
  try {
    renderer = new WebGLRenderer({
      canvas,
      alpha: true,
      antialias: true,
      powerPreference: "low-power",
    });
  } catch (error) {
    landmarker.close();
    throw new Error("WebGL is unavailable, so the 3D mask cannot start.", { cause: error });
  }
  renderer.setPixelRatio(1);
  renderer.setClearColor(0x000000, 0);

  const scene = new Scene();
  scene.add(new AmbientLight(0xffffff, 2.2));
  const keyLight = new DirectionalLight(0xffffff, 2.6);
  keyLight.position.set(-2, 5, 12);
  scene.add(keyLight);

  const face = gltf.scene;
  // Blender's glTF export rotates Z-up scenes into glTF's Y-up coordinate frame.
  face.rotation.x = Math.PI / 2;
  const faceRoot = new Group();
  faceRoot.matrixAutoUpdate = false;
  faceRoot.visible = false;
  faceRoot.add(face);
  scene.add(faceRoot);

  const camera = new OrthographicCamera(-1, 1, 1, -1, 0.01, 2000);
  camera.position.z = 1000;
  let lastTimestamp = 0;
  let disposed = false;

  return {
    canvas,
    render(video, timestamp, width, height) {
      if (disposed) {
        return false;
      }

      const frameTimestamp = Math.max(timestamp, lastTimestamp + 1);
      const result = landmarker.detectForVideo(video, frameTimestamp);
      lastTimestamp = frameTimestamp;
      const landmarks = result.faceLandmarks[0];
      const matrixData = result.facialTransformationMatrixes[0]?.data;
      if (!landmarks || !matrixData || matrixData.length !== 16) {
        faceRoot.visible = false;
        renderer.setSize(width, height, false);
        renderer.render(scene, camera);
        return false;
      }

      const left = landmarks[234];
      const right = landmarks[454];
      if (!left || !right) {
        faceRoot.visible = false;
        renderer.setSize(width, height, false);
        renderer.render(scene, camera);
        return false;
      }
      const facePixelWidth = Math.hypot((right.x - left.x) * width, (right.y - left.y) * height);
      if (facePixelWidth < 12) {
        faceRoot.visible = false;
        renderer.setSize(width, height, false);
        renderer.render(scene, camera);
        return false;
      }

      const transform = new Matrix4().fromArray(matrixData);
      const basis = transform.elements;
      const scaleX = Math.hypot(basis[0], basis[1], basis[2]);
      const viewWidth = (MASK_MODEL_WIDTH * scaleX * width) / facePixelWidth;
      const viewHeight = (viewWidth * height) / width;
      const centerX = (left.x + right.x) / 2;
      const centerY = (left.y + right.y) / 2;
      const translationX = basis[12];
      const translationY = basis[13];
      const translationZ = basis[14];

      faceRoot.matrix.copy(transform);
      faceRoot.matrixWorldNeedsUpdate = true;
      faceRoot.visible = true;

      camera.left = -viewWidth / 2;
      camera.right = viewWidth / 2;
      camera.top = viewHeight / 2;
      camera.bottom = -viewHeight / 2;
      camera.position.set(
        translationX + (0.5 - centerX) * viewWidth,
        translationY + (centerY - 0.5) * viewHeight,
        translationZ + 1000,
      );
      camera.lookAt(camera.position.x, camera.position.y, translationZ);
      camera.updateProjectionMatrix();

      renderer.setSize(width, height, false);
      renderer.render(scene, camera);
      return true;
    },
    dispose() {
      if (disposed) {
        return;
      }
      disposed = true;
      landmarker.close();
      face.traverse((object) => {
        if (object instanceof Mesh) {
          object.geometry.dispose();
          const materials = Array.isArray(object.material) ? object.material : [object.material];
          materials.forEach((material) => material.dispose());
        }
      });
      renderer.dispose();
    },
  };
}
