import * as THREE from 'three';

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

async function inflateZlib(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'));
  const buffer = await new Response(stream).arrayBuffer();
  return new Uint8Array(buffer);
}

export async function decodePngRgba(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  const view = new DataView(arrayBuffer);
  for (let i = 0; i < 8; i++) {
    if (bytes[i] !== PNG_SIG[i]) throw new Error('Invalid PNG signature');
  }

  let pos = 8;
  let width = 0;
  let height = 0;
  let metadata = null;
  const idatChunks = [];
  let totalIdat = 0;

  while (pos + 8 <= bytes.length) {
    const length = view.getUint32(pos);
    const type = String.fromCharCode(
      bytes[pos + 4],
      bytes[pos + 5],
      bytes[pos + 6],
      bytes[pos + 7],
    );
    const dataStart = pos + 8;
    const dataEnd = dataStart + length;
    pos = dataEnd + 4;

    if (type === 'IHDR') {
      width = view.getUint32(dataStart);
      height = view.getUint32(dataStart + 4);
      const bitDepth = bytes[dataStart + 8];
      const colorType = bytes[dataStart + 9];
      if (bitDepth !== 8 || colorType !== 6) {
        throw new Error(`Expected 8-bit RGBA PNG, got depth=${bitDepth} colorType=${colorType}`);
      }
    } else if (type === 'tEXt') {
      const chunk = bytes.subarray(dataStart, dataEnd);
      const sep = chunk.indexOf(0);
      if (sep > 0) {
        const key = new TextDecoder('ascii').decode(chunk.subarray(0, sep));
        if (key === 'meteo') {
          metadata = JSON.parse(new TextDecoder('utf-8').decode(chunk.subarray(sep + 1)));
        }
      }
    } else if (type === 'IDAT') {
      idatChunks.push(bytes.subarray(dataStart, dataEnd));
      totalIdat += length;
    } else if (type === 'IEND') {
      break;
    }
  }

  let compressed;
  if (idatChunks.length === 1) {
    compressed = idatChunks[0];
  } else {
    compressed = new Uint8Array(totalIdat);
    let offset = 0;
    for (const chunk of idatChunks) {
      compressed.set(chunk, offset);
      offset += chunk.length;
    }
  }

  const inflated = await inflateZlib(compressed);
  const stride = width * 4;
  const rgba = new Uint8Array(height * stride);

  for (let y = 0; y < height; y++) {
    const inRow = y * (stride + 1);
    const filter = inflated[inRow];
    const inOff = inRow + 1;
    const outRow = y * stride;
    const prevRow = outRow - stride;

    if (filter === 0) {
      rgba.set(inflated.subarray(inOff, inOff + stride), outRow);
    } else if (filter === 1) {
      rgba[outRow] = inflated[inOff];
      rgba[outRow + 1] = inflated[inOff + 1];
      rgba[outRow + 2] = inflated[inOff + 2];
      rgba[outRow + 3] = inflated[inOff + 3];
      for (let x = 4; x < stride; x++) {
        rgba[outRow + x] = (inflated[inOff + x] + rgba[outRow + x - 4]) & 0xff;
      }
    } else if (filter === 2) {
      if (y === 0) {
        rgba.set(inflated.subarray(inOff, inOff + stride), outRow);
      } else {
        for (let x = 0; x < stride; x++) {
          rgba[outRow + x] = (inflated[inOff + x] + rgba[prevRow + x]) & 0xff;
        }
      }
    } else if (filter === 3) {
      for (let x = 0; x < stride; x++) {
        const left = x >= 4 ? rgba[outRow + x - 4] : 0;
        const up = y > 0 ? rgba[prevRow + x] : 0;
        rgba[outRow + x] = (inflated[inOff + x] + ((left + up) >> 1)) & 0xff;
      }
    } else if (filter === 4) {
      if (y === 0) {
        rgba[outRow] = inflated[inOff];
        rgba[outRow + 1] = inflated[inOff + 1];
        rgba[outRow + 2] = inflated[inOff + 2];
        rgba[outRow + 3] = inflated[inOff + 3];
        for (let x = 4; x < stride; x++) {
          rgba[outRow + x] = (inflated[inOff + x] + rgba[outRow + x - 4]) & 0xff;
        }
      } else {
        for (let x = 0; x < 4; x++) {
          rgba[outRow + x] = (inflated[inOff + x] + rgba[prevRow + x]) & 0xff;
        }
        for (let x = 4; x < stride; x++) {
          const a = rgba[outRow + x - 4];
          const b = rgba[prevRow + x];
          const c = rgba[prevRow + x - 4];
          const p = a + b - c;
          const pa = p > a ? p - a : a - p;
          const pb = p > b ? p - b : b - p;
          const pc = p > c ? p - c : c - p;
          const pr = pa <= pb && pa <= pc ? a : (pb <= pc ? b : c);
          rgba[outRow + x] = (inflated[inOff + x] + pr) & 0xff;
        }
      }
    } else {
      throw new Error(`Unsupported PNG scanline filter: ${filter}`);
    }
  }

  return { width, height, rgba, metadata };
}

export async function loadMeteoRaster(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Failed to load meteo raster ${url}: ${response.status}`);
  const buffer = await response.arrayBuffer();
  const { width, height, rgba, metadata } = await decodePngRgba(buffer);

  // Raw DataTexture bypasses browser premultiplied-alpha decoding so A=0 (dry) never zeros R/G/B
  const texture = new THREE.DataTexture(rgba, width, height, THREE.RGBAFormat, THREE.UnsignedByteType);
  texture.flipY = true;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;
  texture.encoding = THREE.LinearEncoding;
  texture.premultiplyAlpha = false;
  texture.needsUpdate = true;

  return { texture, width, height, rgba, metadata };
}
