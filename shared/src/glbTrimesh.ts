export interface TrimeshChunk {
  vertices: Float32Array;
  indices: Uint32Array;
}

export interface NormalizedMapTransform {
  scale: number;
  offsetX: number;
  offsetY: number;
  offsetZ: number;
}

interface GlbJson {
  scenes?: Array<{ nodes?: number[] }>;
  scene?: number;
  nodes?: Array<{
    mesh?: number;
    children?: number[];
    matrix?: number[];
    translation?: [number, number, number];
    rotation?: [number, number, number, number];
    scale?: [number, number, number];
  }>;
  meshes?: Array<{
    primitives: Array<{
      attributes: Record<string, number>;
      indices?: number;
    }>;
  }>;
  accessors?: Array<{
    bufferView?: number;
    byteOffset?: number;
    componentType: number;
    count: number;
    type: string;
  }>;
  bufferViews?: Array<{
    buffer: number;
    byteOffset?: number;
    byteLength: number;
    byteStride?: number;
  }>;
}

function mulMat4(a: Float64Array, b: Float64Array): Float64Array {
  const out = new Float64Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      out[c * 4 + r] =
        a[0 * 4 + r] * b[c * 4 + 0] +
        a[1 * 4 + r] * b[c * 4 + 1] +
        a[2 * 4 + r] * b[c * 4 + 2] +
        a[3 * 4 + r] * b[c * 4 + 3];
    }
  }
  return out;
}

function composeMat4(
  t: [number, number, number] = [0, 0, 0],
  q: [number, number, number, number] = [0, 0, 0, 1],
  s: [number, number, number] = [1, 1, 1]
): Float64Array {
  const [x, y, z, w] = q;
  const x2 = x + x, y2 = y + y, z2 = z + z;
  const xx = x * x2, xy = x * y2, xz = x * z2;
  const yy = y * y2, yz = y * z2, zz = z * z2;
  const wx = w * x2, wy = w * y2, wz = w * z2;
  const [sx, sy, sz] = s;
  const m = new Float64Array(16);
  m[0] = (1 - (yy + zz)) * sx; m[1] = (xy + wz) * sx; m[2] = (xz - wy) * sx; m[3] = 0;
  m[4] = (xy - wz) * sy; m[5] = (1 - (xx + zz)) * sy; m[6] = (yz + wx) * sy; m[7] = 0;
  m[8] = (xz + wy) * sz; m[9] = (yz - wx) * sz; m[10] = (1 - (xx + yy)) * sz; m[11] = 0;
  m[12] = t[0]; m[13] = t[1]; m[14] = t[2]; m[15] = 1;
  return m;
}

export function extractGlbTrimeshes(
  arrayBuffer: ArrayBuffer,
  targetPlayableSize = 110
): { chunks: TrimeshChunk[]; transform: NormalizedMapTransform } {
  const view = new DataView(arrayBuffer);
  const jsonLen = view.getUint32(12, true);
  const jsonBytes = new Uint8Array(arrayBuffer, 20, jsonLen);
  const gltf = JSON.parse(new TextDecoder().decode(jsonBytes)) as GlbJson;

  const binHeaderOffset = 20 + jsonLen;
  const binDataOffset = binHeaderOffset + 8;

  const rawChunks: TrimeshChunk[] = [];
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

  const visitNode = (nodeIdx: number, parentMat: Float64Array) => {
    const node = gltf.nodes?.[nodeIdx];
    if (!node) return;

    const localMat = node.matrix
      ? new Float64Array(node.matrix)
      : composeMat4(node.translation, node.rotation, node.scale);
    const worldMat = mulMat4(parentMat, localMat);

    if (node.mesh !== undefined && gltf.meshes?.[node.mesh]) {
      for (const prim of gltf.meshes[node.mesh].primitives) {
        const posAccIdx = prim.attributes.POSITION;
        if (posAccIdx === undefined) continue;
        const posAcc = gltf.accessors?.[posAccIdx];
        if (!posAcc || posAcc.bufferView === undefined) continue;
        const posBv = gltf.bufferViews?.[posAcc.bufferView];
        if (!posBv) continue;

        const stride = posBv.byteStride || 12;
        const baseOff = binDataOffset + (posBv.byteOffset || 0) + (posAcc.byteOffset || 0);
        const verts = new Float32Array(posAcc.count * 3);

        for (let i = 0; i < posAcc.count; i++) {
          const off = baseOff + i * stride;
          const lx = view.getFloat32(off, true);
          const ly = view.getFloat32(off + 4, true);
          const lz = view.getFloat32(off + 8, true);

          const wx = worldMat[0] * lx + worldMat[4] * ly + worldMat[8] * lz + worldMat[12];
          const wy = worldMat[1] * lx + worldMat[5] * ly + worldMat[9] * lz + worldMat[13];
          const wz = worldMat[2] * lx + worldMat[6] * ly + worldMat[10] * lz + worldMat[14];

          verts[i * 3] = wx;
          verts[i * 3 + 1] = wy;
          verts[i * 3 + 2] = wz;

          if (wx < minX) minX = wx; if (wx > maxX) maxX = wx;
          if (wy < minY) minY = wy; if (wy > maxY) maxY = wy;
          if (wz < minZ) minZ = wz; if (wz > maxZ) maxZ = wz;
        }

        let indices: Uint32Array;
        if (prim.indices !== undefined && gltf.accessors?.[prim.indices]) {
          const idxAcc = gltf.accessors[prim.indices];
          const idxBv = gltf.bufferViews?.[idxAcc.bufferView!];
          const idxOff = binDataOffset + (idxBv?.byteOffset || 0) + (idxAcc.byteOffset || 0);
          indices = new Uint32Array(idxAcc.count);
          for (let i = 0; i < idxAcc.count; i++) {
            if (idxAcc.componentType === 5123) indices[i] = view.getUint16(idxOff + i * 2, true);
            else if (idxAcc.componentType === 5125) indices[i] = view.getUint32(idxOff + i * 4, true);
            else indices[i] = view.getUint8(idxOff + i);
          }
        } else {
          indices = new Uint32Array(posAcc.count);
          for (let i = 0; i < posAcc.count; i++) indices[i] = i;
        }

        rawChunks.push({ vertices: verts, indices });
      }
    }

    for (const childIdx of node.children || []) {
      visitNode(childIdx, worldMat);
    }
  };

  const identity = composeMat4();
  const sceneIdx = gltf.scene ?? 0;
  const rootNodes = gltf.scenes?.[sceneIdx]?.nodes || [];
  for (const n of rootNodes) visitNode(n, identity);

  const spanX = maxX - minX;
  const spanZ = maxZ - minZ;
  const scale = targetPlayableSize / Math.max(spanX, spanZ, 1);
  const cx = (minX + maxX) * 0.5;
  const cz = (minZ + maxZ) * 0.5;
  const cy = minY;

  for (const chunk of rawChunks) {
    const v = chunk.vertices;
    for (let i = 0; i < v.length; i += 3) {
      v[i] = (v[i] - cx) * scale;
      v[i + 1] = (v[i + 1] - cy) * scale;
      v[i + 2] = (v[i + 2] - cz) * scale;
    }
  }

  return {
    chunks: rawChunks,
    transform: {
      scale,
      offsetX: -cx * scale,
      offsetY: -cy * scale,
      offsetZ: -cz * scale
    }
  };
}
