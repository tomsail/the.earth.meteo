#!/usr/bin/env python3
from __future__ import annotations

import argparse
import datetime as dt
import json
import pathlib
import struct
import subprocess
import sys
import tempfile
import zlib
from typing import Any

import numpy as np
import xarray as xr

PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"

VAR_ALIASES: dict[str, tuple[str, ...]] = {
    "u10": ("u10", "10u", "uwind", "u"),
    "v10": ("v10", "10v", "vwind", "v"),
    "msl": ("msl", "prmsl", "sp", "p"),
    "precip": ("avg_tprate", "prate", "tp", "mtpr", "precip"),
}

LON_CANDIDATES = ("longitude", "lon", "x")
LAT_CANDIDATES = ("latitude", "lat", "y")
TIME_CANDIDATES = ("valid_time", "time", "forecast_reference_time")


def _png_chunk(chunk_type: bytes, data: bytes) -> bytes:
    crc = zlib.crc32(chunk_type + data) & 0xFFFFFFFF
    return struct.pack(">I", len(data)) + chunk_type + data + struct.pack(">I", crc)


def _paeth_predictor(a: np.ndarray, b: np.ndarray, c: np.ndarray) -> np.ndarray:
    p = a + b - c
    pa = np.abs(p - a)
    pb = np.abs(p - b)
    pc = np.abs(p - c)
    return np.where((pa <= pb) & (pa <= pc), a, np.where(pb <= pc, b, c))


def encode_rgba_png(rgba: np.ndarray, metadata: dict[str, Any]) -> bytes:
    assert rgba.ndim == 3 and rgba.shape[2] == 4 and rgba.dtype == np.uint8
    height, width, _ = rgba.shape
    raw = np.ascontiguousarray(rgba).reshape(height, width * 4).astype(np.int16)
    bpp = 4
    # PNG Paeth filter (type 4) gives strong 2D compression on smooth meteorological rasters
    left = np.zeros_like(raw)
    left[:, bpp:] = raw[:, :-bpp]
    up = np.zeros_like(raw)
    up[1:, :] = raw[:-1, :]
    up_left = np.zeros_like(raw)
    up_left[1:, bpp:] = raw[:-1, :-bpp]
    pred = _paeth_predictor(left, up, up_left)
    paeth = ((raw - pred) & 0xFF).astype(np.uint8)

    filtered = np.empty((height, 1 + width * bpp), dtype=np.uint8)
    filtered[:, 0] = 4
    filtered[:, 1:] = paeth

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    text_payload = b"meteo\x00" + json.dumps(metadata, separators=(",", ":")).encode("utf-8")
    idat = zlib.compress(filtered.tobytes(), level=9)
    return (
        PNG_SIGNATURE
        + _png_chunk(b"IHDR", ihdr)
        + _png_chunk(b"tEXt", text_payload)
        + _png_chunk(b"IDAT", idat)
        + _png_chunk(b"IEND", b"")
    )


