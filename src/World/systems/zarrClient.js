const CATALOG_API = 'https://data-be-prd.marine.copernicus.eu/api/dataset';
const storeMetaCache = new Map();
const storeUrlCache = new Map();

function decompressLz4Block(src, srcOffset, srcLength, dst, dstOffset, dstLength) {
  let sp = srcOffset;
  const sEnd = srcOffset + srcLength;
  let dp = dstOffset;
  const dEnd = dstOffset + dstLength;

  while (sp < sEnd) {
    const token = src[sp++];
    let litLen = token >>> 4;
    if (litLen === 15) {
      let b;
      do {
        b = src[sp++];
        litLen += b;
      } while (b === 255);
    }
    for (let i = 0; i < litLen; i++) dst[dp++] = src[sp++];
    if (sp >= sEnd) break;

    const offset = src[sp] | (src[sp + 1] << 8);
    sp += 2;
    let matchLen = (token & 0x0f) + 4;
    if ((token & 0x0f) === 15) {
      let b;
      do {
        b = src[sp++];
        matchLen += b;
      } while (b === 255);
    }
    let mp = dp - offset;
    for (let i = 0; i < matchLen; i++) dst[dp++] = dst[mp++];
  }

  if (dp !== dEnd) {
    throw new Error(`LZ4 block size mismatch: got ${dp - dstOffset}, expected ${dstLength}`);
  }
}

function unshuffleBytes(src, dst, typesize) {
  const count = src.length / typesize;
  for (let b = 0; b < typesize; b++) {
    const base = b * count;
    for (let i = 0; i < count; i++) {
      dst[i * typesize + b] = src[base + i];
    }
  }
}

export function decodeBlosc(arrayBuffer) {
  const src = new Uint8Array(arrayBuffer);
  const view = new DataView(arrayBuffer);
  const flags = src[2];
  const typesize = src[3];
  const nbytes = view.getUint32(4, true);
  const blocksize = view.getUint32(8, true);

  const doShuffle = (flags & 1) !== 0;
  const memcpyed = (flags & 2) !== 0;
  const doBitShuffle = (flags & 4) !== 0;
  const split = doShuffle && !doBitShuffle && (flags & 16) === 0 && typesize > 1;
  const compId = (flags >>> 5) & 7;

  if (memcpyed) return src.slice(16, 16 + nbytes);
  if (compId !== 1) {
    throw new Error(`Unsupported Blosc compressor id=${compId}`);
  }

  const nblocks = Math.ceil(nbytes / blocksize);
  const out = new Uint8Array(nbytes);
  const scratch = doShuffle && typesize > 1 ? new Uint8Array(blocksize) : null;

  for (let bi = 0; bi < nblocks; bi++) {
    let pos = view.getUint32(16 + bi * 4, true);
    const bsize = Math.min(blocksize, nbytes - bi * blocksize);
    const dstOff = bi * blocksize;
    const useShuffle = doShuffle && typesize > 1;
    const tmp = useShuffle ? (bsize === blocksize ? scratch : new Uint8Array(bsize)) : null;
    const target = useShuffle ? tmp : out;
    const targetBase = useShuffle ? 0 : dstOff;

    // c-blosc never splits a trailing leftover block (bsize < blocksize)
    const nStreams = split && bsize === blocksize && bsize % typesize === 0 ? typesize : 1;
    const streamLen = bsize / nStreams;

    for (let s = 0; s < nStreams; s++) {
      const csize = view.getInt32(pos, true);
      pos += 4;
      const sDstOff = targetBase + s * streamLen;
      if (csize === streamLen) {
        target.set(src.subarray(pos, pos + csize), sDstOff);
        pos += csize;
      } else if (csize > 0) {
        decompressLz4Block(src, pos, csize, target, sDstOff, streamLen);
        pos += csize;
      } else {
        throw new Error(`Unsupported Blosc stream csize=${csize}`);
      }
    }
    if (useShuffle) {
      unshuffleBytes(tmp, out.subarray(dstOff, dstOff + bsize), typesize);
    }
  }
  return out;
}

