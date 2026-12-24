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