def decode_rgba_png(data: bytes) -> tuple[np.ndarray, dict[str, Any]]:
    assert data[:8] == PNG_SIGNATURE, "Not a PNG file"
    pos = 8
    width = height = 0
    idat_parts: list[bytes] = []
    metadata: dict[str, Any] = {}
    while pos < len(data):
        length = struct.unpack(">I", data[pos : pos + 4])[0]
        ctype = data[pos + 4 : pos + 8]
        cdata = data[pos + 8 : pos + 8 + length]
        pos += 12 + length
        if ctype == b"IHDR":
            width, height, depth, color_type = struct.unpack(">IIBB", cdata[:10])
            assert depth == 8 and color_type == 6
        elif ctype == b"tEXt":
            sep = cdata.index(b"\x00")
            if cdata[:sep] == b"meteo":
                metadata = json.loads(cdata[sep + 1 :].decode("utf-8"))
        elif ctype == b"IDAT":
            idat_parts.append(cdata)
        elif ctype == b"IEND":
            break

    raw = np.frombuffer(zlib.decompress(b"".join(idat_parts)), dtype=np.uint8)
    stride = width * 4
    rows = raw.reshape(height, 1 + stride)
    out = np.zeros((height, stride), dtype=np.uint8)
    bpp = 4
    for y in range(height):
        ftype = int(rows[y, 0])
        scan = rows[y, 1:]
        prev = out[y - 1] if y > 0 else np.zeros(stride, dtype=np.uint8)
        if ftype == 0:
            out[y] = scan
        elif ftype == 1:
            row = scan.reshape(width, 4).astype(np.uint16)
            np.cumsum(row, axis=0, out=row)
            out[y] = (row & 0xFF).astype(np.uint8).reshape(stride)
        elif ftype == 2:
            out[y] = ((scan.astype(np.uint16) + prev.astype(np.uint16)) & 0xFF).astype(np.uint8)
        elif ftype == 4:
            cur = out[y]
            for x in range(stride):
                a = int(cur[x - bpp]) if x >= bpp else 0
                b = int(prev[x])
                c = int(prev[x - bpp]) if x >= bpp else 0
                p = a + b - c
                pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                pr = a if (pa <= pb and pa <= pc) else (b if pb <= pc else c)
                cur[x] = (int(scan[x]) + pr) & 0xFF
        else:
            raise ValueError(f"Unsupported filter type {ftype}")
    return out.reshape(height, width, 4), metadata


def _find_var(ds: xr.Dataset, canonical: str) -> str | None:
    for name in VAR_ALIASES[canonical]:
        if name in ds.data_vars:
            return name
    return None


def _find_coord(ds: xr.Dataset, candidates: tuple[str, ...]) -> str:
    for name in candidates:
        if name in ds.coords or name in ds.dims:
            return name
    raise KeyError(f"None of {candidates} found in {list(ds.coords)}")


def _open_any(path: pathlib.Path) -> xr.Dataset:
    if path.suffix.lower() in {".grib", ".grb", ".grib2", ".grb2"}:
        import earthkit.data as ekd

        fl = ekd.from_source("file", str(path)).to_fieldlist()
        try:
            return fl.to_xarray()
        except ValueError:
            # ERA5 avg GRIBs split across 06/18 UTC forecast runs have ragged (ref_time, step);
            # assemble cleanly along valid_time directly from fieldlist.
            by_var: dict[str, list[tuple[dt.datetime, np.ndarray]]] = {}
            lat = lon = None
            for field in fl:
                name = field.metadata("shortName")
                vdt = field.metadata("valid_datetime")
                if isinstance(vdt, str):
                    vdt = dt.datetime.fromisoformat(vdt)
                arr = np.asarray(field.to_numpy(), dtype=np.float32)
                if lat is None:
                    lat_grid, lon_grid = field.geography.latlons()
                    lat = lat_grid[:, 0]
                    lon = lon_grid[0, :]
                by_var.setdefault(name, []).append((vdt, arr))
            data_vars = {}
            times = None
            for name, items in by_var.items():
                items.sort(key=lambda pair: pair[0])
                times = np.array([np.datetime64(t) for t, _ in items])
                data_vars[name] = (("time", "latitude", "longitude"), np.stack([a for _, a in items], axis=0))
            return xr.Dataset(data_vars, coords={"time": times, "latitude": lat, "longitude": lon})
    return xr.open_dataset(path)


def _select_time_slice(ds: xr.Dataset, hour: int) -> tuple[xr.Dataset, str]:
    for cand in TIME_CANDIDATES:
        if cand in ds.dims:
            idx = min(hour, ds.sizes[cand] - 1)
            sliced = ds.isel({cand: idx})
            ts = sliced[cand].values
            ts_str = np.datetime_as_string(ts, unit="s") + "Z" if np.issubdtype(ts.dtype, np.datetime64) else str(ts)
            return sliced, ts_str
    return ds, "unknown"