function asTypedArray(u8, dtype) {
  const { buffer, byteOffset, byteLength } = u8;
  switch (dtype) {
    case '<f8': return new Float64Array(buffer, byteOffset, byteLength / 8);
    case '<f4': return new Float32Array(buffer, byteOffset, byteLength / 4);
    case '<i8': return new BigInt64Array(buffer, byteOffset, byteLength / 8);
    case '<u8': return new BigUint64Array(buffer, byteOffset, byteLength / 8);
    case '<i4': return new Int32Array(buffer, byteOffset, byteLength / 4);
    case '<u4': return new Uint32Array(buffer, byteOffset, byteLength / 4);
    case '<i2': return new Int16Array(buffer, byteOffset, byteLength / 2);
    case '<u2': return new Uint16Array(buffer, byteOffset, byteLength / 2);
    case '<i1': return new Int8Array(buffer, byteOffset, byteLength);
    case '<u1': return new Uint8Array(buffer, byteOffset, byteLength);
    default:
      throw new Error(`Unsupported Zarr dtype: ${dtype}`);
  }
}

async function decodeChunkBytes(arrayBuffer, compressor) {
  if (!compressor) return new Uint8Array(arrayBuffer);
  if (compressor.id === 'blosc') return decodeBlosc(arrayBuffer);
  if (compressor.id === 'zlib' || compressor.id === 'gzip') {
    const fmt = compressor.id === 'gzip' ? 'gzip' : 'deflate';
    const stream = new Blob([arrayBuffer]).stream().pipeThrough(new DecompressionStream(fmt));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  throw new Error(`Unsupported Zarr compressor: ${compressor.id}`);
}

function parseCfEpochMs(refStr) {
  const s = refStr.trim();
  // Parse CF-1.x ISO-like date/time explicitly via Date.UTC so Safari/WebKit never rejects
  // date-only epochs ("1950-01-01"), unpadded fields, "UTC", or >3-digit fractional seconds.
  const m = s.match(
    /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s]+(\d{1,2}):(\d{1,2})(?::(\d{1,2})(?:\.(\d+))?)?)?(?:\s*(?:Z|UTC|([+-])(\d{1,2})(?::?(\d{2}))?))?$/i,
  );
  if (m) {
    const year = Number(m[1]);
    const month = Number(m[2]);
    const day = Number(m[3]);
    const hour = m[4] ? Number(m[4]) : 0;
    const min = m[5] ? Number(m[5]) : 0;
    const sec = m[6] ? Number(m[6]) : 0;
    const ms = m[7] ? Math.round(Number(`0.${m[7]}`) * 1000) : 0;
    if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || min > 59 || sec > 60) {
      return NaN;
    }
    let offsetMs = 0;
    if (m[8]) {
      const sign = m[8] === '-' ? -1 : 1;
      const tzH = Number(m[9]);
      const tzM = m[10] ? Number(m[10]) : 0;
      if (tzH > 23 || tzM > 59) return NaN;
      offsetMs = sign * (tzH * 60 + tzM) * 60000;
    }
    const d = new Date(Date.UTC(year, month - 1, day, hour, min, sec, ms));
    if (year < 100) d.setUTCFullYear(year);
    return d.getTime() - offsetMs;
  }
  return Date.parse(s);
}

export function parseCfTimeUnits(unitsStr) {
  const m = String(unitsStr || '').match(
    /^(milliseconds?|seconds?|minutes?|hours?|days?)\s+since\s+(.+)$/i,
  );
  if (!m) throw new Error(`Unsupported CF time units: ${unitsStr}`);
  const unit = m[1].toLowerCase();
  const mult =
    unit.startsWith('milli') ? 1
    : unit.startsWith('sec') ? 1000
    : unit.startsWith('min') ? 60000
    : unit.startsWith('hour') ? 3600000
    : 86400000;
  const epochMs = parseCfEpochMs(m[2]);
  if (!Number.isFinite(epochMs)) throw new Error(`Invalid CF time epoch: ${unitsStr}`);
  return { epochMs, mult };
}

function findNearestIndex(arr, target) {
  let lo = 0;
  let hi = arr.length - 1;
  const ascending = arr[hi] >= arr[lo];
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (ascending ? arr[mid] < target : arr[mid] > target) lo = mid;
    else hi = mid;
  }
  return Math.abs(arr[lo] - target) <= Math.abs(arr[hi] - target) ? lo : hi;
}

export async function resolveGeoChunkedStoreUrl(productId, datasetId, fallbackUrl) {
  const key = `${productId}/${datasetId}`;
  if (storeUrlCache.has(key)) return storeUrlCache.get(key);

  const promise = (async () => {
    try {
      const res = await fetch(`${CATALOG_API}/${productId}?variant=detailed-v5&lang=en`);
      if (res.ok) {
        const data = await res.json();
        const href = data?.stacItems?.[datasetId]?.assets?.geoChunked?.href;
        if (href) return href.replace(/\/$/, '');
      }
    } catch {
      // Fall back to known S3 URL if catalog API is unavailable
    }
    return fallbackUrl.replace(/\/$/, '');
  })();

  storeUrlCache.set(key, promise);
  return promise;
}

