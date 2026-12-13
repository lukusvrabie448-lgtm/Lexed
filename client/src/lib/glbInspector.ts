import type { GlbManifest } from "@shared/lexedCode";

const GLTF_MAGIC = 0x46546c67; // "glTF" little-endian
const JSON_CHUNK_TYPE = 0x4e4f534a; // "JSON" little-endian

type RawGltfJson = {
  asset?: { version?: string; generator?: string };
  nodes?: Array<{ name?: string; children?: number[]; mesh?: number; skin?: number }>;
  meshes?: Array<{
    name?: string;
    primitives?: Array<{ attributes?: Record<string, number> }>;
  }>;
  skins?: Array<{ name?: string; joints?: number[] }>;
  animations?: Array<{ name?: string }>;
  accessors?: Array<{ min?: number[]; max?: number[]; type?: string }>;
};

export function parseGlbManifest(
  buffer: ArrayBuffer,
  fileName = "model.glb"
): GlbManifest {
  if (buffer.byteLength < 20) {
    throw new Error("Invalid .glb file: header is shorter than 20 bytes.");
  }

  const view = new DataView(buffer);
  const magic = view.getUint32(0, true);
  if (magic !== GLTF_MAGIC) {
    throw new Error("Invalid .glb file: missing binary glTF magic header.");
  }

  const version = view.getUint32(4, true);
  const totalLength = view.getUint32(8, true);
  if (totalLength > buffer.byteLength) {
    throw new Error("Invalid .glb file: declared length exceeds buffer size.");
  }

  const chunkLength = view.getUint32(12, true);
  const chunkType = view.getUint32(16, true);
  if (chunkType !== JSON_CHUNK_TYPE) {
    throw new Error("Invalid .glb file: first chunk is not JSON.");
  }
  if (20 + chunkLength > buffer.byteLength) {
    throw new Error("Invalid .glb file: JSON chunk exceeds buffer bounds.");
  }

  const jsonBytes = new Uint8Array(buffer, 20, chunkLength);
  const jsonText = new TextDecoder("utf-8").decode(jsonBytes);
  const gltf = JSON.parse(jsonText) as RawGltfJson;

  const nodes = (gltf.nodes ?? []).map((node, index) =>
    node.name?.trim() ? node.name.trim() : `Node_${index}`
  );
  const meshes = (gltf.meshes ?? []).map((mesh, index) =>
    mesh.name?.trim() ? mesh.name.trim() : `Mesh_${index}`
  );
  const animations = (gltf.animations ?? []).map((anim, index) =>
    anim.name?.trim() ? anim.name.trim() : `Animation_${index}`
  );

  const boneSet = new Set<string>();
  for (const skin of gltf.skins ?? []) {
    for (const jointIndex of skin.joints ?? []) {
      const jointName = nodes[jointIndex];
      if (jointName) boneSet.add(jointName);
    }
  }
  const bones = [...boneSet];

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;
  let hasBounds = false;

  const accessors = gltf.accessors ?? [];
  for (const mesh of gltf.meshes ?? []) {
    for (const primitive of mesh.primitives ?? []) {
      const posIndex = primitive.attributes?.POSITION;
      if (typeof posIndex !== "number") continue;
      const accessor = accessors[posIndex];
      if (
        !accessor ||
        !Array.isArray(accessor.min) ||
        !Array.isArray(accessor.max) ||
        accessor.min.length < 3 ||
        accessor.max.length < 3
      ) {
        continue;
      }
      hasBounds = true;
      minX = Math.min(minX, Number(accessor.min[0]));
      minY = Math.min(minY, Number(accessor.min[1]));
      minZ = Math.min(minZ, Number(accessor.min[2]));
      maxX = Math.max(maxX, Number(accessor.max[0]));
      maxY = Math.max(maxY, Number(accessor.max[1]));
      maxZ = Math.max(maxZ, Number(accessor.max[2]));
    }
  }

  const round = (value: number) => Math.round(value * 10000) / 10000;
  const boundingBox = hasBounds
    ? {
        min: [round(minX), round(minY), round(minZ)] as [number, number, number],
        max: [round(maxX), round(maxY), round(maxZ)] as [number, number, number],
        size: [
          round(maxX - minX),
          round(maxY - minY),
          round(maxZ - minZ),
        ] as [number, number, number],
      }
    : null;

  return {
    fileName,
    byteLength: buffer.byteLength,
    gltfVersion: version,
    assetGenerator: gltf.asset?.generator,
    meshes,
    nodes,
    bones,
    animations,
    boundingBox,
  };
}

export function formatGlbPromptContext(manifest: GlbManifest): string {
  const lines = [
    `<glb_manifest file="${manifest.fileName}" gltf_version="${manifest.gltfVersion}" bytes="${manifest.byteLength}">`,
    manifest.assetGenerator ? `Generator: ${manifest.assetGenerator}` : null,
    `Meshes (${manifest.meshes.length}): ${manifest.meshes.slice(0, 40).join(", ") || "none"}`,
    `Bones/Joints (${manifest.bones.length}): ${manifest.bones.slice(0, 60).join(", ") || "none"}`,
    `Nodes (${manifest.nodes.length}): ${manifest.nodes.slice(0, 50).join(", ") || "none"}`,
    `Animation Clips (${manifest.animations.length}): ${manifest.animations.slice(0, 40).join(", ") || "none"}`,
    manifest.boundingBox
      ? `Bounding Box: min=[${manifest.boundingBox.min.join(", ")}], max=[${manifest.boundingBox.max.join(", ")}], size=[${manifest.boundingBox.size.join(", ")}]`
      : "Bounding Box: not declared in accessors",
    "</glb_manifest>",
  ].filter(Boolean);
  return lines.join("\n");
}