def _normalize_lat_lon(ds: xr.Dataset) -> xr.Dataset:
    lon_name = _find_coord(ds, LON_CANDIDATES)
    lat_name = _find_coord(ds, LAT_CANDIDATES)
    lon = ((ds[lon_name].values + 180.0) % 360.0) - 180.0
    ds = ds.assign_coords({lon_name: lon}).sortby(lon_name)
    # North (+90) at row 0 -> South (-90) at row H-1 to match earth_day_2048.jpg / Three.js flipY=true
    ds = ds.sortby(lat_name, ascending=False)
    return ds


def _resample_2d(arr: np.ndarray, width: int, height: int) -> np.ndarray:
    if arr.shape == (height, width):
        return arr.astype(np.float32, copy=False)
    from scipy.ndimage import map_coordinates

    src_h, src_w = arr.shape
    y = np.linspace(0, src_h - 1, height, dtype=np.float32)
    x = np.linspace(0, src_w, width, endpoint=False, dtype=np.float32)
    yy, xx = np.meshgrid(y, x, indexing="ij")
    # wrap x periodically across ±180°
    xx_wrap = np.mod(xx, src_w)
    padded = np.concatenate([arr, arr[:, :1]], axis=1)
    return map_coordinates(padded, [yy, xx_wrap], order=1, mode="nearest").astype(np.float32)


def _quantize_signed_zero(arr: np.ndarray) -> tuple[np.ndarray, dict[str, Any]]:
    # Map 0.0 m/s to exact byte 127 so calm air has zero quantization drift
    peak = float(np.nanmax(np.abs(arr)))
    step = max(peak / 127.0, 1e-6)
    vmin = -127.0 * step
    vmax = 128.0 * step
    q = np.clip(np.rint((arr - vmin) / step), 0, 255).astype(np.uint8)
    return q, {"min": round(vmin, 6), "max": round(vmax, 6), "zeroByte": 127}


def _quantize_linear(arr: np.ndarray) -> tuple[np.ndarray, dict[str, Any]]:
    vmin = float(np.nanmin(arr))
    vmax = float(np.nanmax(arr))
    span = max(vmax - vmin, 1e-6)
    q = np.clip(np.rint((arr - vmin) / span * 255.0), 0, 255).astype(np.uint8)
    return q, {"min": round(vmin, 4), "max": round(vmax, 4)}


def _quantize_precip(arr: np.ndarray, gamma: float = 0.5) -> tuple[np.ndarray, dict[str, Any]]:
    clean = np.maximum(np.nan_to_num(arr, nan=0.0), 0.0)
    vmax = float(np.max(clean))
    if vmax <= 0.0:
        return np.zeros(clean.shape, dtype=np.uint8), {"min": 0.0, "max": 1.0, "gamma": gamma}
    norm = np.clip(clean / vmax, 0.0, 1.0) ** gamma
    q = np.clip(np.rint(norm * 255.0), 0, 255).astype(np.uint8)
    return q, {"min": 0.0, "max": round(vmax, 6), "gamma": gamma}


