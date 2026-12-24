"""
CLI runner for the Royal Bloom Hospital photorealistic Blender Cycles pipeline.

Usage:
  blender --background --python blender/run_renders.py -- \
      --input "models/Royal Bloom Hospital - Studio.glb" \
      --output renders \
      --areas lobby reception entrance consults \
      --samples 768 \
      --hdri /path/to/daylight.hdr \
      --ies /path/to/downlight.ies
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

# Ensure sibling imports work when invoked by Blender
THIS_DIR = Path(__file__).resolve().parent
if str(THIS_DIR) not in sys.path:
    sys.path.insert(0, str(THIS_DIR))

from photoreal_pipeline import (
    DEFAULT_AREAS,
    PipelineConfig,
    prepare_photoreal_scene,
    render_hospital_area,
)


def parse_args() -> argparse.Namespace:
    argv = sys.argv
    argv = argv[argv.index("--") + 1 :] if "--" in argv else []
    parser = argparse.ArgumentParser(description="Royal Bloom Hospital Photorealistic Blender Pipeline")
    parser.add_argument(
        "--input",
        default="models/Royal Bloom Hospital - Studio.glb",
        help="Path to source .glb or .blend file",
    )
    parser.add_argument("--output", default="renders", help="Output folder for PNG/EXR exports")
    parser.add_argument(
        "--areas",
        nargs="+",
        default=["lobby", "reception", "entrance", "consults"],
        help=f"Areas to render ({', '.join(DEFAULT_AREAS.keys())}, or 'all')",
    )
    parser.add_argument("--samples", type=int, default=768, help="Final Cycles samples (512–1024)")
    parser.add_argument("--noise-threshold", type=float, default=0.008, help="Adaptive noise threshold")
    parser.add_argument("--width", type=int, default=3840, help="Output width (min 3840)")
    parser.add_argument("--height", type=int, default=2160, help="Output height (min 2160)")
    parser.add_argument("--exposure", type=float, default=-0.30, help="Initial exposure in EV")
    parser.add_argument("--hdri", default=None, help="Optional daylight HDRI file path")
    parser.add_argument("--ies", default=None, help="Optional ceiling downlight IES profile path")
    parser.add_argument(
        "--save-blend",
        default="models/Royal Bloom Hospital - Premium Indian Healthcare.blend",
        help="Separate output .blend path (never overwrites original)",
    )
    parser.add_argument(
        "--save-glb",
        default="models/Royal Bloom Hospital - Premium Indian Healthcare.glb",
        help="Separate output .glb path (never overwrites original)",
    )
    parser.add_argument("--test-only", action="store_true", help="Run low-res validation passes only")
    return parser.parse_args(argv)


def main():
    import bpy

    args = parse_args()
    cfg = PipelineConfig(
        output_dir=args.output,
        hdri_path=args.hdri,
        ies_path=args.ies,
        final_width=max(3840, args.width),
        final_height=max(2160, args.height),
        final_samples=max(512, min(1024, args.samples)),
        noise_threshold=max(0.005, min(0.01, args.noise_threshold)),
        start_exposure_ev=args.exposure,
    )

    scene, setup_report = prepare_photoreal_scene(args.input, cfg)

    input_resolved = Path(args.input).resolve()
    if args.save_blend:
        blend_out = Path(args.save_blend).resolve()
        if blend_out != input_resolved:
            blend_out.parent.mkdir(parents=True, exist_ok=True)
            bpy.ops.wm.save_as_mainfile(filepath=str(blend_out))
            setup_report["saved_blend"] = str(blend_out)
    if args.save_glb:
        glb_out = Path(args.save_glb).resolve()
        if glb_out != input_resolved:
            glb_out.parent.mkdir(parents=True, exist_ok=True)
            bpy.ops.export_scene.gltf(
                filepath=str(glb_out),
                export_format="GLB",
                use_selection=False,
                use_visible=True,
                export_apply=True,
            )
            setup_report["saved_glb"] = str(glb_out)

    area_keys = list(DEFAULT_AREAS.keys()) if "all" in args.areas else args.areas
    render_reports = []
    for key in area_keys:
        if key not in DEFAULT_AREAS:
            print(f"[WARN] Skipping unknown area preset: {key}")
            continue
        report = render_hospital_area(
            scene,
            DEFAULT_AREAS[key],
            cfg=cfg,
            skip_final=args.test_only,
        )
        render_reports.append(report)

    out_dir = Path(cfg.output_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    summary_path = out_dir / "photoreal_summary.json"
    summary_path.write_text(
        json.dumps({"setup": setup_report, "renders": render_reports}, indent=2),
        encoding="utf-8",
    )
    print(f"[OK] Photorealistic pipeline finished. Summary: {summary_path}")


if __name__ == "__main__":
    main()