async function fetchJson(url, signal) {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`Zarr JSON ${res.status}: ${url}`);
  return res.json();
}

async function fetch1dCoord(storeUrl, name, signal) {
  const [za, attrs] = await Promise.all([
    fetchJson(`${storeUrl}/${name}/.zarray`, signal),
    fetchJson(`${storeUrl}/${name}/.zattrs`, signal),
  ]);
  const total = za.shape[0];
  const chunkLen = za.chunks[0];
  const nChunks = Math.ceil(total / chunkLen);
  const rawChunks = await Promise.all(
    Array.from({ length: nChunks }, (_, i) =>
      fetch(`${storeUrl}/${name}/${i}`, { signal })
        .then(r => {
          if (!r.ok) throw new Error(`Zarr coord ${name}/${i} HTTP ${r.status}`);
          return r.arrayBuffer();
        })
        .then(buf => decodeChunkBytes(buf, za.compressor)),
    ),
  );

  const out = new Float64Array(total);
  let off = 0;
  for (const chunkBytes of rawChunks) {
    const view = asTypedArray(chunkBytes, za.dtype);
    const take = Math.min(view.length, total - off);
    for (let i = 0; i < take; i++) out[off++] = Number(view[i]);
  }
  return { values: out, attrs };
}

export async function loadZarrStoreCoords(storeUrl) {
  if (storeMetaCache.has(storeUrl)) return storeMetaCache.get(storeUrl);

  const promise = (async () => {
    const [timeCoord, latCoord, lonCoord] = await Promise.all([
      fetch1dCoord(storeUrl, 'time'),
      fetch1dCoord(storeUrl, 'latitude'),
      fetch1dCoord(storeUrl, 'longitude'),
    ]);

    const { epochMs, mult } = parseCfTimeUnits(timeCoord.attrs.units);
    const timesMs = new Float64Array(timeCoord.values.length);
    for (let i = 0; i < timesMs.length; i++) {
      timesMs[i] = epochMs + timeCoord.values[i] * mult;
    }

    return {
      timesMs,
      lats: latCoord.values,
      lons: lonCoord.values,
      varMeta: new Map(),
    };
  })().catch(err => {
    storeMetaCache.delete(storeUrl);
    throw err;
  });

  storeMetaCache.set(storeUrl, promise);
  return promise;
}

async function getVarMeta(storeUrl, coords, varName, signal) {
  if (coords.varMeta.has(varName)) return coords.varMeta.get(varName);
  const [za, attrs] = await Promise.all([
    fetchJson(`${storeUrl}/${varName}/.zarray`, signal),
    fetchJson(`${storeUrl}/${varName}/.zattrs`, signal),
  ]);

  let surfaceIndex = 0;
  const dims = attrs._ARRAY_DIMENSIONS || [];
  if (za.shape.length === 4 && dims.length >= 2) {
    const zDim = dims[1];
    try {
      const zCoord = await fetch1dCoord(storeUrl, zDim, signal);
      // Pick level closest to 0 m surface (handles both ascending elevation [-5728..-0.49] and depth [0.49..5728])
      let bestIdx = 0;
      let bestAbs = Infinity;
      for (let i = 0; i < zCoord.values.length; i++) {
        const a = Math.abs(zCoord.values[i]);
        if (a < bestAbs) {
          bestAbs = a;
          bestIdx = i;
        }
      }
      surfaceIndex = bestIdx;
    } catch {
      surfaceIndex = 0;
    }
  }

  const meta = { za, attrs, surfaceIndex };
  coords.varMeta.set(varName, meta);
  return meta;
}

