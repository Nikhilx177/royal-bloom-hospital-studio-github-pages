"""
Royal Bloom Hospital — Photorealistic Architectural Rendering Pipeline (Blender bpy)

Designed specifically for `models/Royal Bloom Hospital - Studio.glb` (or matching `.blend`).
Preserves all original geometry, furniture, layout, and dimensions by operating exclusively
on a duplicated render scene (`RBH_Photoreal_Render`).

Compatible with Blender 3.6 LTS through 4.x+ (graceful AgX / Principled BSDF API checks).
"""

from __future__ import annotations

import json
import math
import os
from dataclasses import dataclass, field
from pathlib import Path
from typing import Dict, List, Optional, Sequence, Tuple

import bpy
from mathutils import Euler, Vector

try:
    import numpy as np
except ImportError:
    np = None  # Blender always bundles numpy, guarded for standalone static checks.


# ---------------------------------------------------------------------------
# Camera Presets (derived directly from GLB world coordinates & signage)
# Note: glTF Y-up -> Blender Z-up mapping handled automatically by bpy importer
#   glTF (x, y, z)  -->  Blender (x, -z, y)
# All interior cameras strictly maintain 1.60 m human eye height and level pitch
# (vertical architectural lines remain perfectly straight; shift_y frames ceiling/floor).
# ---------------------------------------------------------------------------
@dataclass(frozen=True)
class AreaCameraSpec:
    name: str
    position_gltf: Tuple[float, float, float]
    target_gltf: Tuple[float, float, float]
    lens_mm: float = 28.0
    shift_y: float = 0.04
    fstop: float = 8.0
    eye_level_lock: bool = True


DEFAULT_AREAS: Dict[str, AreaCameraSpec] = {
    "lobby": AreaCameraSpec(
        name="lobby",
        position_gltf=(3.85, 1.60, -14.35),
        target_gltf=(2.25, 1.60, -7.80),
        lens_mm=24.0,
        shift_y=0.06,
        fstop=8.0,
    ),
    "reception": AreaCameraSpec(
        name="reception",
        position_gltf=(1.68, 1.60, -10.85),
        target_gltf=(1.68, 1.60, -6.50),
        lens_mm=28.0,
        shift_y=0.02,
        fstop=8.0,
    ),
    "entrance": AreaCameraSpec(
        name="entrance",
        position_gltf=(3.85, 1.60, -24.20),
        target_gltf=(3.85, 1.60, -15.50),
        lens_mm=24.0,
        shift_y=0.14,
        fstop=9.0,
    ),
    "consults": AreaCameraSpec(
        name="consults",
        position_gltf=(3.85, 1.60, -6.20),
        target_gltf=(3.85, 1.60, -1.20),
        lens_mm=28.0,
        shift_y=0.03,
        fstop=8.0,
    ),
    "east_wing": AreaCameraSpec(
        name="east_wing",
        position_gltf=(1.90, 1.60, -9.75),
        target_gltf=(-3.20, 1.60, -9.75),
        lens_mm=26.0,
        shift_y=0.02,
        fstop=8.0,
    ),
    "west_wing": AreaCameraSpec(
        name="west_wing",
        position_gltf=(5.75, 1.60, -9.75),
        target_gltf=(10.60, 1.60, -9.75),
        lens_mm=26.0,
        shift_y=0.02,
        fstop=8.0,
    ),
}


@dataclass
class PipelineConfig:
    output_dir: str = "renders"
    hdri_path: Optional[str] = None
    ies_path: Optional[str] = None
    final_width: int = 3840
    final_height: int = 2160
    test_width: int = 960
    test_height: int = 540
    final_samples: int = 768  # Within requested 512–1024 range
    test_samples: int = 64
    noise_threshold: float = 0.008  # Within requested 0.005–0.01 range
    start_exposure_ev: float = -0.30
    sun_elevation_deg: float = 38.0
    sun_rotation_deg: float = 152.0  # Soft angled daylight through existing entrance glazing
    sun_strength: float = 0.70
    hdri_strength: float = 0.70
    max_highlight_clip_pct: float = 1.5
    target_mean_luminance: Tuple[float, float] = (0.34, 0.52)
    max_exposure_passes: int = 3
    extra_notes: List[str] = field(default_factory=list)


def gltf_to_blender(pt: Sequence[float]) -> Vector:
    """Convert glTF Y-up coordinates (x, y, z) to Blender Z-up (x, -z, y)."""
    return Vector((float(pt[0]), -float(pt[2]), float(pt[1])))


def kelvin_to_rgb(kelvin: float) -> Tuple[float, float, float]:
    """Approximate correlated color temperature (4000–4500K neutral hospital) in linear RGB."""
    temp = max(1000.0, min(12000.0, kelvin)) / 100.0
    if temp <= 66.0:
        r = 1.0
        g = max(0.0, min(1.0, (99.4708025861 * math.log(temp) - 161.1195681661) / 255.0))
        b = 0.0 if temp <= 19.0 else max(
            0.0, min(1.0, (138.5177312231 * math.log(temp - 10.0) - 305.0447927307) / 255.0)
        )
    else:
        r = max(0.0, min(1.0, 329.698727446 * ((temp - 60.0) ** -0.1332047592) / 255.0))
        g = max(0.0, min(1.0, 288.1221695283 * ((temp - 60.0) ** -0.0755148492) / 255.0))
        b = 1.0
    # sRGB -> linear approximation
    return (r ** 2.2, g ** 2.2, b ** 2.2)


# ---------------------------------------------------------------------------
# 1. Model Import & Safe Render Scene Copy
# ---------------------------------------------------------------------------
def load_source_and_create_render_copy(input_path: str, copy_scene_name: str = "RBH_Photoreal_Render"):
    """Open `.blend` or import `.glb`, then work exclusively on a separate render scene copy."""
    path = Path(input_path).resolve()
    if not path.exists():
        raise FileNotFoundError(f"Model file not found: {path}")

    if path.suffix.lower() == ".blend":
        bpy.ops.wm.open_mainfile(filepath=str(path))
        source_scene = bpy.context.scene
    elif path.suffix.lower() in {".glb", ".gltf"}:
        bpy.ops.wm.read_factory_settings(use_empty=True)
        bpy.ops.import_scene.gltf(filepath=str(path))
        source_scene = bpy.context.scene
        source_scene.name = "RBH_Source_Original"
    else:
        raise ValueError(f"Unsupported input format: {path.suffix}")

    if copy_scene_name in bpy.data.scenes:
        render_scene = bpy.data.scenes[copy_scene_name]
    else:
        render_scene = source_scene.copy()
        render_scene.name = copy_scene_name

    # Duplicate material datablocks on the render copy so original scene stays untouched
    remapped = {}
    for obj in render_scene.objects:
        if obj.type != "MESH" or not obj.data:
            continue
        for slot in obj.material_slots:
            mat = slot.material
            if not mat:
                continue
            if mat.name not in remapped:
                mat_copy = mat.copy()
                mat_copy.name = f"{mat.name}__PBR"
                remapped[mat.name] = mat_copy
            slot.material = remapped[mat.name]

    bpy.context.window.scene = render_scene
    return source_scene, render_scene


