# Royal Bloom Hospital — Blender Cycles Photorealistic Rendering Pipeline

Executable `bpy` pipeline calibrated specifically for `models/Royal Bloom Hospital - Studio.glb` (or the matching `.blend` file).

## Why the original exports looked washed out

Inspecting the 72 materials inside `Royal Bloom Hospital - Studio.glb` revealed:
- `Clinical white enamel` base color is `[0.956, 0.939, 0.871]` (near-100% reflectance, clipping immediately).
- `Expanded room signage text` base color is `[0.947, 0.947, 0.913]`.
- `600 mm recessed clinical LED panel` emits at strength `3.0` with cool blue-white tint.
- `Recessed warm-white architectural profile` emits at strength `2.5` and `Canopy recessed LED lens` at `2.0`.
- Marble flooring and metals had uniform scalar roughness without micro-surface variation.

## Usage (on a workstation with Blender 3.6 LTS / 4.x+)

```bash
# Quick validation passes (low-res test + histogram audit + EV correction)
blender --background --python blender/run_renders.py -- \
  --input "models/Royal Bloom Hospital - Studio.glb" \
  --areas lobby reception \
  --test-only

# Full 4K 16-bit PNG + scene-linear OpenEXR final exports
blender --background --python blender/run_renders.py -- \
  --input "models/Royal Bloom Hospital - Studio.glb" \
  --output renders \
  --areas all \
  --samples 768 \
  --exposure -0.5 \
  --hdri /path/to/daylight.hdr \
  --ies /path/to/ceiling_downlight.ies
```

## Reusable Python API

```python
from blender.photoreal_pipeline import (
    AreaCameraSpec,
    PipelineConfig,
    prepare_photoreal_scene,
    render_hospital_area,
)

cfg = PipelineConfig(output_dir="renders", final_samples=768, start_exposure_ev=-0.5)
scene, setup_report = prepare_photoreal_scene("models/Royal Bloom Hospital - Studio.glb", cfg)

result = render_hospital_area(
    scene,
    AreaCameraSpec(
        name="consultation_01",
        position_gltf=(5.8, 1.60, -3.55),
        target_gltf=(5.8, 1.60, -1.10),
        lens_mm=28.0,
        shift_y=0.03,
    ),
    cfg=cfg,
)
```

## Permanent Door Opening, Alignment, Signage & Trim-Clearance Rules

All room entrance doors follow `blender/door_policy.json` (v3.0.0) across the binary GLB (`models/Royal Bloom Hospital - Studio.glb`), live viewer (`public/viewer.js`), and Blender pipeline (`blender/photoreal_pipeline.py`):
- Hinged on the **right jamb** when viewed from outside the room looking in.
- Swings **inward toward the right-hand side**; at 90° fully open, the door leaf rests parallel to the interior right-side wall.
- Exterior main entrance double doors remain excluded for safety/egress clearance unless explicitly changed in an architectural drawing.
- **Wall above every door frame**: Every room doorway includes a solid wall infill spanning from the top of the oak door frame header up to the underside of the RCC slab (`y = 3.19–3.20 m`), matching the adjoining wall thickness (`0.09 m` partitions, `0.23 m` masonry store wall), alignment, and finish (`Warm ivory washable plaster` / `#F4F1EA`). Run `node scripts/fix_doors_and_lintels.mjs` to re-apply swing and header-wall rules idempotently.
- **Door leaf height alignment**: Every room door leaf spans from `0.006 m` floor clearance to `frame_header_underside_y_m - 0.004 m` (`2.286 m` for Doctor 1/2, `2.191 m` for Expanded 03–08, Lounge, Store), preserving lever handle and vision panel heights.
- **Trim & skirting termination**: Wall finishes, dado reveals, decorative strips, and skirting terminate cleanly at door frame boundaries with zero horizontal crossings across clear openings (`Fine brass dado reveal.007` terminated flush at Door 04 jamb `z = -6.00 m`).
- **Consultation room signage**: Consistent `0.36 × 0.16 × 0.016 m` wall-mounted boards at `y = 1.50 m` beside all 8 consultation room entrances (left wall preferred from corridor, right wall fallback when blocked; never mounted on door leaves, frames, or across adjacent openings). Run `node scripts/fix_doors_alignment_and_signage.mjs` to re-apply alignment, trim termination, and signage idempotently.