export async function fetchZarrPointSeries({
  storeUrl,
  varName,
  lat,
  lon,
  minTimeMs = null,
  maxTimeMs = null,
  depthIndex = null,
  signal = null,
}) {
  const coords = await loadZarrStoreCoords(storeUrl);
  const { za, attrs, surfaceIndex } = await getVarMeta(storeUrl, coords, varName, signal);

  // Normalize longitude to match dataset coordinate convention ([-180, 180] or [0, 360])
  const lonMax = coords.lons[coords.lons.length - 1];
  const lonMin = coords.lons[0];
  let queryLon = lon;
  if (lonMin >= 0 && lonMax > 180 && queryLon < 0) queryLon += 360;
  else if (lonMin < 0 && queryLon > 180) queryLon -= 360;

  const iLat = findNearestIndex(coords.lats, lat);
  const iLon = findNearestIndex(coords.lons, queryLon);
  const actualLat = coords.lats[iLat];
  const actualLon = coords.lons[iLon];

  const dims = attrs._ARRAY_DIMENSIONS || [];
  const is4D = za.shape.length === 4;
  const totalT = za.shape[0];
  const ct = za.chunks[0];
  const cz = is4D ? za.chunks[1] : 1;
  const cy = is4D ? za.chunks[2] : za.chunks[1];
  const cx = is4D ? za.chunks[3] : za.chunks[2];

  const zIdx = depthIndex != null ? depthIndex : surfaceIndex;
  const cDepth = is4D ? Math.floor(zIdx / cz) : 0;
  const oDepth = is4D ? zIdx - cDepth * cz : 0;
  const cLat = Math.floor(iLat / cy);
  const cLon = Math.floor(iLon / cx);
  const oLat = iLat - cLat * cy;
  const oLon = iLon - cLon * cx;

  // Skip leading/trailing chunks strictly outside valid dataset bounds (avoids 404s on rolling NRT stores)
  let startIdx = 0;
  let endIdx = totalT - 1;
  if (Number.isFinite(minTimeMs)) {
    startIdx = findNearestIndex(coords.timesMs, minTimeMs);
    if (coords.timesMs[startIdx] < minTimeMs && startIdx + 1 < totalT) startIdx += 1;
  }
  if (Number.isFinite(maxTimeMs)) {
    endIdx = findNearestIndex(coords.timesMs, maxTimeMs);
    if (coords.timesMs[endIdx] > maxTimeMs && endIdx > 0) endIdx -= 1;
  }

  if (endIdx < startIdx) {
    return {
      timesMs: new Float64Array(0),
      values: new Float32Array(0),
      units: attrs.units || '',
      longName: attrs.long_name || varName,
      actualLat,
      actualLon,
      dims,
    };
  }

  const firstChunk = Math.floor(startIdx / ct);
  const lastChunk = Math.floor(endIdx / ct);
  const chunkIndices = [];
  for (let ci = firstChunk; ci <= lastChunk; ci++) chunkIndices.push(ci);

  const fetched = await Promise.all(
    chunkIndices.map(async ci => {
      const key = is4D ? `${ci}.${cDepth}.${cLat}.${cLon}` : `${ci}.${cLat}.${cLon}`;
      const res = await fetch(`${storeUrl}/${varName}/${key}`, { signal });
      // CloudFerro S3 returns 403 (AccessDenied) or 404 for sparse masked or rolled-off chunks
      if (res.status === 404 || res.status === 403) return null;
      if (!res.ok) throw new Error(`Zarr chunk ${varName}/${key} HTTP ${res.status}`);
      return decodeChunkBytes(await res.arrayBuffer(), za.compressor);
    }),
  );

  const outLen = endIdx - startIdx + 1;
  const timesMs = coords.timesMs.subarray(startIdx, endIdx + 1);
  const values = new Float32Array(outLen);
  values.fill(NaN);

  const scale = attrs.scale_factor ?? 1;
  const offset = attrs.add_offset ?? 0;
  const fill = za.fill_value;
  const fillIsNaN = fill === 'NaN' || Number.isNaN(fill);
  const fillIsHugeFloat = !fillIsNaN && typeof fill === 'number' && Math.abs(fill) > 1e20;
  const strideT = is4D ? cz * cy * cx : cy * cx;
  const ptOffset = is4D ? (oDepth * cy + oLat) * cx + oLon : oLat * cx + oLon;

  for (let k = 0; k < chunkIndices.length; k++) {
    const rawBytes = fetched[k];
    if (!rawBytes) continue;
    const ci = chunkIndices[k];
    const view = asTypedArray(rawBytes, za.dtype);
    const chunkStartT = ci * ct;
    const chunkSteps = Math.min(ct, totalT - chunkStartT);
    const localStart = Math.max(0, startIdx - chunkStartT);
    const localEnd = Math.min(chunkSteps - 1, endIdx - chunkStartT);

    for (let s = localStart; s <= localEnd; s++) {
      const raw = Number(view[s * strideT + ptOffset]);
      const outPos = chunkStartT + s - startIdx;
      const isFill = fillIsNaN
        ? Number.isNaN(raw)
        : fillIsHugeFloat
          ? Math.abs(raw) > 1e20
          : raw === fill;
      values[outPos] = isFill ? NaN : raw * scale + offset;
    }
  }

  return {
    timesMs,
    values,
    units: attrs.units || '',
    longName: attrs.long_name || varName,
    actualLat,
    actualLon,
    dims,
  };
}