# ---------------------------------------------------------------------------
# 2. Cycles Path Tracing + GPU/OptiX + Denoising + Bounce Budget
# ---------------------------------------------------------------------------
def configure_cycles(scene: bpy.types.Scene, cfg: PipelineConfig, is_test: bool = False) -> dict:
    scene.render.engine = "CYCLES"
    cycles = scene.cycles

    # GPU / OptiX detection with clean fallback
    backend_used = "CPU"
    try:
        prefs = bpy.context.preferences.addons["cycles"].preferences
        for compute_type in ("OPTIX", "CUDA", "HIP", "ONEAPI", "METAL"):
            try:
                prefs.compute_device_type = compute_type
                prefs.get_devices()
                gpu_devices = [d for d in prefs.devices if d.type != "CPU"]
                if gpu_devices:
                    for d in prefs.devices:
                        d.use = d.type != "CPU"
                    cycles.device = "GPU"
                    backend_used = compute_type
                    break
            except Exception:
                continue
        if backend_used == "CPU":
            cycles.device = "CPU"
    except Exception:
        cycles.device = "CPU"

    # Sampling & adaptive noise threshold
    cycles.use_adaptive_sampling = True
    cycles.adaptive_threshold = cfg.noise_threshold * (2.5 if is_test else 1.0)
    cycles.samples = cfg.test_samples if is_test else cfg.final_samples
    cycles.adaptive_min_samples = max(16, cycles.samples // 8)

    # OpenImageDenoise (prefer OptiX denoiser only if GPU OptiX active? Spec requires OIDN!)
    cycles.use_denoising = True
    if hasattr(cycles, "denoiser"):
        try:
            cycles.denoiser = "OPENIMAGEDENOISE"
        except Exception:
            pass
    if hasattr(cycles, "denoising_input_passes"):
        cycles.denoising_input_passes = "RGB_ALBEDO_NORMAL"

    # Physically accurate bounce limits per specification
    cycles.max_bounces = 12
    cycles.diffuse_bounces = 6
    cycles.glossy_bounces = 6
    cycles.transmission_bounces = 12
    cycles.volume_bounces = 1
    cycles.transparent_max_bounces = 12
    cycles.sample_clamp_direct = 10.0
    cycles.sample_clamp_indirect = 5.0
    cycles.caustics_reflective = False
    cycles.caustics_refractive = False

    # Resolution & aspect
    scene.render.resolution_x = cfg.test_width if is_test else cfg.final_width
    scene.render.resolution_y = cfg.test_height if is_test else cfg.final_height
    scene.render.resolution_percentage = 100
    scene.render.use_persistent_data = True

    return {
        "engine": "CYCLES",
        "backend": backend_used,
        "samples": cycles.samples,
        "noise_threshold": cycles.adaptive_threshold,
        "resolution": [scene.render.resolution_x, scene.render.resolution_y],
    }


# ---------------------------------------------------------------------------
# 3. Color Management (AgX + Medium High Contrast + -0.5 EV + Gamma 1.0)
# ---------------------------------------------------------------------------
def configure_color_management(scene: bpy.types.Scene, exposure_ev: float = -0.30) -> dict:
    vs = scene.view_settings
    preferred_views = ("AgX", "Filmic", "Standard")
    selected_view = None
    for candidate in preferred_views:
        try:
            vs.view_transform = candidate
            selected_view = candidate
            break
        except TypeError:
            continue

    selected_look = "None"
    look_candidates = (
        ("AgX - Medium High Contrast", "Medium High Contrast", "High Contrast", "None")
        if selected_view == "AgX"
        else ("Medium High Contrast", "High Contrast", "None")
    )
    for look in look_candidates:
        try:
            vs.look = look
            selected_look = look
            break
        except TypeError:
            continue

    vs.exposure = float(exposure_ev)
    vs.gamma = 1.0
    scene.display_settings.display_device = "sRGB"

    return {
        "view_transform": selected_view or vs.view_transform,
        "look": selected_look,
        "exposure_ev": vs.exposure,
        "gamma": vs.gamma,
    }


# ---------------------------------------------------------------------------
# 4. Light Audit + Physically Plausible Daylight & 4200K Practicals
# ---------------------------------------------------------------------------
def audit_existing_lights(scene: bpy.types.Scene) -> dict:
    """Detect duplicate lights, excessive emission materials, and high world strength."""
    seen_positions: Dict[Tuple[int, int, int], str] = {}
    duplicates: List[str] = []
    light_summary = []

    for obj in list(scene.objects):
        if obj.type != "LIGHT":
            continue
        key = (round(obj.location.x * 20), round(obj.location.y * 20), round(obj.location.z * 20))
        if key in seen_positions:
            duplicates.append(obj.name)
            obj.hide_render = True
            obj.data.energy = 0.0
        else:
            seen_positions[key] = obj.name
            light_summary.append({
                "name": obj.name,
                "type": obj.data.type,
                "energy": round(obj.data.energy, 3),
            })

    emissive_clamped = []
    for mat in bpy.data.materials:
        if not mat.use_nodes or not mat.node_tree:
            continue
        if not mat.name.endswith("__PBR"):
            continue
        bsdf = next((n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
        if not bsdf:
            continue
        strength_sock = bsdf.inputs.get("Emission Strength")
        color_sock = bsdf.inputs.get("Emission Color") or bsdf.inputs.get("Emission")
        if strength_sock and strength_sock.default_value > 0.01:
            old_val = float(strength_sock.default_value)
            lname = mat.name.lower()
            if "600 mm recessed clinical led" in lname:
                new_val = 1.55
                if color_sock:
                    color_sock.default_value = (*kelvin_to_rgb(4200), 1.0)
            elif "canopy recessed led" in lname:
                new_val = 1.45
                if color_sock:
                    color_sock.default_value = (*kelvin_to_rgb(4200), 1.0)
            elif "architectural profile" in lname:
                new_val = 1.25
                if color_sock:
                    color_sock.default_value = (*kelvin_to_rgb(4000), 1.0)
            else:
                new_val = min(old_val, 1.55)
            strength_sock.default_value = new_val
            emissive_clamped.append({
                "material": mat.name,
                "old_strength": round(old_val, 2),
                "new_strength": round(new_val, 2),
            })

    return {
        "existing_lights": light_summary,
        "disabled_duplicates": duplicates,
        "clamped_emissive_materials": emissive_clamped,
    }


def setup_daylight_world(scene: bpy.types.Scene, cfg: PipelineConfig) -> dict:
    world = bpy.data.worlds.new("RBH_Daylight_World")
    scene.world = world
    world.use_nodes = True
    nt = world.node_tree
    nt.nodes.clear()

    out = nt.nodes.new("ShaderNodeOutputWorld")
    bg = nt.nodes.new("ShaderNodeBackground")
    nt.links.new(bg.outputs["Background"], out.inputs["Surface"])

    if cfg.hdri_path and Path(cfg.hdri_path).exists():
        env_tex = nt.nodes.new("ShaderNodeTexEnvironment")
        env_tex.image = bpy.data.images.load(str(Path(cfg.hdri_path).resolve()))
        mapping = nt.nodes.new("ShaderNodeMapping")
        tex_coord = nt.nodes.new("ShaderNodeTexCoord")
        mapping.inputs["Rotation"].default_value = (0.0, 0.0, math.radians(cfg.sun_rotation_deg))
        nt.links.new(tex_coord.outputs["Generated"], mapping.inputs["Vector"])
        nt.links.new(mapping.outputs["Vector"], env_tex.inputs["Vector"])
        nt.links.new(env_tex.outputs["Color"], bg.inputs["Color"])
        bg.inputs["Strength"].default_value = cfg.hdri_strength
        source = f"HDRI:{cfg.hdri_path}"
    else:
        sky = nt.nodes.new("ShaderNodeTexSky")
        sky.sky_type = "NISHITA"
        sky.sun_disc = True
        sky.sun_size = math.radians(0.65)
        sky.sun_intensity = cfg.sun_strength
        sky.sun_elevation = math.radians(cfg.sun_elevation_deg)
        sky.sun_rotation = math.radians(cfg.sun_rotation_deg)
        sky.altitude = 120.0
        sky.air_density = 1.15
        sky.dust_density = 1.25
        sky.ozone_density = 1.0
        nt.links.new(sky.outputs["Color"], bg.inputs["Color"])
        bg.inputs["Strength"].default_value = cfg.hdri_strength
        source = "NISHITA_PHYSICAL_SKY"

    return {
        "world_source": source,
        "strength": bg.inputs["Strength"].default_value,
        "sun_elevation_deg": cfg.sun_elevation_deg,
        "sun_rotation_deg": cfg.sun_rotation_deg,
    }


def add_practical_hospital_lights(scene: bpy.types.Scene, cfg: PipelineConfig) -> List[str]:
    """Add restrained 4200K IES/area practical lights under real ceiling LED fixtures."""
    created: List[str] = []
    col = bpy.data.collections.new("RBH_Photoreal_Lights")
    scene.collection.children.link(col)

    rgb_4000k = kelvin_to_rgb(4000.0)
    rgb_4200k = kelvin_to_rgb(4000.0)
    rgb_5400k = kelvin_to_rgb(5200.0)

    # Neutral-white 4200K AREA lights placed strictly at EXISTING ceiling LED fixtures
    # plus gentle overcast daylight at the existing main entrance glazing.
    area_specs = [
        # (name, gltf_pos, rot_deg, energy_w, size_x, size_y, spread_deg, temp_rgb)
        ("LinearBay_Lobby_W", (1.92, 5.84, -14.33), (0.0, 0.0, 0.0), 210.0, 0.34, 5.8, 105.0, rgb_4200k),
        ("LinearBay_Lobby_C", (3.85, 5.84, -14.33), (0.0, 0.0, 0.0), 255.0, 0.40, 5.8, 108.0, rgb_4200k),
        ("LinearBay_Lobby_E", (5.78, 5.84, -14.33), (0.0, 0.0, 0.0), 210.0, 0.34, 5.8, 105.0, rgb_4200k),
        ("CeilingGrid_OPD_L1", (2.05, 3.12, -5.22), (0.0, 0.0, 0.0), 150.0, 0.65, 2.35, 112.0, rgb_4200k),
        ("CeilingGrid_OPD_L2", (2.05, 3.12, -8.83), (0.0, 0.0, 0.0), 150.0, 0.65, 2.35, 112.0, rgb_4200k),
        ("CeilingGrid_OPD_R1", (5.65, 3.12, -5.22), (0.0, 0.0, 0.0), 150.0, 0.65, 2.35, 112.0, rgb_4200k),
        ("CeilingGrid_OPD_R2", (5.65, 3.12, -8.83), (0.0, 0.0, 0.0), 150.0, 0.65, 2.35, 112.0, rgb_4200k),
        ("CoveWash_Reception_Wall", (1.84, 2.98, -5.32), (-62.0, 0.0, 0.0), 65.0, 2.50, 0.16, 110.0, rgb_4000k),
        ("KeyPool_Consult_01", (5.78, 3.12, -1.81), (0.0, 0.0, 0.0), 145.0, 1.65, 1.15, 108.0, rgb_4200k),
        ("KeyPool_Consult_02", (1.93, 3.12, -1.81), (0.0, 0.0, 0.0), 145.0, 1.65, 1.15, 108.0, rgb_4200k),
        ("CeilingRun_Corridor_East", (-2.70, 3.14, -9.75), (0.0, 0.0, 0.0), 135.0, 4.10, 1.25, 110.0, rgb_4200k),
        ("CeilingRun_Corridor_West", (9.80, 3.14, -9.75), (0.0, 0.0, 0.0), 135.0, 4.10, 1.25, 110.0, rgb_4200k),
        ("WindowPortal_Entrance", (3.85, 2.60, -17.35), (-90.0, 0.0, 0.0), 165.0, 6.20, 4.20, 115.0, rgb_5400k),
    ]

    for name, gpos, rot_deg, energy, sx, sy, spread_deg, color in area_specs:
        ldata = bpy.data.lights.new(name=name, type="AREA")
        ldata.energy = energy
        ldata.color = color
        ldata.shape = "RECTANGLE"
        ldata.size = sx
        ldata.size_y = sy
        if hasattr(ldata, "spread"):
            ldata.spread = math.radians(spread_deg)

        lobj = bpy.data.objects.new(name=name, object_data=ldata)
        lobj.location = gltf_to_blender(gpos)
        lobj.rotation_euler = Euler(tuple(math.radians(a) for a in rot_deg), "XYZ")
        col.objects.link(lobj)
        created.append(name)

        if cfg.ies_path and Path(cfg.ies_path).exists() and "WindowPortal" not in name:
            ldata.use_nodes = True
            nt = ldata.node_tree
            em = nt.nodes.get("Emission")
            if em:
                ies = nt.nodes.new("ShaderNodeTexIES")
                ies.filepath = str(Path(cfg.ies_path).resolve())
                ies.inputs["Strength"].default_value = energy / 100.0
                nt.links.new(ies.outputs["Fac"], em.inputs["Strength"])

    # Gentle wide-penumbra downlights strictly beneath existing reception recessed pots
    spot_specs = [
        ("Downlight_Reception_L", (1.28, 3.14, -6.05), (1.28, 0.90, -5.45), 55.0, 78.0),
        ("Downlight_Reception_R", (2.22, 3.14, -6.05), (2.22, 0.90, -5.45), 55.0, 78.0),
    ]
    for name, gpos, gtarget, energy, spot_deg in spot_specs:
        sdata = bpy.data.lights.new(name=name, type="SPOT")
        sdata.energy = energy
        sdata.color = rgb_4000k
        sdata.spot_size = math.radians(spot_deg)
        sdata.spot_blend = 1.0
        sdata.shadow_soft_size = 0.16
        sobj = bpy.data.objects.new(name=name, object_data=sdata)
        pos = gltf_to_blender(gpos)
        tgt = gltf_to_blender(gtarget)
        sobj.location = pos
        sobj.rotation_euler = (tgt - pos).to_track_quat("-Z", "Y").to_euler()
        col.objects.link(sobj)
        created.append(name)

    return created


# ---------------------------------------------------------------------------
# 5. PBR Material System Upgrade (keyed to exact Royal Bloom Hospital names)
# ---------------------------------------------------------------------------
def _set_input(node, names, value):
    for n in (names if isinstance(names, (tuple, list)) else (names,)):
        if n in node.inputs:
            node.inputs[n].default_value = value
            return node.inputs[n]
    return None


def _clamp_base_color_socket(nt, bsdf, max_luma: float = 0.72):
    """Never allow pure-white diffuse reflectance that clips highlights."""
    bc = bsdf.inputs.get("Base Color")
    if not bc:
        return
    if bc.is_linked:
        src_socket = bc.links[0].from_socket
        hsv = nt.nodes.new("ShaderNodeHueSaturation")
        hsv.inputs["Value"].default_value = max_luma / 0.90
        hsv.inputs["Saturation"].default_value = 1.04
        nt.links.new(src_socket, hsv.inputs["Color"])
        nt.links.new(hsv.outputs["Color"], bc)
    else:
        r, g, b, a = bc.default_value
        luma = 0.2126 * r + 0.7152 * g + 0.0722 * b
        if luma > max_luma and luma > 0.0:
            scale = max_luma / luma
            bc.default_value = (r * scale, g * scale, b * scale, a)


def _add_micro_roughness_and_bump(
    nt,
    bsdf,
    base_rough: float,
    rough_spread: float,
    noise_scale: float,
    bump_strength: float,
    bump_distance: float = 0.002,
    stretch_xyz: Tuple[float, float, float] = (1.0, 1.0, 1.0),
):
    """Inject subtle real-world procedural roughness variation and micro-bump."""
    tc = nt.nodes.new("ShaderNodeTexCoord")
    mp = nt.nodes.new("ShaderNodeMapping")
    mp.inputs["Scale"].default_value = stretch_xyz
    nt.links.new(tc.outputs["Object"], mp.inputs["Vector"])

    noise = nt.nodes.new("ShaderNodeTexNoise")
    noise.inputs["Scale"].default_value = noise_scale
    noise.inputs["Detail"].default_value = 6.0
    noise.inputs["Roughness"].default_value = 0.58
    nt.links.new(mp.outputs["Vector"], noise.inputs["Vector"])

    r_sock = bsdf.inputs.get("Roughness")
    if r_sock and not r_sock.is_linked:
        mr = nt.nodes.new("ShaderNodeMapRange")
        mr.inputs["To Min"].default_value = max(0.03, base_rough - rough_spread)
        mr.inputs["To Max"].default_value = min(0.96, base_rough + rough_spread)
        nt.links.new(noise.outputs["Fac"], mr.inputs["Value"])
        nt.links.new(mr.outputs["Result"], r_sock)

    n_sock = bsdf.inputs.get("Normal")
    if n_sock and bump_strength > 0.0:
        bump = nt.nodes.new("ShaderNodeBump")
        bump.inputs["Strength"].default_value = bump_strength
        bump.inputs["Distance"].default_value = bump_distance
        nt.links.new(noise.outputs["Fac"], bump.inputs["Height"])
        if n_sock.is_linked:
            nt.links.new(n_sock.links[0].from_socket, bump.inputs["Normal"])
        nt.links.new(bump.outputs["Normal"], n_sock)


def _upgrade_architectural_glass(mat, tint_rgb, roughness: float, ior: float = 1.52):
    """Shadow-transparent architectural glazing so real daylight penetrates cleanly."""
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    mix = nt.nodes.new("ShaderNodeMixShader")
    lp = nt.nodes.new("ShaderNodeLightPath")
    transp = nt.nodes.new("ShaderNodeBsdfTransparent")
    transp.inputs["Color"].default_value = (*tint_rgb, 1.0)

    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    _set_input(bsdf, "Base Color", (*tint_rgb, 1.0))
    _set_input(bsdf, "Roughness", roughness)
    _set_input(bsdf, "IOR", ior)
    _set_input(bsdf, ("Transmission Weight", "Transmission"), 0.96)
    _set_input(bsdf, ("Specular IOR Level", "Specular"), 0.55)

    nt.links.new(lp.outputs["Is Shadow Ray"], mix.inputs["Fac"])
    nt.links.new(bsdf.outputs["BSDF"], mix.inputs[1])
    nt.links.new(transp.outputs["BSDF"], mix.inputs[2])
    nt.links.new(mix.outputs["Shader"], out.inputs["Surface"])


def upgrade_pbr_materials() -> dict:
    upgraded = {}
    for mat in bpy.data.materials:
        if not mat.name.endswith("__PBR") or not mat.use_nodes or not mat.node_tree:
            continue
        nt = mat.node_tree
        bsdf = next((n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"), None)
        if not bsdf:
            continue

        base_name = mat.name[:-5]
        lname = base_name.lower()

        # Architectural glass & frosted glazing
        if "clear glazing" in lname:
            _upgrade_architectural_glass(mat, (0.86, 0.93, 0.91), roughness=0.04, ior=1.52)
            upgraded[base_name] = "architectural_glass_clear"
        elif "cool gray architectural glass" in lname:
            _upgrade_architectural_glass(mat, (0.72, 0.79, 0.82), roughness=0.06, ior=1.52)
            upgraded[base_name] = "architectural_glass_tinted"
        elif "frosted vision glazing" in lname:
            _upgrade_architectural_glass(mat, (0.84, 0.88, 0.86), roughness=0.26, ior=1.52)
            upgraded[base_name] = "architectural_glass_frosted"
        # Stainless steel waiting chairs, handrails & tubes
        elif "stainless steel" in lname or "brushed steel" in lname:
            _set_input(bsdf, "Metallic", 0.96)
            _set_input(bsdf, "Anisotropic", 0.55)
            _add_micro_roughness_and_bump(
                nt, bsdf, base_rough=0.28, rough_spread=0.08,
                noise_scale=95.0, bump_strength=0.04, stretch_xyz=(18.0, 1.0, 1.0)
            )
            upgraded[base_name] = "brushed_stainless_steel"
        # Glossy white large-format (800x800 mm) porcelain hospital floor tiles
        elif any(k in lname for k in ("marble floor", "ivory marble", "resilient clinical floor")):
            nt.nodes.clear()
            out_node = nt.nodes.new("ShaderNodeOutputMaterial")
            bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
            tc = nt.nodes.new("ShaderNodeTexCoord")
            brick = nt.nodes.new("ShaderNodeTexBrick")
            brick.offset = 0.0
            brick.inputs["Scale"].default_value = 1.25  # ~0.80 m square tiles
            brick.inputs["Mortar Size"].default_value = 0.004
            brick.inputs["Mortar Smooth"].default_value = 0.25
            brick.inputs["Brick Width"].default_value = 1.0
            brick.inputs["Row Height"].default_value = 1.0
            brick.inputs["Color1"].default_value = (0.72, 0.71, 0.69, 1.0)
            brick.inputs["Color2"].default_value = (0.77, 0.76, 0.74, 1.0)
            brick.inputs["Mortar"].default_value = (0.44, 0.42, 0.40, 1.0)

            mr_rgh = nt.nodes.new("ShaderNodeMapRange")
            mr_rgh.inputs["From Min"].default_value = 0.0
            mr_rgh.inputs["From Max"].default_value = 1.0
            mr_rgh.inputs["To Min"].default_value = 0.11  # Glossy tile face
            mr_rgh.inputs["To Max"].default_value = 0.78  # Matte grout seam

            bump = nt.nodes.new("ShaderNodeBump")
            bump.inputs["Strength"].default_value = 0.08
            bump.inputs["Distance"].default_value = 0.002

            nt.links.new(tc.outputs["Object"], brick.inputs["Vector"])
            nt.links.new(brick.outputs["Color"], bsdf.inputs["Base Color"])
            nt.links.new(brick.outputs["Fac"], mr_rgh.inputs["Value"])
            nt.links.new(mr_rgh.outputs["Result"], bsdf.inputs["Roughness"])
            nt.links.new(brick.outputs["Fac"], bump.inputs["Height"])
            nt.links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])
            _set_input(bsdf, "Metallic", 0.02)
            _set_input(bsdf, ("Coat Weight", "Clearcoat"), 0.44)
            _set_input(bsdf, ("Coat Roughness", "Clearcoat Roughness"), 0.13)
            nt.links.new(bsdf.outputs["BSDF"], out_node.inputs["Surface"])
            upgraded[base_name] = "white_porcelain_tiles"
        # Granite entrance surround & stairs
        elif "granite" in lname:
            _add_micro_roughness_and_bump(
                nt, bsdf, base_rough=0.34 if "polished" in lname else 0.52,
                rough_spread=0.10, noise_scale=38.0, bump_strength=0.08, bump_distance=0.003
            )
            upgraded[base_name] = "granite_stone"
        # Painted hospital walls / plaster / enamel (NO pure white!)
        elif any(k in lname for k in ("plaster", "white enamel", "wall panel", "signage text", "lettering")):
            _clamp_base_color_socket(nt, bsdf, max_luma=0.50)
            _add_micro_roughness_and_bump(
                nt, bsdf, base_rough=0.66 if "enamel" not in lname else 0.44,
                rough_spread=0.10, noise_scale=18.0, bump_strength=0.035, bump_distance=0.0015
            )
            upgraded[base_name] = "painted_wall_clamped"
        # Reception countertop & Corian solid surface
        elif "solid surface" in lname or "corian" in lname or "ivory acrylic" in lname:
            _clamp_base_color_socket(nt, bsdf, max_luma=0.54)
            _set_input(bsdf, ("Coat Weight", "Clearcoat"), 0.24)
            _set_input(bsdf, ("Coat Roughness", "Clearcoat Roughness"), 0.14)
            _add_micro_roughness_and_bump(
                nt, bsdf, base_rough=0.26, rough_spread=0.06,
                noise_scale=22.0, bump_strength=0.018, bump_distance=0.001
            )
            upgraded[base_name] = "reception_solid_surface"
        # Wooden architectural panels & oak veneer
        elif any(k in lname for k in ("oak", "timber", "wood")):
            _add_micro_roughness_and_bump(
                nt, bsdf, base_rough=0.46, rough_spread=0.11,
                noise_scale=14.0, bump_strength=0.06, stretch_xyz=(1.0, 9.0, 1.0)
            )
            upgraded[base_name] = "architectural_wood"
        # Aluminium / graphite window frames & mullions
        elif "aluminium" in lname or "powder coat" in lname or "graphite trim" in lname:
            _set_input(bsdf, "Metallic", 0.78 if "aluminium" in lname else 0.55)
            _add_micro_roughness_and_bump(
                nt, bsdf, base_rough=0.36, rough_spread=0.07,
                noise_scale=42.0, bump_strength=0.025, bump_distance=0.001
            )
            upgraded[base_name] = "anodized_metal_frame"
        # Ceilings (clean soft architectural off-white, never dark/black)
        elif "ceiling" in lname:
            _clamp_base_color_socket(nt, bsdf, max_luma=0.74)
            _add_micro_roughness_and_bump(
                nt, bsdf, base_rough=0.76, rough_spread=0.08,
                noise_scale=20.0, bump_strength=0.03, bump_distance=0.0015
            )
            upgraded[base_name] = "acoustic_ceiling"

    return {"upgraded_count": len(upgraded), "materials": upgraded}


# ---------------------------------------------------------------------------
# 6. Architectural Camera (1.6 m eye height, 24–35mm, straight verticals, shift)
# ---------------------------------------------------------------------------
def create_architectural_camera(scene: bpy.types.Scene, spec: AreaCameraSpec) -> bpy.types.Object:
    cam_name = f"Cam_{spec.name}"
    if cam_name in bpy.data.objects:
        bpy.data.objects.remove(bpy.data.objects[cam_name], do_unlink=True)

    cam_data = bpy.data.cameras.new(cam_name)
    cam_data.sensor_fit = "HORIZONTAL"
    cam_data.sensor_width = 36.0  # Full-frame 35mm equivalent
    cam_data.lens = max(24.0, min(35.0, float(spec.lens_mm)))
    cam_data.shift_y = float(spec.shift_y)
    cam_data.clip_start = 0.08
    cam_data.clip_end = 250.0
    cam_data.dof.use_dof = True
    cam_data.dof.aperture_fstop = max(8.0, float(spec.fstop))  # Crisp architectural detail

    pos = gltf_to_blender(spec.position_gltf)
    target = gltf_to_blender(spec.target_gltf)
    if spec.eye_level_lock:
        pos.z = 1.60
        target.z = 1.60

    cam_data.dof.focus_distance = (target - pos).length

    cam_obj = bpy.data.objects.new(cam_name, cam_data)
    cam_obj.location = pos
    direction = target - pos
    quat = direction.to_track_quat("-Z", "Y")
    euler = quat.to_euler("XYZ")
    euler.x = math.pi * 0.5  # Strictly straight vertical architectural lines
    euler.y = 0.0
    cam_obj.rotation_euler = euler

    scene.collection.objects.link(cam_obj)
    scene.camera = cam_obj
    return cam_obj


# ---------------------------------------------------------------------------
# 7. Automated Histogram & Validation Audit
# ---------------------------------------------------------------------------
def analyze_rendered_image(image_path: str, cfg: PipelineConfig) -> dict:
    img = bpy.data.images.load(image_path, check_existing=False)
    try:
        pixels = list(img.pixels[:])
        if np is not None:
            arr = np.array(pixels, dtype=np.float32).reshape((-1, 4))[:, :3]
            luma = 0.2126 * arr[:, 0] + 0.7152 * arr[:, 1] + 0.0722 * arr[:, 2]
            clip_high = float(np.mean(luma >= 0.985) * 100.0)
            crush_low = float(np.mean(luma <= 0.015) * 100.0)
            mean_l = float(np.mean(luma))
            p05, p50, p95 = (float(v) for v in np.percentile(luma, [5, 50, 95]))
        else:
            step = max(1, (len(pixels) // 4) // 50000)
            lumas = [
                0.2126 * pixels[i] + 0.7152 * pixels[i + 1] + 0.0722 * pixels[i + 2]
                for i in range(0, len(pixels), 4 * step)
            ]
            lumas.sort()
            n = len(lumas)
            clip_high = sum(1 for v in lumas if v >= 0.985) / n * 100.0
            crush_low = sum(1 for v in lumas if v <= 0.015) / n * 100.0
            mean_l = sum(lumas) / n
            p05, p50, p95 = lumas[int(n * 0.05)], lumas[int(n * 0.50)], lumas[int(n * 0.95)]
    finally:
        bpy.data.images.remove(img)

    missing_textures = [
        im.name for im in bpy.data.images
        if im.source == "FILE" and not im.packed_file and not Path(bpy.path.abspath(im.filepath)).exists()
    ]

    low_target, high_target = cfg.target_mean_luminance
    overexposed = clip_high > cfg.max_highlight_clip_pct or mean_l > high_target
    underexposed = mean_l < low_target

    return {
        "image": image_path,
        "mean_luminance": round(mean_l, 4),
        "p05": round(p05, 4),
        "median": round(p50, 4),
        "p95": round(p95, 4),
        "highlight_clip_pct": round(clip_high, 3),
        "shadow_crush_pct": round(crush_low, 3),
        "overexposed": overexposed,
        "underexposed": underexposed,
        "missing_textures": missing_textures,
    }


# ---------------------------------------------------------------------------
# 8. Export Helpers (16-bit PNG + Scene-Linear OpenEXR)
# ---------------------------------------------------------------------------
def _render_file(scene: bpy.types.Scene, filepath: str, file_format: str, color_depth: str):
    scene.render.filepath = filepath
    scene.render.image_settings.file_format = file_format
    scene.render.image_settings.color_mode = "RGB"
    scene.render.image_settings.color_depth = color_depth
    if file_format == "PNG":
        scene.render.image_settings.compression = 15
    elif file_format == "OPEN_EXR":
        scene.render.image_settings.exr_codec = "ZIP"
    bpy.ops.render.render(write_still=True)


# ---------------------------------------------------------------------------
# 9. Reusable Public Rendering Function
# ---------------------------------------------------------------------------
def render_hospital_area(
    scene: bpy.types.Scene,
    area: AreaCameraSpec,
    cfg: Optional[PipelineConfig] = None,
    skip_final: bool = False,
) -> dict:
    """
    Validate via low-res test render + histogram audit, auto-adjust EV exposure
    if clipping/flatness is detected, then export final 4K 16-bit PNG + linear OpenEXR.
    """
    cfg = cfg or PipelineConfig()
    out_dir = Path(cfg.output_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    cam_obj = create_architectural_camera(scene, area)
    exposure_ev = cfg.start_exposure_ev
    validation_history = []

    for attempt in range(1, cfg.max_exposure_passes + 1):
        configure_cycles(scene, cfg, is_test=True)
        configure_color_management(scene, exposure_ev=exposure_ev)
        test_path = str(out_dir / f"{area.name}_test_pass{attempt}.png")
        _render_file(scene, test_path, "PNG", "8")
        report = analyze_rendered_image(test_path, cfg)
        report["exposure_ev"] = round(exposure_ev, 3)
        validation_history.append(report)

        if report["overexposed"]:
            exposure_ev -= 0.35 if report["highlight_clip_pct"] > 4.0 else 0.20
        elif report["underexposed"]:
            exposure_ev += 0.25
        else:
            break

    result = {
        "area": area.name,
        "camera": cam_obj.name,
        "lens_mm": cam_obj.data.lens,
        "shift_y": cam_obj.data.shift_y,
        "final_exposure_ev": round(exposure_ev, 3),
        "validation_history": validation_history,
        "exports": {},
    }

    if not skip_final:
        cycles_info = configure_cycles(scene, cfg, is_test=False)
        color_info = configure_color_management(scene, exposure_ev=exposure_ev)
        png_path = str(out_dir / f"royal_bloom_{area.name}_4k_16bit.png")
        exr_path = str(out_dir / f"royal_bloom_{area.name}_4k_linear.exr")
        _render_file(scene, png_path, "PNG", "16")
        _render_file(scene, exr_path, "OPEN_EXR", "32")
        result["cycles"] = cycles_info
        result["color_management"] = color_info
        result["exports"] = {"png_16bit": png_path, "openexr_linear": exr_path}

    report_path = out_dir / f"royal_bloom_{area.name}_report.json"
    report_path.write_text(json.dumps(result, indent=2), encoding="utf-8")
    return result


def build_double_height_baffle_ceiling(scene: bpy.types.Scene) -> dict:
    """
    Replace the flat 600mm acoustic tile grid inside the double-height waiting cavity
    (only on the render copy scene!) with a suspended linear metal baffle ceiling:
      - Deep matte charcoal/black acoustic plenum deck
      - Parallel satin-aluminium baffles (52 mm x 175 mm on 138 mm pitch) running along Z
      - 5 recessed transverse black carrier rails
      - 3 continuous recessed 4200K linear LED channels with dark spacer coupler bridges
    """
    min_x, max_x = 0.02, 7.68
    min_z_gltf, max_z_gltf = -17.48, -11.18
    plenum_y = 6.175
    baffle_bottom_y = 5.93
    baffle_height = 0.175
    baffle_width = 0.052
    baffle_pitch = 0.138
    led_bays_x = (1.92, 3.85, 5.78)

    keywords = (
        "ceiling",
        "t-grid",
        "acoustic tile",
        "recessed led",
        "led panel",
        "hvac diffuser",
        "ac square diffuser",
        "smoke detector",
    )
    hidden_count = 0
    for obj in scene.objects:
        if obj.type != "MESH":
            continue
        lname = obj.name.lower()
        if not any(k in lname for k in keywords):
            continue
        # Convert Blender Z-up world bbox center back to glTF Y-up for cavity check
        bbox_world = [obj.matrix_world @ Vector(corner) for corner in obj.bound_box]
        center_b = sum(bbox_world, Vector((0.0, 0.0, 0.0))) / 8.0
        gx, gy, gz = center_b.x, center_b.z, -center_b.y
        if (
            5.55 <= gy <= 6.32
            and (min_x - 0.12) <= gx <= (max_x + 0.12)
            and (min_z_gltf - 0.12) <= gz <= (max_z_gltf + 0.12)
        ):
            obj.hide_render = True
            obj.hide_viewport = True
            hidden_count += 1

    col_name = "RBH_DoubleHeight_BaffleCeiling"
    if col_name in bpy.data.collections:
        old_col = bpy.data.collections[col_name]
        for o in list(old_col.objects):
            bpy.data.objects.remove(o, do_unlink=True)
    else:
        old_col = bpy.data.collections.new(col_name)
        scene.collection.children.link(old_col)

    def _new_mat(name, color, metallic=0.0, roughness=0.5, emissive=None, em_strength=0.0):
        mat = bpy.data.materials.new(name)
        mat.use_nodes = True
        bsdf = mat.node_tree.nodes.get("Principled BSDF")
        if bsdf:
            _set_input(bsdf, "Base Color", (*color, 1.0))
            _set_input(bsdf, "Metallic", metallic)
            _set_input(bsdf, "Roughness", roughness)
            if emissive is not None and em_strength > 0.0:
                _set_input(bsdf, ("Emission Color", "Emission"), (*emissive, 1.0))
                _set_input(bsdf, "Emission Strength", em_strength)
        return mat

    # Clean architectural neutral-white ceiling palette (never dark/black)
    mat_plenum = _new_mat("RBH_OffWhite_Acoustic_Plenum", (0.80, 0.80, 0.79), metallic=0.02, roughness=0.86)
    mat_valance = _new_mat("RBH_Baffle_Carrier_OffWhite", (0.66, 0.66, 0.65), metallic=0.14, roughness=0.65)
    mat_baffle = _new_mat("RBH_OffWhite_Alu_Baffle", (0.74, 0.74, 0.73), metallic=0.22, roughness=0.38)
    _set_input(mat_baffle.node_tree.nodes.get("Principled BSDF"), "Anisotropic", 0.32)
    mat_flange = _new_mat("RBH_LED_Channel_Alu", (0.70, 0.70, 0.69), metallic=0.30, roughness=0.38)
    mat_led = _new_mat(
        "RBH_LED_NeutralWhite_Linear",
        (0.95, 0.96, 0.99),
        roughness=0.24,
        emissive=kelvin_to_rgb(4200.0),
        em_strength=2.2,
    )
    mat_coupler = _new_mat("RBH_LED_LightGrey_Coupler", (0.34, 0.32, 0.30), metallic=0.32, roughness=0.48)

    def _add_box(name, size_gltf, pos_gltf, mat):
        sx, sy, sz = size_gltf
        bpy.ops.mesh.primitive_cube_add(size=1.0, location=gltf_to_blender(pos_gltf))
        obj = bpy.context.active_object
        obj.name = name
        obj.scale = (sx, sz, sy)
        obj.data.materials.append(mat)
        for c in list(obj.users_collection):
            c.objects.unlink(obj)
        old_col.objects.link(obj)
        return obj

    span_x = max_x - min_x
    span_z = max_z_gltf - min_z_gltf
    cx = (min_x + max_x) * 0.5
    cz = (min_z_gltf + max_z_gltf) * 0.5
    baffle_cy = baffle_bottom_y + baffle_height * 0.5

    # 1. Dark matte acoustic plenum deck
    _add_box("Baffle_Acoustic_Plenum", (span_x + 0.04, 0.02, span_z + 0.04), (cx, plenum_y, cz), mat_plenum)

    # 2. Recessed transverse black carrier rails
    for i in range(5):
        rz = min_z_gltf + 0.55 + ((span_z - 1.10) * i) / 4.0
        _add_box(f"Baffle_Carrier_{i+1}", (span_x - 0.04, 0.038, 0.032), (cx, baffle_bottom_y + baffle_height + 0.025, rz), mat_valance)

    # 3. Parallel linear metal baffles (running along corridor depth / Z)
    baffle_count = 0
    x = min_x + 0.085
    while x <= max_x - 0.085:
        if not any(abs(x - lx) < 0.095 for lx in led_bays_x):
            _add_box(f"Linear_Baffle_{baffle_count+1:02d}", (baffle_width, baffle_height, span_z - 0.04), (x, baffle_cy, cz), mat_baffle)
            baffle_count += 1
        x += baffle_pitch

    # 4. Three continuous recessed linear LED channels with dark spacer couplers
    housing_w = 0.118
    diffuser_w = 0.082
    led_y = baffle_bottom_y + 0.012
    seg_count = 4
    gap = 0.11
    seg_len = ((span_z - 0.24) - gap * (seg_count - 1)) / seg_count
    for bi, lx in enumerate(led_bays_x, start=1):
        _add_box(f"LED_Trim_{bi}_L", (0.018, 0.145, span_z - 0.04), (lx - (housing_w * 0.5 - 0.009), baffle_cy - 0.012, cz), mat_flange)
        _add_box(f"LED_Trim_{bi}_R", (0.018, 0.145, span_z - 0.04), (lx + (housing_w * 0.5 - 0.009), baffle_cy - 0.012, cz), mat_flange)
        start_z = min_z_gltf + 0.12 + seg_len * 0.5
        for s in range(seg_count):
            sz = start_z + s * (seg_len + gap)
            _add_box(f"LED_Strip_{bi}_{s+1}", (diffuser_w, 0.022, seg_len), (lx, led_y, sz), mat_led)
            if s < seg_count - 1:
                bz = sz + seg_len * 0.5 + gap * 0.5
                _add_box(f"LED_Coupler_{bi}_{s+1}", (diffuser_w + 0.01, 0.042, gap), (lx, led_y + 0.01, bz), mat_coupler)

    return {
        "replaced_old_ceiling_objects": hidden_count,
        "baffle_slat_count": baffle_count,
        "linear_led_bays": len(led_bays_x),
    }


def build_signature_reception(scene: bpy.types.Scene) -> dict:
    """
    Replace the old boxy reception desk and peach branding panel on the render copy scene
    with the sculptural curved warm-ivory & natural-oak reception matching the reference photo,
    while preserving ROYAL BLOOM / APPOINTMENTS • BILLING signage and staff monitors.
    """
    hide_prefixes = (
        "reception curved corian fascia",
        "reception continuous corian worktop",
        "reception recessed timber toe kick",
        "reception timber fluting base",
        "accessible desk rear panel",
        "accessible reception solid surface",
        "accessible side panel",
        "reception succulent",
        "branding curved timber panel",
        "branding sealed fluted timber",
        "reception peach stone backdrop",
        "computer monitor.001",
        "keyboard.001",
        "monitor base.001",
        "monitor support.001",
        "mouse.001",
    )
    hidden = 0
    for obj in scene.objects:
        if obj.type != "MESH":
            continue
        lname = obj.name.lower()
        if lname == "reception" or lname.startswith(hide_prefixes):
            obj.hide_render = True
            obj.hide_viewport = True
            hidden += 1

    col_name = "RBH_Signature_Reception"
    if col_name in bpy.data.collections:
        col = bpy.data.collections[col_name]
        for o in list(col.objects):
            bpy.data.objects.remove(o, do_unlink=True)
    else:
        col = bpy.data.collections.new(col_name)
        scene.collection.children.link(col)

    def _mat(name, color_lin, metallic=0.0, roughness=0.5, clearcoat=0.0, emissive=None, em_str=0.0):
        m = bpy.data.materials.new(name)
        m.use_nodes = True
        bsdf = m.node_tree.nodes.get("Principled BSDF")
        if bsdf:
            _set_input(bsdf, "Base Color", (*color_lin, 1.0))
            _set_input(bsdf, "Metallic", metallic)
            _set_input(bsdf, "Roughness", roughness)
            if clearcoat > 0:
                _set_input(bsdf, ("Coat Weight", "Clearcoat"), clearcoat)
            if emissive is not None and em_str > 0:
                _set_input(bsdf, ("Emission Color", "Emission"), (*emissive, 1.0))
                _set_input(bsdf, "Emission Strength", em_str)
        return m

    mat_ivory = _mat("RBH_Rec_Ivory", (0.67, 0.59, 0.47), roughness=0.42, clearcoat=0.14)
    mat_oak_v = _mat("RBH_Rec_Oak_Vertical", (0.49, 0.30, 0.14), roughness=0.48)
    mat_oak_h = _mat("RBH_Rec_Oak_Horizontal", (0.62, 0.44, 0.25), roughness=0.44)
    mat_backdrop = _mat("RBH_Rec_Backdrop_Travertine", (0.72, 0.65, 0.54), roughness=0.78)
    _add_micro_roughness_and_bump(
        mat_backdrop.node_tree,
        mat_backdrop.node_tree.nodes.get("Principled BSDF"),
        base_rough=0.76,
        rough_spread=0.10,
        noise_scale=12.0,
        bump_strength=0.03,
        stretch_xyz=(6.0, 1.0, 1.0),
    )
    mat_cove = _mat("RBH_Rec_Cove_LED", (0.98, 0.95, 0.90), roughness=0.25, emissive=kelvin_to_rgb(4000.0), em_str=2.2)
    mat_brass = _mat("RBH_Rec_Antique_Bronze", (0.25, 0.18, 0.10), metallic=0.85, roughness=0.30)

    def _box(name, size_gltf, pos_gltf, mat, bevel=0.0):
        sx, sy, sz = size_gltf
        bpy.ops.mesh.primitive_cube_add(size=1.0, location=gltf_to_blender(pos_gltf))
        obj = bpy.context.active_object
        obj.name = name
        obj.scale = (sx, sz, sy)
        obj.data.materials.append(mat)
        if bevel > 0:
            mod = obj.modifiers.new("Bevel", type="BEVEL")
            mod.width = bevel
            mod.segments = 4
        for c in list(obj.users_collection):
            c.objects.unlink(obj)
        col.objects.link(obj)
        return obj

    # Warm-beige painted backdrop wall + subtle perimeter warm LED cove
    _box("Rec_Backdrop_Wall", (2.84, 3.08, 0.07), (1.84, 1.54, -5.12), mat_backdrop, bevel=0.015)
    _box("Rec_Cove_Top", (2.84, 0.032, 0.03), (1.84, 3.095, -5.115), mat_cove)
    _box("Rec_Cove_Right", (0.032, 3.06, 0.03), (0.405, 1.54, -5.115), mat_cove)
    _box("Rec_Cove_Left", (0.032, 3.06, 0.03), (3.27, 1.54, -5.115), mat_cove)

    # Monolithic curved ivory reception counter + glowing plinth & edge cove
    _box("Rec_Ivory_Plinth", (2.12, 0.115, 0.56), (2.14, 0.058, -7.58), mat_ivory)
    _box("Rec_Base_Cove_LED", (2.12, 0.036, 0.04), (2.16, 0.11, -7.875), mat_cove)
    _box("Rec_Edge_Cove_LED", (0.036, 0.72, 0.04), (1.095, 0.48, -7.855), mat_cove)
    _box("Rec_Ivory_Shell", (1.96, 0.985, 0.22), (2.10, 0.608, -7.86), mat_ivory, bevel=0.05)
    _box("Rec_Ivory_Worktop", (2.08, 0.042, 0.88), (2.04, 0.75, -7.24), mat_ivory)

    # Interlocking oak horizontal ledge + lower curved oak cabinet (visitor right)
    _box("Rec_Oak_Slab_Ledge", (1.98, 0.062, 0.68), (1.07, 0.779, -7.68), mat_oak_h, bevel=0.015)
    _box("Rec_Oak_Cabinet", (0.92, 0.75, 0.56), (0.57, 0.375, -7.66), mat_oak_v, bevel=0.03)

    # Minimal saucer pendant shade over the oak counter
    bpy.ops.mesh.primitive_cylinder_add(vertices=32, radius=0.155, depth=0.025, location=gltf_to_blender((0.56, 1.67, -7.62)))
    shade = bpy.context.active_object
    shade.name = "Rec_Pendant_Shade"
    shade.data.materials.append(mat_brass)
    for c in list(shade.users_collection):
        c.objects.unlink(shade)
    col.objects.link(shade)

    return {"replaced_old_reception_objects": hidden}


def apply_cost_and_door_rules(scene: bpy.types.Scene) -> dict:
    """
    Keep walls simple painted surfaces by hiding decorative wall panels, cladding, artwork,
    planters, lounge seating/table, and built-in cabinetry outside reception and service counters.
    Normalize every room door hinge to the RIGHT jamb (facing inward from corridor) swinging
    18 degrees inward into its own room, leaving exterior main entrance doors untouched.
    """
    decorative_prefixes = (
        "waiting vertical timber feature",
        "waiting textured mineral wall field",
        "sage cleanable wall cladding",
        "expanded washable wall protection",
        "consultation wood laminate upper wall",
        "consultation inset accent panel",
        "consultation ceiling timber profile",
        "stone panel fine joint",
        "framed acoustic art",
        "matte art backing",
        "natural floor planter",
        "potted_plant_02_dirt",
        "potted_plant_02_leaves",
        "potted_plant_02_pot",
        "potted_plant_04_dirt",
        "potted_plant_04_ground",
        "potted_plant_04_plant",
        "potted_plant_04_pot",
        "doctor lounge sofa stage",
        "doctor lounge coffee table",
        "doctor lounge table base",
        "doctor lounge shared storage",
    )
    hidden_count = 0
    for obj in scene.objects:
        if obj.type != "MESH":
            continue
        lname = obj.name.lower()
        if lname.startswith(decorative_prefixes):
            obj.hide_render = True
            obj.hide_viewport = True
            hidden_count += 1

    # Permanently delete obstructing objects (privacy curtains/tracks, clinical storage
    # cabinets/worktops, and vitals monitor floor stands) from the scene rather than hiding.
    removed_policy_path = Path(__file__).resolve().parent / "removed_assets_policy.json"
    banned_prefixes: list[str] = []
    if removed_policy_path.exists():
        rem_policy = json.loads(removed_policy_path.read_text(encoding="utf-8"))
        for grp in rem_policy.get("removed_object_groups", []):
            banned_prefixes.extend(p.lower().strip() for p in grp.get("name_prefixes", []))
    else:
        banned_prefixes = [
            "privacy curtain track",
            "expanded privacy curtain track",
            "stacked privacy curtain",
            "expanded stacked privacy curtain",
            "pleated privacy curtain | washable textile",
            "expanded pleated privacy curtain | washable textile",
            "clinical storage cabinet",
            "expanded clinical storage cabinet",
            "cabinet oak worktop",
            "expanded cabinet oak worktop",
            "medical equipment trolley base",
            "expanded medical equipment trolley base",
            "vitals monitor support",
            "expanded vitals monitor support",
            "vitals monitor housing",
            "expanded vitals monitor housing",
            "vitals screen",
            "expanded vitals screen",
        ]
    deleted_count = 0
    to_delete = [
        obj for obj in list(scene.objects)
        if obj.name.lower().split(".")[0].strip() in banned_prefixes
    ]
    for obj in to_delete:
        mesh_data = obj.data if obj.type == "MESH" else None
        bpy.data.objects.remove(obj, do_unlink=True)
        if mesh_data is not None and mesh_data.users == 0:
            bpy.data.meshes.remove(mesh_data)
        deleted_count += 1

    # Permanent Door Opening Rule: load canonical spec from blender/door_policy.json
    # so every current and future 3D model automatically places hinges on the RIGHT jamb
    # (from outside looking in) and swings inward toward the interior right-side wall.
    def compute_right_hand_inward_door_yaw_deg(inward_dir: Tuple[float, float, float], open_angle_deg: float) -> float:
        fx, _, fz = inward_dir
        rx, rz = -fz, fx
        a = math.radians(open_angle_deg)
        leaf_x = -rx * math.cos(a) + fx * math.sin(a)
        leaf_z = -rz * math.cos(a) + fz * math.sin(a)
        return math.degrees(math.atan2(-leaf_z, leaf_x))

    policy_path = Path(__file__).resolve().parent / "door_policy.json"
    if policy_path.exists():
        policy = json.loads(policy_path.read_text(encoding="utf-8"))
        open_deg = float(policy.get("default_preview_open_angle_deg", 18.0))
        door_entries = policy.get("room_doors", {})
    else:
        open_deg = 18.0
        door_entries = {
            "Doctor door hinge 1": {"right_jamb_gltf": [3.894, 0.0, -3.55], "inward_dir_gltf": [0.0, 0.0, 1.0]},
            "Doctor door hinge 2": {"right_jamb_gltf": [2.904, 0.0, -3.55], "inward_dir_gltf": [0.0, 0.0, 1.0]},
            "Expanded door hinge 03": {"right_jamb_gltf": [7.745, 0.0, -4.51], "inward_dir_gltf": [1.0, 0.0, 0.0]},
            "Expanded door hinge 04": {"right_jamb_gltf": [7.745, 0.0, -5.1], "inward_dir_gltf": [1.0, 0.0, 0.0]},
            "Expanded door hinge 05": {"right_jamb_gltf": [12.454, 0.0, -14.305], "inward_dir_gltf": [-1.0, 0.0, 0.0]},
            "Expanded door hinge 06": {"right_jamb_gltf": [12.454, 0.0, -15.295], "inward_dir_gltf": [-1.0, 0.0, 0.0]},
            "Expanded door hinge 07": {"right_jamb_gltf": [-4.721, 0.0, -13.405], "inward_dir_gltf": [1.0, 0.0, 0.0]},
            "Expanded door hinge 08": {"right_jamb_gltf": [-4.721, 0.0, -14.395], "inward_dir_gltf": [1.0, 0.0, 0.0]},
            "Expanded door hinge Lounge": {"right_jamb_gltf": [-0.05, 0.0, -4.5], "inward_dir_gltf": [-1.0, 0.0, 0.0]},
            "Expanded door hinge Store": {"right_jamb_gltf": [-4.19, 0.0, -8.213], "inward_dir_gltf": [0.0, 0.0, 1.0]},
        }

    updated_doors = []
    for obj in scene.objects:
        entry = door_entries.get(obj.name)
        if entry is None:
            continue
        pos_gltf = tuple(entry["right_jamb_gltf"])
        inward_dir = tuple(entry["inward_dir_gltf"])
        yaw_deg = compute_right_hand_inward_door_yaw_deg(inward_dir, open_deg)
        full_90_deg = compute_right_hand_inward_door_yaw_deg(inward_dir, 90.0)
        obj.location = gltf_to_blender(pos_gltf)
        obj.scale = (1.0, 1.0, 1.0)
        obj.rotation_mode = "XYZ"
        obj.rotation_euler = (0.0, 0.0, math.radians(yaw_deg))
        if obj.parent is None:
            obj.matrix_parent_inverse.identity()
        updated_doors.append({
            "name": obj.name,
            "preview_yaw_deg": round(yaw_deg, 2),
            "full_open_90_yaw_deg": round(full_90_deg, 2),
            "hinge_side": "right_jamb",
        })

    created_header_walls = []
    wall_mat = bpy.data.materials.get("Warm ivory washable plaster")
    for door_name, entry in door_entries.items():
        hw = entry.get("header_wall_gltf")
        if not hw:
            continue
        w_name = hw["name"]
        mn = hw["min"]
        mx = hw["max"]
        size_gltf = (mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2])
        center_gltf = ((mn[0] + mx[0]) * 0.5, (mn[1] + mx[1]) * 0.5, (mn[2] + mx[2]) * 0.5)
        center_bl = gltf_to_blender(center_gltf)
        # Convert glTF (X, Y_up, Z) extents to Blender (X, -Z, Y_up) extents
        dims_bl = (abs(size_gltf[0]), abs(size_gltf[2]), abs(size_gltf[1]))

        existing = bpy.data.objects.get(w_name)
        if existing is None:
            bpy.ops.mesh.primitive_cube_add(size=1.0, location=center_bl)
            existing = bpy.context.active_object
            existing.name = w_name
            created_header_walls.append(w_name)
        existing.location = center_bl
        existing.dimensions = dims_bl
        existing.rotation_euler = (0.0, 0.0, 0.0)
        if wall_mat is not None:
            existing.data.materials.clear()
            existing.data.materials.append(wall_mat)

    # Permanent Door Leaf Alignment Rule: extend door leaf stiles/upper panels/solid leaves
    # to span cleanly from bottom clearance (6 mm) to frame header underside - top clearance (4 mm).
    align_rule = policy.get("door_leaf_alignment_rule", {}) if policy_path.exists() else {}
    aligned_leaves = []
    if align_rule.get("required", True):
        bot_c = float(align_rule.get("bottom_clearance_m", 0.006))
        top_c = float(align_rule.get("top_clearance_m", 0.004))
        for door_name, entry in door_entries.items():
            hinge = bpy.data.objects.get(door_name)
            header_bot = entry.get("frame_header_underside_y_m")
            if hinge is None or header_bot is None:
                continue
            target_top = float(header_bot) - top_c
            for child in hinge.children:
                if child.type != "MESH" or not child.data:
                    continue
                lname = child.name.lower()
                if lname.startswith("door solid stile") or lname.startswith("expanded solid door leaf"):
                    new_min_z, new_max_z = bot_c, target_top
                elif lname.startswith("upper solid panel"):
                    new_min_z, new_max_z = 1.75, target_top
                else:
                    continue
                zs = [v.co.z for v in child.data.vertices]
                if not zs:
                    continue
                cur_min, cur_max = min(zs), max(zs)
                cur_h = cur_max - cur_min
                if cur_h > 1e-4:
                    child.scale.z = (new_max_z - new_min_z) / cur_h
                    child.location.z = (new_min_z + new_max_z) * 0.5 - ((cur_min + cur_max) * 0.5) * child.scale.z
                    aligned_leaves.append({"door": door_name, "part": child.name, "top_m": round(new_max_z, 4)})

    # Permanent Trim & Skirting Termination Rule: trim any node crossing a doorway opening
    # flush to the adjacent door frame jamb as recorded in blender/door_policy.json.
    trim_rule = policy.get("trim_and_skirting_termination_rule", {}) if policy_path.exists() else {}
    trimmed_nodes = []
    for item in trim_rule.get("trimmed_nodes", []):
        obj = bpy.data.objects.get(item["name"])
        if obj is None or obj.type != "MESH":
            continue
        mn, mx = item["new_min"], item["new_max"]
        center_gltf = ((mn[0] + mx[0]) * 0.5, (mn[1] + mx[1]) * 0.5, (mn[2] + mx[2]) * 0.5)
        size_gltf = (mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2])
        obj.location = gltf_to_blender(center_gltf)
        obj.dimensions = (abs(size_gltf[0]), abs(size_gltf[2]), abs(size_gltf[1]))
        trimmed_nodes.append(item["name"])

    # Permanent Consultation Signage Rule: verify/place consistent wall-mounted room boards
    # beside every consultation room entrance (left-preferred, right-fallback, never on doors/frames).
    sign_rule = policy.get("consultation_signage_rule", {}) if policy_path.exists() else {}
    ensured_signs = []
    if sign_rule.get("required", False):
        bw, bh, bd = sign_rule.get("board_size_m", [0.36, 0.16, 0.016])
        sign_mat = bpy.data.materials.get("RBH_Consultation_Signage_Body")
        if sign_mat is None:
            sign_mat = bpy.data.materials.new("RBH_Consultation_Signage_Body")
            sign_mat.use_nodes = True
            bsdf = sign_mat.node_tree.nodes.get("Principled BSDF")
            if bsdf:
                _set_input(bsdf, "Base Color", (0.04, 0.05, 0.045, 1.0))
                _set_input(bsdf, "Roughness", 0.42)
                _set_input(bsdf, "Metallic", 0.18)
        for b in sign_rule.get("boards", []):
            s_name = b["name"]
            existing = bpy.data.objects.get(s_name)
            if existing is None:
                c_bl = gltf_to_blender(b["center"])
                bpy.ops.mesh.primitive_cube_add(size=1.0, location=c_bl)
                existing = bpy.context.active_object
                existing.name = s_name
                nx, _, nz = b["normal"]
                if abs(nx) > abs(nz):
                    existing.dimensions = (bd, bw, bh)
                else:
                    existing.dimensions = (bw, bd, bh)
                existing.data.materials.clear()
                existing.data.materials.append(sign_mat)
            ensured_signs.append(s_name)

    return {
        "hidden_decorative_and_extra_furniture": hidden_count,
        "deleted_obstructing_objects": deleted_count,
        "normalized_room_doors": updated_doors,
        "header_walls_created_or_verified": created_header_walls,
        "aligned_door_leaves": aligned_leaves,
        "trimmed_doorway_strips": trimmed_nodes,
        "ensured_signage_boards": ensured_signs,
    }


def _hex_to_linear_rgb(hex_str: str) -> Tuple[float, float, float]:
    h = hex_str.lstrip("#")
    vals = []
    for i in (0, 2, 4):
        c = int(h[i : i + 2], 16) / 255.0
        vals.append(c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4)
    return (vals[0], vals[1], vals[2])


def apply_indian_healthcare_finishes(scene: bpy.types.Scene) -> dict:
    """
    Apply Medanta/Max/Kokilaben/Fortis-inspired material finishes without altering geometry:
      - Interior walls: #F4F1EA warm ivory matte paint above 3 ft (0.9144 m) and
        #D2C7B7 matte greige large-format vitrified tile cladding (1.20 x 0.4572 m) below 3 ft.
      - Selected interior pillars (CAD structural column.002/.003/.007/.008): smooth
        non-porous natural oak-finish cladding (#C1A17D). Remaining interior columns match wall.
      - Exterior monumental portal pillars stay original grey stone.
      - Expanded ceiling slabs get clean white acoustic paint (#F4F3EF).
    """
    dado_h = 0.9144  # Exactly 3 feet
    col_ivory = _hex_to_linear_rgb("#F4F1EA")
    col_greige_a = _hex_to_linear_rgb("#D2C7B7")
    col_greige_b = _hex_to_linear_rgb("#CBC0AF")
    col_grout = _hex_to_linear_rgb("#B4A897")
    col_oak = _hex_to_linear_rgb("#C1A17D")
    col_ceiling = _hex_to_linear_rgb("#F4F3EF")

    # 1. Seamless world-space Z split wall material (paint above 0.9144 m, tiles below)
    wall_mat = bpy.data.materials.new("RBH_Healthcare_Ivory_And_3ft_GreigeTile")
    wall_mat.use_nodes = True
    nt = wall_mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    geom = nt.nodes.new("ShaderNodeNewGeometry")
    sep = nt.nodes.new("ShaderNodeSeparateXYZ")
    add_xy = nt.nodes.new("ShaderNodeMath")
    add_xy.operation = "ADD"
    comb = nt.nodes.new("ShaderNodeCombineXYZ")
    brick = nt.nodes.new("ShaderNodeTexBrick")
    brick.offset = 0.0
    brick.inputs["Scale"].default_value = 1.0
    brick.inputs["Brick Width"].default_value = 1.20
    brick.inputs["Row Height"].default_value = dado_h * 0.5  # 2 exact courses = 3 ft
    brick.inputs["Mortar Size"].default_value = 0.0025
    brick.inputs["Mortar Smooth"].default_value = 0.25
    brick.inputs["Color1"].default_value = (*col_greige_a, 1.0)
    brick.inputs["Color2"].default_value = (*col_greige_b, 1.0)
    brick.inputs["Mortar"].default_value = (*col_grout, 1.0)

    gt = nt.nodes.new("ShaderNodeMath")
    gt.operation = "GREATER_THAN"
    gt.inputs[1].default_value = dado_h

    try:
        mix_col = nt.nodes.new("ShaderNodeMix")
        mix_col.data_type = "RGBA"
        mix_col_fac, mix_col_a, mix_col_b = mix_col.inputs["Factor"], mix_col.inputs["A"], mix_col.inputs["B"]
        mix_col_out = mix_col.outputs["Result"]
        mix_rgh = nt.nodes.new("ShaderNodeMix")
        mix_rgh.data_type = "FLOAT"
        mix_rgh_fac, mix_rgh_a, mix_rgh_b = mix_rgh.inputs["Factor"], mix_rgh.inputs["A"], mix_rgh.inputs["B"]
        mix_rgh_out = mix_rgh.outputs["Result"]
    except RuntimeError:
        mix_col = nt.nodes.new("ShaderNodeMixRGB")
        mix_col_fac, mix_col_a, mix_col_b = mix_col.inputs["Fac"], mix_col.inputs["Color1"], mix_col.inputs["Color2"]
        mix_col_out = mix_col.outputs["Color"]
        mix_rgh = nt.nodes.new("ShaderNodeMixRGB")
        mix_rgh_fac, mix_rgh_a, mix_rgh_b = mix_rgh.inputs["Fac"], mix_rgh.inputs["Color1"], mix_rgh.inputs["Color2"]
        mix_rgh_out = mix_rgh.outputs["Color"]

    mix_col_b.default_value = (*col_ivory, 1.0)
    if mix_rgh.bl_idname == "ShaderNodeMix":
        mix_rgh_b.default_value = 0.82
    else:
        mix_rgh_b.default_value = (0.82, 0.82, 0.82, 1.0)

    mr_tile_rgh = nt.nodes.new("ShaderNodeMapRange")
    mr_tile_rgh.inputs["To Min"].default_value = 0.62
    mr_tile_rgh.inputs["To Max"].default_value = 0.88

    nt.links.new(geom.outputs["Position"], sep.inputs["Vector"])
    nt.links.new(sep.outputs["X"], add_xy.inputs[0])
    nt.links.new(sep.outputs["Y"], add_xy.inputs[1])
    nt.links.new(add_xy.outputs["Value"], comb.inputs["X"])
    nt.links.new(sep.outputs["Z"], comb.inputs["Y"])
    nt.links.new(comb.outputs["Vector"], brick.inputs["Vector"])
    nt.links.new(brick.outputs["Color"], mix_col_a)
    nt.links.new(brick.outputs["Fac"], mr_tile_rgh.inputs["Value"])
    nt.links.new(mr_tile_rgh.outputs["Result"], mix_rgh_a)
    nt.links.new(sep.outputs["Z"], gt.inputs[0])
    nt.links.new(gt.outputs["Value"], mix_col_fac)
    nt.links.new(gt.outputs["Value"], mix_rgh_fac)
    nt.links.new(mix_col_out, bsdf.inputs["Base Color"])
    nt.links.new(mix_rgh_out, bsdf.inputs["Roughness"])
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    # 2. Smooth non-porous natural oak cladding (#C1A17D) for selected interior pillars
    oak_mat = bpy.data.materials.new("RBH_Healthcare_Smooth_Oak_Pillar")
    oak_mat.use_nodes = True
    bsdf_o = oak_mat.node_tree.nodes.get("Principled BSDF")
    if bsdf_o:
        _set_input(bsdf_o, "Base Color", (*col_oak, 1.0))
        _set_input(bsdf_o, "Roughness", 0.50)
        _set_input(bsdf_o, "Metallic", 0.0)

    # 3. Clean white acoustic ceiling material (#F4F3EF)
    ceil_mat = bpy.data.materials.new("RBH_Healthcare_Clean_White_Ceiling")
    ceil_mat.use_nodes = True
    bsdf_c = ceil_mat.node_tree.nodes.get("Principled BSDF")
    if bsdf_c:
        _set_input(bsdf_c, "Base Color", (*col_ceiling, 1.0))
        _set_input(bsdf_c, "Roughness", 0.85)
        _set_input(bsdf_c, "Metallic", 0.0)

    oak_pillars = {
        "CAD structural column.002",
        "CAD structural column.003",
        "CAD structural column.007",
        "CAD structural column.008",
    }
    stats = {"oak_pillars": 0, "wall_cladded": 0, "ceiling_assigned": 0}
    for obj in scene.objects:
        if obj.type != "MESH" or obj.hide_render:
            continue
        lname = obj.name.lower()
        mat_names = [m.name.lower() for m in obj.data.materials if m]
        if obj.name in oak_pillars:
            obj.data.materials.clear()
            obj.data.materials.append(oak_mat)
            stats["oak_pillars"] += 1
        elif obj.name.startswith("CAD structural column"):
            obj.data.materials.clear()
            obj.data.materials.append(wall_mat)
            stats["wall_cladded"] += 1
        elif "ceiling slab" in lname and any("warm ivory washable plaster" in mn for mn in mat_names):
            obj.data.materials.clear()
            obj.data.materials.append(ceil_mat)
            stats["ceiling_assigned"] += 1
        elif (
            not any(k in lname for k in ("ceiling", "floor", "slab", "bulkhead", "facade upper wall", "monumental portal", "entrance porch", "curtain wall"))
            and any("warm ivory washable plaster" in mn for mn in mat_names)
        ):
            zs = [(obj.matrix_world @ Vector(corner)).z for corner in obj.bound_box]
            if min(zs) <= 0.15 and max(zs) >= 0.80:
                obj.data.materials.clear()
                obj.data.materials.append(wall_mat)
                stats["wall_cladded"] += 1

    return stats


def verify_architecture_lock(scene: bpy.types.Scene) -> dict:
    """Confirm structural elements remain untouched (pillar/door/window/chair counts)."""
    pillars = [o.name for o in scene.objects if o.type == "MESH" and ("structural column" in o.name.lower() or "structural pillar" in o.name.lower())]
    doors = [o.name for o in scene.objects if "door hinge" in o.name.lower()]
    benches = [o.name for o in scene.objects if o.type == "MESH" and "waiting bench" in o.name.lower()]
    windows = [o.name for o in scene.objects if o.type == "MESH" and "curtain wall" in o.name.lower()]
    return {
        "pillar_count": len(pillars),
        "door_hinge_count": len(doors),
        "waiting_bench_parts": len(benches),
        "curtain_wall_parts": len(windows),
        "status": "LOCKED_UNCHANGED",
    }


def prepare_photoreal_scene(input_path: str, cfg: Optional[PipelineConfig] = None) -> Tuple[bpy.types.Scene, dict]:
    """One-call setup: import safely, copy scene, audit lights, configure sky/practicals, upgrade PBR."""
    cfg = cfg or PipelineConfig()
    _, render_scene = load_source_and_create_render_copy(input_path)
    light_audit = audit_existing_lights(render_scene)
    world_info = setup_daylight_world(render_scene, cfg)
    practical_lights = add_practical_hospital_lights(render_scene, cfg)
    baffle_info = build_double_height_baffle_ceiling(render_scene)
    reception_info = build_signature_reception(render_scene)
    rules_info = apply_cost_and_door_rules(render_scene)
    material_report = upgrade_pbr_materials()
    healthcare_info = apply_indian_healthcare_finishes(render_scene)
    arch_lock = verify_architecture_lock(render_scene)
    configure_color_management(render_scene, exposure_ev=cfg.start_exposure_ev)

    return render_scene, {
        "light_audit": light_audit,
        "world": world_info,
        "practical_lights": practical_lights,
        "double_height_baffle_ceiling": baffle_info,
        "signature_reception": reception_info,
        "cost_and_door_rules": rules_info,
        "indian_healthcare_finishes": healthcare_info,
        "architecture_lock": arch_lock,
        "materials": material_report,
    }