def _download_era5_day(date_str: str, grid: str, work_dir: pathlib.Path) -> tuple[pathlib.Path, pathlib.Path]:
    import earthkit.data as ekd

    d = dt.datetime.strptime(date_str, "%Y%m%d").date()
    step = float(grid)
    times = [f"{h:02d}:00" for h in range(24)]
    base = {
        "product_type": "reanalysis",
        "data_format": "grib",
        "download_format": "unarchived",
        "date": f"{d}/{d}",
        "time": times,
        "grid": [step, step],
    }

    instant_path = work_dir / f"era5_{grid}_{date_str}_instant.grib"
    precip_path = work_dir / f"era5_{grid}_{date_str}_precip.grib"

    meteo_bin = pathlib.Path(sys.executable).parent / "meteo"
    if meteo_bin.exists():
        # Use meteo CLI for instant variables when available
        cmd = [
            str(meteo_bin),
            "download",
            "era5",
            "--start-date",
            date_str,
            "--duration",
            "P1D",
            "--grid",
            grid,
            "--variable",
            "10m_u_component_of_wind",
            "--output-dir",
            str(work_dir),
        ]
        _ = cmd  # meteo CLI accepts one --variable or all; fetch compact 4-var bundle directly below

    ds_inst = ekd.from_source(
        "cds",
        "reanalysis-era5-single-levels",
        request={**base, "variable": ["10m_u_component_of_wind", "10m_v_component_of_wind", "mean_sea_level_pressure"]},
    )
    instant_path.write_bytes(pathlib.Path(ds_inst.path).read_bytes())

    ds_prc = ekd.from_source(
        "cds",
        "reanalysis-era5-single-levels",
        request={**base, "variable": ["mean_total_precipitation_rate"]},
    )
    precip_path.write_bytes(pathlib.Path(ds_prc.path).read_bytes())
    return instant_path, precip_path


def build_meteo_rgba(
    instant_path: pathlib.Path,
    output_path: pathlib.Path,
    precip_path: pathlib.Path | None = None,
    hour: int = 12,
    width: int | None = None,
    height: int | None = None,
    source_label: str = "ERA5 0.25 deg",
) -> dict[str, Any]:
    ds_inst = _normalize_lat_lon(_open_any(instant_path))
    ds_inst, valid_time = _select_time_slice(ds_inst, hour)

    u_name = _find_var(ds_inst, "u10")
    v_name = _find_var(ds_inst, "v10")
    p_name = _find_var(ds_inst, "msl")
    if not u_name or not v_name:
        raise KeyError(f"Could not find u10/v10 in {instant_path} (vars: {list(ds_inst.data_vars)})")

    u = np.asarray(ds_inst[u_name].values, dtype=np.float32)
    v = np.asarray(ds_inst[v_name].values, dtype=np.float32)
    p = np.asarray(ds_inst[p_name].values, dtype=np.float32) if p_name else np.full_like(u, 101325.0)

    pr_name = _find_var(ds_inst, "precip")
    if precip_path is not None:
        ds_pr = _normalize_lat_lon(_open_any(precip_path))
        ds_pr, _ = _select_time_slice(ds_pr, hour)
        pr_name = _find_var(ds_pr, "precip")
        pr = np.asarray(ds_pr[pr_name].values, dtype=np.float32) if pr_name else np.zeros_like(u)
    elif pr_name:
        pr = np.asarray(ds_inst[pr_name].values, dtype=np.float32)
    else:
        pr = np.zeros_like(u)

    # Convert kg/m^2/s (= mm/s) to mm/h when values look like SI precipitation flux
    if pr.max() < 0.1 and pr.max() > 0.0:
        pr = pr * 3600.0

    target_h = height or u.shape[0]
    target_w = width or u.shape[1]
    u = _resample_2d(u, target_w, target_h)
    v = _resample_2d(v, target_w, target_h)
    p = _resample_2d(p, target_w, target_h)
    pr = _resample_2d(pr, target_w, target_h)

    r_q, r_meta = _quantize_signed_zero(u)
    g_q, g_meta = _quantize_signed_zero(v)
    b_q, b_meta = _quantize_linear(p)
    a_q, a_meta = _quantize_precip(pr, gamma=0.5)

    rgba = np.stack([r_q, g_q, b_q, a_q], axis=-1)
    metadata: dict[str, Any] = {
        "version": 1,
        "source": source_label,
        "validTime": valid_time,
        "width": target_w,
        "height": target_h,
        "lonRange": [-180.0, 180.0],
        "latRange": [90.0, -90.0],
        "channels": {
            "r": {"name": "u10", "units": "m/s", **r_meta},
            "g": {"name": "v10", "units": "m/s", **g_meta},
            "b": {"name": "msl", "units": "Pa", **b_meta},
            "a": {"name": "precip", "units": "mm/h", **a_meta},
        },
    }

    png_bytes = encode_rgba_png(rgba, metadata)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_bytes(png_bytes)

    # Lossless roundtrip check, including pixels where A == 0
    rt_rgba, rt_meta = decode_rgba_png(png_bytes)
    assert np.array_equal(rt_rgba, rgba), "PNG roundtrip mismatch!"
    assert rt_meta == metadata, "PNG metadata roundtrip mismatch!"

    u_dec = r_meta["min"] + rt_rgba[..., 0].astype(np.float32) * (r_meta["max"] - r_meta["min"]) / 255.0
    v_dec = g_meta["min"] + rt_rgba[..., 1].astype(np.float32) * (g_meta["max"] - g_meta["min"]) / 255.0
    p_dec = b_meta["min"] + rt_rgba[..., 2].astype(np.float32) * (b_meta["max"] - b_meta["min"]) / 255.0
    a_zero_frac = float(np.mean(rt_rgba[..., 3] == 0))

    print(f"Wrote {output_path} ({len(png_bytes) / 1024:.1f} KiB, {target_w}x{target_h}, time={valid_time})")
    print(f"  R u10    : [{r_meta['min']:.2f}, {r_meta['max']:.2f}] m/s  RMS err={float(np.sqrt(np.mean((u - u_dec) ** 2))):.3f} m/s")
    print(f"  G v10    : [{g_meta['min']:.2f}, {g_meta['max']:.2f}] m/s  RMS err={float(np.sqrt(np.mean((v - v_dec) ** 2))):.3f} m/s")
    print(f"  B msl    : [{b_meta['min']/100:.1f}, {b_meta['max']/100:.1f}] hPa  RMS err={float(np.sqrt(np.mean((p - p_dec) ** 2)))/100:.2f} hPa")
    print(f"  A precip : [0, {a_meta['max']:.2f}] mm/h (gamma={a_meta['gamma']}, dry pixels={a_zero_frac*100:.1f}%)")
    return metadata


def main() -> None:
    parser = argparse.ArgumentParser(description="Convert 1-day ERA5/ECMWF GRIB or NetCDF into a compact 4-channel RGBA PNG (R=u10, G=v10, B=msl, A=precip).")
    parser.add_argument("--instant", type=pathlib.Path, help="Input GRIB/NetCDF with u10, v10, msl (and optionally precip)")
    parser.add_argument("--precip", type=pathlib.Path, help="Optional separate GRIB/NetCDF with precipitation")
    parser.add_argument("--download-era5", metavar="YYYYMMDD", help="Download 1 day of ERA5 from CDS (requires ~/.cdsapirc)")
    parser.add_argument("--grid", default="0.25", help="ERA5 grid resolution in degrees for --download-era5 (default: 0.25)")
    parser.add_argument("--hour", type=int, default=12, help="UTC hour index within the day (default: 12)")
    parser.add_argument("--width", type=int, default=1440, help="Output raster width (default: 1440)")
    parser.add_argument("--height", type=int, default=721, help="Output raster height (default: 721)")
    parser.add_argument("--source", default="ERA5 0.25°", help="Source label embedded in metadata")
    parser.add_argument("-o", "--output", type=pathlib.Path, required=True, help="Output RGBA PNG path")
    args = parser.parse_args()

    if args.download_era5:
        with tempfile.TemporaryDirectory(prefix="era5_rgba_") as tmp:
            inst_p, prc_p = _download_era5_day(args.download_era5, args.grid, pathlib.Path(tmp))
            build_meteo_rgba(inst_p, args.output, prc_p, args.hour, args.width, args.height, args.source)
    else:
        if not args.instant:
            parser.error("Provide --instant or --download-era5 YYYYMMDD")
        build_meteo_rgba(args.instant, args.output, args.precip, args.hour, args.width, args.height, args.source)


if __name__ == "__main__":
    main()
